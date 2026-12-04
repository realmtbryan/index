import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadAllYearShards,
  parseCliOptions,
  saveShardsAndRebuildIndex,
  SyncConnectorResult,
} from './common';
import { runBmfsdbSync } from './bmfsdb';
import { runNugsSync } from './nugs';
import { runRelistenSync } from './relisten';
import { runYouTubeChaptersSync } from './youtube-chapters';
import { runCsvImportSync } from './import-csv';

const __filename = fileURLToPath(import.meta.url);

async function main() {
  const opts = parseCliOptions(process.argv.slice(2));
  console.log(
    `[sync] Starting StringsArchive multi-source sync (source=${opts.source}, year=${
      opts.year ?? 'all'
    }, dryRun=${opts.dryRun}, limit=${opts.limit ?? 'none'})`
  );

  const shards = loadAllYearShards(opts.year);
  if (shards.size === 0) {
    console.error(
      '[sync] No year shards found in public/data/years/. Run "npm run migrate:shards" first.'
    );
    process.exit(1);
  }

  const results: SyncConnectorResult[] = [];

  if (opts.source === 'all' || opts.source === 'relisten') {
    results.push(await runRelistenSync(shards, opts));
  }
  if (opts.source === 'all' || opts.source === 'nugs') {
    results.push(await runNugsSync(shards, opts));
  }
  if (opts.source === 'all' || opts.source === 'bmfsdb') {
    results.push(await runBmfsdbSync(shards, opts));
  }
  if (opts.source === 'all' || opts.source === 'youtube') {
    results.push(await runYouTubeChaptersSync(shards, opts));
  }
  if (opts.source === 'csv') {
    results.push(await runCsvImportSync(shards, opts));
  }

  console.log('\n=== StringsArchive Sync Diff Report ===');
  let totalChanges = 0;
  for (const r of results) {
    totalChanges += r.updated + r.added;
    console.log(
      `- [${r.connector}] processed=${r.processed} updated=${r.updated} added=${r.added} skipped=${r.skipped} errors=${r.errors.length}`
    );
    for (const diff of r.diffs.slice(0, 15)) {
      console.log(
        `    * ${diff.date} ${diff.venue} (${diff.showId}) -> ${diff.action}: [${diff.fieldsChanged.join(', ')}]`
      );
    }
    if (r.diffs.length > 15) {
      console.log(`    ... and ${r.diffs.length - 15} more changes`);
    }
    for (const err of r.errors.slice(0, 5)) {
      console.warn(`    ! ${err}`);
    }
  }

  if (totalChanges > 0) {
    saveShardsAndRebuildIndex(shards, opts.dryRun);
  } else {
    console.log('[sync] No changes detected.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('[sync] Fatal error:', err);
    process.exit(1);
  });
}
