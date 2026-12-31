import {
  openTutorSpeech,
  streamTutorSpeech,
  type TutorTurnResult,
} from "../api/client";
import type { LiveDelivery } from "../api/tutor-session";
import { ready } from "./reviewed-voice";
import { createPlaybackMeter } from "./playback-meter";

export type Recording = { reply: TutorTurnResult; chunks: Uint8Array[] };

export async function playSpeech(
  id: string,
  q: string,
  reply: TutorTurnResult,
  signal: AbortSignal,
  primed: AudioContext | undefined,
  replay: Recording | undefined,
  current: () => boolean,
  started: () => void,
  delivery?: LiveDelivery,
  onMeter?: (read: () => number) => void,
): Promise<Recording | "interrupted" | "unavailable"> {
  const controller = new AbortController();
  let ctx = primed;
  let playing = false;
  let timer: number;
  const stop = () => {
    controller.abort();
    delivery?.controller.abort();
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  };
  const deadline = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(stop, ms);
  };
  signal.addEventListener("abort", stop, { once: true });
  const active = () => {
    controller.signal.throwIfAborted();
    if (signal.aborted || !current() || ctx?.state !== "running")
      throw Error("Playback interrupted");
  };
  try {
    signal.throwIfAborted();
    if (delivery?.response === null) return "unavailable";
    ctx ??= new AudioContext({ latencyHint: "interactive" });
    deadline(2200);
    await Promise.race([
      ready(ctx, controller.signal),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          "abort",
          () => reject(Error("Stopped")),
          { once: true },
        ),
      ),
    ]);
    active();
    const meter = onMeter ? createPlaybackMeter(ctx) : undefined;
    if (meter) onMeter?.(meter.level);
    deadline(6500);
    const chunks: Uint8Array[] = [];
    const source =
      replay?.reply === reply
        ? replay.chunks
        : streamTutorSpeech(
            delivery?.response ??
              (await openTutorSpeech(id, q, reply, controller.signal)),
          );
    let end = 0;
    let bytes = 0;
    const wait = async (ahead: number) => {
      while (end > ctx!.currentTime + ahead) {
        active();
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      active();
    };
    for await (const chunk of source) {
      active();
      if (!playing) deadline(45000);
      bytes += chunk.length;
      if (bytes > 40 * 48000) throw Error("Speech exceeded limit");
      chunks.push(chunk);
      const data = new DataView(chunk.buffer, chunk.byteOffset, chunk.length);
      // Schedule at most half a second ahead. Fetch backpressure limits
      // unscheduled chunks. Retain only this turn for deliberate replay.
      for (let start = 0; start < chunk.length; start += 4800) {
        await wait(0.4);
        const length = Math.min(4800, chunk.length - start) / 2;
        const buffer = ctx.createBuffer(1, length, 24000);
        const samples = buffer.getChannelData(0);
        for (let i = 0; i < length; i++)
          samples[i] = data.getInt16(start + 2 * i, true) / 32768;
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(meter?.input ?? ctx.destination);
        end = Math.max(end, ctx.currentTime + 0.015);
        active();
        node.start(end);
        end += buffer.duration;
        if (!playing) {
          playing = true;
          started();
        }
      }
    }
    if (!playing) return "unavailable";
    await wait(0);
    return { reply, chunks };
  } catch {
    return playing ? "interrupted" : "unavailable";
  } finally {
    window.clearTimeout(timer!);
    signal.removeEventListener("abort", stop);
    stop();
  }
}
