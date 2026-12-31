import type { TutorTurnResult } from "../api/client";
import clips from "./marin.json";
import { createPlaybackMeter } from "./playback-meter";

// One public asset for all lines. Neither the URL nor the cache contains
// learner input. Offsets are bytes of mono, signed 16-bit LE PCM at 24 kHz.
const url = new URL("./marin.pcm", import.meta.url);
const size = clips.reduce((total, clip) => total + clip.length, 0);
let pack: ArrayBuffer | undefined;
let loading: Promise<ArrayBuffer> | undefined;

export function reviewedLine(
  reply: Pick<TutorTurnResult, "action" | "status" | "released_text">,
) {
  if (
    reply.action !== "respond" ||
    !["released", "clarify", "recovery"].includes(reply.status)
  )
    return;
  return clips.find((entry) => entry.text === reply.released_text);
}

export async function checkedSamples(
  clip: (typeof clips)[number],
  bytes: ArrayBuffer,
) {
  if (bytes.byteLength !== size) throw Error("Incomplete voice pack");
  // Pin the heard recording AND the precise text. Never compare a normalized
  // transcript, decode a container with other tracks, or schedule a prefix.
  const label = new TextEncoder().encode(clip.text + "\0");
  const bound = new Uint8Array(label.length + clip.length);
  bound.set(label);
  bound.set(new Uint8Array(bytes, clip.start, clip.length), label.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bound));
  if (
    Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join("") !==
    clip.digest
  )
    throw Error("Unreviewed recording");
  const pcm = new DataView(bound.buffer, label.length);
  const samples = new Float32Array(clip.length / 2);
  for (let i = 0; i < samples.length; i++)
    samples[i] = pcm.getInt16(2 * i, true) / 32768;
  return samples;
}

async function load(signal: AbortSignal) {
  if (pack) return pack;
  if (loading) return loading;
  const response = await fetch(url, {
    signal,
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw Error("Voice unavailable");
  return response.arrayBuffer();
}

// Only after voice opt-in. Playback still verifies the exact line's digest
// and rechecks the latest released turn, including on a cache hit.
export function preloadReviewedVoice() {
  if (pack || loading) return;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  loading = load(controller.signal);
  void loading
    .then((bytes) => {
      if (bytes.byteLength === size) pack = bytes;
    })
    .catch(() => {})
    .finally(() => {
      loading = undefined;
      window.clearTimeout(timer);
    });
}

// A running context may still be opening the output device. Wait for the
// output clock before scheduling the first word, within the same deadline.
export async function ready(ctx: AudioContext, signal: AbortSignal) {
  await ctx.resume();
  if (!ctx.getOutputTimestamp) return;
  while (!signal.aborted && (ctx.getOutputTimestamp().contextTime ?? 0) <= 0) {
    await new Promise((resolve) => window.setTimeout(resolve, 12));
  }
}

// Preparation has no connection to a speaker. The caller rechecks ownership
// after this bounded wait and is the only place allowed to start playback.
export async function prepareVoice(
  clip: (typeof clips)[number],
  signal: AbortSignal,
  primed?: AudioContext,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(abort, 1200);
  let context = primed;
  try {
    signal.throwIfAborted();
    const ctx = primed ?? new AudioContext({ latencyHint: "interactive" });
    context = ctx;
    const [samples] = await Promise.race([
      Promise.all([
        load(controller.signal).then(async (bytes) => {
          const data = await checkedSamples(clip, bytes);
          if (!controller.signal.aborted) pack = bytes;
          return data;
        }),
        ready(ctx, controller.signal),
      ]),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          "abort",
          () => reject(controller.signal.reason),
          { once: true },
        ),
      ),
    ]);
    controller.signal.throwIfAborted();
    const source = ctx.createBufferSource();
    const buffer = ctx.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(samples, 0);
    source.buffer = buffer;
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", close);
      source.onended = null;
      source.disconnect();
      if (ctx.state !== "closed") void ctx.close().catch(() => {});
    }
    signal.addEventListener("abort", close, { once: true });
    return (done: () => void, onMeter?: (read: () => number) => void) => {
      if (closed || ctx.state !== "running") {
        close();
        return false;
      }
      source.onended = () => {
        close();
        done();
      };
      try {
        const meter = onMeter ? createPlaybackMeter(ctx) : undefined;
        source.connect(meter?.input ?? ctx.destination);
        source.start();
        if (meter) onMeter?.(meter.level);
        return true;
      } catch {
        close();
        return false;
      }
    };
  } catch {
    abort();
    if (context && context.state !== "closed")
      void context.close().catch(() => {});
    return undefined;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
