import { AudioSource, AudioTrack, YearDetailShow, YearShardFile } from '../../src/types';
import {
  getOverrides,
  mergeUpstreamMetadataSafely,
  politeFetchText,
  SyncCliOptions,
  SyncConnectorResult,
} from './common';

export interface RelistenApiTrack {
  track_position?: number;
  title?: string;
  duration?: number;
  mp3_url?: string;
  flac_url?: string;
}

export interface RelistenApiSet {
  name?: string;
  tracks?: RelistenApiTrack[];
}

export interface RelistenApiSource {
  id?: number;
  upstream_identifier?: string;
  taper?: string;
  source?: string;
  lineage?: string;
  avg_rating?: number;
  is_soundboard?: boolean;
  duration?: number;
  sets?: RelistenApiSet[];
}

export interface RelistenApiShowResponse {
  display_date?: string;
  sources?: RelistenApiSource[];
}

/**
 * Transform a live Relisten v2 API response into canonical AudioSource[] records.
 */
export function normalizeRelistenSources(
  data: RelistenApiShowResponse,
  date: string
): { audioSources: AudioSource[]; archiveIdentifiers: string[] } {
  const rawSources = Array.isArray(data?.sources) ? data.sources : [];
  const audioSources: AudioSource[] = [];
  const archiveIdentifiers: string[] = [];

  for (const src of rawSources) {
    const identifier = src.upstream_identifier?.trim() || undefined;
    if (identifier && !archiveIdentifiers.includes(identifier)) {
      archiveIdentifiers.push(identifier);
    }

    const tracks: AudioTrack[] = [];
    let pos = 1;
    for (const set of src.sets ?? []) {
      const setName = set.name || 'Set';
      for (const t of set.tracks ?? []) {
        if (!t.title) continue;
        tracks.push({
          position: typeof t.track_position === 'number' ? t.track_position : pos,
          title: t.title.trim(),
          durationSeconds:
            typeof t.duration === 'number' && Number.isFinite(t.duration) && t.duration > 0
              ? Math.round(t.duration)
              : 0,
          setName,
          mp3Url: t.mp3_url || undefined,
          flacUrl: t.flac_url || undefined,
        });
        pos += 1;
      }
    }

    const labelParts = [
      src.is_soundboard ? 'SBD' : 'AUD',
      src.taper ? `Taper: ${src.taper}` : identifier || `Source #${src.id ?? audioSources.length + 1}`,
    ];

    audioSources.push({
      id: identifier || `relisten-${date}-${src.id ?? audioSources.length}`,
      provider: 'relisten',
      identifier,
      label: labelParts.join(' · '),
      taper: src.taper || undefined,
      sourceRig: src.source || undefined,
      lineage: src.lineage || undefined,
      avgRating:
        typeof src.avg_rating === 'number' && Number.isFinite(src.avg_rating)
          ? Number(src.avg_rating.toFixed(2))
          : undefined,
      isSoundboard: Boolean(src.is_soundboard),
      durationSeconds:
        typeof src.duration === 'number' && Number.isFinite(src.duration)
          ? Math.round(src.duration)
          : undefined,
      externalUrl: identifier
        ? `https://archive.org/details/${encodeURIComponent(identifier)}`
        : `https://relisten.net/billy-strings/${date.replace(/-/g, '/')}`,
      tracks: tracks.length > 0 ? tracks : undefined,
    });
  }

  // Sort best sources first: soundboards, highest avgRating, most tracks
  audioSources.sort(
    (a, b) =>
      Number(Boolean(b.isSoundboard)) - Number(Boolean(a.isSoundboard)) ||
      (b.avgRating ?? 0) - (a.avgRating ?? 0) ||
      (b.tracks?.length ?? 0) - (a.tracks?.length ?? 0)
  );

  return { audioSources, archiveIdentifiers };
}

export async function runRelistenSync(
  shards: Map<number, YearShardFile>,
  opts: SyncCliOptions
): Promise<SyncConnectorResult> {
  const overrides = getOverrides();
  const res: SyncConnectorResult = {
    connector: 'relisten',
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
      targets.push(show);
    }
  }

  const slice = opts.limit ? targets.slice(0, opts.limit) : targets;

  for (const show of slice) {
    res.processed += 1;
    try {
      const url = `https://api.relisten.net/api/v2/artists/billy-strings/shows/${encodeURIComponent(
        show.date
      )}`;
      const fetched = await politeFetchText(url, {
        namespace: 'relisten',
        useCache: opts.useCache,
        delayMs: opts.delayMs,
      });

      if (fetched.status === 404) {
        res.skipped += 1;
        continue;
      }
      if (fetched.status !== 200) {
        res.errors.push(`${show.date}: Relisten HTTP ${fetched.status}`);
        continue;
      }

      const data = JSON.parse(fetched.text) as RelistenApiShowResponse;
      const { audioSources, archiveIdentifiers } = normalizeRelistenSources(data, show.date);
      if (audioSources.length === 0) {
        res.skipped += 1;
        continue;
      }

      // If show currently lacks verified trackDurations and top Relisten source has real track durations, attach them
      const bestTracks = audioSources[0]?.tracks ?? [];
      const relistenDurations = bestTracks
        .map((t) => t.durationSeconds)
        .filter((d) => d > 0);

      const patch: Partial<YearDetailShow> = {
        relistenDateSlug: show.date,
        archiveIdentifiers: archiveIdentifiers.length > 0 ? archiveIdentifiers : undefined,
        audioSources,
        ...(!show.trackDurations?.length && relistenDurations.length >= 3
          ? {
              trackDurations: relistenDurations,
              timing: show.timing ?? {
                source: 'relisten_duration_sync',
                sourceLabel: `Relisten (${audioSources[0].taper || audioSources[0].identifier || 'AUD'})`,
              },
            }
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
          source: 'relisten',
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
