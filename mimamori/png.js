'use strict';
/* 雨雲レーダーのPNGから、雨の色を読む */
const zlib = require('zlib');
module.exports = function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('PNGではありません');
  let p = 8, w, h, bits, type, trns = null, plte = null; const data = [];
  while (p < buf.length) {
    const n = buf.readUInt32BE(p), k = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + n);
    if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bits = d[8]; type = d[9]; if (d[12]) throw new Error('読めない形のPNGです'); }
    else if (k === 'tRNS') trns = d; else if (k === 'PLTE') plte = d; else if (k === 'IDAT') data.push(d); else if (k === 'IEND') break;
    p += 12 + n;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], raw = zlib.inflateSync(Buffer.concat(data));
  if (!ch || bits > 8) throw new Error('読めない形のPNGです');
  const bpp = Math.max(1, ch * bits >> 3), row = Math.ceil(w * ch * bits / 8), out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], cur = Uint8Array.from(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let i = 0; i < row; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = 0;
      if (f === 1) v = a; else if (f === 2) v = b; else if (f === 3) v = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, A = Math.abs(q - a), B = Math.abs(q - b), C = Math.abs(q - c); v = A <= B && A <= C ? a : B <= C ? b : c; }
      cur[i] += v;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4; let R, G, B, A = 255;
      if (type === 3 || type === 0) {
        const v = (cur[x * bits >> 3] >> (8 - bits - (x * bits) % 8)) & ((1 << bits) - 1);
        if (type === 3) { R = plte[v * 3]; G = plte[v * 3 + 1]; B = plte[v * 3 + 2]; if (trns && v < trns.length) A = trns[v]; }
        else { R = G = B = v * 255 / ((1 << bits) - 1); if (trns && v === trns.readUInt16BE(0)) A = 0; }
      } else if (type === 4) { R = G = B = cur[x * 2]; A = cur[x * 2 + 1]; }
      else {
        R = cur[x * ch]; G = cur[x * ch + 1]; B = cur[x * ch + 2];
        if (type === 6) A = cur[x * 4 + 3]; else if (trns && R === trns[1] && G === trns[3] && B === trns[5]) A = 0;
      }
      out[o] = R; out[o + 1] = G; out[o + 2] = B; out[o + 3] = A;
    }
    prev = cur;
  }
  return { width: w, height: h, data: out };
};
