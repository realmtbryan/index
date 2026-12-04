import { SetlistSet, ShowReview, SongBadge, StructuredSong, YearDetailShow, YearShardFile } from '../../src/types';
import {
  getOverrides,
  mergeUpstreamMetadataSafely,
  politeFetchText,
  SyncCliOptions,
  SyncConnectorResult,
} from './common';

export interface ParsedBmfsdbSetlistPage {
  bmfsdbUuid?: string;
  date?: string;
  tour?: string;
  weather?: string;
  moonPhase?: string;
  bmfsdbRating?: number;
  attendees?: number;
  sets: SetlistSet[];
  reviews: ShowReview[];
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectBadge(text: string): { badge?: SongBadge; gapShows?: number } {
  const bustOut = text.match(/bust[-\s]?out!?\s*(\d+)\s*shows?/i);
  if (bustOut) {
    return { badge: 'Bust-Out', gapShows: Number(bustOut[1]) };
  }
  if (/\bFTP\b|first time played/i.test(text)) {
    return { badge: 'FTP' };
  }
  if (/\bOTP\b|only time played/i.test(text)) {
    return { badge: 'OTP' };
  }
  if (/\btease\b/i.test(text)) {
    return { badge: 'Tease' };
  }
  return {};
}

/**
 * Parse a BMFSDB `/setlist/{uuid}` HTML page into structured sets, weather, moon phase,
 * tour name, rating, attendees, and fan reviews.
 */
export function parseBmfsdbSetlistHtml(html: string, bmfsdbUuid?: string): ParsedBmfsdbSetlistPage {
  const result: ParsedBmfsdbSetlistPage = {
    bmfsdbUuid,
    sets: [],
    reviews: [],
  };

  const dateMatch = html.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (dateMatch) result.date = dateMatch[1];

  const tourMatch = html.match(/Tour[:\s]*<\/[^>]+>\s*<[^>]+>([^<]{3,120})</i);
  if (tourMatch) result.tour = stripTags(tourMatch[1]);

  const weatherMatch = html.match(/Weather[:\s]*<\/[^>]+>\s*<[^>]+>([^<]{2,120})</i);
  if (weatherMatch) result.weather = stripTags(weatherMatch[1]);

  const moonMatch = html.match(/Moon(?:\s+Phase)?[:\s]*<\/[^>]+>\s*<[^>]+>([^<]{2,80})</i);
  if (moonMatch) result.moonPhase = stripTags(moonMatch[1]);

  const ratingMatch = html.match(/(?:Avg(?:erage)?\s*Rating|Rating)[^\d]{0,30}(\d(?:\.\d{1,2})?)\s*\/\s*5/i);
  if (ratingMatch) {
    const r = Number(ratingMatch[1]);
    if (Number.isFinite(r) && r > 0 && r <= 5) result.bmfsdbRating = r;
  }

  const attendeesMatch = html.match(/(\d{1,5})\s*(?:attendees|attended|I Was There)/i);
  if (attendeesMatch) {
    const a = Number(attendeesMatch[1]);
    if (Number.isFinite(a) && a > 0) result.attendees = a;
  }

  // Extract Set headings and song links (`/song/{uuid}`)
  const sectionPattern =
    /(Set\s*[123]|Encore\s*2?|Soundcheck)[\s\S]*?(?=(?:Set\s*[123]|Encore\s*2?|Show Notes|Reviews|<\/section>|$))/gi;
  let globalPos = 1;
  let match: RegExpExecArray | null;

  while ((match = sectionPattern.exec(html)) !== null) {
    const rawHeader = stripTags(match[1]);
    const block = match[0];
    const setNumber = /encore\s*2/i.test(rawHeader)
      ? 5
      : /encore/i.test(rawHeader)
      ? 4
      : /set\s*3/i.test(rawHeader)
      ? 3
      : /set\s*2/i.test(rawHeader)
      ? 2
      : 1;

    const songs: StructuredSong[] = [];
    const songLinkPattern = /<a[^>]+href="[^"]*\/song\/([a-zA-Z0-9-]+)"[^>]*>([\s\S]*?)<\/a>([^<]{0,120})/gi;
    let songMatch: RegExpExecArray | null;

    while ((songMatch = songLinkPattern.exec(block)) !== null) {
      const songUuid = songMatch[1];
      const title = stripTags(songMatch[2]);
      const trailing = stripTags(songMatch[3] || '');
      if (!title) continue;

      const segue = /^>|^->/.test(trailing);
      const { badge, gapShows } = detectBadge(trailing);
      const coverMatch = trailing.match(/\(([^)]{2,60})\)/);

      songs.push({
        position: globalPos++,
        title,
        bmfsdbSongUuid: songUuid,
        segue,
        badge,
        gapShows,
        originalArtist: coverMatch ? coverMatch[1] : undefined,
      });
    }

