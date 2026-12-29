import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { backendWindow, dailyCapacityError, route, worksheetLimit } from "../router.mjs";

const origin = "https://useclaros.tech";
const request = (path, options) => new Request(origin + path, options);

function testEnv(enabled = "true") {
  const seen = [];
  const env = {
    CLAROS_PUBLIC_ORIGIN: origin,
    CLAROS_API_ENABLED: enabled,
    ASSETS: { fetch: () => new Response("static") },
    API_RATE: { async limit() { return { success: true }; } },
    CLAROS_CONTAINER: {
      getByName(name) {
        assert.equal(name, "public");
        return { async fetch(req) { seen.push(req); return new Response("api"); } };
      },
    },
  };
  return { env, seen };
}

test("assets, edge health and internal routes never start a container", async () => {
  const { env, seen } = testEnv();
  for (const path of ["/", "/app", "/assets/test.js"]) {
    const response = await route(request(path), env);
    assert.equal(await response.text(), "static");
    assert.match(response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/u);
  }
  assert.deepEqual(await (await route(request("/health"), env)).json(), { status: "ok", layer: "edge" });
  assert.equal((await route(request("/__smoke/object"), env)).status, 404);
  assert.equal((await route(request("/api/v1/assignments"), env)).status, 404);
  assert.equal(seen.length, 0);
});

test("blocked deployment, origin, request size and quotas are checked before waking the backend", async () => {
  const { env, seen } = testEnv("false");
  const getAssignment = request("/api/v2/assignments/asgn_1");
  assert.equal((await route(getAssignment, env)).status, 503);
  env.CLAROS_API_ENABLED = "true";
  const path = "/api/v2/assignments";
  assert.equal((await route(request(path, { method: "POST" }), env)).status, 403);
  assert.equal((await route(request(path, {
    method: "POST", headers: { Origin: origin, "Content-Length": "10551297" },
  }), env)).status, 413);
  env.API_RATE.limit = async () => ({ success: false });
  assert.equal((await route(getAssignment, env)).status, 429);
  assert.equal(seen.length, 0);
});

test("HTTP redirects keep the configured host, path and query", async () => {
  const { env, seen } = testEnv();
  for (const path of ["/app/asgn_1?source=sample", "//example.invalid/app?source=sample"]) {
    const response = await route(new Request("http://useclaros.tech" + path), env);
    assert.equal(response.status, 308);
    assert.equal(response.headers.get("Location"), origin + path);
  }
  assert.equal((await route(new Request("https://example.invalid/app"), env)).status, 404);
  assert.equal(seen.length, 0);
});

test("retired paths and invalid API requests never consume edge or container capacity", async () => {
  const { env, seen } = testEnv();
  let admissions = 0;
  env.API_RATE.limit = async () => { admissions += 1; return { success: true }; };
  for (const path of [
    "/legacy", "/legacy/", "/legacy/app", "/legacy%2Fapp", "/api/v2", "/api/v2/unknown",
    "/api/v2/assignments/asgn_1/other", "/api/v2/assignments/asgn_1/pages/9/context",
    "/api/v2/assignments/asgn_1/pages/0/question-blocks", "/api/v2/assignments/foo%2Fbar",
    "/api/v2/assignments/asgn_1/questions/q_1/unknown", "/api/v2/assignments/asgn_1/exports/exp_1/file",
  ]) {
    assert.equal((await route(request(path), env)).status, 404, path);
  }
  for (const [method, path] of [
    ["GET", "/api/v2/assignments"], ["GET", "/api/v2/realtime/client-secret"],
    ["DELETE", "/api/v2/assignments/asgn_1"], ["POST", "/api/v2/assignments/asgn_1/source"],
    ["PATCH", "/api/v2/assignments/asgn_1/questions/q_1/confirm"],
  ]) {
    const req = request(path, { method, headers: { Origin: origin } });
    assert.equal((await route(req, env)).status, 405, method + " " + path);
  }
  assert.equal(admissions, 0);
  assert.equal(seen.length, 0);
});

test("all published FastAPI worksheet operations reach the backend", async () => {
  const { env, seen } = testEnv();
  const schema = new URL("../../../backend/openapi.json", import.meta.url);
  const { paths } = JSON.parse(await readFile(schema, "utf8"));
  for (const [template, operations] of Object.entries(paths)) {
    if (!template.startsWith("/api/v2/")) continue;
    const path = template.replace("{assignment_id}", "asgn_A-1")
      .replace("{question_id}", "q_1").replace("{export_id}", "exp_1")
      .replace("{page_number}", "8");
    for (const verb of Object.keys(operations)) {
      const method = verb.toUpperCase();
      const req = request(path + "?preview=true", { method, headers: { Origin: origin } });
      assert.equal((await route(req, env)).status, 200, method + " " + path);
      assert.equal(seen.at(-1), req);
    }
  }
  assert.ok(seen.length > 0);
});

