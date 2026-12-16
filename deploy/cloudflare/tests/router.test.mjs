import assert from "node:assert/strict";
import test from "node:test";
import { backendWindow, route } from "../router.mjs";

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
  assert.equal((await route(request("/api/v2/assignments"), env)).status, 503);
  env.CLAROS_API_ENABLED = "true";
  const path = "/api/v2/assignments";
  assert.equal((await route(request(path, { method: "POST" }), env)).status, 403);
  assert.equal((await route(request(path, {
    method: "POST", headers: { Origin: origin, "Content-Length": "10551297" },
  }), env)).status, 413);
  env.API_RATE.limit = async () => ({ success: false });
  assert.equal((await route(request(path), env)).status, 429);
  assert.equal(seen.length, 0);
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
  assert.equal(backendWindow(c, c.endsAt), null);
  assert.equal(backendWindow(c, 86_399_000), null);
  assert.equal(backendWindow(c, 86_400_000).windows, 1);
});
