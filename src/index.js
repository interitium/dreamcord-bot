import 'dotenv/config';

const BASE_URL = String(process.env.DREAMCORD_BASE_URL || '').replace(/\/$/, '');
const BOT_TOKEN = String(process.env.DREAMCORD_BOT_TOKEN || '').trim();
const NOMI_API_KEY = String(process.env.NOMI_API_KEY || '').trim();
const NOMI_ID = String(process.env.NOMI_ID || '').trim();

const POLL_INTERVAL_MS = Number.parseInt(String(process.env.POLL_INTERVAL_MS || '4000'), 10) || 4000;
const TRIGGER_PREFIX = String(process.env.TRIGGER_PREFIX || '@nomi').trim().toLowerCase();
const MESSAGE_PREFIX = String(process.env.MESSAGE_PREFIX || '').trim().toLowerCase();
const REPLY_PREFIX = String(process.env.REPLY_PREFIX || '').trim();
const BOT_NAME_HINT = String(process.env.BOT_NAME || 'Hope').trim().toLowerCase();

const ALWAYS_RESPOND = String(process.env.ALWAYS_RESPOND || 'false').toLowerCase() === 'true';
const RESPOND_TO_PING = String(process.env.RESPOND_TO_PING || 'true').toLowerCase() === 'true';
const RESPOND_TO_ROLE_PING = String(process.env.RESPOND_TO_ROLE_PING || 'false').toLowerCase() === 'true';
const DEBUG_LOG = String(process.env.DEBUG_LOG || 'true').toLowerCase() === 'true';

const RESPONSE_KEYWORDS = String(process.env.RESPONSE_KEYWORDS || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const EMOJI_TO_REACT = String(process.env.EMOJI_TO_REACT || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_REACTIONS = Math.max(0, Math.min(Number.parseInt(String(process.env.MAX_REACTIONS || '1'), 10) || 0, 5));
const ENABLE_REACTIONS = String(process.env.ENABLE_REACTIONS || 'false').toLowerCase() === 'true';

if (!BASE_URL) throw new Error('Missing DREAMCORD_BASE_URL');
if (!BOT_TOKEN) throw new Error('Missing DREAMCORD_BOT_TOKEN');
if (!NOMI_API_KEY) throw new Error('Missing NOMI_API_KEY');
if (!NOMI_ID) throw new Error('Missing NOMI_ID');

const BOT_HEADERS = {
  Authorization: `Bot ${BOT_TOKEN}`,
  'Content-Type': 'application/json'
};

let botInfo = null;
const lastSeenByChannel = new Map();
const sentMessageIds = new Set();
const handledTriggerMessageIds = new Set();
const nomiBusyByChannel = new Map();
let presenceWs = null;
let tickInFlight = false;

function log(...args) {
  if (DEBUG_LOG) console.log('[Dreamcordbot]', ...args);
}

function pruneSet(setRef, max = 10000) {
  if (setRef.size <= max) return;
  const arr = Array.from(setRef);
  const keep = arr.slice(arr.length - Math.floor(max * 0.7));
  setRef.clear();
  for (const id of keep) setRef.add(id);
}

function toWsUrl(baseUrl) {
  if (baseUrl.startsWith('https://')) return `wss://${baseUrl.slice(8)}/ws`;
  if (baseUrl.startsWith('http://')) return `ws://${baseUrl.slice(7)}/ws`;
  return `${baseUrl.replace(/\/$/, '')}/ws`;
}

async function dcGet(path) {
  const res = await fetch(`${BASE_URL}/api${path}`, { headers: BOT_HEADERS });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Dreamcord GET ${path} failed: ${res.status} ${txt}`);
  }

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    const body = await res.text().catch(() => '');
    throw new Error(`Dreamcord GET ${path} expected JSON, got ${contentType || 'unknown'}: ${body.slice(0, 180)}`);
  }
  return res.json();
}

async function dcPost(path, body) {
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method: 'POST',
    headers: BOT_HEADERS,
    body: JSON.stringify(body || {})
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Dreamcord POST ${path} failed: ${res.status} ${txt}`);
  }
  return res.json();
}