test("admitted requests forward origin and owner session to a single backend", async () => {
  const { env, seen } = testEnv();
  const api = request("/api/v2/assignments", {
    method: "POST",
    headers: { Origin: origin, Cookie: "claros_owner=synthetic" },
  });
  assert.equal(await (await route(api, env)).text(), "api");
  assert.equal(seen[0].headers.get("Cookie"), "claros_owner=synthetic");
  assert.equal(seen[0].headers.get("Origin"), origin);
});

test("the durable budget reserves three ten-minute windows per UTC day", () => {
  const now = 10_000;
  const a = backendWindow(undefined, now);
  assert.deepEqual(a, { day: 0, windows: 1, endsAt: 610_000 });
  assert.equal(backendWindow(a, 50_000), a);
  const b = backendWindow(a, a.endsAt);
  const c = backendWindow(b, b.endsAt);
  assert.equal(backendWindow(c, c.endsAt - 1), c);
  assert.equal(backendWindow(c, c.endsAt), null);
  assert.equal(backendWindow(c, 86_399_000), null);
  assert.equal(backendWindow(c, 86_400_000).windows, 1);
});

test("the six additional voice testing windows and starts expire at UTC midnight", () => {
  const day = Date.UTC(2026, 11, 29);
  assert.equal(worksheetLimit(day - 1), 8);
  assert.equal(worksheetLimit(day), 14);
  assert.equal(worksheetLimit(day + 86_400_000), 8);
  let window;
  for (let count = 1; count <= 9; count++) {
    window = backendWindow(window, window?.endsAt ?? day);
    assert.equal(window.windows, count);
  }
  assert.equal(backendWindow(window, window.endsAt), null);
  for (const adjacent of [day - 86_400_000, day + 86_400_000]) {
    for (let i = 0; i < 3; i++) window = backendWindow(window, adjacent + i * 600_000);
    assert.equal(backendWindow(window, window.endsAt), null);
  }
});

test("daily exhaustion retries at UTC midnight even when no final window fits", async () => {
  const midnight = Date.UTC(2026, 11, 18);
  assert.equal(backendWindow(undefined, midnight - 599_999), null);
  for (const [remainingMs, seconds] of [[43_200_000, "43200"], [599_999, "600"], [1, "1"]]) {
    const response = dailyCapacityError("Daily capacity reached.", midnight - remainingMs);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("Retry-After"), seconds);
    const { error } = await response.json();
    assert.equal(error.code, "demo_capacity");
    assert.equal(error.message, "Daily capacity reached. Try again after midnight UTC.");
  }
});

// Execute the real Worker with only the Cloudflare host interfaces substituted.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "cloudflare:workers") return next(specifier, context);
    const source = `export class DurableObject {
      constructor(ctx, env) { this.ctx = ctx; this.env = env; }
    }
    export class WorkerEntrypoint {}`;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
  },
});
const { ClarosContainer } = await import("../worker.mjs");
hooks.deregister();

function simulatedContainer(t) {
  const clock = { now: 100_000 };
  t.mock.method(Date, "now", () => clock.now);
  const records = new Map();
  let pending = Promise.resolve();
  const storage = {
    async get(keys) {
      if (!Array.isArray(keys)) return records.get(keys);
      return new Map(keys.map(key => [key, records.get(key)]));
    },
    async put(key, value) { records.set(key, value); },
    transaction(action) {
      pending = pending.then(() => action(storage));
      return pending;
    },
  };
  const calls = [];
  const container = {
    running: false,
    images: { base: "fixture" },
    async interceptOutboundHttp() {},
    async setInactivityTimeout() {},
    start() { this.running = true; },
    async destroy() { this.running = false; },
    getTcpPort() { return this; },
    async fetch(req) {
      if (req === "http://container/health") return new Response(null);
      calls.push(req);
      return new Response("api");
    },
  };
  const ctx = { storage, container, exports: { PrivateStorage: () => ({}) } };
  const worker = new ClarosContainer(ctx, { CLAROS_PUBLIC_ORIGIN: origin });
  worker.runtimeEnvironment = () => ({});
  const post = (path = "/api/v2/assignments") => worker.fetch(request(path, { method: "POST" }));
  return { records, calls, post, worker, container, storage, clock };
}

