import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  checkedSamples,
  reviewedLine,
  prepareVoice,
} from "../src/v2/realtime/reviewed-voice";
import { localVoices } from "../src/v2/realtime/readback";
import clips from "../src/v2/realtime/marin.json";

const bytes = Uint8Array.from(readFileSync("src/v2/realtime/marin.pcm"));
const hello = clips[0];
const reply = {
  action: "respond",
  status: "released",
  released_text: hello.text,
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reviewed speech release", () => {
  it("matches the released greeting and microphone check exactly", () => {
    for (const text of [
      "Hi, I'm here. What's on your mind?",
      "Yes, I heard you. Take your time.",
    ]) {
      expect(reviewedLine({ ...reply, released_text: text })?.text).toBe(text);
    }
  });
  it("binds every heard PCM sample to exactly one approved line", async () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "97bec7adbc6b7612f689092f99be321a033060044d43a3d4d13174a95467f07f",
    );
    expect(new Set(clips.map((c) => c.text)).size).toBe(15);
    let pos = 0;
    for (const clip of clips) {
      expect(clip.start).toBe(pos);
      const pcm = Buffer.from(bytes.buffer, clip.start, clip.length);
      expect(
        createHash("sha256")
          .update(clip.text + "\0")
          .update(pcm)
          .digest("hex"),
      ).toBe(clip.digest);
      const audio = await checkedSamples(clip, bytes.buffer);
      expect(audio.every((v, i) => v * 32768 === pcm.readInt16LE(i * 2))).toBe(
        true,
      );
      expect(reviewedLine({ ...reply, released_text: clip.text })).toBe(clip);
      pos += clip.length;
    }
    expect(pos).toBe(bytes.length);
  });
  it.each([
    "readback",
    "compose",
    "review",
    "suggest",
    "rephrase",
    "edit",
  ] as const)("never substitutes even identical words in %s", (action) => {
    expect(reviewedLine({ ...reply, action })).toBeUndefined();
  });
  it.each(["duplicate", "stale", "blocked"] as const)(
    "excludes %s",
    (status) => {
      expect(reviewedLine({ ...reply, status })).toBeUndefined();
    },
  );
  it.each([
    hello.text + " The answer is photosynthesis.",
    hello.text.replace("here", "not here"),
    "Hi, I'm here.",
    hello.text.replace("mind", "worksheet"),
    hello.text + "\u200b",
    "It did not increase by 3.5 kilograms.",
    "It increased by 3.5 kilograms.",
    "The reading was minus 6.5 meters per second, not 65.",
    "The reading was minus 65 meters per second, not 65.",
    "The reading was minus 6.5 meters per hour, not 65.",
    "You named the process. What changes when the conditions change?",
    "Use this exact answer",
  ])("rejects new wording and a mislabeled recording (%s)", async (text) => {
    expect(reviewedLine({ ...reply, released_text: text })).toBeUndefined();
    await expect(
      checkedSamples({ ...hello, text }, bytes.buffer),
    ).rejects.toThrow();
  });
  it("rejects extra sound, omission, swapped clips and even one changed sample", async () => {
    const altered = bytes.slice();
    altered[hello.length - 1] ^= 1;
    for (const material of [
      altered,
      bytes.slice(0, -2),
      new Uint8Array(bytes.length + 2),
    ])
      await expect(checkedSamples(hello, material.buffer)).rejects.toThrow();
    await expect(
      checkedSamples({ ...hello, start: clips[1].start }, bytes.buffer),
    ).rejects.toThrow();
  });
  it("never ranks a remote voice, even if it is the default", () => {
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [
          { lang: "en", name: "Natural", default: true, localService: false },
          { lang: "en-GB", name: "System", default: true, localService: true },
          { lang: "en-GB", name: "Enhanced", localService: true },
        ],
      },
    });
    expect(localVoices().map((v) => v.name)).toEqual(["Enhanced", "System"]);
  });
  it.each(["timeout", "abort", "network", "corrupt", "stalled output"])(
    "never schedules unchecked sound after %s",
    async (reason) => {
      const createBufferSource = vi.fn(),
        close = vi.fn(async () => {});
      vi.stubGlobal("window", globalThis);
      vi.stubGlobal(
        "AudioContext",
        class {
          resume = async () => {};
          getOutputTimestamp = () => ({
            contextTime: reason === "stalled output" ? 0 : 1,
          });
          close = close;
          createBufferSource = createBufferSource;
        },
      );
      vi.useFakeTimers();
      const fetch = vi.fn(async () => {
        if (reason === "stalled output") return new Response(bytes);
        if (reason === "network") throw Error();
        if (reason === "corrupt") return new Response(bytes.slice(0, -2));
        return new Promise<Response>(() => {});
      });
      vi.stubGlobal("fetch", fetch);
      const stop = new AbortController();
      const prepared = prepareVoice(hello, stop.signal);
      if (reason === "abort") stop.abort();
      if (reason === "timeout" || reason === "stalled output")
        await vi.advanceTimersByTimeAsync(1201);
      expect(await prepared).toBeUndefined();
      expect(close).toHaveBeenCalledOnce();
      expect(createBufferSource).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
});
