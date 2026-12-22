// Recording relay (Cloudflare Worker) for the Telegram Mini App.
//
// The Mini App is served from GitHub Pages, and Telegram Serverless
// (tgcloud) answers /api/* only on its own host with no CORS. This
// Worker accepts POST /api/recChunk (and the older /api/sendRecording)
// from the Pages origin and
// forwards the request unchanged (Telegram init data in the
// Authorization header + JSON body) to the bot's tgcloud endpoint,
// which verifies the init data and sends the file to that user's
// own chat. Nothing is stored here; only these endpoints are
// forwarded, so it is not an open proxy.
const TARGET_BASE = 'https://app9199558185.tgcloud.ai';
const PATHS = ['/api/sendRecording', '/api/recChunk'];
const ALLOWED_ORIGINS = [
  'https://amirkhorasani08.github.io',
  'https://app9199558185.tgcloud.ai',
];

function cors(origin) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (!PATHS.includes(url.pathname) || request.method !== 'POST') {
      return new Response('Not found', { status: 404, headers: cors(origin) });
    }
    if (!ALLOWED_ORIGINS.includes(origin)) return new Response(JSON.stringify({ ok: false, description: 'origin not allowed: ' + origin }), { status: 403, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' } });
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('TMA ')) return new Response('Unauthorized', { status: 401, headers: cors(origin) });
    const payload = await request.arrayBuffer();
    const upstream = await fetch(TARGET_BASE + url.pathname, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: payload,
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: { ...cors(origin), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  },
};
