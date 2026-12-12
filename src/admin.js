// Platform admin: all clients live here. Clients only get a small portal.
const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const cfg = require('./config');
const { Tenant, User, Call, Recharge, WalletTx } = require('./models');
const { auth, sign } = require('./auth');
const { normPhone } = require('./dialer');
const { credit } = require('./billing');

const r = express.Router();
r.get('/kyc/:id/:field', auth(['superadmin']), (req, res, next) => { // images use ?t=token
  Tenant.findById(req.params.id).then((t) => {
    if (!t || !['nidFront', 'nidBack', 'photo'].includes(req.params.field) || !t.kyc?.[req.params.field]) return res.sendStatus(404);
    res.sendFile(path.resolve(cfg.dataDir, 'kyc', t.kyc[req.params.field]));
  }).catch(next);
});
r.use(auth(['superadmin']));
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); res.status(e.status || 500).json({ error: e.message }); });
const fail = (status, message) => Object.assign(new Error(message), { status });
const setExtension = async (t, ext) => { // PBX extension used for this client's inbound/outbound calls
  ext = String(ext || '').trim();
  if (ext && (await Tenant.findOne({ _id: { $ne: t._id }, 'sip.extension': ext }))) throw fail(409, 'That extension is already used by another client');
  t.sip = { extension: ext || undefined };
};
const getTenant = async (id) => { const t = await Tenant.findById(id); if (!t) throw fail(404, 'Client not found'); return t; };

r.get('/stats', h(async (req, res) => {
  const day = new Date(Date.now() - 86400000);
  const [byStatus, pendingRecharges, calls24, active] = await Promise.all([
    Tenant.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]), Recharge.countDocuments({ status: 'pending' }),
    Call.countDocuments({ createdAt: { $gt: day } }), Tenant.countDocuments({ status: 'verified', 'package.active': true })]);
  res.json({ clients: Object.fromEntries(byStatus.map((s) => [s._id, s.n])), pendingRecharges, calls24, active });
}));

r.get('/clients', h(async (req, res) => {
  const list = await Tenant.find().sort('-createdAt').select('name status package balance numbers kyc.contactName kyc.phone kyc.submittedAt');
  res.json(await Promise.all(list.map(async (t) => ({ ...t.toObject(), email: (await User.findOne({ tenantId: t._id, role: 'admin' }))?.email, calls: await Call.countDocuments({ tenantId: t._id }) }))));
}));

r.get('/clients/:id', h(async (req, res) => {
  const t = await getTenant(req.params.id);
  res.json({ tenant: t, email: (await User.findOne({ tenantId: t._id, role: 'admin' }))?.email, txs: await WalletTx.find({ tenantId: t._id }).sort('-createdAt').limit(20), calls: await Call.countDocuments({ tenantId: t._id }) });
}));

r.post('/clients/:id/verify', h(async (req, res) => { // after checking NID + photo: assign the fixed number and switch the package on
  const t = await getTenant(req.params.id), num = normPhone(req.body.number);
  if (!num) throw fail(400, 'Enter the number to assign');
  if (await Tenant.findOne({ _id: { $ne: t._id }, numbers: num })) throw fail(409, 'That number is already assigned to another client');
  if (req.body.extension) { await setExtension(t, req.body.extension); }
  t.numbers = [num]; t.status = 'verified'; t.package.active = true; t.kyc.verifiedAt = new Date(); t.kyc.rejectReason = undefined;
  if (req.body.ratePerMin) t.package.ratePerMin = Number(req.body.ratePerMin);
  await t.save(); res.json({ ok: true });
}));
r.post('/clients/:id/reject', h(async (req, res) => {
  const t = await getTenant(req.params.id); t.status = 'rejected'; t.package.active = false; t.kyc.rejectReason = req.body.reason || 'Documents not accepted'; await t.save(); res.json({ ok: true });
}));
r.post('/clients/:id/package', h(async (req, res) => { // package on/off, name and per-minute rate
  const t = await getTenant(req.params.id);
  if (req.body.active !== undefined) t.package.active = !!req.body.active;
  if (req.body.name) t.package.name = req.body.name;
  if (req.body.extension !== undefined) await setExtension(t, req.body.extension);
  if (req.body.ratePerMin !== undefined) t.package.ratePerMin = Number(req.body.ratePerMin);
  await t.save(); res.json({ ok: true });
}));
r.post('/clients/:id/wallet', h(async (req, res) => {
  const amount = Number(req.body.amount); if (!amount) throw fail(400, 'Enter an amount (negative to deduct)');
  res.json({ balance: (await credit(req.params.id, amount, 'adjust', 'admin', req.body.note)).balance });
}));
r.post('/clients/:id/impersonate', h(async (req, res) => { // open the full client view (flow, tunes, team ...) on the client's behalf
  const t = await getTenant(req.params.id);
  res.json({ token: sign({ _id: req.user.id, tenantId: t._id, role: 'admin', imp: true }), name: t.name });
}));

r.get('/recharges', h(async (req, res) => {
  const list = await Recharge.find(req.query.status ? { status: req.query.status } : {}).sort('-createdAt').limit(200);
  const names = Object.fromEntries((await Tenant.find({ _id: { $in: list.map((x) => x.tenantId) } }).select('name')).map((t) => [String(t._id), t.name]));
  res.json(list.map((x) => ({ ...x.toObject(), client: names[String(x.tenantId)] })));
}));
r.post('/recharges/:id/approve', h(async (req, res) => {
  const rc = await Recharge.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, { status: 'approved' });
  if (!rc) throw fail(409, 'Already handled');
  await credit(rc.tenantId, rc.amount, 'recharge', rc.txnId, rc.method); res.json({ ok: true });
}));
r.post('/recharges/:id/reject', h(async (req, res) => {
  await Recharge.updateOne({ _id: req.params.id, status: 'pending' }, { status: 'rejected', note: req.body.note }); res.json({ ok: true });
}));
r.get('/clients/:id/tunes', h(async (req, res) => res.json(await require('./models').Tune.find({ tenantId: req.params.id }))));

module.exports = r;
