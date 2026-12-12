const express = require('express');
const { WebSocketServer } = require('ws');
const twilio = require('twilio');
const cfg = require('./config');
const { Tenant, User, Call, Order, Tune } = require('./models');
const { client, normPhone, retryOrSettle } = require('./dialer');
const { twilioToGemini, geminiToTwilio } = require('./audio');
const GeminiSession = require('./gemini');
const { tools, buildPrompt } = require('./agent');
const summarize = require('./summary');
const { emit } = require('./webhooks');
const { canServe, charge } = require('./billing');

const VR = twilio.twiml.VoiceResponse;
const router = express.Router();
router.use(express.urlencoded({ extended: false }));
const xml = (res, vr) => res.type('text/xml').send(vr.toString());
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); const vr = new VR(); vr.say('Sorry, an error occurred.'); vr.hangup(); xml(res, vr); });
const wsUrl = () => cfg.publicUrl.replace(/^http/, 'ws') + '/twilio/stream';

// Plays a caller tune (uploaded audio) or falls back to text-to-speech.
async function playOrSay(node, tenant, tuneId, text) {
  const tune = tuneId && (await Tune.findOne({ _id: tuneId, tenantId: tenant._id }));
  if (tune) node.play(`${cfg.publicUrl}/media/tunes/${tune.file}`);
  else if (text) node.say({ voice: cfg.tts.voice, language: cfg.tts.lang }, text);
}

function connectAI(vr, call, orderId) {
  const s = vr.connect().stream({ url: wsUrl() });
  s.parameter({ name: 'callId', value: String(call._id) });
  if (orderId) s.parameter({ name: 'orderId', value: String(orderId) });
}

async function voicemail(vr, call) {
  vr.say({ voice: cfg.tts.voice, language: cfg.tts.lang }, 'Please leave your message after the beep.');
  vr.record({ maxLength: 120, playBeep: true, recordingStatusCallback: `${cfg.publicUrl}/twilio/recording?callId=${call._id}&vm=1` });
  vr.hangup();
}

// Rings every agent of the department (browser softphone + department phone) at once.
async function dialDepartment(vr, tenant, call, key) {
  const dep = tenant.departments.find((d) => d.key === key);
  const agents = await User.find({ tenantId: tenant._id, department: key, active: true });
  const devices = (tenant.devices || []).filter((d) => d.phone);
  if (!dep && !agents.length && !devices.length) return voicemail(vr, call);
  await playOrSay(vr, tenant, tenant.ivr.holdTuneId, 'Please hold while we connect you.');
  const dial = vr.dial({ timeout: 25, answerOnBridge: true, callerId: call.direction === 'inbound' ? call.to : call.from, action: `${cfg.publicUrl}/twilio/dial-end?callId=${call._id}&dept=${encodeURIComponent(key)}` });
  // same number on every device: browser softphones (desktop/laptop) + mobile numbers ring together, first to answer wins
  agents.forEach((a) => dial.client(`${tenant._id}_${a._id}`));
  new Set([dep?.phone, ...devices.map((d) => d.phone)].filter(Boolean).map(normPhone)).forEach((n) => dial.number(n));
  await Call.updateOne({ _id: call._id }, { transferredTo: key, handledBy: 'human' });
}

// ---------- inbound ----------
router.post('/voice', h(async (req, res) => {
  const { To, From, CallSid } = req.body;
  const tenant = (await Tenant.findOne({ numbers: To })) || (await Tenant.findOne());
  const vr = new VR();
  if (!tenant) { vr.say('This number is not configured.'); vr.hangup(); return xml(res, vr); }
  if (!canServe(tenant)) { vr.say('This service is currently unavailable. Please try again later.'); vr.hangup(); return xml(res, vr); }
  const phone = normPhone(From);
  const order = await Order.findOne({ tenantId: tenant._id, phone }).sort({ createdAt: -1 });
  const call = await Call.create({ tenantId: tenant._id, sid: CallSid, direction: 'inbound', from: phone, to: To, status: 'in-progress', orderId: order?._id, handledBy: tenant.ivr.mode === 'menu' ? 'ivr' : 'ai' });
  // record the whole call (both sides) from the moment it is answered
  client().calls(CallSid).recordings.create({ recordingChannels: 'dual', recordingStatusCallback: `${cfg.publicUrl}/twilio/recording?callId=${call._id}` }).catch((e) => console.warn('record', e.message));

  if (tenant.ivr.mode === 'menu') {
    const g = vr.gather({ numDigits: 1, timeout: 6, action: `${cfg.publicUrl}/twilio/ivr?callId=${call._id}` });
    await playOrSay(g, tenant, tenant.ivr.greetingTuneId, tenant.ivr.greetingText);
    vr.redirect({ method: 'POST' }, `${cfg.publicUrl}/twilio/ivr?callId=${call._id}&noinput=1`);
  } else {
    if (tenant.ivr.greetingTuneId) await playOrSay(vr, tenant, tenant.ivr.greetingTuneId);
    connectAI(vr, call, order?._id);
  }
  xml(res, vr);
}));

