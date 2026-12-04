import {
  Chapter,
  CustomShowTiming,
  SetOffsetsSeconds,
  Show,
  StructuredSong,
  TimingSource,
} from '../types';
import { getNugsMetadataForDate } from '../data/nugsCatalog';
import { getStructuredSets, parseSetlist } from './shows';

/**
 * Format seconds into H:MM:SS (if >= 1 hour) or MM:SS.
 */
export function formatTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Format a single track duration cleanly (e.g., 4:52, 16:52).
 */
export function formatDurationCompact(durationSeconds: number): string {
  const safe = Math.max(0, Math.round(durationSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Parse a "HH:MM:SS" or "MM:SS" or numeric seconds string into total seconds.
 */
export function parseDurationString(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

export function getSetLabel(setNumber?: number): string | null {
  if (!setNumber) return null;
  if (setNumber === 4) return 'Encore';
  if (setNumber === 5) return 'Encore 2';
  return `Set ${setNumber}`;
}

export function getSetOffsetKey(setNumber?: number): keyof SetOffsetsSeconds {
  if (setNumber === 2) return 'set2';
  if (setNumber === 3) return 'set3';
  if (setNumber === 4) return 'encore';
  if (setNumber === 5) return 'encore2';
  return 'set1';
}

export function getTimingSourceBadgeLabel(source: TimingSource): string {
  switch (source) {
    case 'verified_chapters':
      return 'Verified Chapters';
    case 'nugs_duration_sync':
      return 'Nugs Synced';
    case 'relisten_duration_sync':
      return 'Relisten Synced';
    case 'calibrated':
      return 'Calibrated';
    case 'estimated_even_split':
    default:
      return 'Estimated';
  }
}

export interface ResolvedTrackTimings {
  durations: number[];
  sets?: number[];
  explicitTimestamps?: Record<number, number>;
  setOffsetsSeconds?: SetOffsetsSeconds;
  timingSource: TimingSource;
  isExact: boolean;
  sourceLabel?: string;
}

/**
 * Priority Timing Engine — resolve track timings in strict priority order:
 * 1. Explicit song timestamps (show.timing.explicitTimestamps, song.videoTimestampSeconds, or customTiming.explicitTimestamps)
 * 2. User-calibrated / custom timings (localStorage or overrides.json)
 * 3. Structured sets[] real track durations / inline show.trackDurations
 * 4. Verified Nugs catalog durations by date
 * 5. Live / stored Relisten audio source track durations
 */
export function resolveTrackTimings(
  show: Show,
  customTiming?: CustomShowTiming | null,
  relistenDurations?: number[] | null
): ResolvedTrackTimings | null {
  // Flatten structured sets if present
  const structuredSets = show.sets && show.sets.length > 0 ? show.sets : null;
  const flatStructuredSongs: Array<{ song: StructuredSong; setNumber: number }> = [];
  if (structuredSets) {
    for (const set of structuredSets) {
      for (const song of set.songs) {
        flatStructuredSongs.push({ song, setNumber: set.setNumber });
      }
    }
  }

  // Merge explicit timestamps from customTiming, show.timing, and per-song videoTimestampSeconds
  const mergedExplicit: Record<number, number> = {
    ...(show.timing?.explicitTimestamps ?? {}),
    ...(customTiming?.explicitTimestamps ?? {}),
  };
  flatStructuredSongs.forEach(({ song }, idx) => {
    if (
      typeof song.videoTimestampSeconds === 'number' &&
      Number.isFinite(song.videoTimestampSeconds) &&
      song.videoTimestampSeconds >= 0 &&
      mergedExplicit[idx] === undefined
    ) {
      mergedExplicit[idx] = Math.round(song.videoTimestampSeconds);
    }
  });

  const mergedSetOffsets: SetOffsetsSeconds = {
    ...(show.timing?.setOffsetsSeconds ?? {}),
    ...(customTiming?.setOffsetsSeconds ?? {}),
  };

  // Priority 1: Explicit song timestamps (YouTube chapters / manual pins covering >= 2 songs)
  const explicitCount = Object.keys(mergedExplicit).length;
  if (explicitCount >= 2) {
    const sets =
      customTiming?.sets ??
      show.trackSets ??
      (flatStructuredSongs.length > 0
        ? flatStructuredSongs.map((s) => s.setNumber)
        : undefined);
    return {
      durations: customTiming?.durations ?? show.trackDurations ?? [],
      sets,
      explicitTimestamps: mergedExplicit,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource: customTiming?.timingSource ?? show.timing?.source ?? 'verified_chapters',
      isExact: true,
      sourceLabel: customTiming?.sourceLabel ?? show.timing?.sourceLabel ?? 'Verified Chapters',
    };
  }

  // Priority 2: User-saved / calibrated custom timings
  if (customTiming && customTiming.durations.length > 0) {
    return {
      durations: customTiming.durations,
      sets: customTiming.sets ?? show.trackSets,
      explicitTimestamps: explicitCount > 0 ? mergedExplicit : undefined,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource: customTiming.timingSource ?? 'calibrated',
      isExact: true,
      sourceLabel: customTiming.sourceLabel ?? 'Calibrated Timings',
    };
  }

  // Priority 3: Inline show.trackDurations or structured sets[].songs[].durationSeconds
  if (show.trackDurations && show.trackDurations.length > 0) {
    const nugs = getNugsMetadataForDate(show.date);
    const timingSource: TimingSource =
      show.timing?.source ??
      (nugs?.trackDurations?.length ? 'nugs_duration_sync' : 'relisten_duration_sync');
    return {
      durations: show.trackDurations,
      sets: show.trackSets ?? (flatStructuredSongs.length > 0 ? flatStructuredSongs.map((s) => s.setNumber) : undefined),
      explicitTimestamps: explicitCount > 0 ? mergedExplicit : undefined,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource,
      isExact: true,
      sourceLabel:
        show.timing?.sourceLabel ??
        (nugs?.nugsShowId ? `Nugs #${nugs.nugsShowId}` : getTimingSourceBadgeLabel(timingSource)),
    };
  }

  const structuredDurations = flatStructuredSongs
    .map((s) => s.song.durationSeconds)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0);
  if (structuredDurations.length >= 2) {
    const timingSource = show.timing?.source ?? 'nugs_duration_sync';
    return {
      durations: flatStructuredSongs.map((s) => s.song.durationSeconds ?? 0),
      sets: flatStructuredSongs.map((s) => s.setNumber),
      explicitTimestamps: explicitCount > 0 ? mergedExplicit : undefined,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource,
      isExact: true,
      sourceLabel: show.timing?.sourceLabel ?? getTimingSourceBadgeLabel(timingSource),
    };
  }

  // Priority 4: Bundled verified Nugs catalog durations by date
  const nugs = getNugsMetadataForDate(show.date);
  if (nugs?.trackDurations && nugs.trackDurations.length > 0) {
    return {
      durations: nugs.trackDurations,
      sets: nugs.trackSets,
      explicitTimestamps: explicitCount > 0 ? mergedExplicit : undefined,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource: 'nugs_duration_sync',
      isExact: true,
      sourceLabel: `Nugs #${nugs.nugsShowId}`,
    };
  }

  // Priority 5: Relisten / Archive.org taper track durations (stored on show or fetched live)
  const storedRelistenDurations =
    show.audioSources?.[0]?.tracks
      ?.map((t) => t.durationSeconds)
      .filter((d) => typeof d === 'number' && d > 0) ?? [];
  const effectiveRelisten =
    relistenDurations && relistenDurations.length >= 2
      ? relistenDurations
      : storedRelistenDurations.length >= 2
      ? storedRelistenDurations
      : null;

  if (effectiveRelisten) {
    return {
      durations: effectiveRelisten,
      sets: show.trackSets,
      explicitTimestamps: explicitCount > 0 ? mergedExplicit : undefined,
      setOffsetsSeconds: mergedSetOffsets,
      timingSource: 'relisten_duration_sync',
      isExact: true,
      sourceLabel: show.audioSources?.[0]?.taper
        ? `Relisten (${show.audioSources[0].taper})`
        : 'Relisten Taper Sync',
    };
  }

  return null;
}

/**
 * Compute chapters from explicit timestamps, real durations + per-set offsets, or (last resort) estimated split.
 *
 * Per-set offsets (setOffsetsSeconds) cleanly handle walk-on intros, uncut setbreaks, or encore breaks:
 *   start[i] = max(0, globalSyncOffset + setOffset(set[i]) + sum(durations[0..i-1]))
 * Explicit song pins override the computed start for that song and re-anchor subsequent songs in that set.
 */
export function buildShowChapters(
  songs: string[],
  trackDurations?: number[],
  syncOffsetSeconds = 0,
  trackSets?: number[],
  fallbackTotalDuration?: number,
  options?: {
    timingSource?: TimingSource;
    setOffsetsSeconds?: SetOffsetsSeconds;
    explicitTimestamps?: Record<number, number>;
    structuredMeta?: Array<{
      originalArtist?: string;
      segue?: boolean;
      badge?: StructuredSong['badge'];
      gapShows?: number;
      notes?: string;
      setName?: string;
      setNumber?: number;
    }>;
  }
): Chapter[] {
  if (songs.length === 0) return [];

  const explicit = options?.explicitTimestamps ?? {};
  const setOffsets = options?.setOffsetsSeconds ?? {};
  const hasExplicitFull = Object.keys(explicit).length >= 2;
  const validDurations = (trackDurations ?? []).filter(
    (d) => typeof d === 'number' && Number.isFinite(d) && d > 0
  );
  const hasExactDurations = validDurations.length > 0;

  // Priority 1: Explicit song timestamps (YouTube chapters / manual pins)
  if (hasExplicitFull && !hasExactDurations) {
    const chapters: Chapter[] = [];
    const totalEnd =
      fallbackTotalDuration && fallbackTotalDuration > 0
        ? fallbackTotalDuration
        : Math.max(...Object.values(explicit)) + 240;

    for (let i = 0; i < songs.length; i += 1) {
      const baseStart =
        explicit[i] !== undefined
          ? explicit[i]
          : i === 0
          ? 0
          : (chapters[i - 1]?.startTime ?? 0) + 210;
      const startTime = Math.max(0, Math.round(baseStart + syncOffsetSeconds));
      const nextExplicit = explicit[i + 1];
      const nextStart =
        nextExplicit !== undefined
          ? Math.max(startTime + 15, Math.round(nextExplicit + syncOffsetSeconds))
          : i === songs.length - 1
          ? Math.max(startTime + 60, Math.round(totalEnd))
          : startTime + 210;
      const setNum = trackSets?.[i] ?? options?.structuredMeta?.[i]?.setNumber;

      chapters.push({
        index: i,
        title: songs[i],
        startTime,
        endTime: nextStart,
        duration: Math.max(15, nextStart - startTime),
        setNumber: setNum,
        setName: options?.structuredMeta?.[i]?.setName ?? getSetLabel(setNum) ?? undefined,
        isExact: true,
        timingSource: options?.timingSource ?? 'verified_chapters',
        originalArtist: options?.structuredMeta?.[i]?.originalArtist,
        segue: options?.structuredMeta?.[i]?.segue,
        badge: options?.structuredMeta?.[i]?.badge,
        gapShows: options?.structuredMeta?.[i]?.gapShows,
        notes: options?.structuredMeta?.[i]?.notes,
      });
    }
    return chapters;
  }

  let durations: number[];
  let isExact = false;
  let timingSource: TimingSource = options?.timingSource ?? 'estimated_even_split';

  if (hasExactDurations && trackDurations) {
    isExact = true;
    timingSource = options?.timingSource ?? 'nugs_duration_sync';
    const avg = validDurations.reduce((acc, d) => acc + d, 0) / validDurations.length;
    durations = songs.map((_, i) => {
      const d = trackDurations[i];
      return typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.round(d) : Math.round(avg);
    });

    // Gentle proportional scaling ONLY if actual media duration is known and differs mildly (<15%)
    // from summed real track durations (e.g., slight PAL/NTSC clock drift or trimmed applause)
    // and no explicit per-set offsets are manually set.
    const hasCustomSetOffsets = Object.values(setOffsets).some((v) => typeof v === 'number' && v !== 0);
    if (fallbackTotalDuration && fallbackTotalDuration > 120 && !hasCustomSetOffsets) {
      const sumReal = durations.reduce((a, b) => a + b, 0);
      const ratio = fallbackTotalDuration / Math.max(1, sumReal);
      if (ratio >= 0.88 && ratio <= 1.12 && Math.abs(1 - ratio) > 0.015) {
        durations = durations.map((d) => Math.max(15, Math.round(d * ratio)));
      }
    }
  } else if (fallbackTotalDuration && fallbackTotalDuration > 60) {
    // Priority 3 (Strict Last Resort): clearly tagged estimated_even_split
    isExact = false;
    timingSource = 'estimated_even_split';
    const weights = songs.map((song) => {
      const lower = song.toLowerCase();
      if (lower === 'tuning' || lower === 'intro' || lower === 'crowd' || lower === 'banter') {
        return 0.25;
      }
      return 1;
    });
    const weightSum = weights.reduce((a, b) => a + b, 0);
    durations = weights.map((w) => Math.max(30, Math.round((w / weightSum) * fallbackTotalDuration)));
  } else {
    return [];
  }

  const chapters: Chapter[] = [];
  let runningCursor = 0;

  for (let i = 0; i < songs.length; i += 1) {
    const duration = durations[i];
    const setNum = trackSets?.[i] ?? options?.structuredMeta?.[i]?.setNumber ?? 1;
    const setOffsetKey = getSetOffsetKey(setNum);
    const setExtraOffset = setOffsets[setOffsetKey] ?? 0;

    let startTime: number;
    if (typeof explicit[i] === 'number' && Number.isFinite(explicit[i])) {
      startTime = Math.max(0, Math.round(explicit[i] + syncOffsetSeconds));
      // Re-anchor subsequent songs in the same set from this pinned start
      runningCursor = Math.max(0, explicit[i] - setExtraOffset);
    } else {
      startTime = Math.max(0, Math.round(syncOffsetSeconds + setExtraOffset + runningCursor));
    }

    const endTime = startTime + duration;
    chapters.push({
      index: i,
      title: songs[i],
      startTime,
      endTime,
      duration,
      setNumber: trackSets?.[i] ?? options?.structuredMeta?.[i]?.setNumber,
      setName: options?.structuredMeta?.[i]?.setName ?? getSetLabel(setNum) ?? undefined,
      isExact,
      timingSource,
      originalArtist: options?.structuredMeta?.[i]?.originalArtist,
      segue: options?.structuredMeta?.[i]?.segue,
      badge: options?.structuredMeta?.[i]?.badge,
      gapShows: options?.structuredMeta?.[i]?.gapShows,
      notes: options?.structuredMeta?.[i]?.notes,
    });
    runningCursor += duration;
  }

  return chapters;
}

/**
 * Convenience helper to build chapters directly from a Show object via the Priority Timing Engine.
 */
export function getChaptersForShow(
  show: Show,
  syncOffsetSeconds = 0,
  customTiming?: CustomShowTiming | null,
  fallbackTotalDuration?: number,
  relistenDurations?: number[] | null
): {
  chapters: Chapter[];
  sourceLabel?: string;
  timingSource: TimingSource;
  isExact: boolean;
} {
  const structuredSets = getStructuredSets(show);
  const songs =
    structuredSets.length > 0
      ? structuredSets.flatMap((s) => s.songs.map((song) => song.title))
      : parseSetlist(show.setlist);

  const structuredMeta =
    structuredSets.length > 0
      ? structuredSets.flatMap((set) =>
          set.songs.map((song) => ({
            originalArtist: song.originalArtist,
            segue: song.segue,
            badge: song.badge,
            gapShows: song.gapShows,
            notes: song.notes,
            setName: set.name,
            setNumber: set.setNumber,
          }))
        )
      : undefined;

  const resolved = resolveTrackTimings(show, customTiming, relistenDurations);
  if (resolved) {
    return {
      chapters: buildShowChapters(
        songs,
        resolved.durations,
        syncOffsetSeconds,
        resolved.sets,
        fallbackTotalDuration,
        {
          timingSource: resolved.timingSource,
          setOffsetsSeconds: resolved.setOffsetsSeconds,
          explicitTimestamps: resolved.explicitTimestamps,
          structuredMeta,
        }
      ),
      sourceLabel: resolved.sourceLabel,
      timingSource: resolved.timingSource,
      isExact: resolved.isExact,
    };
  }

  if (fallbackTotalDuration && fallbackTotalDuration > 60 && songs.length > 0) {
    return {
      chapters: buildShowChapters(
        songs,
        undefined,
        syncOffsetSeconds,
        structuredMeta?.map((m) => m.setNumber),
        fallbackTotalDuration,
        {
          timingSource: 'estimated_even_split',
          setOffsetsSeconds: customTiming?.setOffsetsSeconds ?? show.timing?.setOffsetsSeconds,
          structuredMeta,
        }
      ),
      sourceLabel: 'Estimated (even split)',
      timingSource: 'estimated_even_split',
      isExact: false,
    };
  }

  return { chapters: [], timingSource: 'estimated_even_split', isExact: false };
}

/**
 * Live Calibration Helper:
 * Given the user's current playback timestamp and a target song index, compute the updated
 * per-set offset (or global offset delta) so that `chapters[songIndex].startTime === Math.round(currentVideoSeconds)`.
 */
export function computeCalibratedSetOffsets(
  chapters: Chapter[],
  songIndex: number,
  currentVideoSeconds: number,
  existingSetOffsets: SetOffsetsSeconds = {}
): {
  nextSetOffsets: SetOffsetsSeconds;
  setKey: keyof SetOffsetsSeconds;
  deltaSeconds: number;
} {
  const target = chapters[songIndex];
  if (!target) {
    return { nextSetOffsets: { ...existingSetOffsets }, setKey: 'set1', deltaSeconds: 0 };
  }
  const setKey = getSetOffsetKey(target.setNumber);
  const deltaSeconds = Math.round(currentVideoSeconds) - target.startTime;
  const prevOffset = existingSetOffsets[setKey] ?? 0;
  return {
    nextSetOffsets: {
      ...existingSetOffsets,
      [setKey]: prevOffset + deltaSeconds,
    },
    setKey,
    deltaSeconds,
  };
}

/**
 * Find the active chapter index for a given playback time in seconds.
 */
export function getActiveChapterIndex(chapters: Chapter[], currentTimeSeconds: number): number {
  if (chapters.length === 0) return -1;
  if (currentTimeSeconds < chapters[0].startTime) return 0;

  for (let i = chapters.length - 1; i >= 0; i -= 1) {
    if (currentTimeSeconds >= chapters[i].startTime) {
      return i;
    }
  }
  return 0;
}

/**
 * Parse user-pasted Nugs `/api/v1/shows/{id}` JSON response, tracks array JSON,
 * OR plain newline/comma-separated durations (`01:06, 03:14, 06:44...`) into CustomShowTiming.
 */
export function parseCustomTimingsInput(rawInput: string): CustomShowTiming | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const trackList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.Response?.tracks)
        ? parsed.Response.tracks
        : Array.isArray(parsed?.tracks)
        ? parsed.tracks
        : Array.isArray(parsed?.Response?.songs)
        ? parsed.Response.songs
        : null;

      if (trackList && trackList.length > 0) {
        const durations: number[] = [];
        const sets: number[] = [];
        let hasSets = false;

        for (const item of trackList) {
          if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
            durations.push(Math.round(item));
            continue;
          }
          const rawDur =
            item?.totalRunningTime ??
            item?.duration ??
            item?.durationSeconds ??
            item?.length ??
            item?.hhmmssTotalRunningTime;

          let secs: number | null = null;
          if (typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0) {
            secs = Math.round(rawDur);
          } else if (typeof rawDur === 'string') {
            secs = parseDurationString(rawDur);
          }

          if (secs !== null && secs > 0) {
            durations.push(secs);
            const setNum = Number(item?.setNum ?? item?.setNumber ?? item?.set);
            if (Number.isFinite(setNum) && setNum > 0) {
              sets.push(setNum);
              hasSets = true;
            } else {
              sets.push(1);
            }
          }
        }

        if (durations.length > 0) {
          const containerId = parsed?.Response?.containerID ?? parsed?.id;
          return {
            durations,
            sets: hasSets ? sets : undefined,
            timingSource: 'nugs_duration_sync',
            sourceLabel: containerId ? `Nugs #${containerId}` : 'Imported Nugs JSON',
          };
        }
      }
    } catch {
      // Fall through to plain-text parsing
    }
  }

  const tokens = trimmed
    .split(/[\n,;]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const durations: number[] = [];
  for (const token of tokens) {
    const timeMatch = token.match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*$/);
    if (timeMatch) {
      const secs = parseDurationString(timeMatch[1]);
      if (secs !== null && secs > 0) durations.push(secs);
      continue;
    }
    const direct = parseDurationString(token);
    if (direct !== null && direct > 0) {
      durations.push(direct);
    }
  }

  if (durations.length > 0) {
    return {
      durations,
      timingSource: 'calibrated',
      sourceLabel: 'Custom Track Durations',
    };
  }

  return null;
}
