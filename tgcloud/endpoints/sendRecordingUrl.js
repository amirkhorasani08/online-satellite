import { api, EndpointError } from 'sdk';

// Sends a Mini App recording to the caller's own chat by link.
// The recording relay (rec-relay/, a Cloudflare Worker) holds the file
// for a moment and calls this with the user's Telegram init data, so
// the file only ever goes to the user who recorded it. Telegram fetches
// the file from the link itself (up to 20 MB), which keeps this run
// short: the platform stops a run after a few seconds and can't upload
// a big file from here.
const RELAY = 'https://online-sat-rec.5s45ut8udt.workers.dev/f/';

export default async function (input, ctx) {
  const user = ctx.initData && ctx.initData.user;
  if (!user || !user.id) throw new EndpointError('no user', { code: 'NO_USER' });
  const url = String(input.url || '');
  if (!url.startsWith(RELAY)) throw new EndpointError('bad link', { code: 'BAD_INPUT' });
  const name = String(input.name || 'recording').slice(0, 100);
  const caption = '🎬 ' + name.replace(/\.[a-z0-9]{2,4}$/i, '');
  try {
    await api.sendVideo({ chat_id: user.id, video: url, caption, supports_streaming: true });
  } catch (e) {
    console.warn('sendVideo by link refused, sending as file', e && (e.description || e.message));
    try {
      await api.sendDocument({ chat_id: user.id, document: url, caption });
    } catch (e2) {
      throw new EndpointError('Telegram: ' + String((e2 && (e2.description || e2.message)) || e2).slice(0, 150), { code: 'SEND_FAILED' });
    }
  }
  return { ok: true };
}