router.post('/ivr', h(async (req, res) => {
  const call = await Call.findById(req.query.callId);
  const tenant = await Tenant.findById(call.tenantId);
  const opt = tenant.ivr.options.find((o) => o.digit === req.body.Digits);
  const vr = new VR();
  const act = opt?.action || (tenant.agent.enabled ? 'ai' : 'voicemail');
  if (act === 'department') await dialDepartment(vr, tenant, call, opt.department);
  else if (act === 'ai') { await Call.updateOne({ _id: call._id }, { handledBy: 'ai' }); connectAI(vr, call, call.orderId); }
  else if (act === 'hangup') vr.hangup();
  else await voicemail(vr, call);
  xml(res, vr);
}));

router.post('/dial-end', h(async (req, res) => {
  const call = await Call.findById(req.query.callId);
  const tenant = await Tenant.findById(call.tenantId);
  const { DialCallStatus, DialCallDuration } = req.body, dur = Number(DialCallDuration || 0), cd = tenant.callDrop || {};
  const vr = new VR();
  const droppedEarly = DialCallStatus === 'completed' && dur < (cd.thresholdSec ?? 20); // answered but ended very quickly = likely a mobile drop
  const notConnected = ['no-answer', 'busy', 'failed', 'canceled'].includes(DialCallStatus);
  if (DialCallStatus === 'completed' && !droppedEarly) vr.hangup();
  else if ((droppedEarly || notConnected) && (call.dropCount || 0) < (cd.retries ?? 1)) {
    // caller is still on the line: ring every device again
    await Call.updateOne({ _id: call._id }, { $inc: { dropCount: 1 } });
    vr.say({ voice: cfg.tts.voice, language: cfg.tts.lang }, 'Reconnecting you, please hold.');
    await dialDepartment(vr, tenant, call, req.query.dept);
  } else if (cd.fallback !== 'voicemail' && tenant.agent.enabled) {
    await Call.updateOne({ _id: call._id }, { handledBy: 'ai' });
    vr.say({ voice: cfg.tts.voice, language: cfg.tts.lang }, 'Sorry, our team is busy. Our assistant will help you.');
    connectAI(vr, call, call.orderId);
  } else await voicemail(vr, call);
  xml(res, vr);
}));

// ---------- outbound (auto-calling / click-to-call) ----------
router.post('/outbound', h(async (req, res) => {
  const call = await Call.findById(req.query.callId);
  const vr = new VR();
  connectAI(vr, call, call.orderId);
  xml(res, vr);
}));

// Browser softphone dials out through a TwiML App
router.post('/agent-outbound', h(async (req, res) => {
  const [tid] = String(req.body.From || '').replace('client:', '').split('_');
  const tenant = await Tenant.findById(tid);
  const vr = new VR();
  const call = await Call.create({ tenantId: tid, sid: req.body.CallSid, direction: 'outbound', from: tenant?.numbers[0], to: normPhone(req.body.To), handledBy: 'human', status: 'in-progress' });
  const d = vr.dial({ callerId: tenant?.numbers[0], record: 'record-from-answer-dual', recordingStatusCallback: `${cfg.publicUrl}/twilio/recording?callId=${call._id}` });
  d.number(normPhone(req.body.To));
  xml(res, vr);
}));

// ---------- status + recording callbacks ----------
router.post('/status', h(async (req, res) => {
  const { CallStatus, CallDuration } = req.body;
  const call = await Call.findById(req.query.callId);
  if (!call) return res.sendStatus(200);
  call.status = CallStatus; if (CallDuration) call.duration = Number(CallDuration);
  await call.save();
  if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(CallStatus)) {
    const tenant = await Tenant.findById(call.tenantId);
    if (call.orderId) {
      const order = await Order.findById(call.orderId);
      if (order && call.direction === 'outbound') await retryOrSettle(tenant, order, CallStatus);
    }
    if (CallStatus === 'completed') charge(call._id).catch((e) => console.error('charge', e.message));
    emit(tenant, 'call.completed', { callId: call._id, direction: call.direction, status: CallStatus, duration: call.duration, outcome: call.outcome, transferredTo: call.transferredTo });
  }
  res.sendStatus(200);
}));

