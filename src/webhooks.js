const crypto = require('crypto');
// Sends events (order.confirmed, call.completed ...) to the tenant's webhook and the order's own callbackUrl.
async function post(url, secret, body) {
  const raw = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json' };
  if (secret) headers['x-signature'] = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  try { await fetch(url, { method: 'POST', headers, body: raw, signal: AbortSignal.timeout(8000) }); }
  catch (e) { console.warn('webhook failed', url, e.message); }
}
exports.emit = (tenant, event, data, extraUrl) => {
  const body = { event, data, ts: new Date().toISOString() };
  if (tenant?.webhookUrl) post(tenant.webhookUrl, tenant.webhookSecret, body);
  if (extraUrl) post(extraUrl, tenant?.webhookSecret, body);
};
