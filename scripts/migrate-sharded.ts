import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHOWS } from '../src/data/shows';
import {
  OverridesFile,
  Show,
  ShowIndexEntry,
  ShowOverride,
  ShowsIndexFile,
  VideoPart,
  VideoSource,
  YearDetailShow,
  YearShardFile,
} from '../src/types';
import {
  getBaseVenueName,
  getOrderedSongTitles,
  getPartLabel,
  getShowPosterUrl,
  getShowReviews,
  getStructuredSets,
  groupShowsByPerformance,
  inferEventType,
  isRecapOrPromo,
  parseShowYear,
} from '../src/utils/shows';
import { getVideoInfo } from '../src/utils/video';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const OVERRIDES_PATH = path.join(ROOT, 'data', 'overrides.json');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const YEARS_DIR = path.join(PUBLIC_DATA_DIR, 'years');

export function loadOverridesFile(): OverridesFile {
  if (!fs.existsSync(OVERRIDES_PATH)) {
    return {
      version: 2,
      description: 'Protected manual archive layer.',
      updatedAt: new Date().toISOString(),
      overrides: {},
    };
  }
  const raw = fs.readFileSync(OVERRIDES_PATH, 'utf8');
  return JSON.parse(raw) as OverridesFile;
}

export function applyOverrideToShow(base: Show, override?: ShowOverride): Show {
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
    ...(override.timing !== undefined ? { timing: override.timing } : {}),
    ...(override.trackDurations !== undefined ? { trackDurations: override.trackDurations } : {}),
    ...(override.trackSets !== undefined ? { trackSets: override.trackSets } : {}),
    ...(override.reviewsList !== undefined ? { reviewsList: override.reviewsList } : {}),
    ...(override.audioSources !== undefined ? { audioSources: override.audioSources } : {}),
    ...(override.videoSources !== undefined ? { videoSources: override.videoSources } : {}),
  };
  return merged;
}

function buildVideoSources(parts: Show[]): VideoSource[] {
  const playableParts: VideoPart[] = [];
  for (const part of parts) {
    const url = part.directStreamUrl || part.videoUrl;
    const info = getVideoInfo(url);
    if (!info || !url) continue;
    const sourceType: 'youtube' | 'drive' | 'direct' =
      info.source === 'youtube' ? 'youtube' : info.source === 'drive' ? 'drive' : 'direct';
    playableParts.push({
      id: part.id,
      label: getPartLabel(part, parts.length) ?? 'Full Show',
      url,
      sourceType,
    });
  }
  if (playableParts.length === 0) return [];
  if (playableParts.length === 1) {
    return [
      {
        type: playableParts[0].sourceType,
        label: playableParts[0].label,
        url: playableParts[0].url,
      },
    ];
  }
  return [
    {
      type: playableParts[0].sourceType,
      label: `${playableParts.length}-Part Performance`,
      parts: playableParts,
    },
  ];
}

