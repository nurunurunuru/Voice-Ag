// Asterisk (ARI) telephony: PBX extension <-> Gemini Live. Inbound calls, AI outbound calls, transfer to phones, recording.
const dgram = require('dgram');
const WebSocket = require('ws');
const cfg = require('./config');
const { Tenant, Call, Order } = require('./models');
const { canServe, charge } = require('./billing');
const { normPhone, retryOrSettle } = require('./dialer');
const { twilioToGemini, geminiToTwilio } = require('./audio'); // mu-law 8k <-> Gemini PCM
const rtp = require('./rtp');
const GeminiSession = require('./gemini');
const { tools, buildPrompt } = require('./agent');
const summarize = require('./summary');
const { emit } = require('./webhooks');

const A = cfg.asterisk, APP = 'voicedesk';
const AUTH = 'Basic ' + Buffer.from(`${A.user}:${A.pass}`).toString('base64');
const sessions = new Map();   // callId -> live call
const pending = new Map();    // callId -> outbound call still ringing
const chanToCall = new Map(); // channelId -> callId

async function ari(method, path, query = {}) {
  const qs = new URLSearchParams(query).toString();
  const r = await fetch(`${A.url}/ari${path}${qs ? '?' + qs : ''}`, { method, headers: { Authorization: AUTH } });
  const text = await r.text();
  if (!r.ok) throw new Error(`ARI ${method} ${path} -> ${r.status} ${text.slice(0, 120)}`);
  return text ? JSON.parse(text) : {};
}
const quiet = (p) => p.catch(() => {});
// number format the PBX expects: 01XXXXXXXXX (local) or 8801XXXXXXXXX (intl)
const dialFmt = (n) => { const d = String(n).replace(/\D/g, ''); return A.dialFormat === 'local' && d.startsWith('880') ? '0' + d.slice(3) : d; };

// ---------- outbound (called by the dialer) ----------
async function originate(tenant, call, order, to) {
  if (!tenant.sip?.extension) throw new Error('No PBX extension is assigned to this client yet');
  const id = String(call._id);
  pending.set(id, { call, tenant, order }); chanToCall.set('out-' + id, id);
  try {
    await ari('POST', '/channels', { endpoint: `PJSIP/${dialFmt(to)}@ext${tenant.sip.extension}`, app: APP, appArgs: `out,${id}`, callerId: tenant.numbers[0] || '', timeout: 40, channelId: 'out-' + id });
  } catch (e) { pending.delete(id); throw e; }
}

// ---------- ARI events ----------
async function onEvent(ev) {
  const ch = ev.channel;
  if (ev.type === 'StasisStart') {
    const [kind, arg] = ev.args || [];
    if (kind === 'in') return onInbound(ch, arg);
    if (kind === 'out') { const p = pending.get(arg); pending.delete(arg); return p && startSession({ ...p, channelId: ch.id }); }
    if (kind === 'xfer') return onXferAnswered(arg, ch.id);
  } else if (ev.type === 'ChannelStateChange' && ch.id.startsWith('out-') && ch.state === 'Ringing') {
    quiet(Call.updateOne({ _id: chanToCall.get(ch.id) }, { status: 'ringing' }));
  } else if (ev.type === 'ChannelDestroyed') return onDestroyed(ch, ev.cause);
}

async function onInbound(ch, endpoint) {
  const ext = String(endpoint || '').replace(/^ext/, '');
  const tenant = await Tenant.findOne({ 'sip.extension': ext });
  if (!tenant || !canServe(tenant)) return quiet(ari('DELETE', `/channels/${ch.id}`));
  await ari('POST', `/channels/${ch.id}/answer`);
  const phone = normPhone(ch.caller?.number);
  const order = phone ? await Order.findOne({ tenantId: tenant._id, phone }).sort({ createdAt: -1 }) : null;
  const call = await Call.create({ tenantId: tenant._id, direction: 'inbound', from: phone, to: tenant.numbers[0], status: 'in-progress', handledBy: 'ai', orderId: order?._id });
  chanToCall.set(ch.id, String(call._id));
  await startSession({ call, tenant, order, channelId: ch.id });
}

