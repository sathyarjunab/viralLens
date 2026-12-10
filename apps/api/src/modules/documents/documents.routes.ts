import { Router, type Request } from 'express';
import multer from 'multer';
import { LIMITS, renameDocumentSchema } from '@docchat/shared';
import {
  currentUser,
  limiter,
  parseBody,
  parseUuidParam,
  requireAuth,
} from '../../http/middleware.js';
import { BadRequestError } from '../../lib/errors.js';
import type { DocumentsService } from './documents.service.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITS.maxFileBytes, files: 1, fields: 5 },
});

function requireFile(req: Request) {
  if (!req.file) throw new BadRequestError('Attach a file in the "file" field');
  // Browsers send the name as latin1 bytes; recover UTF-8 names like "Résumé.pdf".
  const originalname = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  return { buffer: req.file.buffer, originalname };
}

export function documentsRoutes(documents: DocumentsService): Router {
  const router = Router();
  router.use(requireAuth);

  const uploadLimiter = limiter({
    windowMs: 60 * 60 * 1000,
    limit: 60,
    keyGenerator: (req) => req.user?.id ?? 'anon',
  });

  router.get('/', async (req, res) => {
    res.json({ documents: await documents.list(currentUser(req).id) });
  });

  router.post('/', uploadLimiter, upload.single('file'), async (req, res) => {
    const result = await documents.upload(currentUser(req).id, requireFile(req));
    res.status(result.outcome === 'duplicate' ? 200 : 201).json(result);
  });

  router.get('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    res.json({ document: await documents.get(currentUser(req).id, id) });
  });

  router.patch('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    const { title } = parseBody(renameDocumentSchema, req.body);
    res.json({ document: await documents.rename(currentUser(req).id, id, title) });
  });

  router.delete('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    await documents.delete(currentUser(req).id, id);
    res.status(204).end();
  });

  router.post('/:id/versions', uploadLimiter, upload.single('file'), async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    const result = await documents.upload(currentUser(req).id, requireFile(req), id);
    res.status(result.outcome === 'duplicate' ? 200 : 201).json(result);
  });

  router.delete('/:id/versions/:versionId', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    const versionId = parseUuidParam(req.params.versionId, 'Version');
    const document = await documents.deleteVersion(currentUser(req).id, id, versionId);
    if (!document) res.status(204).end();
    else res.json({ document });
  });

  router.post('/:id/versions/:versionId/retry', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    const versionId = parseUuidParam(req.params.versionId, 'Version');
    res.json({ document: await documents.retry(currentUser(req).id, id, versionId) });
  });

  router.get('/:id/file', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Document');
    const versionId =
      typeof req.query.version === 'string'
        ? parseUuidParam(req.query.version, 'Version')
        : undefined;
    const file = await documents.getFile(currentUser(req).id, id, versionId);
    const inline = file.mimeType === 'application/pdf' || file.mimeType.startsWith('text/');
    // Text is always served as plain text so nothing uploaded can ever render as a web page.
    const contentType = file.mimeType.startsWith('text/')
      ? 'text/plain; charset=utf-8'
      : file.mimeType;
    res.removeHeader('Content-Security-Policy'); // the browser's PDF viewer needs its own scripts
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.send(file.data);
  });

  return router;
}
