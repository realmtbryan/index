import { GroupedShow, SetlistSet, Show, ShowEventType, ShowReview, SimilarShowMatch } from '../types';
import { getNugsMetadataForDate } from '../data/nugsCatalog';
import { getVideoInfo } from './video';

export type CollectionFilter =
  | 'video'
  | 'all'
  | 'youtube'
  | 'drive'
  | 'setlist'
  | 'none'
  | 'saved'
  | 'recent';

export type SortOrder = 'desc' | 'asc';

export interface YearSummary {
  year: number;
  total: number;
  videoCount: number;
  youtubeCount: number;
  driveCount: number;
  setlistCount: number;
  noVideoCount: number;
}

export interface CollectionYearCounts {
  allYearsCount: number;
  byYear: Record<number, number>;
  unitLabel: string;
}

export interface ArchiveStats {
  total: number;
  videoCount: number;
  youtubeCount: number;
  driveCount: number;
  setlistCount: number;
  noVideoCount: number;
  hiddenRecapCount: number;
  years: YearSummary[];
}

export interface FilterOptions {
  searchQuery: string;
  selectedYear: number | 'All';
  collection: CollectionFilter;
  sortOrder: SortOrder;
  savedIds: Set<string>;
  recentIds: string[];
  selectedSongs?: string[];
}

export interface SongIndexEntry {
  title: string;
  normalized: string;
  totalShows: number;
  playableShows: number;
}

const RECAP_OR_PROMO_PATTERN =
  /\((?:recap|clip|promo|preview|trailer|teaser|highlight|highlights)\)|\b(?:show recap|tour recap|livestream preview|subscriber livestream|set preview|promo video|official trailer|teaser clip)\b/i;

/**
 * Verified short tour recaps (1–3 min official recap videos mistagged as youtube),
 * single-song clips, and Nugs Subscriber Livestream opener previews (~17m promos)
 * that should be hidden globally so only full, best-viewable concerts appear.
 */
const KNOWN_RECAP_OR_PROMO_IDS = new Set([
  // 2026 Nugs Subscriber Livestream opener previews
  '2026-04-02-1489',
  '2026-10-03-extra',
  '2026-10-06-extra',
  '2026-10-23-extra',
  '2026-10-24-extra',
  '2026-10-30-extra',
  '2026-10-31-extra',
  // 2025 1–3 minute tour recap clips (mistagged as sourceType: 'youtube')
  '2025-08-12-1441',
  '2025-08-15-1442',
  '2025-08-16-1443',
  '2025-08-19-1444',
  '2025-08-19-1444-part-1',
  '2025-08-22-1446',
  '2025-08-23-1447',
  '2025-09-05-1448',
  '2025-09-11-1450',
  '2025-09-14-1452',
  // 2021 single-song clip paired with a recap entry
  '2021-07-12-extra-part-1',
]);

/**
 * Validate dynamic external URLs to ensure only safe http/https URLs are rendered in href/src.
 */
export function isSafeHttpUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Resolve show ID from either legacy `#show-{id}` hash permalinks or `?show={id}` query params.
 */
export function parseShowIdFromLocation(search: string, hash: string): string | null {
  try {
    if (hash && hash.startsWith('#show-')) {
      const fromHash = decodeURIComponent(hash.slice('#show-'.length)).trim();
      if (fromHash) return fromHash;
    }
  } catch {
    // Ignore malformed hash encoding
  }
  try {
    const fromQuery = new URLSearchParams(search).get('show')?.trim();
    if (fromQuery) return fromQuery;
  } catch {
    // Ignore malformed query string
  }
  return null;
}

/**
 * Parse YYYY cleanly from a show date string, falling back to numeric show.year.
 */
export function parseShowYear(dateStr: string, fallbackYear?: number): number {
  const match = String(dateStr || '').match(/^(\d{4})-/);
  if (match) {
    const y = Number(match[1]);
    if (Number.isFinite(y) && y >= 2000 && y <= 2100) return y;
  }
  return typeof fallbackYear === 'number' && Number.isFinite(fallbackYear) ? fallbackYear : 0;
}

/**
 * Infer a clean eventType badge from verified venue/notes strings when not explicitly specified.
 */