async function startSession({ call, tenant, order, channelId }) {
  const callId = String(call._id);
  const s = { callId, call, tenant, order, channelId, bridgeId: 'br-' + callId, extId: 'ext-' + callId, queue: [], buf: Buffer.alloc(0), transcript: [], answeredAt: Date.now(),
    seq: Math.floor(Math.random() * 65535), ts: Math.floor(Math.random() * 1e9), ssrc: (Math.random() * 0xffffffff) >>> 0, ended: false, xferIds: new Set(), humanId: null };
  sessions.set(callId, s); chanToCall.set(channelId, callId);
  try {
    await Call.updateOne({ _id: call._id }, { status: 'in-progress', recordingFile: `call-${callId}.wav`, recordingUrl: 'local' });
    s.sock = dgram.createSocket('udp4'); await new Promise((r) => s.sock.bind(0, '0.0.0.0', r));
    await ari('POST', '/bridges', { type: 'mixing', bridgeId: s.bridgeId });
    await ari('POST', `/bridges/${s.bridgeId}/addChannel`, { channel: channelId });
    await ari('POST', '/channels/externalMedia', { app: APP, channelId: s.extId, external_host: `${A.mediaHost}:${s.sock.address().port}`, format: 'ulaw', direction: 'both' });
    const [addr, port] = await Promise.all(['UNICASTRTP_LOCAL_ADDRESS', 'UNICASTRTP_LOCAL_PORT'].map((v) => ari('GET', `/channels/${s.extId}/variable`, { variable: v })));
    s.remoteAddr = addr.value || '127.0.0.1'; s.remotePort = Number(port.value);
    await ari('POST', `/bridges/${s.bridgeId}/addChannel`, { channel: s.extId });
    quiet(ari('POST', `/bridges/${s.bridgeId}/record`, { name: `call-${callId}`, format: 'wav', ifExists: 'overwrite', beep: 'false' })); // both sides, mixed
  } catch (e) { console.error('session setup', e.message); return endCall(callId, 'failed'); }

  // caller audio (RTP) -> Gemini
  s.sock.on('message', (msg, info) => { const p = rtp.parse(msg); if (!p) return; s.remoteAddr = info.address; s.remotePort = info.port; s.gem?.sendAudio(twilioToGemini(p)); });
  // Gemini audio -> caller, paced every 20 ms (silence when idle keeps the stream continuous)
  s.timer = setInterval(() => { if (s.remotePort) s.sock.send(rtp.build(s, s.queue.shift() || Buffer.alloc(160, 0xff)), s.remotePort, s.remoteAddr); }, 20);

  s.gem = new GeminiSession({ voice: tenant.agent.voice, systemPrompt: buildPrompt(tenant, order, call.direction), tools: tools(tenant.departments) });
  s.gem.on('audio', (b) => { s.buf = Buffer.concat([s.buf, geminiToTwilio(b)]); while (s.buf.length >= 160) { s.queue.push(s.buf.subarray(0, 160)); s.buf = s.buf.subarray(160); } });
  s.gem.on('interrupted', () => { s.queue = []; s.buf = Buffer.alloc(0); });
  s.gem.on('transcript', (t) => { const l = s.transcript[s.transcript.length - 1]; if (l && l.role === t.role) l.text += t.text; else s.transcript.push({ ...t }); });
  s.gem.on('toolCall', (calls) => calls.forEach((c) => handleTool(s, c).catch((e) => console.error('tool', e.message))));
  s.gem.on('error', (e) => console.error('gemini', e.message));
  s.gem.connect().catch((e) => { console.error('gemini connect failed', e.message); endCall(callId, 'failed'); });
}

// ---------- AI tools ----------
async function handleTool(s, c) {
  const a = c.args || {}, { tenant, order, call } = s;
  if (c.name === 'confirm_order') {
    if (!order) return s.gem.toolResponse(c.id, c.name, { ok: false, error: 'no order on this call' });
    order.status = ['confirmed', 'cancelled', 'change_request', 'callback'].includes(a.decision) ? a.decision : 'callback'; order.decisionNote = a.note || ''; await order.save();
    await Call.updateOne({ _id: call._id }, { outcome: order.status });
    emit(tenant, 'order.' + order.status, { orderId: order._id, externalId: order.externalId, status: order.status, note: order.decisionNote }, order.callbackUrl);
    s.gem.toolResponse(c.id, c.name, { ok: true });
  } else if (c.name === 'transfer_call') {
    const dep = tenant.departments.find((d) => d.key === a.department);
    const nums = [...new Set([dep?.phone, ...(tenant.devices || []).map((d) => d.phone)].filter(Boolean).map(normPhone))];
    if (!dep || !nums.length) return s.gem.toolResponse(c.id, c.name, { ok: false, error: 'no phone configured for that department' });
    s.gem.toolResponse(c.id, c.name, { ok: true });
    setTimeout(() => nums.forEach((n, i) => { // ring department phone + all devices; first to answer wins
      const id = `xf-${s.callId}-${i}`; s.xferIds.add(id); chanToCall.set(id, s.callId);
      ari('POST', '/channels', { endpoint: `PJSIP/${dialFmt(n)}@ext${tenant.sip.extension}`, app: APP, appArgs: `xfer,${s.callId}`, callerId: tenant.numbers[0] || '', timeout: 25, channelId: id }).catch(() => onXferGone(s, id));
    }), 2500);
    await Call.updateOne({ _id: call._id }, { transferredTo: dep.key });
  } else if (c.name === 'end_call') {
    s.gem.toolResponse(c.id, c.name, { ok: true });
    setTimeout(() => endCall(s.callId), 4000); // let the agent finish saying goodbye
  }
}

