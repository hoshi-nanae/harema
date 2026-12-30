'use strict';
/* 晴れ間だより 見守り役（GitHub Actions で動く）
   記録は誰でも見られるので、会場名や場所はログに出さない */
const K = require('../core.js'), jpeg = require('./jpeg.js'), png = require('./png.js'), { judgeRain } = require('./rain.js'), { judge, hm } = require('./judge.js');
const MIN = 60e3, EVERY = 5 * MIN, AFTER = 30 * MIN, AHEAD = 60 * MIN, MAX_RUN = 343 * MIN;
const NTFY = 'https://ntfy.sh';

async function unlock(text, topic) {
  try {
    const b = Buffer.from(text, 'base64'), c = globalThis.crypto.subtle;
    const key = await c.importKey('raw', await c.digest('SHA-256', new TextEncoder().encode(topic)), 'AES-GCM', false, ['decrypt']);
    return JSON.parse(new TextDecoder().decode(await c.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12))));
  } catch (e) { throw new Error('アプリの合言葉と、Secret の NTFY_TOPIC が違うようです'); }
}

async function main(d) {
  const { env, now, sleep, log } = d, topic = (env.NTFY_TOPIC || '').trim();
  if (!/^[-_A-Za-z0-9]{8,60}$/.test(topic)) throw new Error('Secret の NTFY_TOPIC がまだ入っていないか、形が違います');
  const auth = env.NTFY_TOKEN ? { Authorization: 'Bearer ' + env.NTFY_TOKEN } : {};
  const [owner, repo] = (env.GITHUB_REPOSITORY || '/').split('/');
  const page = owner ? `https://${owner}.github.io/${repo}/` : undefined;

  async function get(url, opt, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        const r = await d.fetch(url, { ...opt, signal: AbortSignal.timeout(20e3) });
        if (r.ok) return r;
        const e = new Error('HTTP ' + r.status); e.status = r.status; throw e;
      } catch (e) {
        if (i >= tries || e.status === 404) throw e;
        await sleep((e.status === 429 ? 15e3 : 3e3) * i);
      }
    }
  }
  const post = body => get(NTFY, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(body) });

  let mine = null;   // アプリから直接受け取った予約。ntfyに反映されるまで少しかかるので、手元にも持つ
  async function settings() {
    const text = await (await get(`${NTFY}/${topic}-set/json?poll=1&since=12h`, { headers: auth })).text();
    let last = null;
    for (const line of text.split('\n')) {
      try { const m = JSON.parse(line); if (m.event === 'message') last = { at: m.time * 1000, ...JSON.parse(m.message) }; } catch (e) { /* 読めない行は飛ばす */ }
    }
    if (mine && (!last || last.at < Math.floor(mine.at / 1000) * 1000)) last = mine;
    if (!last || last.off) return null;
    const ok = [last.lat, last.lon, last.start, last.end].every(Number.isFinite) && last.lat > 21 && last.lat < 47 && last.lon > 121 && last.lon < 150 && last.end > last.start;
    return ok ? last : null;
  }

  async function frames(c, set) {
    const list = (await (await get(K.BASE + 'targetTimes_jp.json')).json()).map(t => t.validtime).sort();
    const layer = async (time, product, ch) => {
      const g = new Uint8Array(K.W * K.W).fill(255);
      await Promise.all(c.tiles.map(async ([tx, ty]) => {
        const im = jpeg(Buffer.from(await (await get(K.tileUrl(time, product, tx, ty))).arrayBuffer()), { useTArray: true });
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
          const X = tx * 256 + x - c.x0, Y = ty * 256 + y - c.y0;
          if (X >= 0 && Y >= 0 && X < K.W && Y < K.W) g[Y * K.W + X] = im.data[(y * 256 + x) * 4 + ch];
        }
      }));
      return g;
    };
    const load = async time => ({ time, g: await layer(time, 'B13/TBB', 0) });
    // 最新がまだそろっていなければ、ひとつ前の時刻で試す
    for (let back = 1, err; ; back++) {
      try {
        const t = list[list.length - back], t0 = K.parseTime(t);
        const pick = m => list.reduce((a, b) => Math.abs(K.parseTime(b) - t0 + m * MIN) < Math.abs(K.parseTime(a) - t0 + m * MIN) ? b : a);
        const ts = [pick(20), pick(10), t];
        if (Math.abs(t0 - K.parseTime(ts[0]) - 20 * MIN) > MIN || Math.abs(t0 - K.parseTime(ts[1]) - 10 * MIN) > MIN) throw new Error('画像の時刻がそろっていません');
        const out = await Promise.all(ts.map(load));
        if (K.isNight(t0, set.lat, set.lon)) {
          try {
            const green = await Promise.all(ts.map(x => layer(x, 'NGT/ETC', 1)));
            out.forEach((f, i) => { f.g = K.addLow(f.g, green[i]); }); out.low = true;
          } catch (e) { log('夜間の合成画像を読めませんでした（赤外だけで見ます）: ' + e.message); }
        }
        return out;
      } catch (e) { err = e; if (back >= 3) throw err; }
    }
  }

  async function rainShots(c) {
    const [n1, n2] = await Promise.all(['N1', 'N2'].map(async n => (await get(K.RAIN + 'targetTimes_' + n + '.json')).json()));
    const plan = K.rainPlan(n1, n2, c);
    if (now() - plan.shots[0].t > 25 * MIN) throw new Error('レーダーが古いままです');
    return Promise.all(plan.shots.map(async s => {
      const im = png(Buffer.from(await (await get(s.url)).arrayBuffer()));
      const level = K.rainLevel(im.data, plan.x, plan.y);
      return { t: s.t, wet: level > 0, level };
    }));
  }

  // アプリからの頼みごと（合言葉で暗号化してある）を受け取り、ntfyに置く
  const order = d.order && d.order();
  if (order) {
    const req = await unlock(order, topic);
    if (req.test) {
      await post({ topic, title: 'テスト通知', message: '晴れ間だよりから届きました', tags: ['star2'], click: page, icon: page && page + 'icon-512.png' });
      log('テスト通知を送りました'); return;
    }
    await post({ topic: topic + '-set', message: JSON.stringify(req) });
    mine = { at: now(), ...req };
    log('予約を受け取りました');
    if (req.off) return;
  }

  // ほかの見守りがもう動いていたら、まかせて終わる
  if (env.GITHUB_TOKEN && env.GITHUB_RUN_ID) {
    try {
      const api = async path => (await get(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runs${path}`,
        { headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, 'User-Agent': 'harema' } })).json();
      const other = (await api('?status=in_progress&per_page=50')).workflow_runs.find(w => w.id < +env.GITHUB_RUN_ID && w.name === env.GITHUB_WORKFLOW);
      if (other) {
        await sleep(15e3);   // 終わりかけのものを数えないように、もう一度見る
        if ((await api('/' + other.id)).status === 'in_progress') { log('別の見守りが動いているので、まかせて終わります'); return; }
      }
    } catch (e) { log('ほかの見守りの確認ができませんでした（続けます）'); }
  }

  // 雨は、片づけのために「おわり」の30分後まで見張る
  const rainOn = s => s.rain !== false, limit = s => s.end + (rainOn(s) ? AFTER : 0);
  const began = now();
  let state = { tracks: [] }, key = '', greeted = false, known = null;
  for (;;) {
    let set;
    try { set = known = await settings(); } catch (e) { log('設定を読めませんでした: ' + e.message); set = known || mine; if (!set) throw e; }
    if (set === null || (set && now() >= limit(set))) { log('いま見守る予定はありません'); return; }
    if (set) {
      // ntfyは12時間で消えるので、古くなったら置き直す
      if (now() - set.at > 6 * 60 * MIN) {
        const { at, ...body } = set;
        await post({ topic: topic + '-set', message: JSON.stringify(body) });
      }
      const wait = set.start - now();
      // 終わりまで1回で見守れる時間なら、このまま待つ
      if (wait > AHEAD && limit(set) - now() > MAX_RUN - 3 * MIN) { log('開始まで時間があるので、いったん終わります'); return; }
      if (wait > 0) { log('開始を待っています'); await sleep(Math.min(wait, 5 * MIN)); continue; }

      const k = [set.lat, set.lon, set.start, set.end].join();
      const fresh = k !== key;
      if (fresh) { state = { tracks: [], rain: { miss: 0 } }; greeted = now() - set.start > 15 * MIN && now() - set.at > 15 * MIN; key = k; }
      try {
        const c = K.crop(set.lat, set.lon), base = { topic, click: page, icon: page && page + 'icon-512.png' };
        let rain = [], wetMsg = null, msg = null, fc = null;
        try { rain = await rainShots(c); } catch (e) { log('雨雲レーダーを読めませんでした: ' + e.message); }
        if (rain.length && rainOn(set)) wetMsg = judgeRain(state.rain, rain, now());
        // 晴れ間は10分ごと（衛星）、雨は5分ごと（レーダー）
        if (now() < set.end && (fresh || Math.round((now() - set.start) / EVERY) % 2 === 0)) {
          try {
            const fr = await frames(c, set);
            if (now() - K.parseTime(fr[2].time) > 40 * MIN) throw new Error('衛星画像が古いままです');
            fc = K.forecast(fr, c, { rain });
            msg = judge(state, fc, K.forecast(fr, c, { dthr: 6, rain }), set, now());
          } catch (e) { log('衛星は確認できませんでした: ' + e.message); }
        }
        if (msg || (wetMsg && greeted)) {
          const lines = wetMsg && msg ? [wetMsg.line, `${msg.title}（${msg.message}）`] : [wetMsg ? wetMsg.line : msg.message];
          await post({ ...base, title: (wetMsg || msg).title, message: [set.name, ...lines].join('\n'), tags: [wetMsg ? 'umbrella' : 'star2'] });
          greeted = true;
        } else if (!greeted && (fc || wetMsg)) {
          const sky = wetMsg ? `${wetMsg.title}。${wetMsg.line}` : fc.overcast ? '雲が広がっています。30分以内に大きな晴れ間はなさそうです'
            : 'いまのところ、30分以内に大きな晴れ間はなさそうです。小さなすき間は出るかもしれません';
          await post({ ...base, title: '見守りをはじめました', message: `${set.name}　${hm(set.end)}まで${rainOn(set) ? `（雨は${hm(limit(set))}まで）` : ''}\n${sky}`, tags: [wetMsg ? 'umbrella' : 'cloud'] });
          greeted = true;
        }
        log(`確認しました（晴れ間 ${fc ? fc.gaps.length : '-'} / 雨 ${rain.length ? rain.filter(r => r.wet).length + '/' + rain.length : '不明'} / 通知 ${msg || wetMsg ? 'あり' : 'なし'}）`);
      } catch (e) { log('今回は確認できませんでした: ' + e.message); }
      if (now() + EVERY - 5e3 > limit(set)) { log('見守りの時間が終わりました'); return; }
      if (now() - began > MAX_RUN) { log('長くなったので、次の見守りに交代します'); return; }
    }
    // 開始時刻から5分きざみにそろえる
    const s = set ? set.start : now();
    await sleep(EVERY - ((now() - s) % EVERY + EVERY) % EVERY);
  }
}
module.exports = { main };
if (require.main === module) {
  const order = () => {
    try { return JSON.parse(require('fs').readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).inputs.order || ''; } catch (e) { return ''; }
  };
  main({ order, env: process.env, fetch: globalThis.fetch, now: Date.now, sleep: ms => new Promise(r => setTimeout(r, ms)), log: s => console.log(new Date().toISOString().slice(11, 16) + 'Z ' + s) })
    .catch(e => { console.error(e.message); process.exit(1); });
}
