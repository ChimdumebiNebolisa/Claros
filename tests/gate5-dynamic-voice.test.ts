import { afterEach, expect, it, vi } from "vitest";
import { playSpeech, type Recording } from "../src/v2/realtime/dynamic-voice";
import type { TutorTurnResult } from "../src/v2/api/client";
import type { LiveDelivery } from "../src/v2/api/tutor-session";

const reply = {
  turn_id: "one",
  released_text: "Not 2.5 m.",
  speech_receipt: "receipt",
  assignment_version: 1,
  context_epoch: "epoch",
  tutor_revision: 3,
  candidate_text: "never forward",
} as TutorTurnResult;

afterEach(() => vi.unstubAllGlobals());

function setup() {
  vi.stubGlobal("window", globalThis);
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      channel = c;
    },
  });
  const fetch = vi.fn(async () => new Response(stream));
  vi.stubGlobal("fetch", fetch);
  const start = vi.fn();
  const close = vi.fn(async () => {});
  const started = vi.fn();
  const stop = new AbortController();
  const current = vi.fn(() => true);
  const play = (cache?: Recording, delivery?: LiveDelivery) =>
    playSpeech(
      "a",
      "q",
      reply,
      stop.signal,
      {
        state: "running",
        resume: async () => {},
        close,
        createBuffer: () => ({
          duration: 0,
          getChannelData: () => new Float32Array(1),
        }),
        createBufferSource: () => ({ start, connect: vi.fn() }),
        get currentTime() {
          return performance.now() / 1000;
        },
      } as unknown as AudioContext,
      cache,
      current,
      started,
      delivery,
    );
  return {
    stream,
    play,
    fetch,
    start,
    started,
    stop,
    current,
    close,
    emit: (s: string) => channel.enqueue(new TextEncoder().encode(s)),
  };
}

it("interrupts the already checked stream without opening another request", async () => {
  const { stream, play, fetch, emit, start, stop, close } = setup();
  const controller = new AbortController();
  const delivery = {
    controller,
    ready: () => true,
    response: new Response(stream),
  };
  const result = play(undefined, delivery);
  emit('"AQI="\n');
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  stop.abort();
  expect(controller.signal.aborted).toBe(true);
  expect(close).toHaveBeenCalled();
  emit('"BAU="\ntrue\n');
  expect(await result).toBe("interrupted");
  expect(start).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it("does not redispatch a failed speech request", async () => {
  const { play, fetch, start } = setup();
  const delivery = {
    controller: new AbortController(),
    ready: () => true,
    response: null,
  };
  expect(await play(undefined, delivery)).toBe("unavailable");
  expect(start).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("streams fragmented lines before completion, then replays from memory", async () => {
  const { play, emit, fetch, start } = setup();
  const result = play();
  emit('"AQ');
  emit('I="\n');
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  emit('"BAU="\ntrue\n');
  const recording = await result;
  expect(typeof recording).toBe("object");
  await play(recording as Recording);
  expect(start).toHaveBeenCalledTimes(4);
  expect(fetch).toHaveBeenCalledOnce();
  expect(JSON.stringify(fetch.mock.calls)).not.toContain("never forward");
});
it.each(["abort", "obsolete", "failure"])(
  "prevents delayed playback after %s",
  async (reason) => {
    const { play, emit, start, stop, current } = setup();
    const result = play();
    if (reason === "abort") stop.abort();
    if (reason === "obsolete") current.mockReturnValue(false);
    emit(reason === "failure" ? "false\n" : '"AQI="\ntrue\n');
    expect(await result).toBe("unavailable");
    expect(start).not.toHaveBeenCalled();
  },
);
it("never requests fallback or schedules another chunk after a midstream error", async () => {
  const { play, emit, start, fetch } = setup();
  const result = play();
  emit('"AQI="\nfalse\n"AQI="\n');
  expect(await result).toBe("interrupted");
  expect(start).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});
