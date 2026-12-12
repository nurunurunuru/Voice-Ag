const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('path');
const mongoose = require('mongoose');
const cfg = require('./src/config');
const { api, v1 } = require('./src/routes');
const adminApi = require('./src/admin');
const bcrypt = require('bcryptjs');
const { User } = require('./src/models');
const { router: twilioRouter, attachStream } = require('./src/twilio');
const dialer = require('./src/dialer');
const attachTest = require('./src/testcall');

const app = express();
app.use(cors());
app.use('/api/v1', express.json({ limit: '1mb' }), v1);
app.use('/api/admin', express.json({ limit: '1mb' }), adminApi);
app.use('/api', express.json({ limit: '1mb' }), api);
app.use('/twilio', twilioRouter);
app.use('/media/tunes', express.static(path.join(cfg.dataDir, 'tunes')));
app.get('/vendor/twilio.js', (q, s) => s.sendFile(path.join(__dirname, 'node_modules/@twilio/voice-sdk/dist/twilio.min.js')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (q, s) => s.json({ ok: true }));

const server = http.createServer(app);
attachStream(server);
attachTest(server);
mongoose.connect(cfg.mongo).then(async () => {
  console.log('MongoDB connected');
  if (cfg.adminEmail && cfg.adminPassword) {
    const email = cfg.adminEmail.trim().toLowerCase(), hash = await bcrypt.hash(cfg.adminPassword, 10);
    const u = await User.findOne({ email });
    if (!u) { await User.create({ name: 'Platform admin', email, passwordHash: hash, role: 'superadmin' }); console.log('Admin account created:', email); }
    else if (u.role === 'superadmin') { u.passwordHash = hash; await u.save(); console.log('Admin ready:', email); }
    else console.warn('ADMIN_EMAIL ' + email + ' is already a client account. Use a different ADMIN_EMAIL in .env.');
  }
  dialer.start();
  if (cfg.telephony === 'asterisk') require('./src/asterisk').start();
  server.listen(cfg.port, () => console.log('Voice CC running on :' + cfg.port));
}).catch((e) => { console.error('MongoDB error', e.message); process.exit(1); });
