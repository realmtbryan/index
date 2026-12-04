import type { IncomingMessage, ServerResponse } from 'node:http';
import { NUGS_CATALOG_BY_DATE } from '../../src/data/nugsCatalog';
import { isAllowedFetchMetaUrl } from '../../src/utils/serverSecurity';
import { normalizeRelistenSources, RelistenApiShowResponse } from '../../scripts/sync/relisten';
import { parseYouTubeChaptersFromText } from '../../scripts/sync/youtube-chapters';
import { parseBmfsdbSetlistHtml } from '../../scripts/sync/bmfsdb';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface VercelReq extends IncomingMessage {
  body?: Record<string, unknown>;
}

interface VercelRes extends ServerResponse {
  status: (code: number) => VercelRes;
  json: (data: unknown) => void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  if (process.env.VERCEL_ENV === 'production' && process.env.VITE_ENABLE_DEV_STUDIO !== 'true') {
    res.status(403).json({ error: 'Dev Studio endpoints are disabled in production.' });
    return;
  }

  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const rawDate = typeof req.body?.date === 'string' ? req.body.date.trim() : '';

  if (!rawUrl && DATE_PATTERN.test(rawDate)) {
    const result: Record<string, unknown> = { date: rawDate };
    const staticNugs = NUGS_CATALOG_BY_DATE[rawDate];
    if (staticNugs) {
      result.nugsReleaseId = staticNugs.nugsShowId;
      result.posterUrl = staticNugs.artworkUrl;
      if (staticNugs.trackDurations) result.trackDurations = staticNugs.trackDurations;
      if (staticNugs.trackSets) result.trackSets = staticNugs.trackSets;
    }

    try {
      const r = await fetch(
        `https://api.relisten.net/api/v2/artists/billy-strings/shows/${encodeURIComponent(rawDate)}`,
        { headers: { Accept: 'application/json', 'User-Agent': 'StringsArchiveDev/2.0' } }
      );
      if (r.ok) {
        const data = (await r.json()) as RelistenApiShowResponse;
        const { audioSources, archiveIdentifiers } = normalizeRelistenSources(data, rawDate);
        if (audioSources.length > 0) {
          result.audioSources = audioSources;
          result.archiveIdentifiers = archiveIdentifiers;
          result.relistenDateSlug = rawDate;
          if (!result.trackDurations && audioSources[0].tracks?.length) {
            result.trackDurations = audioSources[0].tracks.map((t) => t.durationSeconds);
          }
        }
      }
    } catch {
      // Ignore Relisten fetch timeout
    }

    res.status(200).json({ ok: true, source: 'date_lookup', preview: result });
    return;
  }

  const validatedUrl = isAllowedFetchMetaUrl(rawUrl);
  if (!validatedUrl) {
    res.status(400).json({
      error: 'URL must be an https link on bmfsdb.com, nugs.net, relisten.net, archive.org, or youtube.com.',
    });
    return;
  }

  try {
    const upstream = await fetch(validatedUrl.toString(), {
      headers: { 'User-Agent': 'StringsArchiveDev/2.0' },
    });
    const text = await upstream.text();
    const host = validatedUrl.hostname.toLowerCase();

    if (host.includes('bmfsdb.com')) {
      const uuidMatch = validatedUrl.pathname.match(/\/setlist\/([a-f0-9-]{36})/i);
      const parsed = parseBmfsdbSetlistHtml(text, uuidMatch?.[1]);
      res.status(200).json({ ok: true, source: 'bmfsdb', preview: parsed });
      return;
    }

    if (host.includes('youtube.com') || host === 'youtu.be') {
      const descMatch = text.match(/"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"/);
      const titleMatch = text.match(/<title>([^<]+)<\/title>/i);
      const desc = descMatch ? (JSON.parse(`"${descMatch[1]}"`) as string) : '';
      const chapters = parseYouTubeChaptersFromText(desc);
      const explicitTimestamps: Record<number, number> = {};
      chapters.forEach((ch, idx) => {
        explicitTimestamps[idx] = ch.startSeconds;
      });
      res.status(200).json({
        ok: true,
        source: 'youtube',
        preview: {
          title: titleMatch ? titleMatch[1].replace(/\s*-\s*YouTube$/i, '').trim() : undefined,
          chapters,
          explicitTimestamps: chapters.length > 0 ? explicitTimestamps : undefined,
          setlist: chapters.length > 0 ? chapters.map((c) => c.title).join(' | ') : undefined,
        },
      });
      return;
    }

    if (host.includes('relisten.net')) {
      const dateMatch = validatedUrl.pathname.match(/(\d{4})[/-](\d{2})[/-](\d{2})/);
      if (dateMatch) {
        const iso = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
        const apiRes = await fetch(
          `https://api.relisten.net/api/v2/artists/billy-strings/shows/${iso}`
        );
        if (apiRes.ok) {
          const json = (await apiRes.json()) as RelistenApiShowResponse;
          const normalized = normalizeRelistenSources(json, iso);
          res.status(200).json({ ok: true, source: 'relisten', preview: { date: iso, ...normalized } });
          return;
        }
      }
    }

    if (host.includes('nugs.net')) {
      const releaseMatch = validatedUrl.pathname.match(/\/release\/(\d+)/);
      res.status(200).json({ ok: true, source: 'nugs', preview: { nugsReleaseId: releaseMatch?.[1] } });
      return;
    }

    res.status(200).json({ ok: true, source: host, preview: {} });
  } catch (err) {
    res.status(502).json({
      error: `Could not fetch metadata preview: ${err instanceof Error ? err.message : 'Network error'}`,
    });
  }
}