test("two extra transcription sessions apply only on the approved UTC date", async t => {
  const { post, clock } = simulatedContainer(t);
  const start = Date.UTC(2026, 11, 29);
  for (const [day, limit] of [[start - 86_400_000, 12], [start, 14], [start + 86_400_000, 12]]) {
    clock.now = day + 100_000;
    for (let i = 0; i < limit; i++) {
      assert.equal((await post("/api/v2/realtime/client-secret")).status, 200);
    }
    assert.equal((await post("/api/v2/realtime/client-secret")).status, 429);
  }
});

test("exhausted runtime and exhausted actions never spend each other's remaining allowance", async t => {
  const { records, calls, post, container } = simulatedContainer(t);
  records.set("backend-window", { day: 0, windows: 3, endsAt: 90_000 });
  for (const path of ["assignments", "assignments", "realtime/client-secret", "assignments/a/exports",
    "assignments/a/questions/q/tutor-turns", "assignments/a/questions/q/tutor-speech"]) {
    assert.equal((await post("/api/v2/" + path)).status, 429);
  }
  assert.equal(records.size, 1);
  records.delete("backend-window");
  records.set("upload-budget", { day: 0, count: 8 });
  assert.equal((await post()).status, 429);
  assert.equal(records.has("backend-window"), false);
  assert.equal(container.running, false);
  assert.equal(calls.length, 0);
});

test("a closing window refuses slow work without rolling over or blocking shorter calls", async t => {
  const { records, clock, post, calls, container, worker } = simulatedContainer(t);
  const window = { day: 0, windows: 2, endsAt: clock.now + 120_000 };
  records.set("backend-window", window);
  for (const path of ["/api/v2/assignments", "/api/v2/assignments/a/exports"]) {
    const blocked = await post(path);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("Retry-After"), "120");
  }
  assert.equal(container.running, false);
  assert.equal(records.size, 1);
  assert.equal((await post("/api/v2/assignments/a/questions/q/tutor-turns")).status, 200);
  assert.equal(records.get("guidance-budget").count, 1);
  clock.now = window.endsAt - 1;
  assert.equal((await worker.fetch(request("/api/v2/assignments/a"))).status, 429);
  assert.equal((await post("/api/v2/assignments/a/questions/q/confirm")).status, 429);
  assert.equal(records.get("backend-window"), window);
  assert.equal(calls.length, 1);
  clock.now = window.endsAt;
  assert.equal((await post()).status, 200);
  assert.equal(records.get("backend-window").windows, 3);
  assert.equal(records.get("upload-budget").count, 1);
});

test("expiry during startup or a quota write cancels the action before dispatch", async t => {
  const { records, calls, post, container, storage, clock } = simulatedContainer(t);
  records.set("upload-budget", { day: 0, count: 5 });
  records.set("backend-window", { day: 0, windows: 1, endsAt: clock.now + 130_000 });
  const fetch = container.fetch;
  container.fetch = async req => {
    if (req === "http://container/health") clock.now += 6000;
    return fetch.call(container, req);
  };
  assert.equal((await post()).status, 429);
  assert.equal(records.get("upload-budget").count, 5);
  const put = storage.put;
  storage.put = async (key, value) => {
    if (key === "guidance-budget") clock.now += 95_000;
    await put(key, value);
  };
  assert.equal((await post("/api/v2/assignments/a/questions/q/tutor-turns")).status, 429);
  assert.equal(records.get("guidance-budget").count, 0);
  assert.equal(calls.length, 0);
});

test("concurrent uploads share startup and only one takes the last daily start", async t => {
  const { records, calls, post } = simulatedContainer(t);
  records.set("upload-budget", { day: 0, count: 7 });
  const responses = await Promise.all([post(), post()]);
  assert.deepEqual(responses.map(res => res.status).sort(), [200, 429]);
  assert.equal(records.get("upload-budget").count, 8);
  assert.equal(records.get("backend-window").windows, 1);
  assert.equal(calls.length, 1);
});

test("startup failures cost no action, but a lost response after dispatch still counts", async t => {
  const { records, post, container } = simulatedContainer(t);
  const start = container.start;
  container.start = () => { throw new Error("startup failed"); };
  assert.equal((await post()).status, 503);
  assert.equal(records.has("upload-budget"), false);
  container.start = start;
  container.fetch = async req => {
    if (req === "http://container/health") return new Response(null);
    throw new Error("response lost");
  };
  assert.equal((await post()).status, 503);
  assert.equal(records.get("upload-budget").count, 1);
  assert.equal(records.get("backend-window").windows, 1);
});
