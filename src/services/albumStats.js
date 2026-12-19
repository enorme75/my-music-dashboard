const db = require("../db");
const { ARTIST_COLUMN, ARTIST_KEY_COLUMN } = require("../utils/artistName");

// Album grouping shared by every "top albums" aggregation.
//
// Listens mapped by ListenBrainz carry a release MBID: they group by it, which
// is what ListenBrainz stats do (its server-side mapping canonicalizes each
// recording to one release, so editions and name variants of the same album
// merge into a single entry). Unmapped listens fall back to the artist+album
// text pair, so they still count locally instead of disappearing from the
// stats like they do on listenbrainz.org.
//
// char(31) (unit separator) joins the text fallback parts: it cannot appear
// in a tag, unlike a space, and unlike a NUL byte it survives JSON/HTML
// round-trips untouched.
const ALBUM_GROUP_KEY = `COALESCE(NULLIF(release_mbid, ''), COALESCE(${ARTIST_KEY_COLUMN}, '') || char(31) || album)`;

const ALBUM_WHERE = "album IS NOT NULL AND TRIM(album) != ''";

// Builds the paginated "top albums" query (rows + total count of groups).
// The displayed artist/album are the most frequent variants inside each group
// (ROW_NUMBER over per-variant counts), so internal album links keep pointing
// at names that actually exist in the local data.
function buildTopAlbumsQuery({ where = "", params = [], limit = 12, offset = 0, orderBy = "plays DESC" } = {}) {
  const whereSql = [ALBUM_WHERE, where].filter(Boolean).join(" AND ");

  const countSql = `
    SELECT COUNT(*) AS total
    FROM (
      SELECT 1
      FROM scrobbles
      WHERE ${whereSql}
      GROUP BY ${ALBUM_GROUP_KEY}
    )
  `;

  const rowsSql = `
    WITH per_variant AS (
      SELECT
        ${ALBUM_GROUP_KEY} AS grp,
        ${ARTIST_COLUMN} AS artist,
        album,
        MAX(NULLIF(album_image, '')) AS album_image,
        MAX(artist_mbid) AS artist_mbid,
        MAX(release_mbid) AS release_mbid,
        MIN(played_at) AS first_play,
        COUNT(*) AS variant_plays
      FROM scrobbles
      WHERE ${whereSql}
      GROUP BY grp, ${ARTIST_COLUMN}, album
    ),
    ranked AS (
      SELECT
        grp,
        artist,
        album,
        album_image,
        artist_mbid,
        release_mbid,
        MIN(first_play) OVER (PARTITION BY grp) AS first_play,
        SUM(variant_plays) OVER (PARTITION BY grp) AS plays,
        ROW_NUMBER() OVER (PARTITION BY grp ORDER BY variant_plays DESC, album, artist) AS rn
      FROM per_variant
    )
    SELECT artist, album, album_image, artist_mbid, release_mbid, first_play, plays
    FROM ranked
    WHERE rn = 1
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `;

  return {
    countSql,
    countParams: [...params],
    rowsSql,
    rowsParams: [...params, limit, offset]
  };
}

function getTopAlbumRows(options = {}) {
  const query = buildTopAlbumsQuery(options);
  return db.prepare(query.rowsSql).all(...query.rowsParams);
}

function countAlbumGroups({ where = "", params = [] } = {}) {
  const query = buildTopAlbumsQuery({ where, params, limit: 1 });
  return db.prepare(query.countSql).get(...query.countParams)?.total || 0;
}

module.exports = {
  ALBUM_GROUP_KEY,
  ALBUM_WHERE,
  buildTopAlbumsQuery,
  countAlbumGroups,
  getTopAlbumRows
};
