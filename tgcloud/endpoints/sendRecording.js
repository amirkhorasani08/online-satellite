import { api, InputFile, EndpointError } from 'sdk';

// Recording -> the user's own bot chat.
// Telegram's in-app browser silently blocks <a download> of the
// recording, so inside the Mini App the finished part is sent here
// (base64) and the bot posts it back to the caller as a video/file
// they can save to their gallery. Input:
//   { name: string, mime: string, data: base64 string }
// Only the verified caller (ctx.initData.user) ever receives it; the
// file is not stored anywhere on the server.
const MAX_BYTES = 8 * 1024 * 1024; // the runtime fails on Bot API uploads above ~8-10 MB (tested 2026-12-22)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Uint8Array(256);
for (let i = 0; i < B64.length; i++) LOOKUP[B64.charCodeAt(i)] = i;

function decodeBase64(s) {
  if (typeof atob === 'function') {
    try {
      const bin = atob(s);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { /* fall back to the manual decoder */ }
  }
  s = s.replace(/[^A-Za-z0-9+/]/g, '');
  const len = s.length;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = LOOKUP[s.charCodeAt(i)];
    const b = LOOKUP[s.charCodeAt(i + 1)];
    const c = i + 2 < len ? LOOKUP[s.charCodeAt(i + 2)] : 0;
    const d = i + 3 < len ? LOOKUP[s.charCodeAt(i + 3)] : 0;
    out[o++] = (a << 2) | (b >> 4);
    if (i + 2 < len) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < len) out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
}

export default async function (input, ctx) {
  const user = ctx.initData?.user;
  if (!user?.id) throw new EndpointError('No Telegram user in init data', { code: 'NO_USER' });
  const data = typeof input?.data === 'string' ? input.data : '';
  if (!data) throw new EndpointError('data is required', { code: 'BAD_INPUT' });
  const bytes = decodeBase64(data);
  if (!bytes.length) throw new EndpointError('empty file', { code: 'BAD_INPUT' });
  if (bytes.length > MAX_BYTES) throw new EndpointError('file too large', { code: 'TOO_LARGE' });
  let name = typeof input?.name === 'string' ? input.name : 'recording.mp4';
  name = name.replace(/[\\/\0]/g, '_').slice(0, 120) || 'recording.mp4';
  const mime = typeof input?.mime === 'string' && /^video\/[a-z0-9.+-]+/i.test(input.mime)
    ? input.mime.split(';')[0] : 'video/mp4';
  const file = new InputFile(bytes, name, { type: mime });
  const caption = '🎬 ' + name;
  try {
    if (mime === 'video/mp4') {
      try {
        await api.sendVideo({ chat_id: user.id, video: file, caption, supports_streaming: true });
      } catch (e) {
        // Telegram sometimes refuses a browser-made MP4 as a video;
        // the same bytes always go through as a plain file.
        console.warn('sendVideo refused, sending as file', e && (e.description || e.message));
        await api.sendDocument({ chat_id: user.id, document: new InputFile(bytes, name, { type: mime }), caption });
      }
    } else {
      await api.sendDocument({ chat_id: user.id, document: file, caption });
    }
  } catch (e) {
    console.error('sendRecording failed', bytes.length, e && (e.description || e.message));
    throw new EndpointError('Telegram: ' + String((e && (e.description || e.message)) || e).slice(0, 150), { code: 'SEND_FAILED', bytes: bytes.length });
  }
  return { ok: true, bytes: bytes.length };
}