async function onXferAnswered(callId, chId) {
  const s = sessions.get(callId);
  if (!s || s.humanId) return quiet(ari('DELETE', `/channels/${chId}`));
  s.humanId = chId;
  for (const id of s.xferIds) if (id !== chId) quiet(ari('DELETE', `/channels/${id}`));
  await quiet(ari('POST', `/bridges/${s.bridgeId}/addChannel`, { channel: chId }));
  clearInterval(s.timer); s.gem?.close(); quiet(ari('DELETE', `/channels/${s.extId}`)); try { s.sock.close(); } catch {}
  await Call.updateOne({ _id: s.call._id }, { handledBy: 'human' });
}
function onXferGone(s, id) {
  s.xferIds.delete(id);
  if (!s.humanId && !s.xferIds.size && !s.ended) s.gem?.sendText('[Nobody answered the transfer. Apologize, and offer to take a message or help the caller yourself.]');
}

async function onDestroyed(ch, cause) {
  const callId = chanToCall.get(ch.id); chanToCall.delete(ch.id);
  if (!callId) return;
  const s = sessions.get(callId);
  if (s) { if (ch.id === s.channelId || ch.id === s.humanId) return endCall(callId); if (ch.id.startsWith('xf-')) onXferGone(s, ch.id); return; }
  if (ch.id.startsWith('out-') && !s) { // never answered
    const status = cause === 17 || cause === 21 ? 'busy' : [0, 18, 19].includes(cause) ? 'no-answer' : 'failed';
    pending.delete(callId);
    const call = await Call.findByIdAndUpdate(callId, { status }, { new: true }); if (!call) return;
    const tenant = await Tenant.findById(call.tenantId);
    if (call.orderId) { const o = await Order.findById(call.orderId); if (o) await retryOrSettle(tenant, o, status); }
    emit(tenant, 'call.completed', { callId: call._id, direction: call.direction, status });
  }
}

async function endCall(callId, status = 'completed') {
  const s = sessions.get(callId); if (!s || s.ended) return;
  s.ended = true; sessions.delete(callId);
  clearInterval(s.timer); s.gem?.close(); try { s.sock?.close(); } catch {}
  quiet(ari('POST', `/recordings/live/call-${callId}/stop`));
  for (const id of [s.channelId, s.extId, s.humanId, ...s.xferIds].filter(Boolean)) { quiet(ari('DELETE', `/channels/${id}`)); chanToCall.delete(id); }
  setTimeout(() => quiet(ari('DELETE', `/bridges/${s.bridgeId}`)), 1500);
  const duration = Math.round((Date.now() - s.answeredAt) / 1000);
  const sum = s.transcript.length ? await summarize(s.transcript) : {};
  await Call.updateOne({ _id: s.call._id }, { status, duration, transcript: s.transcript, summary: sum.summary, sentiment: sum.sentiment });
  if (status === 'completed') await charge(s.call._id).catch((e) => console.error('charge', e.message));
  if (s.call.direction === 'outbound' && s.call.orderId) { const o = await Order.findById(s.call.orderId); if (o) await retryOrSettle(s.tenant, o, status); }
  emit(s.tenant, 'call.completed', { callId: s.call._id, direction: s.call.direction, status, duration });
}

function start() {
  const connect = () => {
    const ws = new WebSocket(`${A.url.replace(/^http/, 'ws')}/ari/events?app=${APP}&api_key=${encodeURIComponent(A.user + ':' + A.pass)}`);
    ws.on('open', () => console.log('Asterisk ARI connected'));
    ws.on('message', (raw) => { let ev; try { ev = JSON.parse(raw.toString()); } catch { return; } onEvent(ev).catch((e) => console.error('ari event', e.message)); });
    ws.on('close', () => { console.warn('ARI disconnected, retrying in 3s'); setTimeout(connect, 3000); });
    ws.on('error', (e) => console.warn('ARI error:', e.message));
  };
  connect();
}
module.exports = { start, originate };