router.post('/recording', h(async (req, res) => {
  const { RecordingSid, RecordingUrl, RecordingDuration } = req.body;
  await Call.updateOne({ _id: req.query.callId }, { recordingSid: RecordingSid, recordingUrl: RecordingUrl, recordingDuration: Number(RecordingDuration), ...(req.query.vm ? { voicemail: true } : {}) });
  res.sendStatus(200);
}));

// ---------- realtime AI voice bridge: Twilio Media Streams <-> Gemini Live ----------
function attachStream(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url.startsWith('/twilio/stream')) wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    let gem, streamSid, call, tenant, order, hangTimer;
    const transcript = [];
    const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
    const twimlUpdate = (vr) => client().calls(call.sid).update({ twiml: vr.toString() }).catch((e) => console.warn('twiml update', e.message));

    const handleTool = async (c) => {
      const a = c.args || {};
      if (c.name === 'confirm_order') {
        if (!order) return gem.toolResponse(c.id, c.name, { ok: false, error: 'no order on this call' });
        const map = { confirmed: 'confirmed', cancelled: 'cancelled', change_request: 'change_request', callback: 'callback' };
        order.status = map[a.decision] || 'callback'; order.decisionNote = a.note || ''; await order.save();
        call.outcome = order.status; await call.save();
        emit(tenant, 'order.' + order.status, { orderId: order._id, externalId: order.externalId, status: order.status, note: order.decisionNote }, order.callbackUrl);
        gem.toolResponse(c.id, c.name, { ok: true });
      } else if (c.name === 'transfer_call') {
        const dep = tenant.departments.find((d) => d.key === a.department);
        if (!dep) return gem.toolResponse(c.id, c.name, { ok: false, error: 'unknown department' });
        gem.toolResponse(c.id, c.name, { ok: true });
        setTimeout(async () => { const vr = new VR(); await dialDepartment(vr, tenant, call, dep.key); twimlUpdate(vr); }, 3000); // let the agent finish its sentence
      } else if (c.name === 'end_call') {
        gem.toolResponse(c.id, c.name, { ok: true });
        setTimeout(() => { const vr = new VR(); vr.hangup(); twimlUpdate(vr); }, 4000);
      }
    };

    ws.on('message', async (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.event === 'start') {
        streamSid = m.start.streamSid;
        const p = m.start.customParameters || {};
        call = await Call.findById(p.callId); tenant = await Tenant.findById(call.tenantId);
        order = p.orderId ? await Order.findById(p.orderId) : null;
        if (!call.sid) { call.sid = m.start.callSid; await call.save(); }
        gem = new GeminiSession({ voice: tenant.agent.voice, systemPrompt: buildPrompt(tenant, order, call.direction), tools: tools(tenant.departments) });
        gem.on('audio', (b) => send({ event: 'media', streamSid, media: { payload: geminiToTwilio(b).toString('base64') } }));
        gem.on('interrupted', () => send({ event: 'clear', streamSid }));
        gem.on('transcript', (t) => { const last = transcript[transcript.length - 1]; if (last && last.role === t.role) last.text += t.text; else transcript.push({ ...t }); });
        gem.on('toolCall', (calls) => calls.forEach((c) => handleTool(c).catch((e) => console.error('tool', e))));
        gem.on('error', (e) => console.error('gemini', e.message));
        gem.connect().catch((e) => { console.error('gemini connect failed', e.message); ws.close(); });
      } else if (m.event === 'media') {
        gem?.sendAudio(twilioToGemini(Buffer.from(m.media.payload, 'base64')));
      } else if (m.event === 'stop') ws.close();
    });

    ws.on('close', async () => {
      clearTimeout(hangTimer); gem?.close();
      if (!call || !transcript.length) return;
      const s = await summarize(transcript);
      await Call.updateOne({ _id: call._id }, { transcript, summary: s.summary, sentiment: s.sentiment });
    });
  });
}

module.exports = { router, attachStream, dialDepartment };
