const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Isolate the database before requiring the modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mmd-releasenames-"));
process.env.DATA_DIR = tmpDir;
process.env.DB_PATH = path.join(tmpDir, "test.db");

const db = require("../src/db");
const {
  fillMissingAlbumNames,
  resolveReleaseName
} = require("../src/services/releaseNameResolver");
const { getDashboardCacheRevision } = require("../src/services/dashboardCache");

const insert = db.prepare(`
  INSERT INTO scrobbles (artist, artist_main, artist_key, track, album, played_at, release_mbid)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const NOW = 1_800_000_000;
const NOW_MS = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function seed() {
  const rows = [
    ["Artist A", "Artist A", "txt:artist a", "Song 1", null, NOW - 100, "mbid-1"],
    ["Artist A", "Artist A", "txt:artist a", "Song 2", "", NOW - 200, "mbid-1"],
    // Already has an album: must never be overwritten.
    ["Artist A", "Artist A", "txt:artist a", "Song 3", "Keep Me", NOW - 300, "mbid-1"],
    ["Artist B", "Artist B", "txt:artist b", "Song 4", null, NOW - 400, "mbid-2"],
    // No MBID at all: untouchable.
    ["Artist B", "Artist B", "txt:artist b", "Song 5", null, NOW - 500, null]
  ];
  for (const row of rows) insert.run(...row);
}

test("fillMissingAlbumNames fills album-less scrobbles from their release MBID", async () => {
  seed();
  const calls = [];
  const fakeResolve = async mbid => {
    calls.push(mbid);
    return mbid === "mbid-2" ? null : "Resolved Title";
  };

  const revisionBefore = getDashboardCacheRevision();
  const result = await fillMissingAlbumNames({
    maxMbids: 10,
    resolveName: fakeResolve,
    now: NOW_MS
  });

  assert.deepEqual(calls.sort(), ["mbid-1", "mbid-2"]);
  assert.equal(result.attempted, 2);
  assert.equal(result.resolved, 1);
  assert.equal(result.updated, 2); // the two album-less mbid-1 rows only
  assert.equal(result.remaining, 0); // mbid-2 failed but is backed off for 24 h

  const filled = db.prepare("SELECT album FROM scrobbles WHERE release_mbid = 'mbid-1' ORDER BY played_at DESC").all();
  assert.deepEqual(filled.map(row => row.album), ["Resolved Title", "Resolved Title", "Keep Me"]);

  // Resolutions are cached, failures too (name NULL).
  const cached = db.prepare("SELECT release_mbid, name FROM release_names ORDER BY release_mbid").all();
  assert.deepEqual(cached, [
    { release_mbid: "mbid-1", name: "Resolved Title" },
    { release_mbid: "mbid-2", name: null }
  ]);

  // Filling albums changes the tops: the dashboard cache is invalidated.
  assert.ok(getDashboardCacheRevision() > revisionBefore);
});

test("failures are not retried within 24 h, then are", async () => {
  const calls = [];
  const fakeResolve = async mbid => {
    calls.push(mbid);
    return null;
  };

  // Same instant: mbid-2 was attempted just above, nothing left to do.
  const sameMoment = await fillMissingAlbumNames({ maxMbids: 10, resolveName: fakeResolve, now: NOW_MS });
  assert.equal(sameMoment.attempted, 0);
  assert.equal(calls.length, 0);

  // 24 h later: the failed MBID is retried.
  const later = await fillMissingAlbumNames({ maxMbids: 10, resolveName: fakeResolve, now: NOW_MS + DAY_MS + 1000 });
  assert.equal(later.attempted, 1);
  assert.deepEqual(calls, ["mbid-2"]);
});

test("resolveReleaseName caches hits for a year and misses for 24 h", async () => {
  let fetches = 0;
  const fetchTitle = async () => {
    fetches += 1;
    return "Fetched Title";
  };

  const first = await resolveReleaseName("mbid-9", { fetchTitle, now: NOW_MS });
  assert.equal(first, "Fetched Title");
  assert.equal(fetches, 1);

  // Cache hit: no new fetch.
  const second = await resolveReleaseName("mbid-9", { fetchTitle, now: NOW_MS + 1000 });
  assert.equal(second, "Fetched Title");
  assert.equal(fetches, 1);

  // A miss is cached too: no refetch within 24 h.
  const failingFetch = async () => {
    fetches += 1;
    return null;
  };
  const miss = await resolveReleaseName("mbid-10", { fetchTitle: failingFetch, now: NOW_MS });
  assert.equal(miss, null);
  const missAgain = await resolveReleaseName("mbid-10", { fetchTitle: failingFetch, now: NOW_MS + 1000 });
  assert.equal(missAgain, null);
  assert.equal(fetches, 2); // one fetch for mbid-9, one for mbid-10
});
