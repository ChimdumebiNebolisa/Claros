const MAX_UPLOAD_BODY = 10 * 1024 * 1024 + 64 * 1024;
const MUTATIONS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Keep the edge admission boundary aligned with backend/openapi.json.
const ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,95}";
const ASSIGNMENT = "/api/v2/assignments/" + ID;
const QUESTION = ASSIGNMENT + "/questions/" + ID;
const API_ROUTES = [
  [/^\/api\/v2\/(?:assignments|realtime\/client-secret)$/u, ["POST"]],
  [new RegExp(`^${ASSIGNMENT}$`, "u"), ["GET"]],
  [new RegExp(`^${ASSIGNMENT}/source$`, "u"), ["GET", "HEAD"]],
  [new RegExp(`^${ASSIGNMENT}/pages/[1-8]/(?:context|question-blocks)$`, "u"), ["GET"]],
  [new RegExp(`^${ASSIGNMENT}/question-setup$`, "u"), ["GET", "PATCH"]],
  [new RegExp(`^${ASSIGNMENT}/question-setup/selection-preview$`, "u"), ["POST"]],
  [new RegExp(`^${QUESTION}/(?:candidates|guidance|rephrase|review|confirm)$`, "u"), ["POST"]],
  [new RegExp(`^${QUESTION}/answer$`, "u"), ["PATCH"]],
  [new RegExp(`^${ASSIGNMENT}/tutor-state$`, "u"), ["GET"]],
  [new RegExp(`^${ASSIGNMENT}/tutor-session/end$`, "u"), ["POST"]],
  [new RegExp(`^${QUESTION}/(?:tutor-context(?:/cancel)?|tutor-turns|tutor-speech)$`, "u"), ["POST"]],
  [new RegExp(`^${ASSIGNMENT}/exports$`, "u"), ["POST"]],
  [new RegExp(`^${ASSIGNMENT}/exports/${ID}$`, "u"), ["GET"]],
  [new RegExp(`^${ASSIGNMENT}/exports/${ID}/download$`, "u"), ["GET", "HEAD"]],
];
const PROTECTION = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://api.openai.com; " +
    "worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000",
};

export function apiError(status, code, message, retryAfter) {
  const headers = { "Cache-Control": "private, no-store" };
  if (retryAfter) headers["Retry-After"] = String(retryAfter);
  return Response.json(
    { error: { code, message, recoverable: status !== 403 && status !== 404 } },
    { status, headers },
  );
}

export async function route(request, env) {
  const url = new URL(request.url);
  const canonical = new URL(env.CLAROS_PUBLIC_ORIGIN);
  if (url.origin !== canonical.origin) {
    if (url.protocol === "http:" && canonical.protocol === "https:" && url.host === canonical.host) {
      canonical.pathname = url.pathname;
      canonical.search = url.search;
      return Response.redirect(canonical.href, 308);
    }
    return apiError(404, "route_not_found", "This Claros address is unavailable.");
  }
  const isApi = url.pathname === "/api/v2" || url.pathname.startsWith("/api/v2/");
  if (!isApi) {
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return apiError(404, "route_not_found", "This Claros route is unavailable.");
    }
    if (
      /^\/(?:api|legacy)(?:\/|$)/u.test(path) ||
      path.startsWith("/__") || !["GET", "HEAD"].includes(request.method)
    ) {
      return apiError(404, "route_not_found", "This Claros route is unavailable.");
    }
    if (url.pathname === "/health") {
      return new Response(request.method === "HEAD" ? null : '{"status":"ok","layer":"edge"}', {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    for (const [name, value] of Object.entries(PROTECTION)) {
      headers.set(name, value);
    }
    return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
  }

  const methods = API_ROUTES.find(([pattern]) => pattern.test(url.pathname))?.[1];
  if (!methods) {
    return apiError(404, "route_not_found", "This Claros route is unavailable.");
  }
  if (!methods.includes(request.method)) {
    return apiError(405, "method_not_allowed", "This request method is unavailable.");
  }
  if (MUTATIONS.has(request.method) &&
      (request.headers.get("Origin") !== canonical.origin ||
        request.headers.get("Sec-Fetch-Site")?.toLowerCase() === "cross-site")) {
    return apiError(403, "origin_forbidden", "This request did not come from the Claros application.");
  }
  if (Number(request.headers.get("Content-Length")) > MAX_UPLOAD_BODY) {
    return apiError(413, "file_too_large", "This PDF is larger than the 10 MiB limit.");
  }
  if (env.CLAROS_API_ENABLED !== "true") {
    return apiError(503, "demo_unavailable", "The worksheet workspace is unavailable right now.");
  }
  try {
    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.API_RATE.limit({ key })).success) {
      return apiError(429, "rate_limit_exceeded", "Too many requests. Wait a moment and try again.", 60);
    }
    return await env.CLAROS_CONTAINER.getByName("public").fetch(request);
  } catch {
    return apiError(503, "backend_unavailable", "Claros could not open the workspace. Try again shortly.", 10);
  }
}

const DAY_MS = 86_400_000;
const WINDOW_MS = 600_000;
const DAILY_WINDOWS = 3;

export function dailyCapacityError(message, now = Date.now()) {
  const secondsToMidnight = Math.ceil((DAY_MS - now % DAY_MS) / 1000);
  return apiError(429, "demo_capacity", `${message} Try again after midnight UTC.`, secondsToMidnight);
}

// One-time replacement capacity and a follow-up release verification.
function additionalStarts(now) {
  return Math.floor(now / DAY_MS) === Date.UTC(2026, 11, 29) / DAY_MS ? 6 : 0;
}

export function voiceLimit(now) {
  return additionalStarts(now) ? 14 : 12;
}

export function worksheetLimit(now) {
  return 8 + additionalStarts(now);
}

export function backendWindow(previous, now) {
  const day = Math.floor(now / DAY_MS);
  if (previous?.endsAt > now) return previous;
  const windows = previous?.day === day ? previous.windows : 0;
  const limit = DAILY_WINDOWS + additionalStarts(now);
  if (windows >= limit || (day + 1) * DAY_MS - now < WINDOW_MS) return null;
  return { day, windows: windows + 1, endsAt: now + WINDOW_MS };
}

export function windowClosingError(window, requiredMs, now = Date.now()) {
  const remaining = window.endsAt - now;
  if (remaining >= requiredMs) return null;
  // Check the next slot without reserving it or extending the current one.
  if (!backendWindow(window, Math.max(now, window.endsAt))) {
    return dailyCapacityError("The last processing window is ending.", now);
  }
  const seconds = Math.max(1, Math.ceil(remaining / 1000));
  return apiError(429, "backend_busy", `The processing window is ending. Try again in ${seconds} seconds.`, seconds);
}
