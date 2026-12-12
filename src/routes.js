const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const twilio = require('twilio');
const cfg = require('./config');
const { Tenant, User, Call, Order, Tune, ApiKey, Recharge, WalletTx, KnowledgeDoc } = require('./models');
const { extractText, train } = require('./knowledge');
const { auth, sign, apiKey, sha, impOnly } = require('./auth');
const { placeCall, normPhone } = require('./dialer');

const r = express.Router();
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); res.status(e.status || 500).json({ error: e.message }); });
const fail = (status, message) => Object.assign(new Error(message), { status });
const ADMIN = ['admin'], STAFF = ['admin', 'supervisor'];

// ---------- auth ----------
const kycDir = path.join(cfg.dataDir, 'kyc'); fs.mkdirSync(kycDir, { recursive: true });
const kycUpload = multer({
  storage: multer.diskStorage({ destination: kycDir, filename: (q, f, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + path.extname(f.originalname).toLowerCase()) }),
  limits: { fileSize: 6 * 1024 * 1024 },
  fileFilter: (q, f, cb) => cb(null, ['.jpg', '.jpeg', '.png', '.pdf'].includes(path.extname(f.originalname).toLowerCase())),
}).fields([{ name: 'nidFront', maxCount: 1 }, { name: 'nidBack', maxCount: 1 }, { name: 'photo', maxCount: 1 }]);

r.post('/auth/register', kycUpload, h(async (req, res) => {
  const { company, name, email, password, phone, nid } = req.body, f = req.files || {};
  try {
    if (!company || !email || !password || password.length < 6) throw fail(400, 'Company, email and a password of 6+ characters are required');
    if (!nid || !phone) throw fail(400, 'NID number and phone number are required');
    if (!f.nidFront || !f.nidBack || !f.photo) throw fail(400, 'Upload NID front, NID back and your photo (jpg, png or pdf, max 6 MB each)');
    if (await User.findOne({ email: String(email).toLowerCase() })) throw fail(409, 'That email is already registered');
  } catch (e) { Object.values(f).flat().forEach((x) => fs.unlink(x.path, () => {})); throw e; }
  const tenant = await Tenant.create({
    name: company, agent: { company }, status: 'pending',
    kyc: { contactName: name, phone, nid, nidFront: f.nidFront[0].filename, nidBack: f.nidBack[0].filename, photo: f.photo[0].filename, submittedAt: new Date() },
    departments: [{ key: 'sales', name: 'Sales' }, { key: 'support', name: 'Support' }],
    ivr: { options: [{ digit: '1', label: 'Sales', action: 'department', department: 'sales' }, { digit: '2', label: 'Support', action: 'department', department: 'support' }, { digit: '9', label: 'AI assistant', action: 'ai' }] },
  });
  const user = await User.create({ tenantId: tenant._id, name: name || company, email, passwordHash: await bcrypt.hash(password, 10), role: 'admin' });
  res.json({ token: sign(user), user: { name: user.name, role: user.role } });
}));
r.post('/auth/login', h(async (req, res) => {
  const user = await User.findOne({ email: String(req.body.email || '').toLowerCase(), active: true });
  if (!user || !(await bcrypt.compare(req.body.password || '', user.passwordHash))) throw fail(401, 'Wrong email or password');
  res.json({ token: sign(user), user: { name: user.name, role: user.role } });
}));

// ---------- tenant settings (call flow, agent, departments, dialer) ----------
const FIELDS = ['name', 'departments', 'ivr', 'autoDial', 'maxConcurrent', 'maxAttempts', 'retryMinutes', 'hours', 'webhookUrl', 'webhookSecret', 'devices', 'callDrop'];
r.get('/tenant', auth(), h(async (req, res) => res.json(await Tenant.findById(req.user.tid).select('-kyc.nid -kyc.nidFront -kyc.nidBack -kyc.photo'))));
r.put('/tenant', auth(ADMIN), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid);
  FIELDS.forEach((f) => { if (req.body[f] !== undefined) t[f] = req.body[f]; });
  if (req.body.agent) t.agent = { ...t.agent.toObject(), ...req.body.agent }; // keep the trained brief when other agent settings are saved
  if (req.user.imp && req.body.numbers) t.numbers = req.body.numbers.map(normPhone).filter(Boolean); // numbers are assigned by the platform admin only
  await t.save(); res.json({ ok: true });
}));

