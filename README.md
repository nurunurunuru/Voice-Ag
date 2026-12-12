# Voice Desk (voice-cc-pro)

Cloud AI call center. No hardware: browser softphone + cloud telephony.

- **AI voice agent** (Gemini Live, spoken Bangla): answers calls, confirms orders, transfers to the right department
- **IVR**: press-a-key menu or AI-answers-directly, voicemail fallback
- **Auto-dialer**: order-confirmation + campaign calls, retries, concurrency limit, Dhaka calling hours
- **API + webhooks**: REST API, API keys, WooCommerce/Shopify connectors, signed webhooks
- **Caller tunes**: upload greeting / hold audio
- **Call recorder**: dual-channel recording, playback, AI transcript + summary + sentiment
- **Unlimited users**: multi-tenant, admin / supervisor / agent roles, department routing

## Train the agent from documents
Client portal > **Train agent**: upload Word/PDF/text (products, prices, policies, FAQ, greeting, transfer rules). *Train* makes the AI write a brief from them; the client can edit it. Every call (real and Test agent) then uses that brief. Needs `GEMINI_API_KEY` and `GEMINI_TEXT_MODEL`; run `npm install` after updating (adds `mammoth` and `pdf-parse`). Old `.doc` files are not supported; save as `.docx`.

## Business flow (clients + platform admin)
1. **Client signs up** with company, mobile, NID number, NID front/back and photo (stored in `DATA_DIR/kyc`, visible only to the platform admin).
2. **Platform admin** (`ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`) opens Clients, checks the documents, enters the number you bought and clicks *Verify and assign*. The package switches on.
3. **Client portal** is small: Overview, Orders, Calls, Agent & devices, Recharge, Integrations, Test agent, Softphone. Clients cannot change their number, users or tunes; the admin does that via *Open as client*.
4. **Recharge**: client pays by bKash/Nagad to your number (`PAY_INFO`), submits the transaction ID; admin approves under Recharges and the balance is credited. Calls are charged per started minute (`ratePerMin`). A call only works when status = verified, package = on and balance > 0.
5. **Package on/off** per client from the admin panel.
6. **Multi-device**: transfers ring all devices at once: browser softphones (desktop/laptop, same agent login) and the mobile numbers listed in Agent & devices.
7. **Call drops** (default, until the final rule is confirmed): if the answered leg ends within `thresholdSec` (default 20 s) or nobody answers, all devices are rung again (`retries`, default 1); then the AI assistant (or voicemail) takes over. Configurable per client.

## PBX / Asterisk mode (Bangladeshi number, no Twilio)
Flow: customer calls your number on the PBX -> PBX rings extension 101 -> Asterisk (registered as 101) -> `src/asterisk.js` -> Gemini AI. Outbound: AI calls via the same extension, the PBX shows your number as caller ID.
**Fastest:** copy the project + `.env` to a fresh Ubuntu VPS, create `asterisk/pbx.json`, then run `sudo bash asterisk/deploy.sh` (installs Node, Asterisk, the service and the firewall in one go).
Step by step instead:
1. Ubuntu VPS with a public IP. Copy the project there.
2. `cp asterisk/pbx.example.json asterisk/pbx.json` and fill in the PBX host/port, extension number + password and an ARI password.
3. `sudo bash asterisk/install.sh` installs Asterisk, loads the config and prints the registration status (must say *Registered*). Open UDP 5060 and 10000-20000.
4. `.env`: `TELEPHONY=asterisk`, `ARI_PASSWORD`, `ASTERISK_RECORDING_DIR`. Run `npm start`; you should see *Asterisk ARI connected*.
5. Admin panel > Clients > open client > Verify: enter the client's number **and PBX extension (101)**.
6. Ask the PBX support to route your number to extension 101 and to show that number as caller ID on outgoing calls from 101.
Limits in this mode: AI answers directly (no press-a-key menu / caller-tune playback yet); transfers ring the department phone and device numbers (no browser softphone); every extension handles only as many calls as the PBX allows.
Safety: use new extension passwords, never paste them in chat, keep `asterisk/pbx.json` and `.env` out of git.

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
