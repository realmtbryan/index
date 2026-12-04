import {
  OverridesFile,
  Show,
  ShowIndexEntry,
  ShowOverride,
  ShowsIndexFile,
  YearDetailShow,
  YearShardFile,
} from '../types';
import { getBaseVenueName, parseShowYear } from './shows';

const STAGED_OVERRIDES_KEY = 'strings_archive_dev_staged_overrides_v2';

const yearShardCache = new Map<number, YearShardFile>();
const inflightYears = new Map<number, Promise<YearShardFile | null>>();

/**
 * Pure merge enforcing canonical priority:
 * stagedOverride > repoOverride > baseShow (existing repo media > upstream synced metadata)
 */
export function mergeShowWithOverride(base: Show, override?: ShowOverride | null): Show {
  if (!override) return base;
  const merged: Show = {
    ...base,
    ...(override.artist !== undefined ? { artist: override.artist } : {}),
    ...(override.date !== undefined ? { date: override.date } : {}),
    ...(override.year !== undefined ? { year: override.year } : {}),
    ...(override.venue !== undefined ? { venue: override.venue } : {}),
    ...(override.city !== undefined ? { city: override.city } : {}),
    ...(override.state !== undefined ? { state: override.state } : {}),
    ...(override.country !== undefined ? { country: override.country } : {}),
    ...(override.tour !== undefined ? { tour: override.tour } : {}),
    ...(override.eventType !== undefined ? { eventType: override.eventType } : {}),
    ...(override.videoUrl !== undefined ? { videoUrl: override.videoUrl } : {}),
    ...(override.directStreamUrl !== undefined ? { directStreamUrl: override.directStreamUrl } : {}),
    ...(override.sourceType !== undefined ? { sourceType: override.sourceType } : {}),
    ...(override.customPosterUrl !== undefined ? { customPosterUrl: override.customPosterUrl } : {}),
    ...(override.posterUrl !== undefined ? { posterUrl: override.posterUrl } : {}),
    ...(override.nugsReleaseId !== undefined
      ? { nugsReleaseId: override.nugsReleaseId, nugsShowId: override.nugsReleaseId }
      : {}),
    ...(override.bmfsdbUuid !== undefined ? { bmfsdbUuid: override.bmfsdbUuid } : {}),
    ...(override.relistenDateSlug !== undefined
      ? { relistenDateSlug: override.relistenDateSlug }
      : {}),
    ...(override.archiveIdentifiers !== undefined
      ? { archiveIdentifiers: override.archiveIdentifiers }
      : {}),
    ...(override.notes !== undefined ? { notes: override.notes } : {}),
    ...(override.bandMembers !== undefined ? { bandMembers: override.bandMembers } : {}),
    ...(override.weather !== undefined ? { weather: override.weather } : {}),
    ...(override.moonPhase !== undefined ? { moonPhase: override.moonPhase } : {}),
    ...(override.bmfsdbRating !== undefined ? { bmfsdbRating: override.bmfsdbRating } : {}),
    ...(override.attendees !== undefined ? { attendees: override.attendees } : {}),
    ...(override.setlist !== undefined ? { setlist: override.setlist } : {}),
    ...(override.sets !== undefined ? { sets: override.sets } : {}),
    ...(override.timing !== undefined
      ? {
          timing: {
            ...(base.timing ?? { source: override.timing.source }),
            ...override.timing,
            setOffsetsSeconds: {
              ...(base.timing?.setOffsetsSeconds ?? {}),
              ...(override.timing.setOffsetsSeconds ?? {}),
            },
            explicitTimestamps: {
              ...(base.timing?.explicitTimestamps ?? {}),
              ...(override.timing.explicitTimestamps ?? {}),
            },
          },
        }
      : {}),
    ...(override.trackDurations !== undefined ? { trackDurations: override.trackDurations } : {}),
    ...(override.trackSets !== undefined ? { trackSets: override.trackSets } : {}),
    ...(override.reviewsList !== undefined ? { reviewsList: override.reviewsList } : {}),
    ...(override.audioSources !== undefined ? { audioSources: override.audioSources } : {}),
    ...(override.videoSources !== undefined ? { videoSources: override.videoSources } : {}),
  };
  return merged;
}

