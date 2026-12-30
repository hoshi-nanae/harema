'use strict';
/* 雨雲レーダーを見て「雨のことで何を知らせるか」を決める部分 */
const { hm } = require('./judge.js');
const MIN = 60e3, STEP = 5 * MIN;
const NAMES = ['', 'ごく弱い雨', '弱い雨', '本降りの雨', 'やや強い雨', '強い雨', '激しい雨', '非常に激しい雨', '猛烈な雨'];
const r5 = m => Math.max(5, Math.round(m / 5) * 5);
const until = (t, now) => r5((Math.round(t / STEP) * STEP - now) / MIN);

// 雨のかたまりに分ける。5分だけの切れ目はつなぐ
function spells(rain) {
  const wet = rain.map(r => r.level), out = [];
  for (let i = 1; i < wet.length - 1; i++) if (!wet[i] && wet[i - 1] && wet[i + 1]) wet[i] = 1;
  for (let i = 0; i < wet.length; i++) if (wet[i]) {
    let j = i, level = wet[i];
    while (j + 1 < wet.length && wet[j + 1]) level = Math.max(level, wet[++j]);
    out.push({ start: rain[i].t, end: rain[j].t + STEP, level, open: j === wet.length - 1, first: i === 0 });
    i = j;
  }
  return out;
}
function length(s, from) {
  const m = (s.end - from) / MIN;
  return s.open ? 'しばらく降りそう' : `${r5(m)}分くらい降りそう`;
}

/* st: { wet, told, endTold, miss } */
function judgeRain(st, rain, now) {
  const all = spells(rain), cur = all.find(s => (s.first || s.start <= now) && s.end > now);
  const next = all.find(s => !s.first && s.start > now);
  if (cur) {
    st.dry = 0;
    if (!st.wet) {
      const expected = st.told && Math.abs(st.told.start - now) <= 12 * MIN;
      const known = st.seen; Object.assign(st, { wet: true, seen: true, endTold: false, told: null, miss: 0 });
      if (cur.end - now <= 15 * MIN && !cur.open) st.endTold = true;
      if (expected) return null;
      return { title: known ? '雨が降り出したようです' : 'いま雨のようです', line: `${NAMES[cur.level]}。${cur.open ? '1時間以上続くかもしれません' : `${hm(cur.end)}ごろにやみそう`}` };
    }
    if (st.endTold && (cur.open || cur.end - now > 30 * MIN)) st.endTold = false;
    if (!st.endTold && !cur.open && cur.end - now <= 15 * MIN) {
      st.endTold = true;
      return { title: `あと約${until(cur.end, now)}分で雨がやみそう`, line: next ? `${hm(next.start)}ごろに、また降る予報です` : 'そのあと1時間以内に雨の予報はありません' };
    }
    return null;
  }
  st.seen = true;
  if (st.wet) {
    st.dry = (st.dry || 0) + 1;
    if (st.dry < 2) return null;              // 1回だけの途切れでは「やんだ」としない
    const told = st.endTold; Object.assign(st, { wet: false, endTold: false, told: null, dry: 0 });
    if (!told) { if (next) st.told = { start: next.start }; return { title: '雨がやんだようです', line: next ? `${hm(next.start)}ごろに、また降る予報です` : '1時間以内に雨の予報はありません' }; }
  }
  if (next) {
    st.miss = 0;
    const lead = next.start - now, about = `あと約${until(next.start, now)}分`;
    if (!st.told) {
      if (lead > 32 * MIN) return null;
      st.told = { start: next.start };
      return { title: `${about}で雨`, line: `${hm(next.start)}ごろから${NAMES[next.level]}。${length(next, next.start)}` };
    }
    const d = next.start - st.told.start;
    if (d <= -9 * MIN) { st.told.start = next.start; return { title: `雨が早まりそう。${about}で雨`, line: `${hm(next.start)}ごろから${NAMES[next.level]}。${length(next, next.start)}` }; }
    if (d >= 14 * MIN) { st.told.start = next.start; return { title: `雨は${hm(next.start)}ごろに変わりました`, line: `${about}。${NAMES[next.level]}、${length(next, next.start)}` }; }
    return null;
  }
  if (st.told && ++st.miss >= 2) { st.told = null; st.miss = 0; return { title: '雨は来なさそう', line: '1時間以内に雨の予報はなくなりました' }; }
  return null;
}
module.exports = { judgeRain, spells };
