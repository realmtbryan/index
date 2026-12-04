import type { IncomingMessage, ServerResponse } from 'node:http';
import { normalizeRelistenSources, RelistenApiShowResponse } from '../../../scripts/sync/relisten';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface VercelReq extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
}

interface VercelRes extends ServerResponse {
  status: (code: number) => VercelRes;
  json: (data: unknown) => void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  const date = typeof req.query?.date === 'string' ? req.query.date : '';
  if (!DATE_PATTERN.test(date)) {
    res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
    return;
  }

  try {
    const upstream = await fetch(
      `https://api.relisten.net/api/v2/artists/billy-strings/shows/${encodeURIComponent(date)}`,
      { headers: { Accept: 'application/json', 'User-Agent': 'StringsArchive/2.0' } }
    );
    if (upstream.ok) {
      const data = (await upstream.json()) as RelistenApiShowResponse;
      const { audioSources, archiveIdentifiers } = normalizeRelistenSources(data, date);
      res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
      res.status(200).json({
        found: audioSources.length > 0,
        date,
        audioSources,
        archiveIdentifiers,
        relistenUrl: `https://relisten.net/billy-strings/${date.replace(/-/g, '/')}`,
      });
      return;
    }
  } catch {
    // Relisten unavailable
  }

  res.status(200).json({
    found: false,
    date,
    audioSources: [],
    archiveIdentifiers: [],
    relistenUrl: `https://relisten.net/billy-strings/${date.replace(/-/g, '/')}`,
  });
}