    if (songs.length > 0) {
      result.sets.push({
        name: rawHeader,
        setNumber,
        songs,
      });
    }
  }

  return result;
}

/**
 * Extract `/setlist/{uuid}` links and date mappings from a BMFSDB Livewire index page.
 */
export function extractBmfsdbIndexLinks(html: string): Array<{ date: string; uuid: string }> {
  const found: Array<{ date: string; uuid: string }> = [];
  const seen = new Set<string>();
  const linkRegex = /href="https?:\/\/(?:www\.)?bmfsdb\.com\/setlist\/([a-f0-9-]{36})"[\s\S]{0,400}?(20\d{2}-\d{2}-\d{2})/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(html)) !== null) {
    const uuid = m[1];
    const date = m[2];
    if (!seen.has(uuid)) {
      seen.add(uuid);
      found.push({ date, uuid });
    }
  }
  return found;
}

export async function runBmfsdbSync(
  shards: Map<number, YearShardFile>,
  opts: SyncCliOptions
): Promise<SyncConnectorResult> {
  const overrides = getOverrides();
  const res: SyncConnectorResult = {
    connector: 'bmfsdb',
    processed: 0,
    updated: 0,
    added: 0,
    skipped: 0,
    errors: [],
    diffs: [],
  };

  // Collect shows that already have a bmfsdbUuid, plus optionally crawl index pages
  const targets: YearDetailShow[] = [];
  for (const shard of shards.values()) {
    for (const show of Object.values(shard.shows)) {
      if (opts.year && show.year !== opts.year) continue;
      targets.push(show);
    }
  }

  // First try fetching the BMFSDB setlists index page to map dates -> bmfsdbUuid
  const dateToUuid = new Map<string, string>();
  try {
    const maxPages = opts.limit ? Math.min(3, Math.ceil(opts.limit / 15)) : 2;
    for (let page = 1; page <= maxPages; page += 1) {
      const pageUrl = `https://bmfsdb.com/setlists?page=${page}`;
      const fetched = await politeFetchText(pageUrl, {
        namespace: 'bmfsdb-index',
        useCache: opts.useCache,
        delayMs: opts.delayMs,
      });
      if (fetched.status !== 200) {
        res.errors.push(`BMFSDB index page ${page} returned HTTP ${fetched.status}`);
        break;
      }
      for (const link of extractBmfsdbIndexLinks(fetched.text)) {
        if (!dateToUuid.has(link.date)) {
          dateToUuid.set(link.date, link.uuid);
        }
      }
    }
  } catch (err) {
    res.errors.push(`BMFSDB index crawl failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  let count = 0;
  for (const show of targets) {
    const uuid = show.bmfsdbUuid || dateToUuid.get(show.date);
    if (!uuid) {
      res.skipped += 1;
      continue;
    }
    if (opts.limit && count >= opts.limit) break;
    count += 1;
    res.processed += 1;

    try {
      const url = `https://bmfsdb.com/setlist/${encodeURIComponent(uuid)}`;
      const fetched = await politeFetchText(url, {
        namespace: 'bmfsdb-setlist',
        useCache: opts.useCache,
        delayMs: opts.delayMs,
      });
      if (fetched.status !== 200) {
        res.errors.push(`${show.date} (${uuid}): HTTP ${fetched.status}`);
        continue;
      }

      const parsed = parseBmfsdbSetlistHtml(fetched.text, uuid);
      const patch: Partial<YearDetailShow> = {
        bmfsdbUuid: uuid,
        ...(parsed.tour ? { tour: parsed.tour } : {}),
        ...(parsed.weather ? { weather: parsed.weather } : {}),
        ...(parsed.moonPhase ? { moonPhase: parsed.moonPhase } : {}),
        ...(parsed.bmfsdbRating ? { bmfsdbRating: parsed.bmfsdbRating } : {}),
        ...(parsed.attendees ? { attendees: parsed.attendees } : {}),
        ...(parsed.sets.length > 0 ? { sets: parsed.sets } : {}),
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
          source: 'bmfsdb',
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
