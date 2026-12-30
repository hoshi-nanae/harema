/* 晴れ間だより 計算部分（アプリ画面と自動見守りの両方で使う共通ファイル） */
(function (root) {
  'use strict';
  var BASE = 'https://www.jma.go.jp/bosai/himawari/data/satimg/';
  var Z = 6, N = 64 * 256, HALF = 90, W = HALF * 2 + 1;
  // 雲がないときの海の明るさの目安（1月〜12月）。値が大きいほど冷たい＝高い雲
  var SEA = [44, 46, 46, 43, 39, 35, 32, 31, 32, 35, 39, 42];
  var CLEAR_MARGIN = 30;   // 海の明るさ＋この値までを「晴れ間」とみなす（2026-12-27 自宅カメラの記録で22から調整）
  var MIN_CLEAR = 5;       // これより短い晴れ間は数えない（分）
  var MAX_LEAD = 60;       // 何分先まで見るか

  function toPixel(lat, lon) {
    var s = Math.sin(lat * Math.PI / 180);
    return [(lon + 180) / 360 * N, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N];
  }
  function toLatLon(x, y) {
    return [Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) * 180 / Math.PI, x / N * 360 - 180];
  }
  function crop(lat, lon) {
    var p = toPixel(lat, lon), x0 = Math.floor(p[0]) - HALF, y0 = Math.floor(p[1]) - HALF, tiles = [];
    for (var ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + W - 1) / 256); ty++)
      for (var tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + W - 1) / 256); tx++) tiles.push([tx, ty]);
    return { x0: x0, y0: y0, w: W, cx: p[0] - 0.5 - x0, cy: p[1] - 0.5 - y0, tiles: tiles,
      kmPerPx: 156.54303 * Math.cos(lat * Math.PI / 180) / 64 };
  }
  function tileUrl(time, product, x, y, z) {
    return BASE + time + '/jp/' + time + '/' + product + '/' + (z || Z) + '/' + x + '/' + y + '.jpg';
  }
  function parseTime(t) {
    return Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12), +t.slice(12, 14));
  }

  function sunHeight(t, lat, lon) {
    var d = (t - Date.UTC(2000, 0, 1, 12)) / 864e5, r = Math.PI / 180, g = (357.529 + 0.98560028 * d) * r;
    var L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = 23.439 * r;
    var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), de = Math.asin(Math.sin(e) * Math.sin(L));
    var h = (280.46062 + 360.98564737 * d + lon) * r - ra;
    return Math.asin(Math.sin(lat * r) * Math.sin(de) + Math.cos(lat * r) * Math.cos(de) * Math.cos(h)) / r;
  }
  /* 夜だけ、気象庁の「夜間の合成画像」も使う。緑が強いところは低い雲（赤外だけでは海とまちがえる）
     2026-12-30の夜、低い曇り空を晴れ間とまちがえた記録から */
  function isNight(t0, lat, lon) { return sunHeight(t0, lat, lon) < -7 && sunHeight(t0 - 20 * 60e3, lat, lon) < -7; }
  function addLow(g, green) {
    var o = new Uint8Array(g.length);
    for (var i = 0; i < g.length; i++) o[i] = g[i] > 249 ? g[i] : Math.min(200, g[i] + Math.max(0, Math.min(60, (green[i] - 18) * 1.5)));
    return o;
  }

  // 3×3マス平均
  function smooth(g) {
    var o = new Float32Array(W * W).fill(NaN);
    for (var y = 1; y < W - 1; y++) for (var x = 1; x < W - 1; x++) {
      var s = 0, i = y * W + x;
      for (var d = -1; d <= 1; d++) s += g[i + d * W - 1] + g[i + d * W] + g[i + d * W + 1];
      o[i] = s / 9;
    }
    return o;
  }
  function sample(s, x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    if (xi < 1 || yi < 1 || xi > W - 3 || yi > W - 3) return NaN;
    var i = yi * W + xi;
    return (s[i] * (1 - fx) + s[i + 1] * fx) * (1 - fy) + (s[i + W] * (1 - fx) + s[i + W + 1] * fx) * fy;
  }

  // 画像どうしの似ている度合いを、ずらしながら調べる
  function corrMap(a, b, cx, cy, h, r) {
    var n = 2 * r + 1, out = new Float64Array(n * n), m = (2 * h + 1) * (2 * h + 1), x, y;
    var mb = 0, vb = 0;
    for (y = -h; y <= h; y++) for (x = -h; x <= h; x++) mb += b[(cy + y) * W + cx + x];
    mb /= m;
    for (y = -h; y <= h; y++) for (x = -h; x <= h; x++) { var q = b[(cy + y) * W + cx + x] - mb; vb += q * q; }
    for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) {
      var sa = 0, saa = 0, sab = 0;
      for (y = -h; y <= h; y++) {
        var ib = (cy + y) * W + cx, ia = (cy + y - dy) * W + cx - dx;
        for (x = -h; x <= h; x++) { var A = a[ia + x], B = b[ib + x] - mb; sa += A; saa += A * A; sab += A * B; }
      }
      var va = saa - sa * sa / m;
      out[(dy + r) * n + dx + r] = va > 0 && vb > 0 ? sab / Math.sqrt(va * vb) : 0;
    }
    return out;
  }
  // 雲の動き（1分あたり何マス動くか）。frames は古い順、10分おき
  function motion(frames, cx, cy) {
    var r = 10, n = 2 * r + 1, h = 26, vx = 0, vy = 0, peak = 0;
    for (var pass = 0; pass < 2; pass++) {
      // 2回目は風上側に寄せて測り直す
      var lim = HALF - h - r - 2;
      var ox = Math.max(-lim, Math.min(lim, -vx * 20)), oy = Math.max(-lim, Math.min(lim, -vy * 20));
      var X = Math.round(cx + ox), Y = Math.round(cy + oy), sum = new Float64Array(n * n), c = 0;
      X = Math.max(h + r, Math.min(W - 1 - h - r, X)); Y = Math.max(h + r, Math.min(W - 1 - h - r, Y));
      for (var k = 1; k < frames.length; k++) {
        var m = corrMap(frames[k - 1].g, frames[k].g, X, Y, h, r), wt = k; c += wt;
        for (var i = 0; i < m.length; i++) sum[i] += m[i] * wt;
      }
      var bi = 0; for (i = 1; i < sum.length; i++) if (sum[i] > sum[bi]) bi = i;
      var by = Math.floor(bi / n), bx = bi % n, sx = 0, sy = 0; peak = sum[bi] / c;
      if (bx > 0 && bx < n - 1) { var l = sum[bi - 1], u = sum[bi + 1], dn = l - 2 * sum[bi] + u; if (dn < 0) sx = 0.5 * (l - u) / dn; }
      if (by > 0 && by < n - 1) { l = sum[bi - n]; u = sum[bi + n]; dn = l - 2 * sum[bi] + u; if (dn < 0) sy = 0.5 * (l - u) / dn; }
      vx = (bx - r + sx) / 10; vy = (by - r + sy) / 10;
    }
    return { vx: vx, vy: vy, score: peak };
  }

  function clearLevel(frames, month) {
    var ref = SEA[month], hist = new Uint32Array(256), n = 0;
    frames.forEach(function (f) { for (var i = 0; i < f.g.length; i++) if (f.g[i] < 250 && f.g[i] > 3) { hist[f.g[i]]++; n++; } });
    var c = 0, p = 0; for (; p < 256; p++) { c += hist[p]; if (c >= n * 0.02) break; }
    // 海が見えず一面が雲の日は、暖かい雲を晴れ間とまちがえないように、基準をきびしくする（2026-12-29の夜の空振りをもとに調整）
    var hidden = Math.max(0, p - ref);
    return { thr: Math.max(ref - 10, Math.min(ref, p)) + CLEAR_MARGIN - Math.min(15, hidden * 2), overcast: hidden >= 10 };
  }

  /* ---- 雨雲レーダー（気象庁ナウキャスト）。実況と60分先までの予報 ---- */
  var RAIN = 'https://www.jma.go.jp/bosai/jmatile/data/nowc/';
  function rainPlan(n1, n2, c) {
    var last = function (l) { return l.map(function (x) { return x.basetime; }).sort().pop(); };
    var b1 = last(n1), b2 = last(n2), px = (c.x0 + c.cx + 0.5) * 4, py = (c.y0 + c.cy + 0.5) * 4, tx = Math.floor(px / 256), ty = Math.floor(py / 256);
    var list = [{ basetime: b1, validtime: b1 }].concat(n2.filter(function (x) { return x.basetime === b2 && x.validtime > b1; })
      .sort(function (a, b) { return a.validtime < b.validtime ? -1 : 1; })); // 5分ごと
    return { x: px - tx * 256, y: py - ty * 256, shots: list.map(function (s) {
      return { t: parseTime(s.validtime), url: RAIN + s.basetime + '/none/' + s.validtime + '/surf/hrpns/8/' + tx + '/' + ty + '.png' }; }) };
  }
  // 気象庁の雨の色（弱い順）。1mm未満, 1, 5, 10, 20, 30, 50, 80mm以上
  var COLORS = [[242, 242, 255], [160, 210, 255], [33, 140, 255], [0, 65, 255], [255, 245, 0], [255, 153, 0], [255, 40, 0], [180, 0, 104]];
  // 会場から約3km以内の4分の1以上をしめる雨の強さ（0は雨なし、1〜8）
  function rainLevel(px, x, y) {
    var n = 0, r = 6, count = new Array(9).fill(0);
    for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) {
      var X = Math.floor(x + dx), Y = Math.floor(y + dy), i = (Y * 256 + X) * 4;
      if (dx * dx + dy * dy > r * r || X < 0 || Y < 0 || X > 255 || Y > 255) continue;
      n++; if (!px[i + 3]) continue;
      var best = 0, bd = 1e9;
      COLORS.forEach(function (c, k) { var d = Math.abs(c[0] - px[i]) + Math.abs(c[1] - px[i + 1]) + Math.abs(c[2] - px[i + 2]); if (d < bd) { bd = d; best = k + 1; } });
      count[best]++;
    }
    for (var k = 8, sum = 0; k > 0; k--) { sum += count[k]; if (n && sum >= n * 0.25) return k; }
    return 0;
  }
  function rainAt(rain, t) {
    var best = null;
    rain.forEach(function (r) { if (!best || Math.abs(r.t - t) < Math.abs(best.t - t)) best = r; });
    return !!best && best.wet && Math.abs(best.t - t) <= 15 * 60e3;
  }

  /* 予測。frames: [{time, g(Uint8Array W*W)}] 古い順に10分おき3枚 */
  function forecast(frames, c, opt) {
    opt = opt || {};
    var last = frames[frames.length - 1], t0 = parseTime(last.time);
    var month = new Date(t0 + 9 * 3600e3).getUTCMonth();
    var mv = motion(frames, c.cx, c.cy), lv = clearLevel(frames, month), thr = lv.thr + (opt.dthr || 0), s = smooth(last.g);
    var step = 2.5, seq = [], L;
    for (L = 0; L <= MAX_LEAD + 30; L += step) {
      var v = sample(s, c.cx - mv.vx * L, c.cy - mv.vy * L);
      if (isNaN(v)) break;
      seq.push(v <= thr);
    }
    // 雨雲レーダーで雨のところは、衛星がどう見えても晴れ間にしない
    var rain = opt.rain || [], wet = seq.map(function (x, i) { return rainAt(rain, t0 + i * step * 60e3); });
    // 1コマだけの途切れはつなぐ
    for (var i = 1; i < seq.length - 1; i++) if (!seq[i] && seq[i - 1] && seq[i + 1]) seq[i] = true;
    for (i = 0; i < seq.length; i++) if (wet[i]) seq[i] = false;
    var gaps = [];
    for (i = 0; i < seq.length; i++) if (seq[i]) {
      var j = i; while (j + 1 < seq.length && seq[j + 1]) j++;
      var len = (j - i + 1) * step;
      if (len >= MIN_CLEAR && i * step <= MAX_LEAD)
        gaps.push({ start: t0 + i * step * 60e3, end: t0 + (j + 1) * step * 60e3, open: j === seq.length - 1 });
      i = j;
    }
    var kmh = Math.hypot(mv.vx, mv.vy) * c.kmPerPx * 60;
    return { time: last.time, t0: t0, clearNow: seq[0], gaps: gaps, vx: mv.vx, vy: mv.vy, score: mv.score, kmh: kmh,
      from: (Math.atan2(-mv.vx, mv.vy) * 180 / Math.PI + 360) % 360, thr: thr, overcast: lv.overcast, seq: seq, rain: rain,
      reliable: mv.score >= 0.4 };
  }

  var api = { BASE: BASE, W: W, HALF: HALF, sunHeight: sunHeight, isNight: isNight, addLow: addLow, crop: crop, tileUrl: tileUrl, parseTime: parseTime, toPixel: toPixel,
    toLatLon: toLatLon, smooth: smooth, sample: sample, motion: motion, forecast: forecast, clearLevel: clearLevel,
    RAIN: RAIN, rainPlan: rainPlan, rainLevel: rainLevel, rainAt: rainAt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Kirema = api;
})(typeof self !== 'undefined' ? self : this);
