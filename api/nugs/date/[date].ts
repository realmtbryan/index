import type { IncomingMessage, ServerResponse } from 'node:http';
import { NUGS_CATALOG_BY_DATE } from '../../../src/data/nugsCatalog';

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

  const staticEntry = NUGS_CATALOG_BY_DATE[date];

  try {
    const upstreamUrl = new URL('https://catalog.nugs.net/api/v1/releases');
    upstreamUrl.searchParams.set('limit', '50');
    upstreamUrl.searchParams.set('offset', '0');
    upstreamUrl.searchParams.set('performanceDate', date);
    upstreamUrl.searchParams.set('orderBy', 'date');
    upstreamUrl.searchParams.set('order', 'desc');

    const upstream = await fetch(upstreamUrl.toString(), {
      headers: { Accept: 'application/json', 'User-Agent': 'StringsArchive/2.0' },
    });

    if (upstream.ok) {
      const data = (await upstream.json()) as {
        items?: Array<{
          id?: string | number;
          title?: string;
          hasVideoOnDemand?: boolean;
          image?: { url?: string };
          venue?: { name?: string; city?: string; state?: string };
          artist?: { id?: string | number; name?: string; abbreviation?: string };
        }>;
      };
      const match = (data.items ?? []).find(
        (item) =>
          String(item?.artist?.id) === '1125' ||
          item?.artist?.abbreviation?.toLowerCase() === 'bstr' ||
          item?.artist?.name?.toLowerCase().includes('billy strings')
      );

      if (match?.id) {
        const showId = String(match.id);
        res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
        res.status(200).json({
          found: true,
          source: 'live',
          date,
          nugsShowId: showId,
          title: match.title ?? '',
          venue: match.venue?.name ?? '',
          city: match.venue?.city ?? '',
          state: match.venue?.state ?? '',
          hasVideoOnDemand: Boolean(match.hasVideoOnDemand),
          artworkUrl: match.image?.url
            ? `${match.image.url.split('?')[0]}?w=600&h=600`
            : staticEntry?.artworkUrl ?? null,
          nugsUrl: `https://play.nugs.net/release/${encodeURIComponent(showId)}`,
        });
        return;
      }
    }
  } catch {
    // Fall back to static verified metadata
  }

  if (staticEntry) {
    res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
    res.status(200).json({
      found: true,
      source: 'static',
      date,
      nugsShowId: staticEntry.nugsShowId,
      hasVideoOnDemand: Boolean(staticEntry.hasVideoOnDemand),
      artworkUrl: staticEntry.artworkUrl ?? null,
      nugsUrl: `https://play.nugs.net/release/${encodeURIComponent(staticEntry.nugsShowId)}`,
    });
    return;
  }

  res.status(200).json({
    found: false,
    source: 'none',
    date,
    nugsShowId: null,
    artworkUrl: null,
    nugsUrl: null,
  });
}
