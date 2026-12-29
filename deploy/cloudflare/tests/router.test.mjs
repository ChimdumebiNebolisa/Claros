import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { dailyCapacityError, route } from "../router.mjs";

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

test("daily action exhaustion retries at UTC midnight", async () => {
  const midnight = Date.UTC(2026, 11, 18);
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
  const worker = new ClarosContainer(ctx, {
    CLAROS_PUBLIC_ORIGIN: origin,
    CLAROS_OPENAI_API_KEY: "fixture",
    CLAROS_COOKIE_SECRET: "fixture",
    CLAROS_REVIEW_TOKEN_SECRET: "fixture",
  });
  const post = (path = "/api/v2/assignments") => worker.fetch(request(path, { method: "POST" }));
  return { records, calls, post, worker, container, storage, clock };
}

test("eleven extra transcription sessions apply only on the approved UTC date", async t => {
  const { post, clock } = simulatedContainer(t);
  const start = Date.UTC(2026, 11, 29);
  for (const [day, limit] of [[start - 86_400_000, 12], [start, 23], [start + 86_400_000, 12]]) {
    clock.now = day + 100_000;
    for (let i = 0; i < limit; i++) {
      assert.equal((await post("/api/v2/realtime/client-secret")).status, 200);
    }
    assert.equal((await post("/api/v2/realtime/client-secret")).status, 429);
  }
});

test("legacy capacity records do not block worksheets or restart a running backend", async t => {
  const { records, clock, post, container, storage, worker } = simulatedContainer(t);
  records.set("upload-budget", { day: 0, count: 14 });
  records.set("backend-window", { day: 0, windows: 9, endsAt: clock.now + 1 });
  const read = t.mock.method(storage, "get");
  const start = t.mock.method(container, "start");
  const stop = t.mock.method(container, "destroy");
  const idle = t.mock.method(container, "setInactivityTimeout");
  for (let i = 0; i < 16; i++) {
    assert.equal((await post()).status, 200);
    clock.now += 600_000;
  }
  clock.now = 86_399_999;
  assert.equal((await worker.fetch(request("/api/v2/assignments/a"))).status, 200);
  clock.now += 1;
  assert.equal((await post()).status, 200);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(start.mock.callCount(), 1);
  assert.equal(stop.mock.callCount(), 0);
  assert.equal(idle.mock.calls[0].arguments[0], 300_000);
  const { env } = start.mock.calls[0].arguments[0];
  assert.equal("CLAROS_CONTAINER_DEADLINE_MS" in env, false);
  assert.equal(env.CLAROS_REQUEST_TIMEOUT_SECONDS, "120");
  container.running = false;
  assert.equal((await post()).status, 200);
  assert.equal(start.mock.callCount(), 2);
});

test("the remaining daily action caps apply before cold start and reset at midnight", async t => {
  const { records, post, container, clock } = simulatedContainer(t);
  const actions = [
    ["/api/v2/realtime/client-secret", "voice-budget", 12],
    ["/api/v2/assignments/a/exports", "export-budget", 24],
    ["/api/v2/assignments/a/questions/q/rephrase", "rephrase-budget", 16],
    ["/api/v2/assignments/a/questions/q/tutor-speech", "speech-budget", 120],
    ["/api/v2/assignments/a/questions/q/tutor-turns", "guidance-budget", 120],
    ["/api/v2/assignments/a/questions/q/guidance", "guidance-budget", 120],
  ];
  clock.now = 86_399_999;
  for (const [path, key, count] of actions) {
    records.set(key, { day: 0, count });
    const blocked = await post(path);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("Retry-After"), "1");
    assert.equal(container.running, false);
  }
  assert.equal((await post()).status, 200);
  clock.now++;
  for (const [path] of actions) assert.equal((await post(path)).status, 200);
  assert.deepEqual(records.get("guidance-budget"), { day: 1, count: 2 });
});

