# Voice Desk (voice-cc-pro)

Cloud AI call center. No hardware: browser softphone + cloud telephony.

- **AI voice agent** (Gemini Live, spoken Bangla): answers calls, confirms orders, transfers to the right department
- **IVR**: press-a-key menu or AI-answers-directly, voicemail fallback
- **Auto-dialer**: order-confirmation + campaign calls, retries, concurrency limit, Dhaka calling hours
- **API + webhooks**: REST API, API keys, WooCommerce/Shopify connectors, signed webhooks
- **Caller tunes**: upload greeting / hold audio
- **Call recorder**: dual-channel recording, playback, AI transcript + summary + sentiment
- **Unlimited users**: multi-tenant, admin / supervisor / agent roles, department routing

## Run
```bash
npm install
cp .env.example .env     # fill it in
npm start                # http://localhost:3000
```
Needs MongoDB, a public https URL (`PUBLIC_URL`, e.g. Render or ngrok), a Twilio account, and a Gemini API key.

## Twilio setup (testing before your BD SIP provider)
1. Buy/verify a number. Voice webhook (POST): `PUBLIC_URL/twilio/voice`
2. For the browser softphone: create an API Key (put in `.env`) and a TwiML App with Voice URL `PUBLIC_URL/twilio/agent-outbound`; set `TWIML_APP_SID`.
3. Sign up in the dashboard, then **Call flow**: add your number, departments, agent instructions. Create agents in **Team** with a department key (e.g. `sales`).

## Using your Bangladeshi number / provider
- Quick: forward your BD number to the Twilio number (call forwarding).
- Proper: get a SIP trunk from a BD provider and connect it with Twilio Elastic SIP Trunking, or point the provider at your own Asterisk/FreeSWITCH. Nothing in the app logic changes; only `src/dialer.js` (placeCall) and the `/twilio/*` webhooks are provider-specific.

## Flow
- Inbound: `/twilio/voice` -> tenant by dialed number -> menu IVR or AI (`/twilio/stream` <-> Gemini Live). AI tools: `confirm_order`, `transfer_call`, `end_call`.
- Outbound: order created (dashboard / API / Woo / Shopify) -> status `queued` -> dialer tick (10 s) -> AI call -> `order.confirmed|cancelled|change_request|callback|no_answer` webhook.

## Notes
- Caller tunes are saved in `DATA_DIR/tunes`. On Render use a persistent disk (or move to S3).
- Verify the Gemini Live model name (`GEMINI_LIVE_MODEL`) and a Bengali `<Say>` voice (`TTS_VOICE`) on your accounts.
- Recording consent laws apply: tell callers the call is recorded (add it to the greeting).
- Test without telephony: dashboard > Test agent (browser mic, Chrome).
- Not included yet: Twilio signature validation, billing/plans, live wallboard, hold-queue music while ringing agents.
