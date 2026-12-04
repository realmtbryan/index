import fs from 'node:fs';
import path from 'node:path';
import { ShowReview, YearDetailShow, YearShardFile } from '../../src/types';
import { parseShowYear } from '../../src/utils/shows';
import {
  getOverrides,
  mergeUpstreamMetadataSafely,
  SyncCliOptions,
  SyncConnectorResult,
} from './common';

/**
 * RFC-4180 compliant CSV parser handling quoted commas, escaped quotes, and embedded newlines.
 */
export function parseCsvRecords(content: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    const next = content[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = '';
        i += 1;
      } else if (ch === '\n') {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const records: Record<string, string>[] = [];

  for (let r = 1; r < rows.length; r += 1) {
    const values = rows[r];
    if (values.every((v) => !v)) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = values[idx] ?? '';
    });
    records.push(obj);
  }

  return records;
}

/**
 * Parse pipe-delimited fan reviews (as used in nugs_backup.csv / BMFSDB exports).
 */
export function parsePipeDelimitedReviews(
  raw: string,
  source: 'nugs' | 'bmfsdb' | 'archive' = 'nugs'
): ShowReview[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split('|')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 2)
    .map((text, idx) => ({
      id: `${source}-csv-${idx}`,
      text,
      source,
    }));
}

export async function runCsvImportSync(
  shards: Map<number, YearShardFile>,
  opts: SyncCliOptions
): Promise<SyncConnectorResult> {
  const overrides = getOverrides();
  const res: SyncConnectorResult = {
    connector: 'csv',
    processed: 0,
    updated: 0,
    added: 0,
    skipped: 0,
    errors: [],
    diffs: [],
  };

  if (!opts.file) {
    res.errors.push('Missing --file=<path/to/export.csv> argument for CSV importer.');
    return res;
  }

  const resolvedPath = path.resolve(opts.file);
  if (!fs.existsSync(resolvedPath)) {
    res.errors.push(`CSV file not found: ${resolvedPath}`);
    return res;
  }

  const content = fs.readFileSync(resolvedPath, 'utf8');
  const rows = parseCsvRecords(content);

  // Build date -> YearDetailShow lookup across shards
  const byDate = new Map<string, YearDetailShow[]>();
  for (const shard of shards.values()) {
    for (const show of Object.values(shard.shows)) {
      const list = byDate.get(show.date) ?? [];
      list.push(show);
      byDate.set(show.date, list);
    }
  }

  const slice = opts.limit ? rows.slice(0, opts.limit) : rows;
  for (const row of slice) {
    const date = (row.date || row.show_date || row.performancedate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.skipped += 1;
      continue;
    }

    const year = parseShowYear(date);
    if (opts.year && year !== opts.year) continue;
    res.processed += 1;

    const existingList = byDate.get(date) ?? [];
    const rawReviews = row.reviews || row.fan_reviews || row.nugs_reviews || '';
    const reviewsList = parsePipeDelimitedReviews(
      rawReviews,
      resolvedPath.toLowerCase().includes('nugs') ? 'nugs' : 'bmfsdb'
    );

    const nugsId = row.nugs_id || row.nugs_release_id || row.container_id || undefined;
    const bmfsdbUuid = row.bmfsdb_uuid || row.uuid || undefined;
    const tour = row.tour || row.tour_name || undefined;
    const weather = row.weather || undefined;
    const moonPhase = row.moon_phase || row.moon || undefined;
    const posterUrl = row.poster_url || row.artwork_url || undefined;
    const setlist = row.setlist || row.songs || undefined;
    const notes = row.notes || row.show_notes || undefined;

    if (existingList.length > 0) {
      for (const existing of existingList) {
        const patch: Partial<YearDetailShow> = {
          ...(nugsId ? { nugsReleaseId: nugsId, nugsShowId: nugsId } : {}),
          ...(bmfsdbUuid ? { bmfsdbUuid } : {}),
          ...(tour ? { tour } : {}),
          ...(weather ? { weather } : {}),
          ...(moonPhase ? { moonPhase } : {}),
          ...(posterUrl ? { posterUrl } : {}),
          ...(setlist && !existing.setlist ? { setlist } : {}),
          ...(notes && !existing.notes ? { notes } : {}),
          ...(reviewsList.length > 0 ? { reviewsList } : {}),
        };

        const { merged, fieldsChanged } = mergeUpstreamMetadataSafely(existing, patch, overrides);
        if (fieldsChanged.length > 0) {
          const shard = shards.get(existing.year);
          if (shard) shard.shows[existing.id] = merged;
          res.updated += 1;
          res.diffs.push({
            showId: existing.id,
            date: existing.date,
            venue: existing.displayVenue,
            source: 'csv',
            action: 'updated',
            fieldsChanged,
          });
        }
      }
    } else if (row.venue) {
      // Add new reconciled historical date safely
      const newId = `${date}-csv-${res.added + 1}`;
      const newShow: YearDetailShow = {
        id: newId,
        groupKey: `${date}::${row.venue.toLowerCase()}`,
        displayVenue: row.venue,
        artist: row.artist || 'Billy Strings',
        date,
        year,
        venue: row.venue,
        city: row.city || '',
        state: row.state || '',
        country: row.country || undefined,
        tour,
        weather,
        moonPhase,
        posterUrl,
        nugsReleaseId: nugsId,
        nugsShowId: nugsId,
        bmfsdbUuid,
        setlist,
        notes,
        reviewsList: reviewsList.length > 0 ? reviewsList : undefined,
        parts: [],
      };
      newShow.parts = [newShow];

      let shard = shards.get(year);
      if (!shard) {
        shard = {
          version: 2,
          year,
          generatedAt: new Date().toISOString(),
          shows: {},
        };
        shards.set(year, shard);
      }
      shard.shows[newId] = newShow;
      res.added += 1;
      res.diffs.push({
        showId: newId,
        date,
        venue: row.venue,
        source: 'csv',
        action: 'added',
        fieldsChanged: ['new_show'],
      });
    }
  }

  return res;
}
