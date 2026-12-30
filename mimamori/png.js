'use strict';
/* 雨雲レーダーのPNGから、雨のあるなし（透明でないところ）だけを読む */
const zlib = require('zlib');
module.exports = function readAlpha(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('PNGではありません');
  let p = 8, w, h, bits, type, trns = null; const data = [];
  while (p < buf.length) {
    const n = buf.readUInt32BE(p), k = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + n);
    if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bits = d[8]; type = d[9]; if (d[12]) throw new Error('読めない形のPNGです'); }
    else if (k === 'tRNS') trns = d; else if (k === 'IDAT') data.push(d); else if (k === 'IEND') break;
    p += 12 + n;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], raw = zlib.inflateSync(Buffer.concat(data));
  if (!ch || bits > 8) throw new Error('読めない形のPNGです');
  const bpp = Math.max(1, ch * bits >> 3), row = Math.ceil(w * ch * bits / 8), out = new Uint8Array(w * h);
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
      if (type === 6 || type === 4) out[y * w + x] = cur[x * ch + ch - 1];
      else if (type === 3 || type === 0) {
        const s = 8 - bits - (x * bits) % 8, v = (cur[x * bits >> 3] >> s) & ((1 << bits) - 1);
        out[y * w + x] = !trns ? 255 : type === 3 ? (v < trns.length ? trns[v] : 255) : (v === trns.readUInt16BE(0) ? 0 : 255);
      } else out[y * w + x] = trns && cur[x * 3] === trns[1] && cur[x * 3 + 1] === trns[3] && cur[x * 3 + 2] === trns[5] ? 0 : 255;
    }
    prev = cur;
  }
  return { width: w, height: h, alpha: out };
};
