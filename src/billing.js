const { Tenant, Call, WalletTx } = require('./models');

// A client can use calls only when KYC is verified, the package is on and the balance is positive.
const canServe = (t) => !!t && t.status === 'verified' && !!t.package?.active && t.balance > 0;

async function credit(tenantId, amount, type, ref, note) {
  const t = await Tenant.findByIdAndUpdate(tenantId, { $inc: { balance: amount } }, { new: true });
  await WalletTx.create({ tenantId, type, amount, balanceAfter: t.balance, ref, note });
  return t;
}

// Charges per started minute when a call finishes. The atomic claim stops double charging on repeated callbacks.
async function charge(callId) {
  const call = await Call.findOneAndUpdate({ _id: callId, cost: { $exists: false }, duration: { $gt: 0 } }, { $set: { cost: 0 } }, { new: true });
  if (!call) return;
  const t = await Tenant.findById(call.tenantId);
  const cost = Math.ceil(call.duration / 60) * (t.package?.ratePerMin || 0);
  await Call.updateOne({ _id: call._id }, { cost });
  if (cost) await credit(t._id, -cost, 'call', String(call._id), `${call.direction} call ${call.duration}s`);
}
module.exports = { canServe, credit, charge };
