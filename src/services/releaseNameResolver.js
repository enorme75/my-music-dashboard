const db = require("../db");
const { mbGet } = require("./musicbrainz");
const { invalidateDashboardCache } = require("./dashboardCache");

// Fills scrobbles that were synced without an album tag.
//
// ListenBrainz listens carry release MBIDs (from its server-side MusicBrainz
// mapping) but no release name, so the name has to be resolved from
// MusicBrainz. Resolved titles are cached in the release_names table: hits are
// kept for a year, failures are retried only after 24 h so a rate-limited or
// busy MusicBrainz cannot be hammered by every sync.
const HIT_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

const getCachedName = db.prepare(`
  SELECT name, updated_at
  FROM release_names
  WHERE release_mbid = ?
`);

const rememberName = db.prepare(`
  INSERT INTO release_names (release_mbid, name, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(release_mbid) DO UPDATE SET
    name = excluded.name,
    updated_at = excluded.updated_at
`);

const fillAlbum = db.prepare(`
  UPDATE scrobbles
  SET album = ?
  WHERE release_mbid = ?
    AND (album IS NULL OR TRIM(album) = '')
`);

const findPendingMbids = db.prepare(`
  SELECT s.release_mbid AS mbid, COUNT(*) AS listens
  FROM scrobbles s
  LEFT JOIN release_names r ON r.release_mbid = s.release_mbid
  WHERE (s.album IS NULL OR TRIM(s.album) = '')
    AND s.release_mbid IS NOT NULL
    AND TRIM(s.release_mbid) != ''
    AND (r.release_mbid IS NULL OR r.updated_at < ?)
  GROUP BY s.release_mbid
  ORDER BY listens DESC
  LIMIT ?
`);

const countPendingMbids = db.prepare(`
  SELECT COUNT(*) AS total
  FROM (
    SELECT s.release_mbid
    FROM scrobbles s
    LEFT JOIN release_names r ON r.release_mbid = s.release_mbid
    WHERE (s.album IS NULL OR TRIM(s.album) = '')
      AND s.release_mbid IS NOT NULL
      AND TRIM(s.release_mbid) != ''
      AND (r.release_mbid IS NULL OR r.updated_at < ?)
    GROUP BY s.release_mbid
  )
`);

async function fetchReleaseTitle(mbid) {
  const data = await mbGet(`/release/${encodeURIComponent(mbid)}`, { inc: "artist-credits" });
  const title = String(data?.title || "").trim();
  return title || null;
}

// Cache-first resolution of a release MBID to its canonical title.
async function resolveReleaseName(mbid, { fetchTitle = fetchReleaseTitle, now = Date.now() } = {}) {
  const id = String(mbid || "").trim();
  if (!id) return null;

  const cached = getCachedName.get(id);
  if (cached) {
    const ttl = cached.name ? HIT_TTL_MS : MISS_TTL_MS;
    if (now - Number(cached.updated_at || 0) < ttl) return cached.name || null;
  }

  let name = null;
  try {
    name = await fetchTitle(id);
  } catch {
    name = null;
  }

  rememberName.run(id, name, now);
  return name;
}

// Resolves up to maxMbids release MBIDs carried by album-less scrobbles and
// fills their album column. Most-listened MBIDs go first. Safe to call after
// every sync: new listens without an album tag are picked up gradually, and
// the MusicBrainz queue in musicbrainz.js keeps the request rate at 1/s.
async function fillMissingAlbumNames({ maxMbids = 25, resolveName = resolveReleaseName, now = Date.now() } = {}) {
  const retryBefore = now - MISS_TTL_MS;
  const pending = findPendingMbids.all(retryBefore, maxMbids);

  let resolved = 0;
  let updated = 0;

  for (const row of pending) {
    const name = await resolveName(row.mbid, { now });
    // Backoff bookkeeping belongs to the fill loop, not to the resolver:
    // whatever resolveName did (fetch, cache hit, failure), the MBID is not
    // re-attempted within MISS_TTL_MS.
    rememberName.run(row.mbid, name, now);
    if (!name) continue;
    resolved += 1;
    updated += fillAlbum.run(name, row.mbid).changes;
  }

  if (updated > 0) invalidateDashboardCache();

  return {
    attempted: pending.length,
    resolved,
    updated,
    remaining: countPendingMbids.get(retryBefore).total
  };
}

module.exports = {
  fetchReleaseTitle,
  fillMissingAlbumNames,
  resolveReleaseName
};
