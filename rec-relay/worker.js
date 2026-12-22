// Recording relay (Cloudflare Worker) for the Telegram Mini App.
//
// Telegram's in-app browser can't download files, so a finished
// recording is sent to the user's own chat with the bot instead. The
// bot runs on Telegram Serverless (tgcloud), whose runs stop after a
// few seconds and can't upload big files themselves. So:
//
//   1. The Mini App POSTs the recording here (raw bytes, Telegram init
//      data in the Authorization header).
//   2. This Worker keeps the file for at most an hour in Workers KV
//      under a random, unguessable id and serves it at /f/<id>/<name>.
//   3. It calls the bot's endpoint sendRecordingUrl with the same init
//      data; tgcloud verifies it and tells Telegram to fetch the file
//      from that link and post it in the user's chat.
//   4. The file is deleted right after Telegram has it.
//
// When the bot's token has been handed to this Worker (GET /admin/token
// with the token in X-Bot-Token; it is checked with getMe and kept in
// KV), steps 2-4 are skipped: the Worker checks the Telegram init data
// itself and uploads the file straight to the Bot API (up to 50 MB),
// which allows much longer parts than the bot's few-second runs.
//
// Nothing else is stored, and only the bot's own pages may upload.
const TGCLOUD = 'https://app9199558185.tgcloud.ai';
const ALLOWED_ORIGINS = [
  'https://amirkhorasani08.github.io',
  'https://app9199558185.tgcloud.ai',
];
const MAX_BYTES = 19 * 1024 * 1024; // Telegram fetches files by link up to 20 MB
const MAX_DIRECT = 49 * 1024 * 1024; // Bot API upload cap is 50 MB
const BOT_USERNAME = 'online_sat_bot';
const TOKEN_KEY = 'cfg:bot_token';
const MIMES = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/mp2t': '.ts' };

function cors(origin) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Name',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors(origin), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
function randomId() {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}


async function hmac(keyBytes, msg) {
  const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
// Telegram Mini App init data check (core.telegram.org/bots/webapps).
async function verifyInitData(initData, token) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dcs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const secret = await hmac(new TextEncoder().encode('WebAppData'), token);
  if (hex(await hmac(secret, dcs)) !== hash) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > 7 * 86400) return null;
  try { return JSON.parse(params.get('user') || 'null'); } catch (e) { return null; }
}
async function sendDirect(token, chatId, body, name, mime, caption) {
  const call = async (method, field) => {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', caption);
    if (method === 'sendVideo') fd.append('supports_streaming', 'true');
    fd.append(field, new Blob([body], { type: mime }), name);
    const r = await fetch('https://api.telegram.org/bot' + token + '/' + method, { method: 'POST', body: fd });
    return r.json().catch(() => ({ ok: false, description: 'HTTP ' + r.status }));
  };
  let j = mime === 'video/mp4' ? await call('sendVideo', 'video') : { ok: false };
  if (!j.ok) j = await call('sendDocument', 'document');
  return j;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';

    // Telegram fetches the file from here.
    const m = url.pathname.match(/^\/f\/([0-9a-f]{36})\/[^/]+$/);
    if (m && (request.method === 'GET' || request.method === 'HEAD')) {
      const { value, metadata } = await env.FILES.getWithMetadata(m[1], { type: 'arrayBuffer' });
      if (!value) return new Response('Not found', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : value, {
        headers: { 'Content-Type': (metadata && metadata.mime) || 'application/octet-stream', 'Content-Length': String(value.byteLength), 'Cache-Control': 'no-store' },
      });
    }

    if (url.pathname === '/admin/token' && request.method === 'GET') {
      const raw = request.headers.get('X-Bot-Token') || '';
      const found = raw.match(/(\d{5,}:[A-Za-z0-9_-]{30,})/);
      const t = found ? found[1] : '';
      if (!t) return json({ ok: false, description: 'no token' }, 400, origin);
      const me = await fetch('https://api.telegram.org/bot' + t + '/getMe').then((r) => r.json()).catch(() => null);
      if (!me || !me.ok || !me.result || String(me.result.username).toLowerCase() !== BOT_USERNAME) return json({ ok: false, description: 'not this bot', tg: me && me.description }, 403, origin);
      await env.FILES.put(TOKEN_KEY, t);
      return json({ ok: true, bot: me.result.username }, 200, origin);
    }

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (url.pathname !== '/api/upload' || request.method !== 'POST') return json({ ok: false, description: 'not found' }, 404, origin);
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ ok: false, description: 'origin not allowed: ' + origin }, 403, origin);
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('TMA ')) return json({ ok: false, description: 'unauthorized' }, 401, origin);

    const mime = (request.headers.get('Content-Type') || 'video/mp4').split(';')[0].trim().toLowerCase();
    const ext = MIMES[mime] || '';
    let name = decodeURIComponent(request.headers.get('X-Name') || 'recording').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 90) || 'recording';
    name = name.replace(/\.[a-z0-9]{2,4}$/i, '') + ext;
    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ ok: false, description: 'empty file' }, 400, origin);
    const caption = '🎬 ' + name.replace(/\.[a-z0-9]{2,4}$/i, '');

    const token = await env.FILES.get(TOKEN_KEY);
    if (token) {
      let initData = '';
      try { initData = atob(auth.slice(4)); } catch (e) { initData = ''; }
      const user = await verifyInitData(initData, token);
      if (!user || !user.id) return json({ ok: false, description: 'unauthorized' }, 401, origin);
      if (body.byteLength > MAX_DIRECT) return json({ ok: false, description: 'file too large' }, 413, origin);
      const j = await sendDirect(token, user.id, body, name, mime, caption);
      return json(j.ok ? { ok: true, direct: true } : { ok: false, description: 'Telegram: ' + String(j.description || '').slice(0, 150) }, j.ok ? 200 : 502, origin);
    }

    if (body.byteLength > MAX_BYTES) return json({ ok: false, description: 'file too large' }, 413, origin);

    const id = randomId();
    await env.FILES.put(id, body, { expirationTtl: 3600, metadata: { mime } });
    const fileUrl = url.origin + '/f/' + id + '/' + encodeURIComponent(name);
    let res, text;
    try {
      // The bot's run is stopped after a few seconds; if Telegram was
      // slow to fetch the file, try once more (the file is still here).
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch(TGCLOUD + '/api/sendRecordingUrl', {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: fileUrl, name, mime, bytes: body.byteLength }),
        });
        text = await res.text();
        if (res.status < 500) break;
        console.log('sendRecordingUrl failed', res.status, text.slice(0, 200));
      }
    } finally {
      await env.FILES.delete(id);
    }
    return new Response(text, {
      status: res.status,
      headers: { ...cors(origin), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  },
};
