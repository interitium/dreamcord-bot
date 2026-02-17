# dreamcord-bot

Standalone Dreamcord bot runtime with Nomi integration.

## Features
- Bot-token auth against Dreamcord (`Authorization: Bot dcb_...`)
- Channel polling for new messages
- Trigger-based replies (`@nomi`, bot mention, keyword rules)
- Nomi API chat completion integration
- Posts replies back to Dreamcord (WebSocket first, REST fallback)
- Bot typing indicator pulses while generating replies
- Optional emoji reactions on triggers

## Requirements
- Node.js 20+
- A running Dreamcord instance
- A valid Dreamcord bot token
- Nomi API key + Nomi ID

## Environment
Copy `.env.example` to `.env` and set values:

```env
DREAMCORD_BASE_URL=https://dreamcord.interitium.dk
DREAMCORD_BOT_TOKEN=dcb_REPLACE_ME
NOMI_API_KEY=REPLACE_ME
NOMI_ID=REPLACE_ME
POLL_CHANNEL_IDS=
POLL_INTERVAL_MS=4000
TRIGGER_PREFIX=@nomi
ALWAYS_RESPOND=false
DEBUG_LOG=true
```

Important:
- `DREAMCORD_BASE_URL` should be the frontend/gateway host reachable by the bot container.
- If your Dreamcord is LAN-only, use the LAN URL (for example `http://192.168.2.232:5173`).

## Run (local)
```bash
npm install
npm start
```

Dev watch mode:
```bash
npm run dev
```

## Run (Docker)
```bash
docker compose up -d --build
docker logs -f dreamcord-bot
```

## Trigger behavior
The bot responds when one of these matches:
- `TRIGGER_PREFIX` in message (default `@nomi`)
- Bot mention (`@<botname>`) when `RESPOND_TO_PING=true`
- Any keyword from `RESPONSE_KEYWORDS`
- Everything if `ALWAYS_RESPOND=true`

## Notes
- The bot uses Dreamcord `/api/bot/*` endpoints.
- Realtime posting is attempted over `/ws`; REST is used as fallback.
- Keep `.env` private. It is ignored by git.
