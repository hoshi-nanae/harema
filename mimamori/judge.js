'use strict';
/* 予測を見て「いま何を知らせるか」を決める部分 */
const MIN = 60e3, FIRST = 35 * MIN;        // 10分ごとの確認なので、30分前に間に合うよう35分前から
const hm = t => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit', hour12: false })
  .format(new Date(Math.round(t / (5 * MIN)) * 5 * MIN));
const r5 = m => Math.max(5, Math.round(m / 5) * 5);
// 「あと何分」と時刻の表示がずれないように、丸めた時刻から数える
const until = (t, now) => r5((Math.round(t / (5 * MIN)) * 5 * MIN - now) / MIN);
const active = (g, now) => g.start <= now + 2 * MIN && g.end > now;
function lasting(g, now) {
  const from = Math.max(g.start, now), m = (g.end - from) / MIN;
  return g.open || m >= 60 ? 'しばらく続きそう' : `${r5(m)}分くらい続きそう`;
}
function describe(g, now) {
  return active(g, now)
    ? { title: 'いま晴れ間です', line: `あと${lasting(g, now)}` .replace('あとしばらく', 'しばらく') }
    : { title: `あと約${until(g.start, now)}分で晴れ間`, line: `${hm(g.start)}ごろから、${lasting(g, now)}` };
}
function same(a, b) {
  return Math.abs(a.start - b.start) <= 20 * MIN || (a.start < b.end && b.start < a.end);
}
/* state.tracks: すでに知らせた晴れ間。fc: 予測、loose: 判定をゆるめた予測 */
function judge(state, fc, loose, set, now) {
  const events = [], tracks = [], gaps = fc.gaps.filter(g => g.end > now + 2 * MIN && (fc.reliable || active(g, now)));
  const used = new Set();
  for (const tr of state.tracks || []) {
    const g = gaps.filter(x => !used.has(x)).sort((a, b) => Math.abs(a.start - tr.start) - Math.abs(b.start - tr.start)).find(x => same(tr, x));
    if (g) {
      used.add(g);
      const on = active(g, now), d = describe(g, now);
      const shift = (on ? now : g.start) - tr.start;
      if (!tr.arrived && Math.abs(shift) >= 9 * MIN && !(on && shift > 0)) {
        events.push(on ? { title: '早まって、いま晴れ間です', line: d.line }
          : { title: `晴れ間が${hm(g.start)}ごろに変わりました`, line: `あと約${until(g.start, now)}分。${lasting(g, now)}` });
        tr.start = g.start;
      }
      tracks.push({ start: tr.start, end: g.end, arrived: tr.arrived || on });
    } else if (!tr.arrived && now < tr.end) {
      // 陸の上では小さな晴れ間が見えにくい。直前や時刻をすぎたものは、来ていることがあるので取り消さない
      if (tr.start <= now + 10 * MIN || loose.gaps.some(x => same(tr, x))) tracks.push(tr);
      else events.push({ title: 'さっきの晴れ間は来なさそう', line: `${hm(tr.start)}ごろの晴れ間は、雲でふさがりそうです` });
    } else if (tr.arrived && now < tr.end && loose.gaps.some(x => active(x, now))) tracks.push(tr);
  }
  for (const g of gaps) {
    if (used.has(g) || g.start > now + FIRST || g.start >= set.end) continue;
    if (tracks.some(t => same(t, g) && t.arrived && t.end > now)) continue;
    events.push(describe(g, now));
    tracks.push({ start: Math.max(g.start, now), end: g.end, arrived: active(g, now) });
  }
  if (!events.length && set.repeat) {
    const g = gaps.find(x => tracks.some(t => same(t, x)));
    if (g) events.push(describe(g, now));
  }
  state.tracks = tracks;
  if (!events.length) return null;
  return { title: events[0].title, message: [events[0].line, ...events.slice(1).map(e => `${e.title}（${e.line}）`)].join('\n') };
}
module.exports = { judge, describe, hm };
