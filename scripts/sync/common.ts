import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  OverridesFile,
  ShowIndexEntry,
  ShowsIndexFile,
  YearDetailShow,
  YearShardFile,
} from '../../src/types';
import { applyOverrideToShow, loadOverridesFile } from '../migrate-sharded';
import { getOrderedSongTitles, getShowPosterUrl, inferEventType, parseShowYear } from '../../src/utils/shows';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const PUBLIC_DATA_DIR = path.join(REPO_ROOT, 'public', 'data');
export const YEARS_DIR = path.join(PUBLIC_DATA_DIR, 'years');
export const CACHE_DIR = path.join(REPO_ROOT, '.cache', 'sync');

export interface SyncCliOptions {
  source: 'all' | 'bmfsdb' | 'nugs' | 'relisten' | 'youtube' | 'csv';
  year?: number;
  dryRun: boolean;
  limit?: number;
  file?: string;
  useCache: boolean;
  delayMs: number;
}

export interface SyncDiffEntry {
  showId: string;
  date: string;
  venue: string;
  source: string;
  action: 'updated' | 'added' | 'skipped_override';
  fieldsChanged: string[];
}

export interface SyncConnectorResult {
  connector: string;
  processed: number;
  updated: number;
  added: number;
  skipped: number;
  errors: string[];
  diffs: SyncDiffEntry[];
}

export function parseCliOptions(argv: string[]): SyncCliOptions {
  const opts: SyncCliOptions = {
    source: 'all',
    dryRun: false,
    useCache: true,
    delayMs: 350,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--no-cache') {
      opts.useCache = false;
    } else if (arg.startsWith('--source=')) {
      const val = arg.slice('--source='.length).toLowerCase();
      if (['all', 'bmfsdb', 'nugs', 'relisten', 'youtube', 'csv'].includes(val)) {
        opts.source = val as SyncCliOptions['source'];
      }
    } else if (arg.startsWith('--year=')) {
      const y = Number(arg.slice('--year='.length));
      if (Number.isFinite(y) && y >= 2000 && y <= 2100) opts.year = y;
    } else if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length));
      if (Number.isFinite(n) && n > 0) opts.limit = Math.floor(n);
    } else if (arg.startsWith('--delay=')) {
      const n = Number(arg.slice('--delay='.length));
      if (Number.isFinite(n) && n >= 0) opts.delayMs = Math.floor(n);
    } else if (arg.startsWith('--file=')) {
      opts.file = arg.slice('--file='.length);
    }
  }

  return opts;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCachePath(namespace: string, key: string): string {
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const safe = key.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48);
  return path.join(CACHE_DIR, namespace, `${safe}-${hash}.cache`);
}

export async function politeFetchText(
  url: string,
  options: {
    namespace: string;
    useCache: boolean;
    delayMs?: number;
    ttlMs?: number;
    headers?: Record<string, string>;
    timeoutMs?: number;
  }
): Promise<{ status: number; text: string; fromCache: boolean }> {
  const cacheFile = getCachePath(options.namespace, url);
  const ttlMs = options.ttlMs ?? 1000 * 60 * 60 * 24; // 24 hours default cache

  if (options.useCache && fs.existsSync(cacheFile)) {
    const stat = fs.statSync(cacheFile);
    if (Date.now() - stat.mtimeMs < ttlMs) {
      return {
        status: 200,
        text: fs.readFileSync(cacheFile, 'utf8'),
        fromCache: true,
      };
    }
  }

  if (options.delayMs && options.delayMs > 0) {
    await sleep(options.delayMs);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 12000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'StringsArchiveSync/2.0 (polite archive reconciliation)',
        Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
        ...(options.headers ?? {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    if (res.ok && options.useCache) {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, text, 'utf8');
    }
    return { status: res.status, text, fromCache: false };
  } finally {
    clearTimeout(timeout);
  }
}

export function loadAllYearShards(targetYear?: number): Map<number, YearShardFile> {
  const shards = new Map<number, YearShardFile>();
  if (!fs.existsSync(YEARS_DIR)) return shards;

  const files = fs.readdirSync(YEARS_DIR).filter((f) => /^\d{4}\.json$/.test(f));
  for (const file of files) {
    const year = Number(file.replace('.json', ''));
    if (targetYear && year !== targetYear) continue;
    const raw = fs.readFileSync(path.join(YEARS_DIR, file), 'utf8');
    shards.set(year, JSON.parse(raw) as YearShardFile);
  }
  return shards;
}

/**
 * Safely merge upstream metadata into an existing YearDetailShow WITHOUT overwriting:
 * 1) Any field explicitly protected in data/overrides.json
 * 2) Existing verified videoUrl / parts / Drive / YouTube media links
 */
export function mergeUpstreamMetadataSafely(
  existing: YearDetailShow,
  patch: Partial<YearDetailShow>,
  overridesFile: OverridesFile
): { merged: YearDetailShow; fieldsChanged: string[] } {
  const manualOverride = overridesFile.overrides[existing.id];
  const protectedKeys = new Set<string>(
    manualOverride ? Object.keys(manualOverride) : []
  );
  // Always protect existing curated media fields from automated upstream overwrite
  const alwaysPreserveMedia = new Set(['videoUrl', 'directStreamUrl', 'parts', 'videoSources']);

  const merged: YearDetailShow = { ...existing };
  const fieldsChanged: string[] = [];

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) continue;
    if (protectedKeys.has(key)) continue;
    if (alwaysPreserveMedia.has(key) && (existing as unknown as Record<string, unknown>)[key]) {
      continue;
    }

    const prev = (existing as unknown as Record<string, unknown>)[key];
    const prevJson = JSON.stringify(prev ?? null);
    const nextJson = JSON.stringify(value);
    if (prevJson !== nextJson) {
      (merged as unknown as Record<string, unknown>)[key] = value;
      fieldsChanged.push(key);
    }
  }

  // Re-apply manual override last so overrides.json always wins
  const finalShow = manualOverride
    ? ({
        ...merged,
        ...applyOverrideToShow(merged, manualOverride),
      } as YearDetailShow)
    : merged;

  return { merged: finalShow, fieldsChanged };
}