export function inferEventType(show: Pick<Show, 'venue' | 'notes' | 'eventType' | 'setlist'>): ShowEventType {
  if (show.eventType) return show.eventType;
  const text = `${show.venue} ${show.notes ?? ''}`.toLowerCase();
  if (/\b(radio|npr|tiny desk|kexp|paste studio|siriusxm|wmot|bbc|session|audiotree|jam in the van|sugarshack)\b/i.test(text)) {
    return 'radio_session';
  }
  if (/\b(festival|fest\b|bonnaroo|lollapalooza|telluride|merlefest|delfest|blue ox|hulaween|romp|lockn|newport folk|hardly strictly|railbird|bourbon & beyond|farm aid|outlaw music)\b/i.test(text)) {
    return 'festival';
  }
  if (/\b(concert film|documentary|movie|livestream film)\b/i.test(text)) {
    return 'concert_film';
  }
  if (/\b(partial|incomplete|set 1 only|set 2 only)\b/i.test(text)) {
    return 'partial';
  }
  return 'full_show';
}

export const EVENT_TYPE_LABELS: Record<ShowEventType, string> = {
  full_show: 'Full Show',
  festival: 'Festival',
  concert_film: 'Concert Film',
  radio_session: 'Radio / Studio Session',
  partial: 'Partial Recording',
};

/**
 * Globally identify recaps, clips, and promo/livestream-preview videos that should be hidden by default.
 */
export function isRecapOrPromo(show: Show): boolean {
  if (show.sourceType === 'recap') return true;
  if (KNOWN_RECAP_OR_PROMO_IDS.has(show.id)) return true;
  if (RECAP_OR_PROMO_PATTERN.test(show.venue)) return true;
  if (show.notes && RECAP_OR_PROMO_PATTERN.test(show.notes)) return true;
  return false;
}

export function formatLocation(show: Show): string {
  return [show.city, show.state, show.country && show.country !== 'USA' && show.country !== 'US' ? show.country : '']
    .filter(Boolean)
    .join(', ');
}

export function formatShowHeading(show: Show): string {
  return getBaseVenueName(show.venue);
}

export function formatShowFullTitle(show: Show): string {
  const loc = formatLocation(show);
  return `${show.artist} — ${show.date} — ${getBaseVenueName(show.venue)}${loc ? ` (${loc})` : ''}`;
}

export function formatReadableDate(dateStr: string): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const [year, month, day] = parts;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function dateToEpochDay(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return 0;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000);
}

/**
 * Parse pipe-separated setlist string into an array of clean song titles.
 */
export function parseSetlist(setlist?: string): string[] {
  if (!setlist) return [];
  return setlist
    .split('|')
    .map((song) => song.trim())
    .filter((song) => song.length > 0);
}

/**
 * Build structured SetlistSet[] from either explicit show.sets[] or flat show.setlist + trackSets/trackDurations.
 */
export function getStructuredSets(show: Show): SetlistSet[] {
  if (show.sets && show.sets.length > 0) {
    return show.sets;
  }

  const rawSongs = parseSetlist(show.setlist);
  if (rawSongs.length === 0) return [];

  const buckets = new Map<number, SetlistSet>();
  const getSetName = (num: number): string => {
    if (num === 4) return 'Encore';
    if (num === 5) return 'Encore 2';
    return `Set ${num}`;
  };

  const hasSetNumbers = Boolean(show.trackSets && show.trackSets.length > 0);

  rawSongs.forEach((rawTitle, idx) => {
    const segue = rawTitle.endsWith('>') || rawTitle.endsWith('->');
    const cleanTitle = rawTitle.replace(/\s*-?>\s*$/, '').trim();
    const setNum = hasSetNumbers ? show.trackSets![idx] || 1 : 1;
    let bucket = buckets.get(setNum);
    if (!bucket) {
      bucket = {
        name: hasSetNumbers ? getSetName(setNum) : 'Setlist',
        setNumber: setNum,
        songs: [],
      };
      buckets.set(setNum, bucket);
    }

    bucket.songs.push({
      position: idx + 1,
      title: cleanTitle,
      segue,
      durationSeconds: show.trackDurations?.[idx],
    });
  });

  return Array.from(buckets.values()).sort((a, b) => a.setNumber - b.setNumber);
}

/**
 * Flatten structured sets or raw setlist string into ordered song titles.
 */
export function getOrderedSongTitles(show: Show): string[] {
  if (show.sets && show.sets.length > 0) {
    return show.sets.flatMap((s) => s.songs.map((song) => song.title));
  }
  return parseSetlist(show.setlist);
}

/**
 * Parse legacy `//` or `|` delimited reviews string into ShowReview[] when reviewsList isn't populated.
 */
export function getShowReviews(show: Show): ShowReview[] {
  if (show.reviewsList && show.reviewsList.length > 0) {
    return show.reviewsList;
  }
  if (!show.reviews || !show.reviews.trim()) return [];

  const delimiter = show.reviews.includes(' // ') ? ' // ' : '|';
  return show.reviews
    .split(delimiter)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((text, idx) => ({
      id: `${show.id}-rev-${idx}`,
      text,
      source: 'archive' as const,
    }));
}

