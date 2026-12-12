// Browser test calls: same AI agent + prompt + tools as real calls, but audio comes from the dashboard mic. No telephony needed.
const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const cfg = require('./config');
const { Tenant, Order } = require('./models');
const GeminiSession = require('./gemini');
const { tools, buildPrompt } = require('./agent');

const SAMPLE = { externalId: 'TEST-1001', customerName: 'Rahim', items: [{ name: 'T-shirt', qty: 2 }, { name: 'Cap', qty: 1 }], total: 1650, currency: 'BDT', address: 'House 5, Road 3, Dhanmondi, Dhaka' };

module.exports = function attachTest(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url.startsWith('/test/stream')) wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  wss.on('connection', async (ws, req) => {
    const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
    try {
      const q = new URL(req.url, 'http://x').searchParams;
      const p = jwt.verify(q.get('t'), cfg.jwtSecret);
      const tenant = await Tenant.findById(p.tid);
      const direction = q.get('direction') === 'inbound' ? 'inbound' : 'outbound';
      const oid = q.get('orderId');
      const order = oid === 'sample' ? SAMPLE : oid ? await Order.findOne({ _id: oid, tenantId: tenant._id }) : null;
      const gem = new GeminiSession({ voice: tenant.agent.voice, systemPrompt: buildPrompt(tenant, order, direction), tools: tools(tenant.departments) });
      gem.on('audio', (b) => ws.readyState === 1 && ws.send(b));
      gem.on('interrupted', () => send({ type: 'interrupted' }));
      gem.on('transcript', (t) => send({ type: 'transcript', ...t }));
      gem.on('toolCall', (calls) => calls.forEach((c) => { send({ type: 'tool', name: c.name, args: c.args }); gem.toolResponse(c.id, c.name, { ok: true }); if (c.name === 'end_call') setTimeout(() => ws.close(), 4000); }));
      gem.on('error', (e) => send({ type: 'error', message: e.message }));
      ws.on('message', (d, bin) => bin && gem.sendAudio(d));
      ws.on('close', () => gem.close());
      await gem.connect(); send({ type: 'ready' });
    } catch (e) { send({ type: 'error', message: e.message }); ws.close(); }
  });
};
