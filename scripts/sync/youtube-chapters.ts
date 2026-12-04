import { YearDetailShow, YearShardFile } from '../../src/types';
import { getVideoInfo } from '../../src/utils/video';
import { parseDurationString } from '../../src/utils/chapters';
import {
  getOverrides,
  mergeUpstreamMetadataSafely,
  politeFetchText,
  SyncCliOptions,
  SyncConnectorResult,
} from './common';

export interface ParsedYouTubeChapter {
  startSeconds: number;
  title: string;
}

/**
 * Parse native YouTube chapter timestamps from video description lines, e.g.:
 * "0:00 Intro", "01:24 Dust In A Baggie", "1:12:45 Turmoil & Tinfoil"
 */
export function parseYouTubeChaptersFromText(description: string): ParsedYouTubeChapter[] {
  const chapters: ParsedYouTubeChapter[] = [];
  const lines = description.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Leading timestamp: "00:00 Title" or "1:04:12 - Title"
    const leadMatch = line.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—|:.]?\s+(.+)$/);
    if (leadMatch) {
      const secs = parseDurationString(leadMatch[1]);
      if (secs !== null) {
        chapters.push({ startSeconds: secs, title: leadMatch[2].trim() });
        continue;
      }
    }

    // Trailing timestamp: "Title 1:04:12"
    const trailMatch = line.match(/^(.+?)\s+[-–—|]?\s*(\d{1,2}:\d{2}(?::\d{2})?)$/);
    if (trailMatch) {
      const secs = parseDurationString(trailMatch[2]);
      if (secs !== null) {
        chapters.push({ startSeconds: secs, title: trailMatch[1].trim() });
      }
    }
  }

  // Must be monotonically increasing and at least 3 chapters to be treated as real YouTube chapters
  const sorted = chapters.sort((a, b) => a.startSeconds - b.startSeconds);
  const deduped: ParsedYouTubeChapter[] = [];
  for (const ch of sorted) {
    if (deduped.length === 0 || ch.startSeconds > deduped[deduped.length - 1].startSeconds) {
      deduped.push(ch);
    }
  }

  return deduped.length >= 3 ? deduped : [];
}

/**
 * Extract video description string from a YouTube watch page's embedded ytInitialPlayerResponse JSON.
 */
function extractShortDescriptionFromHtml(html: string): string | null {
  const match = html.match(/"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return null;
  }
}

export async function runYouTubeChaptersSync(
  shards: Map<number, YearShardFile>,
  opts: SyncCliOptions
): Promise<SyncConnectorResult> {
  const overrides = getOverrides();
  const res: SyncConnectorResult = {
    connector: 'youtube',
    processed: 0,
    updated: 0,
    added: 0,
    skipped: 0,
    errors: [],
    diffs: [],
  };

  const targets: YearDetailShow[] = [];
  for (const shard of shards.values()) {
    for (const show of Object.values(shard.shows)) {
      if (opts.year && show.year !== opts.year) continue;
      const info = getVideoInfo(show.videoUrl);
      if (info?.source === 'youtube') {
        targets.push(show);
      }
    }
  }

  const slice = opts.limit ? targets.slice(0, opts.limit) : targets;

  for (const show of slice) {
    const info = getVideoInfo(show.videoUrl);
    if (!info || info.source !== 'youtube') continue;
    res.processed += 1;

    try {
      const fetched = await politeFetchText(`https://www.youtube.com/watch?v=${encodeURIComponent(info.id)}`, {
        namespace: 'youtube-watch',
        useCache: opts.useCache,
        delayMs: Math.max(500, opts.delayMs),
      });

      if (fetched.status !== 200) {
        res.errors.push(`${show.date} (${info.id}): HTTP ${fetched.status}`);
        continue;
      }

      const description = extractShortDescriptionFromHtml(fetched.text);
      if (!description) {
        res.skipped += 1;
        continue;
      }

      const parsedChapters = parseYouTubeChaptersFromText(description);
      if (parsedChapters.length === 0) {
        res.skipped += 1;
        continue;
      }

      const explicitTimestamps: Record<number, number> = {};
      parsedChapters.forEach((ch, idx) => {
        explicitTimestamps[idx] = ch.startSeconds;
      });

      const patch: Partial<YearDetailShow> = {
        timing: {
          source: 'verified_chapters',
          sourceLabel: 'YouTube Chapters',
          explicitTimestamps,
        },
        ...(!show.setlist
          ? { setlist: parsedChapters.map((c) => c.title).join(' | ') }
          : {}),
      };

      const { merged, fieldsChanged } = mergeUpstreamMetadataSafely(show, patch, overrides);
      if (fieldsChanged.length > 0) {
        const shard = shards.get(show.year);
        if (shard) shard.shows[show.id] = merged;
        res.updated += 1;
        res.diffs.push({
          showId: show.id,
          date: show.date,
          venue: show.displayVenue,
          source: 'youtube',
          action: 'updated',
          fieldsChanged,
        });
      }
    } catch (err) {
      res.errors.push(`${show.date}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return res;
}