// ---------- users (unlimited) ----------
r.get('/users', auth(STAFF), h(async (req, res) => res.json(await User.find({ tenantId: req.user.tid }).select('-passwordHash').sort('-createdAt'))));
r.post('/users', auth(ADMIN), impOnly, h(async (req, res) => {
  const { name, email, password, role, department } = req.body;
  if (!email || !password) throw fail(400, 'Email and password are required');
  if (await User.findOne({ email })) throw fail(409, 'That email is already registered');
  const u = await User.create({ tenantId: req.user.tid, name, email, role: role || 'agent', department, passwordHash: await bcrypt.hash(password, 10) });
  res.json({ _id: u._id });
}));
r.put('/users/:id', auth(ADMIN), impOnly, h(async (req, res) => {
  const u = await User.findOne({ _id: req.params.id, tenantId: req.user.tid });
  ['name', 'role', 'department', 'active'].forEach((f) => { if (req.body[f] !== undefined) u[f] = req.body[f]; });
  if (req.body.password) u.passwordHash = await bcrypt.hash(req.body.password, 10);
  await u.save(); res.json({ ok: true });
}));
r.delete('/users/:id', auth(ADMIN), impOnly, h(async (req, res) => { await User.deleteOne({ _id: req.params.id, tenantId: req.user.tid }); res.json({ ok: true }); }));

// ---------- caller tunes ----------
const tunesDir = path.join(cfg.dataDir, 'tunes'); fs.mkdirSync(tunesDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({ destination: tunesDir, filename: (q, f, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(4).toString('hex') + path.extname(f.originalname).toLowerCase()) }),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (q, f, cb) => cb(null, ['.mp3', '.wav'].includes(path.extname(f.originalname).toLowerCase())),
});
r.get('/tunes', auth(), h(async (req, res) => res.json((await Tune.find({ tenantId: req.user.tid }).sort('-createdAt')).map((t) => ({ ...t.toObject(), url: '/media/tunes/' + t.file })))));
r.post('/tunes', auth(ADMIN), impOnly, upload.single('file'), h(async (req, res) => {
  if (!req.file) throw fail(400, 'Upload an .mp3 or .wav file');
  res.json(await Tune.create({ tenantId: req.user.tid, name: req.body.name || req.file.originalname, kind: req.body.kind || 'greeting', file: req.file.filename }));
}));
r.delete('/tunes/:id', auth(ADMIN), impOnly, h(async (req, res) => {
  const t = await Tune.findOneAndDelete({ _id: req.params.id, tenantId: req.user.tid });
  if (t) fs.unlink(path.join(tunesDir, t.file), () => {});
  res.json({ ok: true });
}));

