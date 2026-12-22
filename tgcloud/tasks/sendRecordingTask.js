import { db, api, InputFile } from 'sdk';
import { and, asc, eq } from 'sdk/db';
import { recChunks } from '../schema.js';

// Joins the pieces endpoints/recChunk stored and sends the recording to
// the user's own chat (video when Telegram accepts it, else a file).
export default async function (input) {
  const { uploadId, userId, total } = input;
  const mime = input.mime || 'video/mp4';
  const ext = mime === 'video/mp4' ? '.mp4' : mime === 'video/webm' ? '.webm' : mime === 'video/mp2t' ? '.ts' : '';
  const name = /\.[a-z0-9]{2,4}$/i.test(input.name) ? input.name : input.name + ext;
  const caption = '🎬 ' + name.replace(/\.[a-z0-9]{2,4}$/i, '');
  try {
    const rows = await db.select().from(recChunks)
      .where(and(eq(recChunks.uploadId, uploadId), eq(recChunks.userId, userId)))
      .orderBy(asc(recChunks.idx)).all();
    if (rows.length !== total) throw new Error('missing pieces ' + rows.length + '/' + total);
    let size = 0;
    for (const r of rows) size += r.data.length;
    const bytes = new Uint8Array(size);
    let off = 0;
    for (const r of rows) { bytes.set(r.data, off); off += r.data.length; }
    const file = () => new InputFile(bytes, name, { type: mime });
    if (mime === 'video/mp4') {
      try {
        await api.sendVideo({ chat_id: userId, video: file(), caption, supports_streaming: true });
      } catch (e) {
        console.warn('sendVideo refused, sending as file', e && (e.description || e.message));
        await api.sendDocument({ chat_id: userId, document: file(), caption });
      }
    } else {
      await api.sendDocument({ chat_id: userId, document: file(), caption });
    }
    return { ok: true, bytes: size };
  } catch (e) {
    console.error('sendRecordingTask failed', e && (e.description || e.message));
    try { await api.sendMessage({ chat_id: userId, text: '⚠️ ' + caption + ' — ' + String((e && (e.description || e.message)) || e).slice(0, 200) }); } catch (x) { /* ignore */ }
    return { ok: false };
  } finally {
    await db.delete(recChunks).where(eq(recChunks.uploadId, uploadId)).run();
  }
}