async function dcPut(path) {
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method: 'PUT',
    headers: BOT_HEADERS
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Dreamcord PUT ${path} failed: ${res.status} ${txt}`);
  }
  return res.json();
}

function extractNomiReply(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const candidates = [
    payload.reply,
    payload.response,
    payload.message,
    payload.text,
    payload?.data?.reply,
    payload?.data?.text,
    payload?.assistantMessage?.text,
    payload?.replyMessage?.text,
    payload?.reply_message?.text,
    payload?.assistant_message?.text,
    payload?.message?.text,
    payload?.messages?.[Array.isArray(payload.messages) ? payload.messages.length - 1 : 0]?.text
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

async function nomiChat(input, context = {}) {
  const body = {
    messageText: input,
    ...(context?.username ? { userName: String(context.username) } : {})
  };

  const res = await fetch(`https://api.nomi.ai/v1/nomis/${encodeURIComponent(NOMI_ID)}/chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${NOMI_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Nomi API failed: ${res.status} ${txt}`);
  }

  const payload = await res.json();
  log('Nomi payload:', JSON.stringify(payload).slice(0, 800));

  const text = extractNomiReply(payload);
  if (text) return text;

  const fallback = typeof payload === 'string'
    ? payload
    : JSON.stringify(payload).slice(0, 500);

  if (fallback && fallback !== '{}') return fallback;
  throw new Error('Nomi API returned no reply text (check payload shape/API key).');
}

function stripPrefix(text, prefix) {
  if (!prefix) return text;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'ig'), '').trim();
}

function computeTrigger(msg) {
  const raw = String(msg?.content || '').trim();
  const lower = raw.toLowerCase();
  if (!raw) return { hit: false, prompt: '' };

  if (ALWAYS_RESPOND) return { hit: true, prompt: raw, reason: 'always' };

  if (MESSAGE_PREFIX && lower.startsWith(MESSAGE_PREFIX)) {
    return { hit: true, prompt: raw.slice(MESSAGE_PREFIX.length).trim() || 'Hello', reason: 'message_prefix' };
  }

  if (TRIGGER_PREFIX && lower.includes(TRIGGER_PREFIX)) {
    return { hit: true, prompt: stripPrefix(raw, TRIGGER_PREFIX) || 'Hello', reason: 'trigger_prefix' };
  }

  const botName = String(botInfo?.name || BOT_NAME_HINT || '').trim().toLowerCase();
  if (RESPOND_TO_PING) {
    if ((botName && lower.includes(`@${botName}`)) || (BOT_NAME_HINT && lower.includes(`@${BOT_NAME_HINT}`))) {
      const stripped = botName ? stripPrefix(raw, `@${botName}`) : raw;
      return { hit: true, prompt: stripped || 'Hello', reason: 'bot_ping' };
    }
  }

  if (RESPOND_TO_ROLE_PING && /@[a-z0-9_\-]{2,}/i.test(raw)) {
    return { hit: true, prompt: raw, reason: 'role_ping' };
  }

  if (RESPONSE_KEYWORDS.length) {
    const found = RESPONSE_KEYWORDS.find((k) => lower.includes(k));
    if (found) return { hit: true, prompt: raw, reason: `keyword:${found}` };
  }

  return { hit: false, prompt: '' };
}

async function applyReactions(channelId, messageId) {
  if (!ENABLE_REACTIONS) return;
  if (!EMOJI_TO_REACT.length || MAX_REACTIONS <= 0) return;
  const unique = Array.from(new Set(EMOJI_TO_REACT));
  const count = Math.min(MAX_REACTIONS, unique.length);
  const selected = unique.slice(0, count);
  for (const emoji of selected) {
    try {
      await dcPut(`/bot/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`);
    } catch (err) {
      log('Reaction add failed:', String(err?.message || err));
    }
  }
}

