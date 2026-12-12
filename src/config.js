require('dotenv').config();
const e = process.env;
module.exports = {
  port: e.PORT || 3000,
  mongo: e.MONGODB_URI || 'mongodb://127.0.0.1:27017/voicecc',
  jwtSecret: e.JWT_SECRET || 'change-me',
  publicUrl: (e.PUBLIC_URL || '').replace(/\/$/, ''),
  dataDir: e.DATA_DIR || './data',
  twilio: { sid: e.TWILIO_ACCOUNT_SID, token: e.TWILIO_AUTH_TOKEN, apiKey: e.TWILIO_API_KEY, apiSecret: e.TWILIO_API_SECRET, appSid: e.TWIML_APP_SID },
  gemini: { key: e.GEMINI_API_KEY, liveModel: e.GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-09-2025', textModel: e.GEMINI_TEXT_MODEL || 'gemini-2.5-flash' },
  adminEmail: e.ADMIN_EMAIL, adminPassword: e.ADMIN_PASSWORD, payInfo: e.PAY_INFO || '', defaultRate: Number(e.DEFAULT_RATE_PER_MIN) || 3,
  telephony: e.TELEPHONY || 'twilio', // 'twilio' or 'asterisk' (PBX / SIP)
  asterisk: { url: e.ARI_URL || 'http://127.0.0.1:8088', user: e.ARI_USER || 'voicedesk', pass: e.ARI_PASSWORD || '', mediaHost: e.ASTERISK_MEDIA_HOST || '127.0.0.1', recDir: e.ASTERISK_RECORDING_DIR || '/var/spool/asterisk/recording', dialFormat: e.PBX_DIAL_FORMAT || 'local' },
  tts: { voice: e.TTS_VOICE || 'Google.bn-IN-Standard-A', lang: e.TTS_LANG || 'bn-IN' },
};