/**
 * Convert a ShowOverride representing a brand-new show into a full Show object.
 */
export function overrideToNewShow(override: ShowOverride): Show | null {
  if (!override.date || !override.venue) return null;
  const year = parseShowYear(override.date, override.year);
  return {
    id: override.id,
    artist: override.artist || 'Billy Strings',
    date: override.date,
    year,
    venue: override.venue,
    city: override.city || '',
    state: override.state || '',
    country: override.country,
    tour: override.tour,
    eventType: override.eventType ?? 'full_show',
    videoUrl: override.videoUrl,
    directStreamUrl: override.directStreamUrl,
    sourceType: override.sourceType,
    customPosterUrl: override.customPosterUrl,
    posterUrl: override.posterUrl,
    nugsReleaseId: override.nugsReleaseId,
    nugsShowId: override.nugsReleaseId,
    bmfsdbUuid: override.bmfsdbUuid,
    relistenDateSlug: override.relistenDateSlug || override.date,
    archiveIdentifiers: override.archiveIdentifiers,
    notes: override.notes,
    bandMembers: override.bandMembers,
    weather: override.weather,
    moonPhase: override.moonPhase,
    bmfsdbRating: override.bmfsdbRating,
    attendees: override.attendees,
    setlist: override.setlist,
    sets: override.sets,
    timing: override.timing,
    trackDurations: override.trackDurations,
    trackSets: override.trackSets,
    reviewsList: override.reviewsList,
    audioSources: override.audioSources,
    videoSources: override.videoSources,
  };
}

/**
 * Apply a map of overrides (e.g., repo overrides.json or Dev Studio staged edits) onto a Show[] list,
 * preserving every existing show and appending any newly added shows + multi-part entries.
 */
export function applyOverridesToCatalog(
  baseShows: Show[],
  overrides: Record<string, ShowOverride>
): Show[] {
  const overrideKeys = Object.keys(overrides);
  if (overrideKeys.length === 0) return baseShows;

  const existingIds = new Set<string>();
  const out: Show[] = [];

  for (const show of baseShows) {
    existingIds.add(show.id);
    const ov = overrides[show.id];
    out.push(ov ? mergeShowWithOverride(show, ov) : show);
  }

  for (const ov of Object.values(overrides)) {
    if (!existingIds.has(ov.id)) {
      const created = overrideToNewShow(ov);
      if (created) {
        out.push(created);
        existingIds.add(created.id);
      }
    }
    if (ov.parts && ov.parts.length > 1) {
      const baseVenue = getBaseVenueName(ov.venue || '');
      for (const part of ov.parts) {
        if (!existingIds.has(part.id) && ov.date) {
          out.push({
            id: part.id,
            artist: ov.artist || 'Billy Strings',
            date: ov.date,
            year: parseShowYear(ov.date, ov.year),
            venue: part.venue || baseVenue,
            city: ov.city || '',
            state: ov.state || '',
            videoUrl: part.videoUrl,
            sourceType: part.sourceType,
          });
          existingIds.add(part.id);
        }
      }
    }
  }

  return out;
}

/**
 * Load lightweight public/data/shows-index.json in the browser.
 */