async function resolveChannels() {
  const all = await dcGet('/bot/channels');
  const wanted = String(process.env.POLL_CHANNEL_IDS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

  const textLike = all.filter((c) => c.channel_type === 'text' || c.channel_type === 'forum');
  if (!wanted.length) return textLike;

  const set = new Set(wanted);
  return textLike.filter((c) => set.has(c.id) || set.has(c.name));
}

async function connectPresenceSocket() {
  const wsUrl = toWsUrl(BASE_URL);
  let WSImpl;
  try {
    const mod = await import('ws');
    WSImpl = mod.default || mod.WebSocket;
  } catch {
    console.warn('[Dreamcordbot] ws package not installed; presence socket disabled (no sidebar avatar).');
    return;
  }

  const ws = new WSImpl(wsUrl, {
    headers: {
      Authorization: `Bot ${BOT_TOKEN}`
    }
  });

  ws.on('open', () => log(`Presence WS connected: ${wsUrl}`));
  ws.on('message', () => {});
  ws.on('error', (err) => console.error('[Dreamcordbot] presence ws error:', err?.message || err));
  ws.on('close', () => {
    if (presenceWs === ws) presenceWs = null;
    log('Presence WS closed; reconnect in 5s');
    setTimeout(() => { connectPresenceSocket().catch(() => {}); }, 5000);
  });
}

function sendMessageViaWs(channelId, content) {
  if (!presenceWs || presenceWs.readyState !== 1) return false;
  try {
    presenceWs.send(JSON.stringify({ type: 'message', channelId, content }));
    return true;
  } catch {
    return false;
  }
}

function sendTypingViaWs(channelId) {
  if (!presenceWs || presenceWs.readyState !== 1) return false;
  try {
    presenceWs.send(JSON.stringify({ type: 'typing', channelId }));
    return true;
  } catch {
    return false;
  }
}

function startTypingPulse(channelId, intervalMs = 700) {
  const ok = sendTypingViaWs(channelId);
  if (!ok) return () => {};
  const timer = setInterval(() => {
    sendTypingViaWs(channelId);
  }, Math.max(500, intervalMs));
  return () => clearInterval(timer);
}
async function bootstrap() {
  botInfo = await dcGet('/bot/me');
  const channels = await resolveChannels();

  log(`Bot ready as ${botInfo.name} (${botInfo.id})`);
  log(`Watching ${channels.length} channel(s):`, channels.map((c) => `${c.name}:${c.id}`).join(', '));

  const nowIso = new Date().toISOString();
  for (const ch of channels) {
    lastSeenByChannel.set(ch.id, nowIso);
  }

  return channels;
}

async function tick(channels) {
  for (const channel of channels) {
    const after = lastSeenByChannel.get(channel.id) || '1970-01-01T00:00:00.000Z';
    const messages = await dcGet(`/bot/channels/${channel.id}/messages?after=${encodeURIComponent(after)}&limit=100`);
    if (!Array.isArray(messages) || messages.length === 0) continue;

    for (const msg of messages) {
      if (!msg || !msg.id) continue;

      const msgId = String(msg.id);
      const botPrefix = `[${botInfo.name}]`;
      const content = String(msg.content || '').trim();

      if (sentMessageIds.has(msgId)) continue;
      if (content.startsWith(botPrefix)) continue;

      const trigger = computeTrigger(msg);
      if (trigger.hit) {
        if (handledTriggerMessageIds.has(msgId)) continue;
        handledTriggerMessageIds.add(msgId);
        pruneSet(handledTriggerMessageIds);

        if (nomiBusyByChannel.get(channel.id)) {
          log(`Skip in #${channel.name}: Nomi busy`);
        } else {
          nomiBusyByChannel.set(channel.id, true);
          let stopTyping = () => {};
          try {
            log(`Trigger (${trigger.reason || 'match'}) in #${channel.name} from ${msg.username}:`, content);
            stopTyping = startTypingPulse(channel.id);

            const reply = await nomiChat(trigger.prompt || 'Hello', { username: msg.username, channelId: channel.id });
            const replyText = REPLY_PREFIX ? `${REPLY_PREFIX}: ${reply}` : reply;

            const out = `${msg.username ? `@${msg.username} ` : ''}${replyText}`;
            const sentWs = sendMessageViaWs(channel.id, out);
            if (sentWs) {
              log('Posted reply in #' + channel.name + ' via WS');
            } else {
              const posted = await dcPost(`/bot/channels/${channel.id}/messages`, {
                content: out,
                prefix: false
              });

              if (posted?.id) {
                log('Posted reply in #' + channel.name + ': ' + posted.id);
                sentMessageIds.add(String(posted.id));
                pruneSet(sentMessageIds);
              }
            }

            await applyReactions(channel.id, msgId);
          } catch (err) {
            const m = String(err?.message || err);
            if (m.includes('NomiStillResponding')) {
              log(`Nomi still responding in #${channel.name}, skipping this trigger`);
            } else {
              console.error('[Dreamcordbot] reply error:', m);
            }
          } finally {
            try { stopTyping(); } catch {}
            nomiBusyByChannel.set(channel.id, false);
          }
        }
      }

      const ts = new Date(msg.created_at).toISOString();
      const prev = lastSeenByChannel.get(channel.id) || '1970-01-01T00:00:00.000Z';
      if (ts > prev) lastSeenByChannel.set(channel.id, ts);
    }
  }
}

(async () => {
  const channels = await bootstrap();
  await connectPresenceSocket();
  await tick(channels);

  setInterval(async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      await tick(channels);
    } catch (err) {
      console.error('[Dreamcordbot] tick error:', err.message || err);
    } finally {
      tickInFlight = false;
    }
  }, POLL_INTERVAL_MS);
})();