/**
 * Normalize a song title for reliable setlist overlap and multi-song filtering
 * (ignores punctuation, apostrophes, extra spaces, and case).
 */
export function normalizeSongTitle(song: string): string {
  return song
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NOISE_TRACKS = new Set(['tuning', 'intro', 'crowd', 'banter', 'encore break', 'set break']);

export function isMeaningfulSong(song: string): boolean {
  const norm = normalizeSongTitle(song);
  return norm.length > 0 && !NOISE_TRACKS.has(norm);
}

/**
 * Strip trailing "(Part N)" or "(Recap)" suffix from venue names to identify multi-part recordings
 * from the same performance.
 */
export function getBaseVenueName(venue: string): string {
  return venue
    .replace(/\s*\(Part\s+\d+\)\s*$/i, '')
    .replace(/\s*\(Recap\)\s*$/i, '')
    .trim();
}

export function extractPartNumber(venue: string): number {
  const match = venue.match(/\(Part\s+(\d+)\)/i);
  return match ? Number(match[1]) : 1;
}

export function getPartLabel(show: Show, siblingCount: number): string | null {
  const match = show.venue.match(/\(Part\s+(\d+)\)/i);
  if (match) return `Part ${match[1]}`;
  if (siblingCount > 1) return 'Part 1';
  return null;
}

export function getPerformanceGroupKey(show: Show): string {
  return `${show.date}::${getBaseVenueName(show.venue).toLowerCase()}`;
}

/**
 * Find all non-recap parts / videos recorded on the same date and base venue.
 */
export function getSameShowParts(shows: Show[], target: Show): Show[] {
  const baseVenue = getBaseVenueName(target.venue).toLowerCase();
  const matches = shows.filter(
    (s) =>
      !isRecapOrPromo(s) &&
      s.date === target.date &&
      getBaseVenueName(s.venue).toLowerCase() === baseVenue
  );
  if (matches.length <= 1) return [];
  return matches.sort((a, b) => {
    const partA = extractPartNumber(a.venue);
    const partB = extractPartNumber(b.venue);
    return partA - partB || a.id.localeCompare(b.id);
  });
}

/**
 * Resolve show poster URL using strict priority:
 * customPosterUrl -> posterUrl -> nugsArtworkUrl
 */
export function getShowPosterUrl(show: Show): string | null {
  const candidates = [show.customPosterUrl, show.posterUrl, show.nugsArtworkUrl];
  for (const url of candidates) {
    if (isSafeHttpUrl(url)) return url!.trim();
  }
  return null;
}

/**
 * Collapse split shows sharing the same date and base venue into unified GroupedShow cards,
 * globally filtering out recaps/promos by default and enriching with verified Nugs catalog metadata.
 */
export function groupShowsByPerformance(
  shows: Show[],
  includeRecaps = false
): GroupedShow[] {
  const buckets = new Map<string, Show[]>();

  for (const show of shows) {
    if (!includeRecaps && isRecapOrPromo(show)) continue;
    const key = getPerformanceGroupKey(show);
    const existing = buckets.get(key);
    if (existing) {
      existing.push(show);
    } else {
      buckets.set(key, [show]);
    }
  }

  const groups: GroupedShow[] = [];

  for (const [groupKey, rawParts] of buckets.entries()) {
    const sortedParts = [...rawParts].sort((a, b) => {
      const partA = extractPartNumber(a.venue);
      const partB = extractPartNumber(b.venue);
      return partA - partB || a.id.localeCompare(b.id);
    });

    const playableParts = sortedParts.filter((p) => getVideoInfo(p.directStreamUrl || p.videoUrl) !== null);
    const canonical = playableParts[0] ?? sortedParts[0];
    const displayVenue = getBaseVenueName(canonical.venue);
    const canonicalYear = parseShowYear(canonical.date, canonical.year);

    // Merge metadata from sibling parts so the unified card never loses setlist/notes/lineup
    const mergedSetlist =
      canonical.setlist || sortedParts.find((p) => p.setlist && p.setlist.trim())?.setlist;
    const mergedSets =
      canonical.sets || sortedParts.find((p) => p.sets && p.sets.length > 0)?.sets;
    const mergedNotes =
      canonical.notes || sortedParts.find((p) => p.notes && p.notes.trim())?.notes;
    const mergedBand =
      canonical.bandMembers || sortedParts.find((p) => p.bandMembers)?.bandMembers;
    const mergedReviews =
      canonical.reviews || sortedParts.find((p) => p.reviews)?.reviews;
    const mergedReviewsList =
      canonical.reviewsList || sortedParts.find((p) => p.reviewsList && p.reviewsList.length > 0)?.reviewsList;
    const mergedTiming =
      canonical.timing || sortedParts.find((p) => p.timing)?.timing;
    const mergedAudio =
      canonical.audioSources || sortedParts.find((p) => p.audioSources && p.audioSources.length > 0)?.audioSources;
    const mergedBmfsdb =
      canonical.bmfsdbUuid || sortedParts.find((p) => p.bmfsdbUuid)?.bmfsdbUuid;

    const nugs = getNugsMetadataForDate(canonical.date);
    const resolvedNugsId = canonical.nugsReleaseId || canonical.nugsShowId || nugs?.nugsShowId;

    const enrichedParts = sortedParts.map((part) => {
      const partNugsId = part.nugsReleaseId || part.nugsShowId || resolvedNugsId;
      const partArtwork = part.customPosterUrl || part.posterUrl || part.nugsArtworkUrl || nugs?.artworkUrl;
      return {
        ...part,
        year: parseShowYear(part.date, part.year || canonicalYear),
        eventType: inferEventType(part),
        setlist: part.setlist || mergedSetlist,
        sets: part.sets || mergedSets,
        notes: part.notes || mergedNotes,
        bandMembers: part.bandMembers || mergedBand,
        reviews: part.reviews || mergedReviews,
        reviewsList: part.reviewsList || mergedReviewsList,
        timing: part.timing || mergedTiming,
        audioSources: part.audioSources || mergedAudio,
        bmfsdbUuid: part.bmfsdbUuid || mergedBmfsdb,
        relistenDateSlug: part.relistenDateSlug || part.date,
        nugsReleaseId: partNugsId,
        nugsShowId: partNugsId,
        nugsArtworkUrl: part.nugsArtworkUrl || nugs?.artworkUrl,
        posterUrl: part.posterUrl || partArtwork,
        trackDurations: part.trackDurations || nugs?.trackDurations,
        trackSets: part.trackSets || nugs?.trackSets,
      };
    });

    const primaryShow =
      enrichedParts.find((p) => p.id === canonical.id) ?? enrichedParts[0];

    let hasYouTube = false;
    let hasDrive = false;
    for (const part of playableParts) {
      const info = getVideoInfo(part.directStreamUrl || part.videoUrl);
      if (info?.source === 'youtube') hasYouTube = true;
      if (info?.source === 'drive') hasDrive = true;
    }

    const hasExplicitChapters = Boolean(
      (primaryShow.trackDurations && primaryShow.trackDurations.length > 0) ||
        (primaryShow.sets &&
          primaryShow.sets.some((set) =>
            set.songs.some(
              (s) =>
                (typeof s.durationSeconds === 'number' && s.durationSeconds > 0) ||
                typeof s.videoTimestampSeconds === 'number'
            )
          )) ||
        (primaryShow.timing?.explicitTimestamps &&
          Object.keys(primaryShow.timing.explicitTimestamps).length > 0)
    );

    groups.push({
      groupKey,
      primaryShow,
      displayVenue,
      parts: enrichedParts,
      playablePartCount: playableParts.length,
      hasPlayableVideo: playableParts.length > 0,
      hasYouTube,
      hasDrive,
      hasChapters: hasExplicitChapters,
    });
  }

  return groups;
}

export function computeArchiveStats(shows: Show[]): ArchiveStats {
  const hiddenRecapCount = shows.filter((s) => isRecapOrPromo(s)).length;
  const groups = groupShowsByPerformance(shows, false);
  return computeGroupedArchiveStats(groups, hiddenRecapCount);
}

export function computeGroupedArchiveStats(
  groups: GroupedShow[],
  hiddenRecapCount = 0
): ArchiveStats {
  const yearMap = new Map<number, YearSummary>();
  let videoCount = 0;
  let youtubeCount = 0;
  let driveCount = 0;
  let setlistCount = 0;
  let noVideoCount = 0;

  for (const group of groups) {
    const show = group.primaryShow;
    const year = parseShowYear(show.date, show.year);
    if (!year) continue;

    let summary = yearMap.get(year);
    if (!summary) {
      summary = {
        year,
        total: 0,
        videoCount: 0,
        youtubeCount: 0,
        driveCount: 0,
        setlistCount: 0,
        noVideoCount: 0,
      };
      yearMap.set(year, summary);
    }

    summary.total += 1;
    if (group.hasPlayableVideo) {
      videoCount += 1;
      summary.videoCount += 1;
      if (group.hasYouTube) {
        youtubeCount += 1;
        summary.youtubeCount += 1;
      }
      if (group.hasDrive) {
        driveCount += 1;
        summary.driveCount += 1;
      }
    } else {
      noVideoCount += 1;
      summary.noVideoCount += 1;
    }

    const hasSetlist =
      Boolean(show.setlist && show.setlist.trim().length > 0) ||
      Boolean(show.sets && show.sets.some((s) => s.songs.length > 0));
    if (hasSetlist) {
      setlistCount += 1;
      summary.setlistCount += 1;
    }
  }

  const years = Array.from(yearMap.values()).sort((a, b) => b.year - a.year);

  return {
    total: groups.length,
    videoCount,
    youtubeCount,
    driveCount,
    setlistCount,
    noVideoCount,
    hiddenRecapCount,
    years,
  };
}

/**
 * Dynamically compute exact Tour Years counts for the currently active collection
 * so "All Years" ALWAYS equals the exact sum of the per-year rows across every tab
 * (Watchable, YouTube, Drive, With Setlist, Full Archive, Archive Only, Saved, Recent).
 */
export function computeCollectionYearCounts(
  groups: GroupedShow[],
  collection: CollectionFilter,
  savedIds: Set<string>,
  recentIds: string[]
): CollectionYearCounts {
  const byYear: Record<number, number> = {};
  let allYearsCount = 0;

  const unitLabelMap: Record<CollectionFilter, string> = {
    video: 'watchable',
    youtube: 'youtube',
    drive: 'drive',
    setlist: 'setlists',
    all: 'all',
    none: 'archive only',
    saved: 'saved',
    recent: 'recent',
  };

  if (collection === 'recent') {
    const byShowId = new Map<string, GroupedShow>();
    for (const g of groups) {
      for (const p of g.parts) byShowId.set(p.id, g);
    }
    const seen = new Set<string>();
    for (const id of recentIds) {
      const g = byShowId.get(id);
      if (!g || seen.has(g.groupKey)) continue;
      seen.add(g.groupKey);
      const y = parseShowYear(g.primaryShow.date, g.primaryShow.year);
      if (!y) continue;
      byYear[y] = (byYear[y] ?? 0) + 1;
      allYearsCount += 1;
    }
    return { allYearsCount, byYear, unitLabel: unitLabelMap[collection] };
  }

  for (const group of groups) {
    const show = group.primaryShow;
    const hasSetlist =
      Boolean(show.setlist && show.setlist.trim().length > 0) ||
      Boolean(show.sets && show.sets.some((s) => s.songs.length > 0));

    let included = false;
    switch (collection) {
      case 'video':
        included = group.hasPlayableVideo;
        break;
      case 'youtube':
        included = group.hasYouTube;
        break;
      case 'drive':
        included = group.hasDrive;
        break;
      case 'setlist':
        included = hasSetlist;
        break;
      case 'none':
        included = !group.hasPlayableVideo;
        break;
      case 'saved':
        included = group.parts.some((p) => savedIds.has(p.id));
        break;
      case 'all':
      default:
        included = true;
        break;
    }

    if (!included) continue;
    const y = parseShowYear(show.date, show.year);
    if (!y) continue;
    byYear[y] = (byYear[y] ?? 0) + 1;
    allYearsCount += 1;
  }

  return {
    allYearsCount,
    byYear,
    unitLabel: unitLabelMap[collection],
  };
}

export function matchesSearchQuery(show: Show, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  const tokens = q.split(/\s+/).filter(Boolean);
  const songsText =
    show.setlist ??
    (show.sets ? show.sets.flatMap((s) => s.songs.map((song) => song.title)).join(' ') : '');
  const haystack = [
    show.artist,
    show.date,
    String(parseShowYear(show.date, show.year)),
    getBaseVenueName(show.venue),
    show.venue,
    show.city,
    show.state,
    show.country ?? '',
    show.tour ?? '',
    songsText,
    show.notes ?? '',
    show.bandMembers ?? '',
  ]
    .join(' ')
    .toLowerCase();

  return tokens.every((token) => haystack.includes(token));
}

export function matchesSelectedSongs(show: Show, selectedSongs?: string[]): boolean {
  if (!selectedSongs || selectedSongs.length === 0) return true;
  const songs = getOrderedSongTitles(show);
  if (songs.length === 0) return false;

  const normalizedSet = new Set(songs.map(normalizeSongTitle));
  return selectedSongs.every((wanted) => {
    const normWanted = normalizeSongTitle(wanted);
    if (!normWanted) return true;
    if (normalizedSet.has(normWanted)) return true;
    for (const candidate of normalizedSet) {
      if (candidate.includes(normWanted)) return true;
    }
    return false;
  });
}

export function filterAndSortGroupedShows(
  groups: GroupedShow[],
  options: FilterOptions
): GroupedShow[] {
  const {
    searchQuery,
    selectedYear,
    collection,
    sortOrder,
    savedIds,
    recentIds,
    selectedSongs = [],
  } = options;

  const groupHasSaved = (g: GroupedShow) =>
    g.parts.some((p) => savedIds.has(p.id));

  if (collection === 'recent') {
    const byShowId = new Map<string, GroupedShow>();
    for (const g of groups) {
      for (const p of g.parts) {
        byShowId.set(p.id, g);
      }
    }
    const seenGroups = new Set<string>();
    const ordered: GroupedShow[] = [];
    for (const id of recentIds) {
      const g = byShowId.get(id);
      if (!g || seenGroups.has(g.groupKey)) continue;
      seenGroups.add(g.groupKey);
      const y = parseShowYear(g.primaryShow.date, g.primaryShow.year);
      if (selectedYear !== 'All' && y !== selectedYear) continue;
      if (!matchesSearchQuery(g.primaryShow, searchQuery)) continue;
      if (!matchesSelectedSongs(g.primaryShow, selectedSongs)) continue;
      ordered.push(g);
    }
    return ordered;
  }

  const filtered = groups.filter((group) => {
    const show = group.primaryShow;
    const y = parseShowYear(show.date, show.year);
    if (selectedYear !== 'All' && y !== selectedYear) return false;
    if (!matchesSearchQuery(show, searchQuery)) return false;
    if (!matchesSelectedSongs(show, selectedSongs)) return false;

    const hasSetlist =
      Boolean(show.setlist && show.setlist.trim().length > 0) ||
      Boolean(show.sets && show.sets.some((s) => s.songs.length > 0));

    switch (collection) {
      case 'video':
        return group.hasPlayableVideo;
      case 'youtube':
        return group.hasYouTube;
      case 'drive':
        return group.hasDrive;
      case 'setlist':
        return hasSetlist;
      case 'none':
        return !group.hasPlayableVideo;
      case 'saved':
        return groupHasSaved(group);
      case 'all':
      default:
        return true;
    }
  });

  return filtered.sort((a, b) => {
    const dateCmp = a.primaryShow.date.localeCompare(b.primaryShow.date);
    if (dateCmp !== 0) return sortOrder === 'asc' ? dateCmp : -dateCmp;
    return a.displayVenue.localeCompare(b.displayVenue);
  });
}

/**
 * Legacy-compatible flat helper that delegates to grouped filtering (recaps excluded).
 */
export function filterAndSortShows(shows: Show[], options: FilterOptions): Show[] {
  const groups = groupShowsByPerformance(shows, false);
  return filterAndSortGroupedShows(groups, options).map((g) => g.primaryShow);
}

/**
 * Count how many archive-only (no video) grouped shows also match the user's current
 * search, song filter, and year when browsing a video-only collection.
 */
export function countHiddenArchiveMatches(
  showsOrGroups: Show[] | GroupedShow[],
  searchQuery: string,
  selectedYear: number | 'All',
  collection: CollectionFilter,
  selectedSongs: string[] = []
): number {
  if (!searchQuery.trim() && selectedSongs.length === 0) return 0;
  if (
    collection === 'all' ||
    collection === 'none' ||
    collection === 'saved' ||
    collection === 'recent' ||
    collection === 'setlist'
  ) {
    return 0;
  }

  const groups: GroupedShow[] =
    showsOrGroups.length > 0 && 'groupKey' in showsOrGroups[0]
      ? (showsOrGroups as GroupedShow[])
      : groupShowsByPerformance(showsOrGroups as Show[], false);

  let count = 0;
  for (const group of groups) {
    if (group.hasPlayableVideo) continue;
    const y = parseShowYear(group.primaryShow.date, group.primaryShow.year);
    if (selectedYear !== 'All' && y !== selectedYear) continue;
    if (!matchesSearchQuery(group.primaryShow, searchQuery)) continue;
    if (!matchesSelectedSongs(group.primaryShow, selectedSongs)) continue;
    count += 1;
  }
  return count;
}

/**
 * Build a deduplicated song index across the archive for fast multi-song autocomplete.
 */
export function buildSongIndex(groups: GroupedShow[]): SongIndexEntry[] {
  const map = new Map<string, SongIndexEntry>();

  for (const group of groups) {
    const songs = getOrderedSongTitles(group.primaryShow);
    const seenInShow = new Set<string>();
    for (const rawSong of songs) {
      if (!isMeaningfulSong(rawSong)) continue;
      const norm = normalizeSongTitle(rawSong);
      if (seenInShow.has(norm)) continue;
      seenInShow.add(norm);

      const existing = map.get(norm);
      if (existing) {
        existing.totalShows += 1;
        if (group.hasPlayableVideo) existing.playableShows += 1;
      } else {
        map.set(norm, {
          title: rawSong,
          normalized: norm,
          totalShows: 1,
          playableShows: group.hasPlayableVideo ? 1 : 0,
        });
      }
    }
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      b.playableShows - a.playableShows ||
      b.totalShows - a.totalShows ||
      a.title.localeCompare(b.title)
  );
}

/**
 * Find playable, non-recap shows that share the most songs with the target show,
 * ranked by overlap count (then Jaccard similarity and date proximity).
 */
export function findSimilarShows(
  groups: GroupedShow[],
  targetShow: Show,
  limit = 16
): SimilarShowMatch[] {
  const targetSongs = getOrderedSongTitles(targetShow).filter(isMeaningfulSong);
  if (targetSongs.length === 0) return [];

  const targetKey = getPerformanceGroupKey(targetShow);
  const targetNormMap = new Map<string, string>();
  for (const s of targetSongs) {
    const norm = normalizeSongTitle(s);
    if (!targetNormMap.has(norm)) targetNormMap.set(norm, s);
  }

  const targetDay = dateToEpochDay(targetShow.date);
  const matches: SimilarShowMatch[] = [];

  for (const group of groups) {
    if (group.groupKey === targetKey) continue;
    if (!group.hasPlayableVideo) continue;

    const candidateSongs = getOrderedSongTitles(group.primaryShow).filter(isMeaningfulSong);
    if (candidateSongs.length === 0) continue;

    const candidateNorms = new Set(candidateSongs.map(normalizeSongTitle));
    const shared: string[] = [];

    for (const [norm, displayTitle] of targetNormMap.entries()) {
      if (candidateNorms.has(norm)) {
        shared.push(displayTitle);
      }
    }

    if (shared.length === 0) continue;

    const unionSize = targetNormMap.size + candidateNorms.size - shared.length;
    const similarityScore = unionSize > 0 ? shared.length / unionSize : 0;

    matches.push({
      group,
      overlapCount: shared.length,
      matchingSongs: shared,
      similarityScore,
    });
  }

  return matches
    .sort((a, b) => {
      if (b.overlapCount !== a.overlapCount) return b.overlapCount - a.overlapCount;
      if (b.similarityScore !== a.similarityScore) {
        return b.similarityScore - a.similarityScore;
      }
      const distA = Math.abs(dateToEpochDay(a.group.primaryShow.date) - targetDay);
      const distB = Math.abs(dateToEpochDay(b.group.primaryShow.date) - targetDay);
      return distA - distB;
    })
    .slice(0, limit);
}

/**
 * Build a clean, playable-only "Up Next" queue of distinct performances:
 * - Strictly excludes unplayable Archive-only entries and recaps
 * - Excludes sibling parts of the current show (handled in the player's Part Switcher)
 * - Orders logically: chronological tour neighbors (same year/closest dates) first,
 *   then setlist-similar playable shows, then remaining playable shows in the active list.
 */
export function getUpNextGroups(
  filteredGroups: GroupedShow[],
  allGroups: GroupedShow[],
  selectedShow: Show,
  limit = 20
): GroupedShow[] {
  const currentGroupKey = getPerformanceGroupKey(selectedShow);
  const seen = new Set<string>([currentGroupKey]);
  const result: GroupedShow[] = [];

  const pushPlayableUnique = (list: GroupedShow[]) => {
    for (const g of list) {
      if (result.length >= limit) break;
      if (!g.hasPlayableVideo) continue;
      if (isRecapOrPromo(g.primaryShow)) continue;
      if (seen.has(g.groupKey)) continue;
      seen.add(g.groupKey);
      result.push(g);
    }
  };

  const targetDay = dateToEpochDay(selectedShow.date);
  const targetYear = parseShowYear(selectedShow.date, selectedShow.year);

  // 1. Chronological tour neighbors from the same tour year (sorted by closest date proximity)
  const sameYearNeighbors = allGroups
    .filter(
      (g) =>
        g.hasPlayableVideo &&
        parseShowYear(g.primaryShow.date, g.primaryShow.year) === targetYear &&
        g.groupKey !== currentGroupKey
    )
    .sort((a, b) => {
      const distA = Math.abs(dateToEpochDay(a.primaryShow.date) - targetDay);
      const distB = Math.abs(dateToEpochDay(b.primaryShow.date) - targetDay);
      return distA - distB || a.primaryShow.date.localeCompare(b.primaryShow.date);
    })
    .slice(0, 10);
  pushPlayableUnique(sameYearNeighbors);

  // 2. Top setlist-similar playable shows (if current show has a setlist)
  const similar = findSimilarShows(allGroups, selectedShow, 8).map((m) => m.group);
  pushPlayableUnique(similar);

  // 3. Remaining playable shows from the active filtered view
  pushPlayableUnique(filteredGroups);

  // 4. Nearest chronological playable shows across adjacent years if queue is still short
  if (result.length < limit) {
    const nearestOverall = allGroups
      .filter((g) => g.hasPlayableVideo && !seen.has(g.groupKey))
      .sort((a, b) => {
        const distA = Math.abs(dateToEpochDay(a.primaryShow.date) - targetDay);
        const distB = Math.abs(dateToEpochDay(b.primaryShow.date) - targetDay);
        return distA - distB;
      });
    pushPlayableUnique(nearestOverall);
  }

  return result.slice(0, limit);
}

/**
 * Legacy-compatible Up Next helper returning flat playable Show[].
 */
export function getUpNextShows(
  pool: Show[],
  allShows: Show[],
  selectedShow: Show,
  limit = 20
): Show[] {
  const poolGroups = groupShowsByPerformance(pool, false);
  const allGroups = groupShowsByPerformance(allShows, false);
  return getUpNextGroups(poolGroups, allGroups, selectedShow, limit).map((g) => g.primaryShow);
}

/**
 * Pick a random playable, non-recap grouped show from the preferred pool, falling back to any playable show.
 */
export function pickRandomPlayableGroup(
  preferredPool: GroupedShow[],
  allGroups: GroupedShow[],
  excludeGroupKey?: string,
  rng: () => number = Math.random
): GroupedShow | null {
  const playablePreferred = preferredPool.filter(
    (g) => g.hasPlayableVideo && !isRecapOrPromo(g.primaryShow) && g.groupKey !== excludeGroupKey
  );
  const candidates =
    playablePreferred.length > 0
      ? playablePreferred
      : allGroups.filter(
          (g) => g.hasPlayableVideo && !isRecapOrPromo(g.primaryShow) && g.groupKey !== excludeGroupKey
        );

  if (candidates.length === 0) return null;
  const idx = Math.floor(rng() * candidates.length);
  return candidates[idx] ?? candidates[0];
}

export function pickRandomPlayableShow(
  preferredPool: Show[],
  allShows: Show[],
  excludeId?: string,
  rng: () => number = Math.random
): Show | null {
  const excludeShow = allShows.find((s) => s.id === excludeId);
  const excludeKey = excludeShow ? getPerformanceGroupKey(excludeShow) : undefined;
  const picked = pickRandomPlayableGroup(
    groupShowsByPerformance(preferredPool, false),
    groupShowsByPerformance(allShows, false),
    excludeKey,
    rng
  );
  return picked?.primaryShow ?? null;
}

/**
 * Compute per-song archive stats (total performances, date of first & most recent performance)
 * for the Setlist Stats / Gaps tab in the player.
 */
export function computeShowSongStats(
  allGroups: GroupedShow[],
  targetShow: Show
): Array<{
  title: string;
  totalPerformances: number;
  playablePerformances: number;
  gapBeforeShow: number | null;
  isDebut: boolean;
}> {
  const targetSongs = getOrderedSongTitles(targetShow);
  if (targetSongs.length === 0) return [];

  // Sort all performances chronologically once for exact gap calculation
  const chronological = [...allGroups].sort((a, b) =>
    a.primaryShow.date.localeCompare(b.primaryShow.date)
  );
  const targetKey = getPerformanceGroupKey(targetShow);
  const targetIdx = chronological.findIndex((g) => g.groupKey === targetKey);

  const songAppearances = new Map<
    string,
    { total: number; playable: number; priorIndices: number[] }
  >();

  chronological.forEach((group, idx) => {
    const titles = getOrderedSongTitles(group.primaryShow);
    const seen = new Set<string>();
    for (const t of titles) {
      const norm = normalizeSongTitle(t);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      let entry = songAppearances.get(norm);
      if (!entry) {
        entry = { total: 0, playable: 0, priorIndices: [] };
        songAppearances.set(norm, entry);
      }
      entry.total += 1;
      if (group.hasPlayableVideo) entry.playable += 1;
      if (targetIdx >= 0 && idx < targetIdx) {
        entry.priorIndices.push(idx);
      }
    }
  });

  return targetSongs.map((title) => {
    const norm = normalizeSongTitle(title);
    const stat = songAppearances.get(norm);
    const prior = stat?.priorIndices ?? [];
    const lastPriorIdx = prior.length > 0 ? prior[prior.length - 1] : -1;
    const gapBeforeShow =
      targetIdx >= 0 && lastPriorIdx >= 0 ? targetIdx - lastPriorIdx - 1 : null;
    const isDebut = targetIdx >= 0 && prior.length === 0 && (stat?.total ?? 0) > 0;

    return {
      title,
      totalPerformances: stat?.total ?? 0,
      playablePerformances: stat?.playable ?? 0,
      gapBeforeShow,
      isDebut,
    };
  });
}
