// ListenBrainz returns HTTP error codes with a JSON body shaped as
// { "code": <http code>, "error": "<message>" }. 204 means "no data" for the
// stats endpoints and carries no body.
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

// Builds an error that fetchWithRetry will retry (502 is in its retryable
// statuses): LB hiccups — busy page served as HTTP 200, malformed payload —
// are transient, so callers must retry instead of reading them as "no data".
function retryableApiError(message) {
  const error = new Error(`[ListenBrainz] ${message}`);
  error.name = "ListenBrainzApiError";
  error.statusCode = 502;
  error.response = { status: 502, headers: {} };
  return error;
}

function assertListenBrainzResponse(status, data) {
  if (status === 204) return null;
  if (status >= 200 && status < 300) {
    // LB occasionally serves its busy/error page as HTTP 200 with an HTML
    // body: axios hands over a raw string and callers would silently read it
    // as "no listens" (empty batch → the sync walk stops early while
    // reporting success). Fail loudly and retryably instead.
    if (data === null || typeof data !== "object") {
      throw retryableApiError("Invalid (non-JSON) response body");
    }
    return data;
  }

  const error = new Error(`[ListenBrainz] ${data?.error || `Request failed (HTTP ${status})`}`);
  error.name = "ListenBrainzApiError";
  error.listenBrainzCode = Number(data?.code ?? status);
  error.statusCode = 502;

  if (RETRYABLE_STATUSES.has(status)) {
    error.response = { status, headers: {} };
  }

  throw error;
}

// Validates the shape of a /listens response body. A 2xx whose payload lacks
// the listens array (LB hiccup) must not be read as "no listens": the sync
// walk treats an empty batch as end-of-history and would stop early while
// reporting success. Empty bodies (204 no-content) stay legitimate "no data".
// Returns the payload, or null for empty bodies.
function assertListensPayload(data) {
  if (data === null || data === undefined || data === "") return null;
  if (typeof data !== "object" || !data.payload || !Array.isArray(data.payload.listens)) {
    throw retryableApiError("Malformed listens payload");
  }
  return data.payload;
}

module.exports = { assertListenBrainzResponse, assertListensPayload, RETRYABLE_STATUSES };
