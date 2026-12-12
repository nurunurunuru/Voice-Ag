const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const cfg = require('./config');
const { ApiKey } = require('./models');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sign = (u) => jwt.sign({ uid: u._id, tid: u.tenantId, role: u.role, imp: u.imp || undefined }, cfg.jwtSecret, { expiresIn: u.imp ? '8h' : '7d' });

// roles = optional allow-list. Token may come from header or ?t= (needed for <audio> playback).
const auth = (roles) => (req, res, next) => {
  try {
    const h = req.headers.authorization || '';
    const t = h.startsWith('Bearer ') ? h.slice(7) : req.query.t;
    const p = jwt.verify(t, cfg.jwtSecret);
    req.user = { id: p.uid, tid: p.tid, role: p.role, imp: !!p.imp };
    if (roles && !roles.includes(p.role)) return res.status(403).json({ error: 'Not allowed for your role' });
    next();
  } catch (e) { res.status(401).json({ error: 'Please sign in again' }); }
};

// Only the platform admin (acting as a client) may do this; clients cannot.
const impOnly = (req, res, next) => (req.user.imp ? next() : res.status(403).json({ error: 'Please ask support to change this' }));

const apiKey = async (req, res, next) => {
  const k = req.headers['x-api-key'] || req.query.key;
  if (!k) return res.status(401).json({ error: 'Missing x-api-key' });
  const doc = await ApiKey.findOne({ hash: sha(k) });
  if (!doc) return res.status(401).json({ error: 'Invalid API key' });
  doc.lastUsedAt = new Date(); doc.save().catch(() => {});
  req.tid = doc.tenantId;
  next();
};

module.exports = { sha, sign, auth, apiKey, impOnly };
