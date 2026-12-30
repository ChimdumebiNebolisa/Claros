import type { InputEvent } from "../../../src/v2/realtime/openai-realtime-adapter";

// Transport replay only. All committed text takes the real FastAPI turn path.
export const loadOpenAIRealtimeAdapter = async () => ({
  createOpenAIRealtimeAdapter(emit: (event: InputEvent) => void) {
    let closed = false;
    return {
      connect() {
        // Deliberately leave the callback reachable in the replay page so
        // tests can inject a late ASR completion after transport teardown.
        window.addEventListener("test:audible", (event) => {
          if (!closed)
            emit({
              type: "audible",
              active: (event as CustomEvent<boolean>).detail,
            });
        });
        window.addEventListener("test:late-final", (event) => {
          emit({
            type: "final",
            text: (event as CustomEvent<string>).detail,
            uncertain: false,
          });
        });
        emit({ type: "state", state: "listening" });
        if (new URL(location.href).searchParams.get("replay") === "disconnect")
          setTimeout(() => {
            if (!closed) emit({ type: "state", state: "disconnected" });
          }, 60);
      },
      pause(paused: boolean) {
        emit({ type: "state", state: paused ? "paused" : "listening" });
      },
      finish() {
        emit({
          type: "final",
          text:
            new URL(location.href).searchParams.get("answer") ??
            "Can you hear me?",
          uncertain: false,
        });
      },
      destroy() {
        closed = true;
      },
    };
  },
});
