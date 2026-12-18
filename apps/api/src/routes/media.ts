import type { FastifyPluginAsync } from 'fastify';
import { verifyMediaSignature } from '../lib/media-url';
import { storage, videoKeys, LocalStorage } from '../storage';
import { forbidden, notFound } from '../lib/errors';

const SAFE_PATH = /^[A-Za-z0-9_\-./]+$/;

/**
 * Signed media delivery. Local storage streams bytes (with Range support);
 * S3 redirects to a short-lived presigned URL. Responses are cacheable until the
 * signature's expiry, so a CDN in front of /media works without changes.
 */
const mediaRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { videoId: string; exp: string; sig: string; '*': string } }>(
    '/media/:videoId/:exp/:sig/*',
    { logLevel: 'warn', config: { rateLimit: false } as never },
    async (req, reply) => {
      const { videoId, exp, sig } = req.params;
      const rel = req.params['*'];
      if (!SAFE_PATH.test(rel) || rel.includes('..') || rel.startsWith('original'))
        throw notFound('File');
      if (!verifyMediaSignature(videoId, exp, sig))
        throw forbidden('Media link expired or invalid');

      const key = videoKeys.file(videoId, rel);
      const maxAge = Math.max(0, Number(exp) - Math.floor(Date.now() / 1000));
      const st = storage();
      reply.header('cache-control', `public, max-age=${Math.min(maxAge, 86400)}, immutable`);
      reply.header('access-control-allow-origin', '*');
      reply.header('cross-origin-resource-policy', 'cross-origin');

      if (!(st instanceof LocalStorage)) {
        const url = await st.presignGet(key, Math.min(maxAge, 3600) || 60);
        if (!url) throw notFound('File');
        return reply.redirect(url, 302);
      }
      const obj = await st.getObject(key, req.headers.range);
      if (!obj) throw notFound('File');
      reply.code(obj.status);
      reply.header('accept-ranges', 'bytes');
      if (obj.contentType) reply.type(obj.contentType);
      if (obj.contentLength !== undefined) reply.header('content-length', obj.contentLength);
      if (obj.contentRange) reply.header('content-range', obj.contentRange);
      return reply.send(obj.stream);
    },
  );
};

/** Receives multipart part uploads when STORAGE_DRIVER=local (stands in for S3 presigned PUTs). */
export const localUploadRoutes: FastifyPluginAsync = async (app) => {
  app.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
  app.put<{ Params: { token: string } }>(
    '/uploads/local/:token',
    { config: { csrf: false } },
    async (req, reply) => {
      const st = storage();
      if (!(st instanceof LocalStorage)) throw notFound('Route');
      const claim = st.verifyPartToken(req.params.token);
      if (!claim) throw forbidden('Upload URL expired or invalid');
      const etag = await st.writePart(claim.uploadId, claim.partNumber, req.raw);
      reply.header('etag', etag);
      return reply.code(200).send();
    },
  );
};

export default mediaRoutes;
