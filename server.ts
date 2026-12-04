import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { NUGS_CATALOG_BY_DATE } from './src/data/nugsCatalog';
import {
  isAllowedFetchMetaUrl,
  isAllowedGithubTarget,
  isValidDriveFileId,
} from './src/utils/serverSecurity';
import { normalizeRelistenSources, RelistenApiShowResponse } from './scripts/sync/relisten';
import { parseYouTubeChaptersFromText } from './scripts/sync/youtube-chapters';
import { parseBmfsdbSetlistHtml } from './scripts/sync/bmfsdb';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface CachedLookup {
  expiresAt: number;
  payload: unknown;
}

const lookupCache = new Map<string, CachedLookup>();
const CACHE_TTL_MS = 1000 * 60 * 30; // 30 minutes

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function fetchDriveRangeResponse(fileId: string, rangeHeader?: string): Promise<Response> {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; StringsArchiveStream/2.0)',
  };
  if (rangeHeader && /^bytes=\d*-\d*(,\s*\d*-\d*)*$/i.test(rangeHeader)) {
    headers.Range = rangeHeader;
  }

  // Primary direct usercontent endpoint supporting confirm=t and Range requests
  const primaryUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
    fileId
  )}&export=download&confirm=t`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(primaryUrl, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timeout);
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '1mb' }));

  /**
   * 1. Google Drive HTTP Range Proxy (/api/stream?id=DRIVE_FILE_ID)
   * Streams public Google Drive video files to native HTML5 <video> with full Range seeking.
   * Strictly validates Drive file ID to prevent arbitrary URL proxying.
   */
  app.get('/api/stream', async (req, res) => {
    const fileId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!isValidDriveFileId(fileId)) {
      res.status(400).json({ error: 'Invalid Google Drive file ID.' });
      return;
    }

    try {
      const upstream = await fetchDriveRangeResponse(fileId, req.headers.range);
      const contentType = upstream.headers.get('content-type') || '';

      // If Google Drive returns an HTML quota/virus interstitial instead of video bytes, return 502 so the player falls back cleanly to /preview iframe
      if (!upstream.ok || contentType.includes('text/html')) {
        res.status(502).json({
          error: 'Google Drive direct stream unavailable or quota-limited for this file.',
          fallback: 'preview',
        });
        return;
      }

      res.status(upstream.status);
      const passHeaders = [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'etag',
      ];
      for (const h of passHeaders) {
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

      const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      res.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(502).json({
          error: 'Unable to connect to Google Drive stream.',
          fallback: 'preview',
        });
      }
    }
  });

  /**
   * 2. Unauthenticated public Nugs catalog lookup by performanceDate (YYYY-MM-DD).
   * Returns nugsUrl: null when no verified release exists (never emits dead /search?q= URLs).
   */
  app.get('/api/nugs/date/:date', async (req, res) => {
    const { date } = req.params;
    if (!DATE_PATTERN.test(date)) {
      res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
      return;
    }

    const cacheKey = `nugs:${date}`;
    const cached = lookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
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

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);

      const upstream = await fetch(upstreamUrl.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'StringsArchive/2.0',
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      if (upstream.ok) {
        const data = (await upstream.json()) as {
          items?: Array<{
            id?: string | number;
            title?: string;
            performanceDate?: string;
            hasVideoOnDemand?: boolean;
            image?: { url?: string };
            venue?: { name?: string; city?: string; state?: string };
            artist?: { id?: string | number; name?: string; abbreviation?: string };
          }>;
        };

        const items = Array.isArray(data?.items) ? data.items : [];
        const match = items.find(
          (item) =>
            String(item?.artist?.id) === '1125' ||
            item?.artist?.abbreviation?.toLowerCase() === 'bstr' ||
            item?.artist?.name?.toLowerCase().includes('billy strings')
        );

        if (match && match.id) {
          const showId = String(match.id);
          const payload = {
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
          };
          lookupCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
          res.json(payload);
          return;
        }
      }
    } catch {
      // Upstream unavailable — fall back to static verified metadata below
    }

    if (staticEntry) {
      const payload = {
        found: true,
        source: 'static',
        date,
        nugsShowId: staticEntry.nugsShowId,
        hasVideoOnDemand: Boolean(staticEntry.hasVideoOnDemand),
        artworkUrl: staticEntry.artworkUrl ?? null,
        nugsUrl: `https://play.nugs.net/release/${encodeURIComponent(staticEntry.nugsShowId)}`,
      };
      res.json(payload);
      return;
    }

    res.json({
      found: false,
      source: 'none',
      date,
      nugsShowId: null,
      artworkUrl: null,
      nugsUrl: null,
    });
  });

  /**
   * 3. Live Relisten / Internet Archive taper audio & track durations lookup by date (YYYY-MM-DD).
   */
  app.get('/api/relisten/date/:date', async (req, res) => {
    const { date } = req.params;
    if (!DATE_PATTERN.test(date)) {
      res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
      return;
    }

    const cacheKey = `relisten:${date}`;
    const cached = lookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6500);
      const upstream = await fetch(
        `https://api.relisten.net/api/v2/artists/billy-strings/shows/${encodeURIComponent(date)}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'StringsArchive/2.0',
          },
          signal: controller.signal,
        }
      ).finally(() => clearTimeout(timeout));

      if (upstream.ok) {
        const data = (await upstream.json()) as RelistenApiShowResponse;
        const { audioSources, archiveIdentifiers } = normalizeRelistenSources(data, date);
        const payload = {
          found: audioSources.length > 0,
          date,
          audioSources,
          archiveIdentifiers,
          relistenUrl: `https://relisten.net/billy-strings/${date.replace(/-/g, '/')}`,
        };
        lookupCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
        res.json(payload);
        return;
      }
    } catch {
      // Relisten unavailable
    }

    res.json({
      found: false,
      date,
      audioSources: [],
      archiveIdentifiers: [],
      relistenUrl: `https://relisten.net/billy-strings/${date.replace(/-/g, '/')}`,
    });
  });

  /**
   * 4. Dev-only Auto-Fetch Preview (/api/dev/fetch-meta)
   * Fetches and parses allowlisted BMFSDB, Nugs, Relisten, or YouTube URLs/dates for Archive Studio.
   */
  app.post('/api/dev/fetch-meta', async (req, res) => {
    if (process.env.NODE_ENV === 'production' && process.env.VITE_ENABLE_DEV_STUDIO !== 'true') {
      res.status(403).json({ error: 'Dev Studio endpoints are disabled in production.' });
      return;
    }

    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const rawDate = typeof req.body?.date === 'string' ? req.body.date.trim() : '';

    // Allow fetching combined Relisten + Nugs preview directly by date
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
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        const r = await fetch(
          `https://api.relisten.net/api/v2/artists/billy-strings/shows/${encodeURIComponent(rawDate)}`,
          { headers: { Accept: 'application/json', 'User-Agent': 'StringsArchiveDev/2.0' }, signal: controller.signal }
        ).finally(() => clearTimeout(timeout));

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

      res.json({ ok: true, source: 'date_lookup', preview: result });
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
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(validatedUrl.toString(), {
        headers: { 'User-Agent': 'StringsArchiveDev/2.0' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      const text = await upstream.text();
      const host = validatedUrl.hostname.toLowerCase();

      if (host.includes('bmfsdb.com')) {
        const uuidMatch = validatedUrl.pathname.match(/\/setlist\/([a-f0-9-]{36})/i);
        const parsed = parseBmfsdbSetlistHtml(text, uuidMatch?.[1]);
        res.json({ ok: true, source: 'bmfsdb', preview: parsed });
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
        res.json({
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
            res.json({ ok: true, source: 'relisten', preview: { date: iso, ...normalized } });
            return;
          }
        }
      }

      if (host.includes('nugs.net')) {
        const releaseMatch = validatedUrl.pathname.match(/\/release\/(\d+)/);
        res.json({
          ok: true,
          source: 'nugs',
          preview: {
            nugsReleaseId: releaseMatch?.[1],
          },
        });
        return;
      }

      res.json({ ok: true, source: host, preview: {} });
    } catch (err) {
      res.status(502).json({
        error: `Could not fetch metadata preview: ${err instanceof Error ? err.message : 'Network error'}`,
      });
    }
  });

  /**
   * 5. Dev-only GitHub Commit Endpoint (/api/dev/github-push)
   * Commits data/overrides.json (or allowlisted year shard) to the non-production `dev` branch.
   * Requires DEV_ADMIN_SECRET (timing-safe checked) when configured on server.
   */
  app.post('/api/dev/github-push', async (req, res) => {
    if (process.env.NODE_ENV === 'production' && process.env.VITE_ENABLE_DEV_STUDIO !== 'true') {
      res.status(403).json({ error: 'GitHub push endpoint is disabled in production.' });
      return;
    }

    const expectedSecret = process.env.DEV_ADMIN_SECRET?.trim() || '';
    const providedSecret =
      (typeof req.headers['x-dev-admin-secret'] === 'string'
        ? req.headers['x-dev-admin-secret']
        : typeof req.body?.adminSecret === 'string'
        ? req.body.adminSecret
        : ''
      ).trim();

    if (expectedSecret && !timingSafeCompare(providedSecret, expectedSecret)) {
      res.status(401).json({ error: 'Invalid or missing DEV_ADMIN_SECRET.' });
      return;
    }

    const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath : 'data/overrides.json';
    const branch =
      typeof req.body?.branch === 'string' && req.body.branch.trim()
        ? req.body.branch.trim()
        : process.env.GITHUB_BRANCH || 'dev';
    const commitMessage =
      typeof req.body?.commitMessage === 'string' && req.body.commitMessage.trim()
        ? req.body.commitMessage.trim().slice(0, 160)
        : `chore(archive-studio): update ${filePath}`;
    const content = req.body?.content;

    const targetCheck = isAllowedGithubTarget(filePath, branch);
    if (!targetCheck.ok) {
      res.status(400).json({ error: targetCheck.reason });
      return;
    }

    if (content === undefined || content === null) {
      res.status(400).json({ error: 'Missing JSON content payload.' });
      return;
    }

    const serialized =
      typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;

    // Validate JSON syntax before committing
    try {
      JSON.parse(serialized);
    } catch {
      res.status(400).json({ error: 'Payload must be valid JSON.' });
      return;
    }

    const owner = (
      (typeof req.body?.owner === 'string' ? req.body.owner : '') ||
      process.env.GITHUB_OWNER ||
      ''
    ).trim();
    const repo = (
      (typeof req.body?.repo === 'string' ? req.body.repo : '') ||
      process.env.GITHUB_REPO ||
      ''
    ).trim();
    const token = (
      process.env.GITHUB_TOKEN ||
      (typeof req.headers['x-github-pat'] === 'string' ? req.headers['x-github-pat'] : '') ||
      ''
    ).trim();

    if (!owner || !repo || !token) {
      res.status(400).json({
        error:
          'GitHub push is not configured (set GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO in server env or provide an in-session PAT + owner/repo). Use "Download JSON Patch" as a local fallback.',
      });
      return;
    }

    const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repo
    )}/contents/${filePath
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;

    try {
      // 1. Fetch existing file SHA on target branch (if present)
      const getRes = await fetch(`${apiBase}?ref=${encodeURIComponent(branch)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'StringsArchiveStudio/2.0',
        },
      });
      let existingSha: string | undefined;
      if (getRes.ok) {
        const meta = (await getRes.json()) as { sha?: string };
        existingSha = meta.sha;
      }

      // 2. Commit updated JSON file to `dev` branch
      const putRes = await fetch(apiBase, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'StringsArchiveStudio/2.0',
        },
        body: JSON.stringify({
          message: commitMessage,
          content: Buffer.from(serialized, 'utf8').toString('base64'),
          branch,
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      });

      const putData = (await putRes.json()) as {
        message?: string;
        commit?: { sha?: string; html_url?: string };
      };

      if (!putRes.ok) {
        res.status(putRes.status).json({
          error: putData.message || 'GitHub API rejected commit.',
        });
        return;
      }

      res.json({
        ok: true,
        branch,
        filePath,
        commitSha: putData.commit?.sha,
        commitUrl: putData.commit?.html_url,
      });
    } catch (err) {
      res.status(502).json({
        error: `GitHub push failed: ${err instanceof Error ? err.message : 'Network error'}`,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StringsArchive server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
