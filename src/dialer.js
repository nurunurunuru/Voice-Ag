const twilio = require('twilio');
const cfg = require('./config');
const { Tenant, Call, Order } = require('./models');
const { emit } = require('./webhooks');
const { canServe } = require('./billing');

let _client;
const client = () => (_client ||= twilio(cfg.twilio.sid, cfg.twilio.token));

// 01XXXXXXXXX / 8801XXXXXXXXX / +8801XXXXXXXXX -> +8801XXXXXXXXX
function normPhone(p) {
  if (!p) return p;
  let d = String(p).replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d;
  if (d.startsWith('00')) return '+' + d.slice(2);
  if (d.startsWith('880')) return '+' + d;
  if (d.startsWith('01') && d.length === 11) return '+88' + d;
  return '+' + d;
}

const dhakaHour = () => Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', hour: 'numeric', hour12: false })) % 24;

async function placeCall(tenant, order, toOverride) {
  if (!canServe(tenant)) throw new Error('Account is not active or the balance is empty');
  const to = normPhone(toOverride || order?.phone);
  const from = tenant.numbers[0];
  if (!from) throw new Error('Add a phone number in Call flow first');
  const call = await Call.create({ tenantId: tenant._id, direction: 'outbound', from, to, orderId: order?._id, handledBy: 'ai', status: 'queued' });
  if (order) { order.status = 'calling'; order.attempts += 1; order.lastCallId = call._id; await order.save(); }
  try {
    if (cfg.telephony === 'asterisk') { await require('./asterisk').originate(tenant, call, order, to); return call; }
    const c = await client().calls.create({
      to, from,
      url: `${cfg.publicUrl}/twilio/outbound?callId=${call._id}`,
      statusCallback: `${cfg.publicUrl}/twilio/status?callId=${call._id}`,
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      record: true, recordingChannels: 'dual',
      recordingStatusCallback: `${cfg.publicUrl}/twilio/recording?callId=${call._id}`,
    });
    call.sid = c.sid; await call.save();
    return call;
  } catch (e) {
    call.status = 'failed'; call.outcome = e.message; await call.save();
    if (order) await retryOrSettle(tenant, order, 'failed');
    throw e;
  }
}

// After a failed / unanswered attempt: queue another try or give up.
async function retryOrSettle(tenant, order, why) {
  if (order.status !== 'calling') return;
  if (order.attempts < tenant.maxAttempts) {
    order.status = 'queued'; order.nextAttemptAt = new Date(Date.now() + tenant.retryMinutes * 60000);
  } else {
    order.status = 'no_answer';
    emit(tenant, 'order.no_answer', { orderId: order._id, externalId: order.externalId, reason: why }, order.callbackUrl);
  }
  await order.save();
}

async function tick() {
  const h = dhakaHour();
  const tenants = await Tenant.find({ autoDial: true });
  for (const t of tenants) {
    if (!canServe(t) || h < t.hours.start || h >= t.hours.end) continue;
    const active = await Call.countDocuments({ tenantId: t._id, direction: 'outbound', status: { $in: ['queued', 'initiated', 'ringing', 'in-progress'] }, createdAt: { $gt: new Date(Date.now() - 15 * 60000) } });
    const slots = (t.maxConcurrent || 5) - active;
    if (slots <= 0) continue;
    const due = await Order.find({ tenantId: t._id, status: 'queued', nextAttemptAt: { $lte: new Date() } }).sort({ nextAttemptAt: 1 }).limit(slots);
    for (const o of due) placeCall(t, o).catch((e) => console.warn('dial failed', o._id, e.message));
  }
}

const start = () => setInterval(() => tick().catch((e) => console.error('dialer', e.message)), 10000);
module.exports = { client, normPhone, placeCall, retryOrSettle, start };
