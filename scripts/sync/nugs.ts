import { YearDetailShow, YearShardFile } from '../../src/types';
import {
  getOverrides,
  mergeUpstreamMetadataSafely,
  politeFetchText,
  SyncCliOptions,
  SyncConnectorResult,
} from './common';

interface NugsPublicReleaseItem {
  id?: string | number;
  title?: string;
  performanceDate?: string;
  hasVideoOnDemand?: boolean;
  image?: { url?: string };
  artist?: { id?: string | number; abbreviation?: string; name?: string };
}

/**
 * Public unauthenticated Nugs.net catalog metadata connector (zero DRM bypass).
 * Queries catalog.nugs.net for Billy Strings (artistId 1125 / abbreviation "bstr")
 * to reconcile release IDs and official poster URLs.
 */
export async function runNugsSync(
  shards: Map<number, YearShardFile>,
  opts: SyncCliOptions
): Promise<SyncConnectorResult> {
  const overrides = getOverrides();
  const res: SyncConnectorResult = {
    connector: 'nugs',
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
      // Only query shows missing a verified nugsReleaseId or posterUrl
      if (!show.nugsReleaseId || !show.posterUrl) {
        targets.push(show);
      }
    }
  }

  const slice = opts.limit ? targets.slice(0, opts.limit) : targets;

  for (const show of slice) {
    res.processed += 1;
    try {
      const url = new URL('https://catalog.nugs.net/api/v1/releases');
      url.searchParams.set('limit', '50');
      url.searchParams.set('offset', '0');
      url.searchParams.set('performanceDate', show.date);
      url.searchParams.set('orderBy', 'date');
      url.searchParams.set('order', 'desc');

      const fetched = await politeFetchText(url.toString(), {
        namespace: 'nugs-catalog',
        useCache: opts.useCache,
        delayMs: opts.delayMs,
      });

      if (fetched.status !== 200) {
        res.errors.push(`${show.date}: Nugs catalog HTTP ${fetched.status}`);
        continue;
      }

      const data = JSON.parse(fetched.text) as { items?: NugsPublicReleaseItem[] };
      const match = (data.items ?? []).find(
        (item) =>
          String(item?.artist?.id) === '1125' ||
          item?.artist?.abbreviation?.toLowerCase() === 'bstr' ||
          item?.artist?.name?.toLowerCase().includes('billy strings')
      );

      if (!match || !match.id) {
        res.skipped += 1;
        continue;
      }

      const releaseId = String(match.id);
      const posterUrl = match.image?.url
        ? `${match.image.url.split('?')[0]}?w=640&h=360`
        : undefined;

      const patch: Partial<YearDetailShow> = {
        nugsReleaseId: releaseId,
        nugsShowId: releaseId,
        ...(posterUrl ? { posterUrl, nugsArtworkUrl: posterUrl } : {}),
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
          source: 'nugs',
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