// ---------- calls + recordings ----------
r.get('/calls', auth(), h(async (req, res) => {
  const q = { tenantId: req.user.tid }; if (req.query.direction) q.direction = req.query.direction;
  res.json(await Call.find(q).select('-transcript').sort('-createdAt').limit(Math.min(Number(req.query.limit) || 100, 500)));
}));
r.get('/calls/:id', auth(), h(async (req, res) => res.json(await Call.findOne({ _id: req.params.id, tenantId: req.user.tid }))));
r.get('/calls/:id/recording', auth(), h(async (req, res) => {
  const c = await Call.findOne({ _id: req.params.id, tenantId: req.user.tid });
  if (c?.recordingFile) return res.sendFile(path.resolve(cfg.asterisk.recDir, c.recordingFile), (e) => e && !res.headersSent && res.status(404).json({ error: 'Recording file not found' }));
  if (!c?.recordingUrl) throw fail(404, 'No recording yet');
  const up = await fetch(c.recordingUrl + '.mp3', { headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.twilio.sid}:${cfg.twilio.token}`).toString('base64') } });
  if (!up.ok) throw fail(502, 'Recording not available');
  res.set('Content-Type', 'audio/mpeg'); Readable.fromWeb(up.body).pipe(res);
}));
r.post('/calls/dial', auth(STAFF), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid);
  const order = req.body.orderId ? await Order.findOne({ _id: req.body.orderId, tenantId: t._id }) : null;
  const c = await placeCall(t, order, req.body.to); res.json({ callId: c._id });
}));

// ---------- orders / outreach list ----------
function makeOrder(tid, b) {
  const auto = b.autoCall !== false;
  return Order.create({
    tenantId: tid, externalId: b.externalId ?? b.order_id, kind: b.kind || 'order', customerName: b.customerName ?? b.name, phone: normPhone(b.phone),
    address: b.address, items: b.items || [], total: b.total, currency: b.currency || 'BDT', note: b.note, source: b.source || 'api', callbackUrl: b.callbackUrl,
    status: auto ? 'queued' : 'new', nextAttemptAt: auto ? new Date() : undefined,
  });
}
r.get('/orders', auth(), h(async (req, res) => {
  const q = { tenantId: req.user.tid }; if (req.query.status) q.status = req.query.status;
  res.json(await Order.find(q).sort('-createdAt').limit(300));
}));
r.post('/orders', auth(STAFF), h(async (req, res) => res.json(await makeOrder(req.user.tid, req.body))));
r.post('/orders/import', auth(STAFF), h(async (req, res) => { // rows: [{name, phone, note}] -> outreach calls
  const docs = []; for (const row of req.body.rows || []) if (row.phone) docs.push(await makeOrder(req.user.tid, { ...row, kind: 'outreach', source: 'import' }));
  res.json({ created: docs.length });
}));
r.post('/orders/:id/call', auth(STAFF), h(async (req, res) => {
  await Order.updateOne({ _id: req.params.id, tenantId: req.user.tid }, { status: 'queued', nextAttemptAt: new Date(), attempts: 0 }); res.json({ ok: true });
}));
r.delete('/orders/:id', auth(STAFF), h(async (req, res) => { await Order.deleteOne({ _id: req.params.id, tenantId: req.user.tid }); res.json({ ok: true }); }));

// ---------- agent training from documents ----------
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 5 },
  fileFilter: (q, f, cb) => cb(null, ['.docx', '.pdf', '.txt', '.md'].includes(path.extname(f.originalname).toLowerCase())) });
r.get('/knowledge', auth(), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid), docs = await KnowledgeDoc.find({ tenantId: t._id }).select('name chars createdAt').sort('createdAt');
  const last = docs.length ? docs[docs.length - 1].createdAt : null;
  res.json({ docs, brief: t.agent.brief || '', trainedAt: t.agent.trainedAt, stale: !!docs.length && (!t.agent.trainedAt || last > t.agent.trainedAt) });
}));
r.post('/knowledge', auth(ADMIN), memUpload.array('files', 5), h(async (req, res) => {
  if (!req.files?.length) throw fail(400, 'Choose .docx, .pdf, .txt or .md files');
  for (const f of req.files) {
    f.originalname = Buffer.from(f.originalname, 'latin1').toString('utf8'); // keep Bangla file names readable
    const text = await extractText(f);
    if (text.length < 20) throw fail(400, `Could not read any text in ${f.originalname}. Save it as .docx or a text PDF.`);
    await KnowledgeDoc.create({ tenantId: req.user.tid, name: f.originalname, text: text.slice(0, 100000), chars: text.length });
  }
  res.json({ added: req.files.length });
}));
r.delete('/knowledge/:id', auth(ADMIN), h(async (req, res) => { await KnowledgeDoc.deleteOne({ _id: req.params.id, tenantId: req.user.tid }); res.json({ ok: true }); }));
r.post('/knowledge/train', auth(ADMIN), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid), docs = await KnowledgeDoc.find({ tenantId: t._id }).sort('createdAt');
  if (!docs.length) throw fail(400, 'Upload at least one document first');
  const brief = await train(t.agent.company || t.name, docs);
  if (brief.length < 50) throw fail(502, 'The AI returned an empty brief. Try again.');
  t.agent = { ...t.agent.toObject(), brief, trainedAt: new Date() }; await t.save();
  res.json({ brief });
}));
r.put('/knowledge/brief', auth(ADMIN), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid);
  t.agent = { ...t.agent.toObject(), brief: String(req.body.brief || '').slice(0, 20000), trainedAt: new Date() }; await t.save(); res.json({ ok: true });
}));

// ---------- wallet / recharge ----------
r.get('/wallet', auth(), h(async (req, res) => {
  const t = await Tenant.findById(req.user.tid);
  res.json({ balance: t.balance, ratePerMin: t.package.ratePerMin, packageActive: t.package.active, status: t.status, payInfo: cfg.payInfo,
    recharges: await Recharge.find({ tenantId: t._id }).sort('-createdAt').limit(30), txs: await WalletTx.find({ tenantId: t._id }).sort('-createdAt').limit(30) });
}));
r.post('/recharge', auth(ADMIN), h(async (req, res) => { // client pays by bKash/Nagad, then submits the transaction id; platform admin approves
  const amount = Number(req.body.amount);
  if (!(amount >= 10) || !req.body.txnId) throw fail(400, 'Enter the amount (min 10 BDT) and the transaction ID');
  if (await Recharge.findOne({ txnId: req.body.txnId })) throw fail(409, 'This transaction ID was already submitted');
  res.json(await Recharge.create({ tenantId: req.user.tid, amount, method: req.body.method || 'bkash', txnId: req.body.txnId }));
}));

// ---------- API keys ----------
r.get('/keys', auth(ADMIN), h(async (req, res) => res.json(await ApiKey.find({ tenantId: req.user.tid }).select('-hash').sort('-createdAt'))));
r.post('/keys', auth(ADMIN), h(async (req, res) => {
  const key = 'vcc_' + crypto.randomBytes(24).toString('hex');
  await ApiKey.create({ tenantId: req.user.tid, name: req.body.name || 'Key', hash: sha(key), prefix: key.slice(0, 10) });
  res.json({ key }); // shown once
}));
r.delete('/keys/:id', auth(ADMIN), h(async (req, res) => { await ApiKey.deleteOne({ _id: req.params.id, tenantId: req.user.tid }); res.json({ ok: true }); }));

// ---------- stats ----------
r.get('/stats', auth(), h(async (req, res) => {
  const tenantId = new (require('mongoose').Types.ObjectId)(req.user.tid), since = new Date(Date.now() - 7 * 86400000);
  const [byDay, byStatus, agg] = await Promise.all([
    Call.aggregate([{ $match: { tenantId, createdAt: { $gt: since } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Dhaka' } }, calls: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Order.aggregate([{ $match: { tenantId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Call.aggregate([{ $match: { tenantId } }, { $group: { _id: null, total: { $sum: 1 }, avg: { $avg: '$duration' }, ai: { $sum: { $cond: [{ $eq: ['$handledBy', 'ai'] }, 1, 0] } }, transferred: { $sum: { $cond: [{ $ifNull: ['$transferredTo', false] }, 1, 0] } } } }]),
  ]);
  res.json({ byDay, orders: Object.fromEntries(byStatus.map((s) => [s._id, s.n])), totals: agg[0] || { total: 0, avg: 0, ai: 0, transferred: 0 } });
}));

// ---------- browser softphone token ----------
r.get('/softphone/token', auth(), h(async (req, res) => {
  if (!cfg.twilio.apiKey || !cfg.twilio.appSid) throw fail(400, 'Set TWILIO_API_KEY, TWILIO_API_SECRET and TWIML_APP_SID first');
  const { AccessToken } = twilio.jwt, { VoiceGrant } = AccessToken;
  const t = new AccessToken(cfg.twilio.sid, cfg.twilio.apiKey, cfg.twilio.apiSecret, { identity: `${req.user.tid}_${req.user.id}`, ttl: 3600 });
  t.addGrant(new VoiceGrant({ outgoingApplicationSid: cfg.twilio.appSid, incomingAllow: true }));
  res.json({ token: t.toJwt() });
}));

// ================= PUBLIC API (x-api-key) for e-commerce / CRM =================
const v1 = express.Router();
v1.use(apiKey);
v1.post('/orders', h(async (req, res) => { // create an order and (by default) call the customer to confirm it
  if (!req.body.phone) throw fail(400, 'phone is required');
  const o = await makeOrder(req.tid, req.body); res.json({ id: o._id, status: o.status });
}));
v1.get('/orders/:id', h(async (req, res) => {
  const o = await Order.findOne({ _id: req.params.id, tenantId: req.tid }); if (!o) throw fail(404, 'Not found');
  res.json({ id: o._id, externalId: o.externalId, status: o.status, attempts: o.attempts, note: o.decisionNote });
}));
v1.post('/calls', h(async (req, res) => { // click-to-call / on-demand AI call
  const t = await Tenant.findById(req.tid);
  const order = req.body.orderId ? await Order.findOne({ _id: req.body.orderId, tenantId: t._id }) : null;
  const c = await placeCall(t, order, req.body.to); res.json({ callId: c._id });
}));
v1.get('/calls', h(async (req, res) => res.json(await Call.find({ tenantId: req.tid }).select('-transcript').sort('-createdAt').limit(100))));
// Ready-made connectors: paste the URL (with ?key=) as the webhook in WooCommerce / Shopify "Order created"
v1.post('/connectors/woocommerce', h(async (req, res) => {
  const b = req.body, bl = b.billing || {};
  const o = await makeOrder(req.tid, { externalId: String(b.id), customerName: `${bl.first_name || ''} ${bl.last_name || ''}`.trim(), phone: bl.phone, address: [bl.address_1, bl.city].filter(Boolean).join(', '), total: Number(b.total), currency: b.currency, items: (b.line_items || []).map((i) => ({ name: i.name, qty: i.quantity, price: Number(i.price) })), source: 'woocommerce' });
  res.json({ id: o._id });
}));
v1.post('/connectors/shopify', h(async (req, res) => {
  const b = req.body, sa = b.shipping_address || {}, c = b.customer || {};
  const o = await makeOrder(req.tid, { externalId: b.name || String(b.id), customerName: sa.name || `${c.first_name || ''} ${c.last_name || ''}`.trim(), phone: b.phone || sa.phone || c.phone, address: [sa.address1, sa.city].filter(Boolean).join(', '), total: Number(b.total_price), currency: b.currency, items: (b.line_items || []).map((i) => ({ name: i.title, qty: i.quantity, price: Number(i.price) })), source: 'shopify' });
  res.json({ id: o._id });
}));

module.exports = { api: r, v1 };