export function buildShardsFromCatalog(rawShows: Show[], overridesFile: OverridesFile): {
  indexFile: ShowsIndexFile;
  yearShards: Map<number, YearShardFile>;
} {
  const hiddenRecapCount = rawShows.filter((s) => isRecapOrPromo(s)).length;

  // Apply overrides to existing shows & append any brand-new shows defined in overrides.json
  const existingIds = new Set(rawShows.map((s) => s.id));
  const mergedShows: Show[] = rawShows.map((show) =>
    applyOverrideToShow(show, overridesFile.overrides[show.id])
  );

  for (const override of Object.values(overridesFile.overrides)) {
    if (!existingIds.has(override.id) && override.date && override.venue) {
      mergedShows.push({
        id: override.id,
        artist: override.artist || 'Billy Strings',
        date: override.date,
        year: parseShowYear(override.date, override.year),
        venue: override.venue,
        city: override.city || '',
        state: override.state || '',
        country: override.country,
        tour: override.tour,
        eventType: override.eventType,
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
      });
    }
  }

  const groups = groupShowsByPerformance(mergedShows, false);
  const generatedAt = new Date().toISOString();

  const indexEntries: ShowIndexEntry[] = [];
  const yearBuckets = new Map<number, Record<string, YearDetailShow>>();

  for (const group of groups) {
    const primary = group.primaryShow;
    const year = parseShowYear(primary.date, primary.year);
    const sets = getStructuredSets(primary);
    const songTitles = getOrderedSongTitles(primary);
    const reviewsList = getShowReviews(primary);
    const videoSources = primary.videoSources ?? buildVideoSources(group.parts);
    const posterUrl = getShowPosterUrl(primary) ?? undefined;
    const eventType = inferEventType(primary);

    const detail: YearDetailShow = {
      ...primary,
      year,
      groupKey: group.groupKey,
      displayVenue: group.displayVenue,
      eventType,
      sets: sets.length > 0 ? sets : undefined,
      reviewsList: reviewsList.length > 0 ? reviewsList : undefined,
      videoSources: videoSources.length > 0 ? videoSources : undefined,
      posterUrl,
      relistenDateSlug: primary.relistenDateSlug || primary.date,
      parts: group.parts,
    };

    if (!yearBuckets.has(year)) {
      yearBuckets.set(year, {});
    }
    yearBuckets.get(year)![primary.id] = detail;

    indexEntries.push({
      id: primary.id,
      artist: primary.artist,
      date: primary.date,
      year,
      venue: group.displayVenue,
      city: primary.city,
      state: primary.state,
      country: primary.country,
      tour: primary.tour,
      eventType,
      videoUrl: primary.directStreamUrl || primary.videoUrl,
      sourceType:
        primary.sourceType === 'recap' ? undefined : primary.sourceType,
      hasYouTube: group.hasYouTube,
      hasDrive: group.hasDrive,
      hasPlayableVideo: group.hasPlayableVideo,
      playablePartCount: group.playablePartCount,
      partIds: group.parts.length > 1 ? group.parts.map((p) => p.id) : undefined,
      parts:
        group.parts.length > 1
          ? group.parts.map((p) => ({
              id: p.id,
              venue: p.venue,
              videoUrl: p.directStreamUrl || p.videoUrl,
              sourceType: p.sourceType === 'recap' ? undefined : p.sourceType,
            }))
          : undefined,
      hasSetlist: songTitles.length > 0,
      songCount: songTitles.length,
      setlist: primary.setlist,
      nugsReleaseId: primary.nugsReleaseId || primary.nugsShowId,
      bmfsdbUuid: primary.bmfsdbUuid,
      relistenDateSlug: primary.relistenDateSlug || primary.date,
      archiveIdentifiers: primary.archiveIdentifiers,
      posterUrl,
      hasChapters: group.hasChapters,
      timingSource: primary.timing?.source,
    });
  }

  indexEntries.sort((a, b) => b.date.localeCompare(a.date) || a.venue.localeCompare(b.venue));

  const indexFile: ShowsIndexFile = {
    version: 2,
    generatedAt,
    totalShows: indexEntries.length,
    hiddenRecapCount,
    shows: indexEntries,
  };

  const yearShards = new Map<number, YearShardFile>();
  for (const [year, showsMap] of yearBuckets.entries()) {
    yearShards.set(year, {
      version: 2,
      year,
      generatedAt,
      shows: showsMap,
    });
  }

  return { indexFile, yearShards };
}

export function writeShardsToDisk(): void {
  fs.mkdirSync(YEARS_DIR, { recursive: true });
  const overridesFile = loadOverridesFile();
  const { indexFile, yearShards } = buildShardsFromCatalog(SHOWS, overridesFile);

  const indexPath = path.join(PUBLIC_DATA_DIR, 'shows-index.json');
  fs.writeFileSync(indexPath, JSON.stringify(indexFile), 'utf8');

  let totalShardShows = 0;
  for (const [year, shard] of Array.from(yearShards.entries()).sort((a, b) => a[0] - b[0])) {
    const outPath = path.join(YEARS_DIR, `${year}.json`);
    fs.writeFileSync(outPath, JSON.stringify(shard, null, 2), 'utf8');
    totalShardShows += Object.keys(shard.shows).length;
  }

  const watchableCount = indexFile.shows.filter((s) => s.hasPlayableVideo).length;
  const youtubeCount = indexFile.shows.filter((s) => s.hasYouTube).length;
  const driveCount = indexFile.shows.filter((s) => s.hasDrive).length;

  console.log(
    `[migrate-sharded] Wrote public/data/shows-index.json (${indexFile.totalShows} shows, ${watchableCount} watchable: ${youtubeCount} YouTube, ${driveCount} Drive; ${indexFile.hiddenRecapCount} recaps excluded)`
  );
  console.log(
    `[migrate-sharded] Wrote ${yearShards.size} year shards (${totalShardShows} detail records) to public/data/years/`
  );

  if (totalShardShows !== indexFile.totalShows) {
    throw new Error(
      `Shard count mismatch: index has ${indexFile.totalShows} shows but shards have ${totalShardShows}`
    );
  }
}

// Run when invoked directly via tsx
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  writeShardsToDisk();
}
