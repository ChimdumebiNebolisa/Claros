import { ClarosContainer, ObjectMutations, PrivateStorage } from "../worker.mjs";
import { route } from "../router.mjs";

export { ObjectMutations, PrivateStorage };

// This entrypoint is only used by the loopback Wrangler smoke configuration.
export class LocalClarosContainer extends ClarosContainer {
  get idleMs() {
    return 5_000;
  }

  running() {
    return this.ctx.container.running;
  }

  async stop() {
    if (this.ctx.container.running) await this.ctx.container.destroy();
  }

  runtimeEnvironment(endsAt) {
    return {
      CLAROS_ENVIRONMENT: "test",
      CLAROS_PUBLIC_ORIGIN: this.env.CLAROS_PUBLIC_ORIGIN,
      CLAROS_STORAGE_BACKEND: "r2",
      CLAROS_PDF_ENGINE: "openpdf",
      CLAROS_CONTAINER_DEADLINE_MS: String(endsAt),
    };
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.origin !== "http://127.0.0.1:18787") return new Response(null, { status: 404 });
    if (url.pathname === "/__smoke/running") {
      return Response.json(await env.CLAROS_CONTAINER.getByName("public").running());
    }
    if (url.pathname === "/__smoke/stop" && request.method === "POST") {
      await env.CLAROS_CONTAINER.getByName("public").stop();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/__smoke/object") {
      if (!url.searchParams.get("key")?.startsWith("assignments/synthetic-smoke/")) {
        return new Response(null, { status: 404 });
      }
      return ctx.exports.PrivateStorage({ props: {} }).fetch(
        new Request(`http://claros-storage.internal/object${url.search}`, request),
      );
    }
    return route(request, env);
  },
};
