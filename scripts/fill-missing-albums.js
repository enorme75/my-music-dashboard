require("dotenv").config();

const db = require("../src/db");
const { fillMissingAlbumNames } = require("../src/services/releaseNameResolver");
const { invalidateDashboardCache } = require("../src/services/dashboardCache");

// One-shot catch-up: resolves the release names of every album-less scrobble
// that carries a release MBID (leftovers from the Last.fm import, listens
// synced before the mapping existed…). Run it after a full sync so the MBIDs
// have been backfilled first:
//
//   npm run sync:full && npm run albums:fill
//
// Batches are processed most-listened first; MusicBrainz allows 1 req/s so
// large backlogs take a while. Failures are retried only after 24 h (see
// releaseNameResolver), so re-running the script the same day skips them.

const BATCH_SIZE = Math.max(1, Number(process.env.ALBUM_FILL_BATCH_SIZE || 200));
const MAX_BATCHES = Math.max(1, Number(process.env.ALBUM_FILL_MAX_BATCHES || 500));

async function main() {
  let totalUpdated = 0;

  for (let batch = 1; batch <= MAX_BATCHES; batch += 1) {
    const result = await fillMissingAlbumNames({ maxMbids: BATCH_SIZE });
    totalUpdated += result.updated;

    console.log(
      `batch ${batch}: ${result.attempted} MBIDs tentés, ${result.resolved} résolus, ` +
      `${result.updated} scrobbles mis à jour, ${result.remaining} restants`
    );

    if (result.attempted === 0) break;
  }

  if (totalUpdated > 0) invalidateDashboardCache();
  console.log(`✅ Terminé — ${totalUpdated} scrobbles mis à jour au total`);
}

main()
  .catch(error => {
    console.error("❌ Échec du rattrapage:", error.message || error);
    process.exitCode = 1;
  })
  .finally(() => db.close());
