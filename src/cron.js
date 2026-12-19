require("dotenv").config();

const cron = require("node-cron");

const db = require("./db");
const { sync } = require("./sync");
const { verifyIntegrity } = require("./integrity-check");
const { fillMissingAlbumNames } = require("./services/releaseNameResolver");

let running = false;

async function runSync() {
  if (running) return;

  running = true;
  try {
    const count = db.prepare("SELECT COUNT(*) AS count FROM scrobbles").get().count;
    const result = await sync({ full: count === 0 });

    if (result.started === false) {
      console.log("⏭️ Sync already running in another process");
      return;
    }

    console.log("✅ Scheduled sync completed");
  } catch (error) {
    console.error("❌ Scheduled sync error:", error.message || error);
  } finally {
    running = false;
  }
}

runSync();

cron.schedule(process.env.SYNC_CRON || "*/5 * * * *", runSync);
cron.schedule(process.env.INTEGRITY_CRON || "0 3 * * *", verifyIntegrity);

// Gradual fill of album-less scrobbles: new listens synced without an album
// tag get their release name resolved from MusicBrainz (rate-limited queue,
// cached in release_names). One batch per hour is enough to drain the backlog
// over time; scripts/fill-missing-albums.js does the initial catch-up.
cron.schedule(process.env.ALBUM_FILL_CRON || "17 * * * *", async () => {
  try {
    const result = await fillMissingAlbumNames({
      maxMbids: Math.max(1, Number(process.env.ALBUM_FILL_BATCH_SIZE || 100))
    });
    if (result.attempted > 0) {
      console.log(
        `✅ Album names: ${result.resolved} résolus, ${result.updated} scrobbles mis à jour, ${result.remaining} MBIDs restants`
      );
    }
  } catch (error) {
    console.error("❌ Album name fill error:", error.message || error);
  }
});
