import { db, tasks, EndpointError } from 'sdk';
import { and, eq, lt } from 'sdk/db';
import { recChunks } from '../schema.js';
import { decodeBase64 } from '../lib/recording.js';

// One piece of a Mini App recording on its way to the user's chat.
// Input: { uploadId, idx, total, name, mime, data (base64, <= ~1 MB) }.
// The Mini App sends the pieces of a part in order; the last one queues
// tasks/sendRecordingTask, which joins them and sends the file. A single
// large request fails on the platform, so the file travels in pieces.
const MAX_PIECE = 1100 * 1024;          // decoded bytes per piece
const MAX_PIECES = 10;                  // => about 10 MB per part

export default async function (input, ctx) {
  const user = ctx.initData && ctx.initData.user;
  if (!user || !user.id) throw new EndpointError('no user', { code: 'NO_USER' });
  const uploadId = String(input.uploadId || '');
  const idx = Number(input.idx);
  const total = Number(input.total);
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(uploadId)) throw new EndpointError('bad upload id', { code: 'BAD_INPUT' });
  if (!Number.isInteger(total) || total < 1 || total > MAX_PIECES) throw new EndpointError('file too large', { code: 'TOO_LARGE' });
  if (!Number.isInteger(idx) || idx < 0 || idx >= total) throw new EndpointError('bad piece', { code: 'BAD_INPUT' });
  const bytes = decodeBase64(String(input.data || ''));
  if (!bytes.length || bytes.length > MAX_PIECE) throw new EndpointError('bad piece size', { code: 'BAD_INPUT' });

  if (idx === 0) {
    // Sweep pieces of uploads that never finished (older than an hour).
    const cutoff = Math.floor(Date.now() / 1000) - 3600;
    await db.delete(recChunks).where(lt(recChunks.createdAt, cutoff)).run();
  }
  await db.insert(recChunks).values({ uploadId, userId: user.id, idx, data: bytes }).run();

  if (idx === total - 1) {
    const rows = await db.select({ idx: recChunks.idx }).from(recChunks)
      .where(and(eq(recChunks.uploadId, uploadId), eq(recChunks.userId, user.id))).all();
    if (rows.length !== total) {
      await db.delete(recChunks).where(eq(recChunks.uploadId, uploadId)).run();
      throw new EndpointError('missing pieces', { code: 'INCOMPLETE', got: rows.length, total });
    }
    const name = String(input.name || 'recording').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 100) || 'recording';
    const mime = String(input.mime || 'video/mp4').split(';')[0].trim().toLowerCase();
    await tasks.enqueue('sendRecordingTask', { uploadId, userId: user.id, name, mime, total });
    return { ok: true, queued: true };
  }
  return { ok: true };
}
