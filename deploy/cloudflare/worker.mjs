import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { apiError, route } from "./router.mjs";
import { mutateObject, objectKey, readObject, STORAGE_HOST } from "./r2.mjs";

const PORT = 8080;
const IDLE_MS = 300_000;
const IN_FLIGHT_LIMIT = 2;
const REQUEST_TIMEOUT_SECONDS = 120;

export class ObjectMutations extends DurableObject {
  #pending = Promise.resolve();

  async fetch(request) {
    const key = objectKey(request);
    if (!key || !["PUT", "DELETE"].includes(request.method)) {
      return new Response(null, { status: 404 });
    }
    // Keep the lease in this request's I/O context. An input gate across the
    // R2 I/O can also block delivery of an incoming request body.
    const previous = this.#pending;
    let release;
    this.#pending = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await mutateObject(this.env.WORKSHEETS, key, request);
    } catch {
      return new Response(null, { status: 503 });
    } finally {
      release();
    }
  }
}

export class PrivateStorage extends WorkerEntrypoint {
  async fetch(request) {
    const key = objectKey(request);
    if (!key) return new Response(null, { status: 404 });
    try {
      if (request.method === "GET") return await readObject(this.env.WORKSHEETS, key, request);
      if (["PUT", "DELETE"].includes(request.method)) {
        return await this.env.OBJECT_MUTATIONS.getByName(key).fetch(request);
      }
      return new Response(null, { status: 405 });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
}

export class ClarosContainer extends DurableObject {
  starting;
  inFlight = 0;
  ready = false;

  constructor(ctx, env) {
    super(ctx, env);
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(this.idleMs));
    }
  }

  get idleMs() {
    return IDLE_MS;
  }

  async fetch(request) {
    if (this.inFlight >= IN_FLIGHT_LIMIT) {
      return apiError(429, "backend_busy", "Other worksheet requests are in progress. Try again shortly.", 5);
    }
    this.inFlight += 1;
    try {
      this.starting ??= this.ensureReady().finally(() => { this.starting = undefined; });
      await this.starting;
      const publicHost = new URL(this.env.CLAROS_PUBLIC_ORIGIN).host;
      const headers = new Headers(request.headers);
      headers.set("Host", publicHost);
      const backendUrl = new URL(request.url);
      backendUrl.protocol = "http:";
      const proxyRequest = new Request(backendUrl, new Request(request, { headers }));
      const port = this.ctx.container.getTcpPort(PORT);
      if (!this.ctx.container.running || request.signal?.aborted) {
        return apiError(503, "backend_unavailable", "Claros could not start this action. Try again shortly.", 10);
      }
      return await port.fetch(proxyRequest);
    } catch {
      return apiError(503, "backend_unavailable", "Claros could not start the workspace. Try again shortly.", 10);
    } finally {
      this.inFlight -= 1;
    }
  }

  async ensureReady() {
    const container = this.ctx.container;
    if (!container.running) {
      this.ready = false;
      const env = this.runtimeEnvironment();
      await container.interceptOutboundHttp(STORAGE_HOST, this.ctx.exports.PrivateStorage({ props: {} }));
      container.start({ image: container.images.base, instance: "basic", enableInternet: true, env });
      await container.setInactivityTimeout(this.idleMs);
    }
    if (this.ready) return;

    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < 72; attempt += 1) {
      try {
        const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) {
          this.ready = true;
          return;
        }
      } catch {
        // The container has started but Uvicorn may still be loading.
      }
      await scheduler.wait(attempt < 15 ? 100 : 500);
    }
    throw new Error("Container readiness timed out");
  }

  runtimeEnvironment() {
    const { CLAROS_OPENAI_API_KEY, CLAROS_COOKIE_SECRET, CLAROS_REVIEW_TOKEN_SECRET } = this.env;
    if (!CLAROS_OPENAI_API_KEY || !CLAROS_COOKIE_SECRET || !CLAROS_REVIEW_TOKEN_SECRET) {
      throw new Error("Required secrets are missing");
    }

    return {
      CLAROS_ENVIRONMENT: "production",
      CLAROS_PUBLIC_ORIGIN: this.env.CLAROS_PUBLIC_ORIGIN,
      CLAROS_STORAGE_BACKEND: "r2",
      CLAROS_PDF_ENGINE: "openpdf",
      CLAROS_SEMANTIC_ENGINE: "openai",
      CLAROS_REALTIME_ENGINE: "openai",
      CLAROS_TUTORING_ENABLED: this.env.CLAROS_TUTORING_ENABLED ?? "true",
      CLAROS_TRANSCRIPTION_SCOPE_VERIFIED: this.env.CLAROS_TRANSCRIPTION_SCOPE_VERIFIED ?? "false",
      CLAROS_SPEECH_BUDGET_CENTS: this.env.CLAROS_SPEECH_BUDGET_CENTS ?? "0",
      CLAROS_COOKIE_SECRET,
      CLAROS_REVIEW_TOKEN_SECRET,
      CLAROS_OPENAI_API_KEY,
      CLAROS_REQUEST_TIMEOUT_SECONDS: String(REQUEST_TIMEOUT_SECONDS),
    };
  }
}

export default { fetch: route };
