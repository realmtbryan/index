import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { isValidDriveFileId } from '../src/utils/serverSecurity';

interface VercelReq extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
}

interface VercelRes extends ServerResponse {
  status: (code: number) => VercelRes;
  json: (data: unknown) => void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  const rawId = req.query?.id;
  const fileId = typeof rawId === 'string' ? rawId.trim() : '';

  if (!isValidDriveFileId(fileId)) {
    res.status(400).json({ error: 'Invalid Google Drive file ID.' });
    return;
  }

  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; StringsArchiveStream/2.0)',
  };
  if (rangeHeader && /^bytes=\d*-\d*(,\s*\d*-\d*)*$/i.test(rangeHeader)) {
    headers.Range = rangeHeader;
  }

  try {
    const primaryUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
      fileId
    )}&export=download&confirm=t`;
    const upstream = await fetch(primaryUrl, {
      method: 'GET',
      headers,
      redirect: 'follow',
    });

    const contentType = upstream.headers.get('content-type') || '';
    if (!upstream.ok || contentType.includes('text/html')) {
      res.status(502).json({
        error: 'Google Drive direct stream unavailable or quota-limited for this file.',
        fallback: 'preview',
      });
      return;
    }

    res.statusCode = upstream.status;
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    }
    if (!upstream.headers.get('accept-ranges')) {
      res.setHeader('Accept-Ranges', 'bytes');
    }
    res.setHeader('Cache-Control', 'public, max-age=300');

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as import('node:stream/web').ReadableStream
    );
    nodeStream.on('error', () => {
      if (!res.headersSent) res.statusCode = 502;
      res.end();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Unable to connect to Google Drive stream.', fallback: 'preview' });
    }
  }
}