export async function fetchShowsIndex(): Promise<ShowsIndexFile | null> {
  try {
    const res = await fetch('/data/shows-index.json');
    if (!res.ok) return null;
    const data = (await res.json()) as ShowsIndexFile;
    if (!data || !Array.isArray(data.shows)) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Convert ShowIndexEntry[] back into lightweight Show[] entries for instant grid rendering.
 */
export function indexEntriesToShows(entries: ShowIndexEntry[]): Show[] {
  const shows: Show[] = [];
  for (const entry of entries) {
    if (entry.parts && entry.parts.length > 1) {
      entry.parts.forEach((p, idx) => {
        shows.push({
          id: p.id,
          artist: entry.artist,
          date: entry.date,
          year: entry.year,
          venue: p.venue,
          city: entry.city,
          state: entry.state,
          country: entry.country,
          tour: entry.tour,
          eventType: entry.eventType,
          videoUrl: p.videoUrl,
          sourceType: p.sourceType,
          setlist: idx === 0 ? entry.setlist : undefined,
          nugsReleaseId: entry.nugsReleaseId,
          nugsShowId: entry.nugsReleaseId,
          bmfsdbUuid: entry.bmfsdbUuid,
          relistenDateSlug: entry.relistenDateSlug || entry.date,
          archiveIdentifiers: entry.archiveIdentifiers,
          posterUrl: entry.posterUrl,
        });
      });
    } else {
      shows.push({
        id: entry.id,
        artist: entry.artist,
        date: entry.date,
        year: entry.year,
        venue: entry.venue,
        city: entry.city,
        state: entry.state,
        country: entry.country,
        tour: entry.tour,
        eventType: entry.eventType,
        videoUrl: entry.videoUrl,
        sourceType: entry.sourceType,
        setlist: entry.setlist,
        nugsReleaseId: entry.nugsReleaseId,
        nugsShowId: entry.nugsReleaseId,
        bmfsdbUuid: entry.bmfsdbUuid,
        relistenDateSlug: entry.relistenDateSlug || entry.date,
        archiveIdentifiers: entry.archiveIdentifiers,
        posterUrl: entry.posterUrl,
      });
    }
  }
  return shows;
}

/**
 * Lazy-load & cache a single year detail shard from /data/years/{YYYY}.json.
 */
export async function fetchYearShard(year: number): Promise<YearShardFile | null> {
  if (!Number.isFinite(year) || year < 2000 || year > 2100) return null;
  const cached = yearShardCache.get(year);
  if (cached) return cached;

  const inflight = inflightYears.get(year);
  if (inflight) return inflight;

  const promise = fetch(`/data/years/${year}.json`)
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as YearShardFile;
      if (data && data.shows) {
        yearShardCache.set(year, data);
        return data;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflightYears.delete(year);
    });

  inflightYears.set(year, promise);
  return promise;
}

/**
 * Fetch detailed metadata for a specific show from its year shard.
 */
export async function fetchShowDetailFromShard(show: Show): Promise<YearDetailShow | null> {
  const year = parseShowYear(show.date, show.year);
  const shard = await fetchYearShard(year);
  if (!shard) return null;
  if (shard.shows[show.id]) return shard.shows[show.id];
  // Check if show.id is a secondary part of a multi-part show in this year shard
  for (const detail of Object.values(shard.shows)) {
    if (detail.parts?.some((p) => p.id === show.id)) {
      return detail;
    }
  }
  return null;
}

// --- Dev Studio Staged Overrides (localStorage only, never touches production when gated) ---

export function loadStagedOverrides(): Record<string, ShowOverride> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(STAGED_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, ShowOverride>;
  } catch {
    return {};
  }
}

export function persistStagedOverrides(
  overrides: Record<string, ShowOverride>
): Record<string, ShowOverride> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (Object.keys(overrides).length === 0) {
        window.localStorage.removeItem(STAGED_OVERRIDES_KEY);
      } else {
        window.localStorage.setItem(STAGED_OVERRIDES_KEY, JSON.stringify(overrides));
      }
    }
  } catch {
    // Ignore quota errors
  }
  return overrides;
}

export function buildOverridesJsonExport(
  stagedOverrides: Record<string, ShowOverride>,
  baseOverrides?: OverridesFile | null
): OverridesFile {
  return {
    version: 2,
    description:
      baseOverrides?.description ??
      'Protected manual archive layer. Merge priority: overrides.json > verified existing repo media > upstream synced metadata.',
    updatedAt: new Date().toISOString(),
    overrides: {
      ...(baseOverrides?.overrides ?? {}),
      ...stagedOverrides,
    },
  };
}