test("Make it clearer shares the tutoring pool, including its last request", async t => {
  const { worker, records, calls, post, clock } = simulatedContainer(t);
  const path = "/api/v2/assignments/a/questions/q/tutor-turns";
  const rewrite = () => worker.fetch(request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ explicit_intent: "rephrase" }),
  }));
  records.set("rephrase-budget", { day: 0, count: 16 });
  records.set("guidance-budget", { day: 0, count: 119 });
  assert.equal((await rewrite()).status, 200);
  assert.equal((await calls[0].json()).explicit_intent, "rephrase");
  assert.equal(records.get("guidance-budget").count, 120);
  assert.equal(records.get("rephrase-budget").count, 16);
  assert.equal((await post(path)).status, 429);
  assert.equal((await rewrite()).status, 429);
  assert.equal(calls.length, 1);
  assert.equal(records.get("guidance-budget").count, 120);
  clock.now = 86_400_000;
  assert.equal((await rewrite()).status, 200);
  assert.deepEqual(records.get("guidance-budget"), { day: 1, count: 1 });
});

test("concurrent worksheets share startup and retain the two-request limit", async t => {
  const { post, container, calls } = simulatedContainer(t);
  const start = t.mock.method(container, "start");
  const [a, b, c] = await Promise.all([post(), post(), post()]);
  assert.deepEqual([a.status, b.status, c.status], [200, 200, 429]);
  assert.equal((await c.json()).error.code, "backend_busy");
  assert.equal(start.mock.callCount(), 1);
  assert.equal(calls.length, 2);
});

test("only one concurrent action can take the final daily slot", async t => {
  const { post, records, calls } = simulatedContainer(t);
  records.set("voice-budget", { day: 0, count: 11 });
  const path = "/api/v2/realtime/client-secret";
  const responses = await Promise.all([post(path), post(path)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
  assert.deepEqual(records.get("voice-budget"), { day: 0, count: 12 });
  assert.equal(calls.length, 1);
});

test("actions count on the dispatch day across startup and storage waits", async t => {
  const { post, clock, container, storage, records } = simulatedContainer(t);
  clock.now = 86_399_999;
  const start = container.start;
  container.start = options => {
    clock.now++;
    start.call(container, options);
  };
  const path = "/api/v2/assignments/a/exports";
  assert.equal((await post(path)).status, 200);
  assert.deepEqual(records.get("export-budget"), { day: 1, count: 1 });
  clock.now = 2 * 86_400_000 - 1;
  const put = storage.put;
  storage.put = async (key, value) => {
    clock.now++;
    await put(key, value);
  };
  assert.equal((await post(path)).status, 200);
  assert.deepEqual(records.get("export-budget"), { day: 2, count: 1 });
});

test("cancellation before dispatch returns a reserved action and stops uploads", async t => {
  const { storage, calls, records, worker } = simulatedContainer(t);
  const controller = new AbortController();
  const put = storage.put;
  storage.put = async (key, value) => {
    await put(key, value);
    controller.abort();
  };
  for (const path of ["/api/v2/assignments/a/exports", "/api/v2/assignments"]) {
    const req = request(path, { method: "POST", signal: controller.signal });
    assert.equal((await worker.fetch(req)).status, 503);
  }
  assert.equal(records.get("export-budget").count, 0);
  assert.equal(calls.length, 0);
});

test("startup failures cost no action, but a lost response after dispatch still counts", async t => {
  const { records, post, container } = simulatedContainer(t);
  const start = container.start;
  const path = "/api/v2/assignments/a/exports";
  container.start = () => { throw new Error("startup failed"); };
  assert.equal((await post(path)).status, 503);
  assert.equal(records.has("export-budget"), false);
  container.start = start;
  container.fetch = async req => {
    if (req === "http://container/health") return new Response(null);
    throw new Error("response lost");
  };
  assert.equal((await post(path)).status, 503);
  assert.equal(records.get("export-budget").count, 1);
});
