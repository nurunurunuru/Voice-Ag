// Minimal RTP helpers (G.711 mu-law, 8 kHz, 20 ms = 160 bytes per packet)
const parse = (m) => {
  if (m.length < 12 || (m[0] >> 6) !== 2) return null;
  let o = 12 + (m[0] & 0x0f) * 4;
  if (m[0] & 0x10) { if (m.length < o + 4) return null; o += 4 + m.readUInt16BE(o + 2) * 4; }
  return m.length > o ? m.subarray(o) : null;
};
const build = (s, payload) => {
  const h = Buffer.alloc(12);
  h[0] = 0x80; h[1] = 0; // version 2, payload type 0 (PCMU)
  h.writeUInt16BE(s.seq & 0xffff, 2); h.writeUInt32BE(s.ts >>> 0, 4); h.writeUInt32BE(s.ssrc >>> 0, 8);
  s.seq = (s.seq + 1) & 0xffff; s.ts = (s.ts + payload.length) >>> 0;
  return Buffer.concat([h, payload]);
};
module.exports = { parse, build };
