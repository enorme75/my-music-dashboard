const test = require("node:test");
const assert = require("node:assert/strict");

const { assertListenBrainzResponse, assertListensPayload } = require("../src/utils/listenbrainzResponse");

test("accepts successful ListenBrainz responses and 204 as empty", () => {
  const data = { payload: { listens: [] } };
  assert.equal(assertListenBrainzResponse(200, data), data);
  assert.equal(assertListenBrainzResponse(204, undefined), null);
});

test("maps ListenBrainz {code, error} payloads to retryable errors on 429/5xx", () => {
  assert.throws(
    () => assertListenBrainzResponse(429, { code: 429, error: "Rate limit exceeded" }),
    error => {
      assert.equal(error.name, "ListenBrainzApiError");
      assert.equal(error.listenBrainzCode, 429);
      assert.equal(error.statusCode, 502);
      assert.equal(error.response.status, 429);
      assert.match(error.message, /Rate limit exceeded/);
      return true;
    }
  );

  assert.throws(
    () => assertListenBrainzResponse(503, { code: 503, error: "Listen store unavailable" }),
    error => Boolean(error.response)
  );
});

test("does not mark permanent ListenBrainz errors as retryable", () => {
  assert.throws(
    () => assertListenBrainzResponse(404, { code: 404, error: "User not found" }),
    error => {
      assert.equal(error.listenBrainzCode, 404);
      assert.equal(error.statusCode, 502);
      assert.equal(error.response, undefined);
      return true;
    }
  );

  assert.throws(
    () => assertListenBrainzResponse(400, { code: 400, error: "Invalid range: bogus" }),
    error => error.response === undefined
  );
});

test("rejects 2xx responses with a non-JSON body (LB busy page served as HTTP 200)", () => {
  // The observed failure mode: LB serves HTML with status 200, axios hands
  // over a raw string, and callers used to read it as "no listens" — the sync
  // walk then stopped early while reporting success.
  for (const body of ["<html>busy</html>", "", null, undefined]) {
    assert.throws(
      () => assertListenBrainzResponse(200, body),
      error => {
        assert.equal(error.name, "ListenBrainzApiError");
        assert.equal(error.response.status, 502); // retryable by fetchWithRetry
        return true;
      }
    );
  }
});

test("assertListensPayload validates the payload shape", () => {
  const payload = { count: 2, listens: [{ listened_at: 1 }, { listened_at: 2 }] };
  assert.equal(assertListensPayload({ payload }), payload);
  assert.deepEqual(assertListensPayload({ payload: { count: 0, listens: [] } }), { count: 0, listens: [] });

  // Empty bodies (204 no-content) stay legitimate "no data".
  assert.equal(assertListensPayload(null), null);
  assert.equal(assertListensPayload(""), null);
  assert.equal(assertListensPayload(undefined), null);

  // Malformed 2xx bodies throw a retryable error instead of reading as empty.
  for (const body of [{}, { payload: null }, { payload: {} }, { payload: { listens: "nope" } }, "<html>busy</html>"]) {
    assert.throws(
      () => assertListensPayload(body),
      error => {
        assert.equal(error.name, "ListenBrainzApiError");
        assert.equal(error.response.status, 502);
        return true;
      }
    );
  }
});
