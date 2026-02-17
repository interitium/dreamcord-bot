# Dreamcordbot

Standalone bot runtime for Dreamcord + Nomi API.

## What It Does
- Authenticates with Dreamcord Bot token (`Authorization: Bot dcb_...`)
- Polls channels for new messages
- Sends prompts to Nomi
- Posts replies back into Dreamcord

## Setup
1. Copy `.env.example` to `.env`
2. Fill values (token and Nomi API)
3. Install and run:

```bash
npm install
npm start
```

## Notes
- This version uses the bot token endpoints under `/api/bot/*`.
- Replies are prefixed with bot name by backend (`[BotName] ...`) unless you disable `prefix` in requests.
