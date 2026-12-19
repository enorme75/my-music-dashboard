const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Isolate the database before requiring the modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mmd-albumstats-"));
process.env.DATA_DIR = tmpDir;
process.env.DB_PATH = path.join(tmpDir, "test.db");

const db = require("../src/db");
const {
  buildTopAlbumsQuery,
  countAlbumGroups,
  getTopAlbumRows
} = require("../src/services/albumStats");

const insert = db.prepare(`
  INSERT INTO scrobbles (artist, artist_main, artist_key, track, album, played_at, release_mbid)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const NOW = 1_800_000_000;

function seed() {
  const rows = [
    // Same release MBID, two name variants: one group of 5, displayed under
    // the most frequent variant.
    ["Artist A", "Artist A", "txt:artist a", "Song 1", "Album X", NOW - 100, "mbid-1"],
    ["Artist A", "Artist A", "txt:artist a", "Song 2", "Album X", NOW - 200, "mbid-1"],
    ["Artist A", "Artist A", "txt:artist a", "Song 3", "Album X", NOW - 300, "mbid-1"],
    ["Artist A", "Artist A", "txt:artist a", "Song 4", "Album X (Deluxe)", NOW - 400, "mbid-1"],
    ["Artist A", "Artist A", "txt:artist a", "Song 5", "Album X (Deluxe)", NOW - 500, "mbid-1"],
    // Same album name but a different release MBID: separate group.
    ["Artist A", "Artist A", "txt:artist a", "Song 6", "Album X", NOW - 600, "mbid-2"],
    // No MBID: text fallback, one group per artist+album.
    ["Artist B", "Artist B", "txt:artist b", "Song 7", "Album Y", NOW - 700, null],
    ["Artist B", "Artist B", "txt:artist b", "Song 8", "Album Y", NOW - 800, null],
    // NULL album: excluded even when it carries a MBID.
    ["Artist B", "Artist B", "txt:artist b", "Song 9", null, NOW - 900, "mbid-3"]
  ];
  for (const row of rows) insert.run(...row);
}

test("variants sharing a release MBID merge into one group", () => {
  seed();
  const rows = getTopAlbumRows({ limit: 10 });

  assert.equal(rows.length, 3);
  assert.equal(rows[0].album, "Album X"); // most frequent variant wins
  assert.equal(rows[0].plays, 5);
  assert.equal(rows[0].release_mbid, "mbid-1");
});

test("same album name under different release MBIDs stays split", () => {
  const rows = getTopAlbumRows({ limit: 10 });
  const albumX = rows.filter(row => row.album === "Album X");

  assert.equal(albumX.length, 2);
  assert.deepEqual(albumX.map(row => row.plays).sort((a, b) => b - a), [5, 1]);
  assert.deepEqual(
    albumX.map(row => row.release_mbid).sort(),
    ["mbid-1", "mbid-2"]
  );
});

test("listens without MBID fall back to the artist+album text pair", () => {
  const rows = getTopAlbumRows({ limit: 10 });
  const albumY = rows.filter(row => row.album === "Album Y");

  assert.equal(albumY.length, 1);
  assert.equal(albumY[0].artist, "Artist B");
  assert.equal(albumY[0].plays, 2);
  assert.equal(albumY[0].release_mbid, null);
});

test("countAlbumGroups matches the number of row groups", () => {
  assert.equal(countAlbumGroups(), 3);
});

test("period filter applies before grouping", () => {
  const filter = { where: "played_at >= ?", params: [NOW - 250] };
  const rows = getTopAlbumRows({ ...filter, limit: 10 });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].album, "Album X");
  assert.equal(rows[0].plays, 2); // only the plays at NOW-100 and NOW-200
  assert.equal(countAlbumGroups(filter), 1);
});

test("buildTopAlbumsQuery paginates", () => {
  const query = buildTopAlbumsQuery({ limit: 1, offset: 1 });
  const rows = db.prepare(query.rowsSql).all(...query.rowsParams);
  const total = db.prepare(query.countSql).get(...query.countParams).total;

  assert.equal(total, 3);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].album, "Album Y"); // second group by plays DESC
  assert.equal(rows[0].plays, 2);
});