/**
 * Persist updated year shards and rebuild public/data/shows-index.json atomically.
 */
export function saveShardsAndRebuildIndex(
  shards: Map<number, YearShardFile>,
  dryRun: boolean
): void {
  if (dryRun) {
    console.log('[sync] Dry run enabled — skipping disk writes.');
    return;
  }

  const now = new Date().toISOString();
  fs.mkdirSync(YEARS_DIR, { recursive: true });

  // Write modified shards
  for (const [year, shard] of shards.entries()) {
    shard.generatedAt = now;
    fs.writeFileSync(
      path.join(YEARS_DIR, `${year}.json`),
      JSON.stringify(shard, null, 2),
      'utf8'
    );
  }

  // Rebuild shows-index.json from ALL year shards on disk so partial --year syncs keep the full catalog intact
  const allDiskShards = loadAllYearShards();
  const entries: ShowIndexEntry[] = [];
  let hiddenRecapCount = 0;
  const indexPath = path.join(PUBLIC_DATA_DIR, 'shows-index.json');
  if (fs.existsSync(indexPath)) {
    try {
      const prevIdx = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as ShowsIndexFile;
      hiddenRecapCount = prevIdx.hiddenRecapCount ?? 0;
    } catch {
      // Ignore
    }
  }

  for (const shard of allDiskShards.values()) {
    for (const detail of Object.values(shard.shows)) {
      const parts = detail.parts && detail.parts.length > 0 ? detail.parts : [detail];
      const playableParts = parts.filter((p) => Boolean(p.directStreamUrl || p.videoUrl));
      const hasYouTube = playableParts.some((p) =>
        (p.directStreamUrl || p.videoUrl || '').includes('youtu')
      );
      const hasDrive = playableParts.some((p) =>
        (p.directStreamUrl || p.videoUrl || '').includes('drive.google.com')
      );
      const songs = getOrderedSongTitles(detail);
      const hasChapters = Boolean(
        (detail.trackDurations && detail.trackDurations.length > 0) ||
          (detail.sets &&
            detail.sets.some((s) =>
              s.songs.some((song) => typeof song.durationSeconds === 'number' && song.durationSeconds > 0)
            )) ||
          (detail.timing?.explicitTimestamps &&
            Object.keys(detail.timing.explicitTimestamps).length > 0)
      );

      entries.push({
        id: detail.id,
        artist: detail.artist,
        date: detail.date,
        year: parseShowYear(detail.date, detail.year),
        venue: detail.displayVenue || detail.venue,
        city: detail.city,
        state: detail.state,
        country: detail.country,
        tour: detail.tour,
        eventType: inferEventType(detail),
        videoUrl: detail.directStreamUrl || detail.videoUrl,
        sourceType: detail.sourceType === 'recap' ? undefined : detail.sourceType,
        hasYouTube,
        hasDrive,
        hasPlayableVideo: playableParts.length > 0,
        playablePartCount: playableParts.length,
        partIds: parts.length > 1 ? parts.map((p) => p.id) : undefined,
        parts:
          parts.length > 1
            ? parts.map((p) => ({
                id: p.id,
                venue: p.venue,
                videoUrl: p.directStreamUrl || p.videoUrl,
                sourceType: p.sourceType === 'recap' ? undefined : p.sourceType,
              }))
            : undefined,
        hasSetlist: songs.length > 0,
        songCount: songs.length,
        setlist: detail.setlist || (songs.length > 0 ? songs.join(' | ') : undefined),
        nugsReleaseId: detail.nugsReleaseId || detail.nugsShowId,
        bmfsdbUuid: detail.bmfsdbUuid,
        relistenDateSlug: detail.relistenDateSlug || detail.date,
        archiveIdentifiers: detail.archiveIdentifiers,
        posterUrl: getShowPosterUrl(detail) ?? undefined,
        hasChapters,
        timingSource: detail.timing?.source,
      });
    }
  }

  entries.sort((a, b) => b.date.localeCompare(a.date) || a.venue.localeCompare(b.venue));

  const nextIndex: ShowsIndexFile = {
    version: 2,
    generatedAt: now,
    totalShows: entries.length,
    hiddenRecapCount,
    shows: entries,
  };

  fs.writeFileSync(indexPath, JSON.stringify(nextIndex), 'utf8');
  console.log(`[sync] Saved shards and rebuilt public/data/shows-index.json (${entries.length} shows).`);
}

export function getOverrides(): OverridesFile {
  return loadOverridesFile();
}
