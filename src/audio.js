// Twilio sends/expects 8kHz mu-law. Gemini Live takes 16kHz PCM16 in and returns 24kHz PCM16.
const MU_DEC = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff, sign = u & 0x80, exp = (u >> 4) & 7, man = u & 0xf;
  let s = ((man << 3) + 0x84) << exp; s -= 0x84;
  MU_DEC[i] = sign ? -s : s;
}
const mulawToPcm = (buf) => { const o = new Int16Array(buf.length); for (let i = 0; i < buf.length; i++) o[i] = MU_DEC[buf[i]]; return o; };
const pcmToMulaw = (pcm) => {
  const o = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    let s = pcm[i], sign = (s >> 8) & 0x80;
    if (sign) s = -s; if (s > 32635) s = 32635; s += 0x84;
    let exp = 7; for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
    o[i] = ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0xf)) & 0xff;
  }
  return o;
};
const up2 = (pcm) => { // 8k -> 16k (linear)
  const o = new Int16Array(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) { const a = pcm[i], b = pcm[i + 1] ?? a; o[2 * i] = a; o[2 * i + 1] = (a + b) >> 1; }
  return o;
};
const down3 = (pcm) => { // 24k -> 8k (average)
  const n = Math.floor(pcm.length / 3), o = new Int16Array(n);
  for (let i = 0; i < n; i++) o[i] = (pcm[3 * i] + pcm[3 * i + 1] + pcm[3 * i + 2]) / 3;
  return o;
};
const bufToPcm = (b) => { const n = b.length >> 1, o = new Int16Array(n); for (let i = 0; i < n; i++) o[i] = b.readInt16LE(2 * i); return o; };
const pcmToBuf = (p) => { const b = Buffer.alloc(p.length * 2); for (let i = 0; i < p.length; i++) b.writeInt16LE(p[i], 2 * i); return b; };

module.exports = {
  twilioToGemini: (mulawBuf) => pcmToBuf(up2(mulawToPcm(mulawBuf))),        // -> 16k PCM16 buffer
  geminiToTwilio: (pcm24Buf) => pcmToMulaw(down3(bufToPcm(pcm24Buf))),      // -> 8k mu-law buffer
};
