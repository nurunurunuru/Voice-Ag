const mongoose = require('mongoose');
const { Schema } = mongoose;
const T = { timestamps: true };

const Tenant = mongoose.model('Tenant', new Schema({
  name: String,
  numbers: [String],
  departments: [{ key: String, name: String, phone: String }],
  ivr: {
    mode: { type: String, default: 'ai' }, // 'ai' = AI answers directly, 'menu' = press-a-key IVR
    greetingText: { type: String, default: 'আসসালামু আলাইকুম, আমাদের কল সেন্টারে আপনাকে স্বাগতম।' },
    greetingTuneId: String,
    holdTuneId: String,
    options: [{ digit: String, label: String, action: String, department: String }], // action: department|ai|voicemail|hangup
  },
  agent: {
    enabled: { type: Boolean, default: true },
    voice: { type: String, default: 'Aoede' },
    company: String,
    prompt: String,
    brief: String, // trained from the client's documents
    trainedAt: Date,
  },
  autoDial: { type: Boolean, default: true },
  maxConcurrent: { type: Number, default: 5 },
  maxAttempts: { type: Number, default: 3 },
  retryMinutes: { type: Number, default: 30 },
  hours: { start: { type: Number, default: 9 }, end: { type: Number, default: 21 } }, // Asia/Dhaka
  status: { type: String, default: 'pending' }, // pending | verified | rejected
  kyc: { contactName: String, phone: String, nid: String, nidFront: String, nidBack: String, photo: String, submittedAt: Date, verifiedAt: Date, rejectReason: String },
  package: { active: { type: Boolean, default: false }, name: { type: String, default: 'Standard' }, ratePerMin: { type: Number, default: require('./config').defaultRate } },
  balance: { type: Number, default: 0 }, // BDT
  sip: { extension: String }, // PBX extension this client's number is routed to (Asterisk mode)
  devices: [{ label: String, type: String, phone: String }], // extra devices (mobile numbers) that ring on transfer
  callDrop: { thresholdSec: { type: Number, default: 20 }, retries: { type: Number, default: 1 }, fallback: { type: String, default: 'ai' } },
  webhookUrl: String,
  webhookSecret: String,
}, T));

const User = mongoose.model('User', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true },
  name: String,
  email: { type: String, unique: true, lowercase: true },
  passwordHash: String,
  role: { type: String, default: 'agent' }, // admin | supervisor | agent
  department: String,
  active: { type: Boolean, default: true },
}, T));

const Call = mongoose.model('Call', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true },
  sid: { type: String, index: true },
  direction: String, from: String, to: String,
  status: { type: String, default: 'queued' },
  duration: Number,
  orderId: Schema.Types.ObjectId,
  handledBy: String, // ai | human | ivr
  recordingSid: String, recordingUrl: String, recordingDuration: Number,
  voicemail: Boolean,
  transcript: [{ role: String, text: String }],
  summary: String, sentiment: String, outcome: String, transferredTo: String, dropCount: { type: Number, default: 0 }, cost: Number, recordingFile: String,
}, T));

const Order = mongoose.model('Order', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true },
  externalId: String,
  kind: { type: String, default: 'order' }, // order | outreach
  customerName: String, phone: String, address: String,
  items: [{ name: String, qty: Number, price: Number }],
  total: Number, currency: { type: String, default: 'BDT' },
  note: String, source: String, callbackUrl: String,
  status: { type: String, default: 'new', index: true }, // new|queued|calling|confirmed|cancelled|change_request|callback|no_answer
  attempts: { type: Number, default: 0 },
  nextAttemptAt: Date,
  lastCallId: Schema.Types.ObjectId,
  decisionNote: String,
}, T));

const Tune = mongoose.model('Tune', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true }, name: String, kind: String, file: String,
}, T));

const ApiKey = mongoose.model('ApiKey', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true }, name: String, hash: { type: String, index: true }, prefix: String, lastUsedAt: Date,
}, T));

const Recharge = mongoose.model('Recharge', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true }, amount: Number, method: String, txnId: String,
  status: { type: String, default: 'pending' }, // pending | approved | rejected
  note: String,
}, T));

const WalletTx = mongoose.model('WalletTx', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true }, type: String, amount: Number, balanceAfter: Number, ref: String, note: String,
}, T));

const KnowledgeDoc = mongoose.model('KnowledgeDoc', new Schema({
  tenantId: { type: Schema.Types.ObjectId, index: true }, name: String, text: String, chars: Number,
}, T));

module.exports = { Tenant, User, Call, Order, Tune, ApiKey, Recharge, WalletTx, KnowledgeDoc };
