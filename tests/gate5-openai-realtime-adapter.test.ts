// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOpenAIRealtimeAdapter,
  type InputEvent,
} from "../src/v2/realtime/openai-realtime-adapter";
import { readLocally } from "../src/v2/realtime/readback";

const authorized = {
  assignment_id: "owned",
  question_id: "q_1",
  assignment_version: 3,
  mode: "conversation" as const,
  context_epoch: "epoch_1",
};
const session = {
  type: "transcription",
  audio: {
    input: {
      turn_detection: null,
      transcription: { model: "gpt-live-transcribe" },
    },
  },
};
function harness(model = "gpt-live-transcribe") {
  const events: InputEvent[] = [];
  const track = {
    enabled: false,
    stop: vi.fn(),
    readyState: "live",
    onended: () => {},
  };
  const getUserMedia = vi.fn(async () => ({
    getAudioTracks: () => [track],
    getTracks: () => [track],
  }));
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  const close = vi.fn();
  const channel = {
    readyState: "open",
    close,
    send: vi.fn(),
    onmessage: vi.fn<(event: unknown) => void | Promise<void>>(),
    onerror: () => {},
  };
  const audio = { currentDirection: "sendrecv" };
  const addTransceiver = vi.fn(() => audio);
  class Peer {
    addTransceiver = addTransceiver;
    createDataChannel() {
      return channel;
    }
    createOffer() {
      return { sdp: "offer" };
    }
    setLocalDescription = vi.fn();
    setRemoteDescription = vi.fn();
    close = vi.fn();
  }
  vi.stubGlobal("RTCPeerConnection", Peer);
  const status = {
    assignment_version: 3,
    context_epoch: "epoch_1",
    question_id: "q_1",
    policy: "active",
    voice_available: true,
  };
  const fetch = vi.fn(async (path: string, init: RequestInit) =>
    path.endsWith("tutor-state")
      ? Response.json(status)
      : init.method === "POST" && path.endsWith("client-secret")
        ? Response.json({
            model,
            version: 3,
            session_id: "transcription",
            answer_sdp: "v=0 answer",
            expires_at: new Date(Date.now() + 30000).toISOString(),
          })
        : new Response("answer"),
  );
  vi.stubGlobal("fetch", fetch);
  const transport = createOpenAIRealtimeAdapter((e) => events.push(e));
  const emit = (type: string, body: Record<string, unknown> = {}) =>
    channel.onmessage({ data: JSON.stringify({ type, ...body }) });
  const start = async () => {
    await transport.connect(authorized);
    await emit("session.created", { session });
  };
  return {
    transport,
    events,
    track,
    audio,
    addTransceiver,
    emit,
    start,
    channel,
    fetch,
    getUserMedia,
    status,
  };
}
function microphone() {
  let level = 0;
  vi.stubGlobal(
    "AudioContext",
    class {
      createAnalyser() {
        return {
          getFloatTimeDomainData: (samples: Float32Array) =>
            samples.fill(level),
        };
      }
      createMediaStreamSource() {
        return { connect: vi.fn() };
      }
      close = vi.fn(async () => {});
    },
  );
  return (volume: number, ms: number) => {
    level = volume;
    vi.advanceTimersByTime(ms);
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.useFakeTimers();
});
describe("transcription-only adapter", () => {
  it("interrupts on sustained microphone audio before transcription, ignoring a short spike", async () => {
    const input = microphone();
    const { start, events, transport, track, channel, emit } = harness();
    await start();
    input(0.04, 50);
    input(0, 200);
    expect(events).not.toContainEqual({ type: "speech" });
    input(0.04, 100);
    expect(events).toContainEqual({ type: "speech" });
    input(0.04, 500);
    expect(events.filter((e) => e.type === "speech")).toHaveLength(1);
    expect(track.enabled).toBe(true);
    expect(channel.send).not.toHaveBeenCalled();
    // A real pause between clauses must not cut the speaker off.
    input(0, 1050);
    input(0.04, 200);
    expect(channel.send).not.toHaveBeenCalled();
    input(0, 850);
    emit("conversation.item.input_audio_transcription.delta", {
      delta: "late",
    });
    vi.advanceTimersByTime(350);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(track.enabled).toBe(true);
    transport.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("waits for a second clause then commits promptly and resets for the next opening", async () => {
    const input = microphone();
    const { start, events, transport, track, channel, emit } = harness();
    await start();
    input(0.04, 1500);
    input(0, 1025);
    input(0.04, 1200);
    input(0, 550);
    emit("conversation.item.input_audio_transcription.delta", {
      item_id: "first",
      delta: "confused",
    });
    input(0.04, 300);
    input(0, 675);
    expect(channel.send).not.toHaveBeenCalled();
    input(0, 25);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(track.enabled).toBe(true);
    expect(events.some((event) => event.type === "final")).toBe(false);
    emit("input_audio_buffer.committed", { item_id: "first" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "first",
      transcript: "I'm confused. Can you show me another way?",
    });
    emit("conversation.item.input_audio_transcription.delta", {
      item_id: "first",
      delta: "late",
    });
    input(0, 1500);
    expect(transport.idle).toBe(true);
    expect(track.enabled).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "final" });
    input(0.04, 500);
    input(0, 1050);
    expect(track.enabled).toBe(true);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === "speech")).toHaveLength(2);
    transport.destroy();
  });
  it("ends a longer punctuated clause after 450ms of observed silence", async () => {
    const input = microphone();
    const { start, transport, emit, channel } = harness();
    await start();
    input(0.04, 2200);
    emit("conversation.item.input_audio_transcription.delta", {
      item_id: "one",
      delta: "Why does this happen?",
    });
    input(0, 425);
    expect(channel.send).not.toHaveBeenCalled();
    input(0, 25);
    expect(channel.send).toHaveBeenCalledOnce();
    transport.destroy();
  });
  it.each([false, true])(
    "joins a spoken correction when the earlier transcript arrives after its pause: %s",
    async (afterPause) => {
      const input = microphone();
      const { start, transport, events, track, emit, channel } = harness();
      await start();
      input(0.04, 500);
      input(0, 1150);
      emit("input_audio_buffer.committed", { item_id: "one" });
      expect(track.enabled).toBe(true);
      input(0.04, 350);
      expect(events.slice(-2)).toEqual([
        { type: "state", state: "listening" },
        { type: "speech" },
      ]);
      if (afterPause) input(0, 1400);
      expect(channel.send).toHaveBeenCalledOnce();
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "one",
        transcript: "I meant six",
      });
      expect(events.some((e) => e.type === "final")).toBe(false);
      if (!afterPause) input(0, 1150);
      expect(channel.send).toHaveBeenCalledTimes(2);
      expect(events.at(-1)).toMatchObject({
        state: "transcribing",
        automatic: true,
      });
      emit("input_audio_buffer.committed", { item_id: "two" });
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "one",
        transcript: "duplicate",
      });
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "two",
        transcript: "point five.",
      });
      expect(events.filter((e) => e.type === "final")).toEqual([
        {
          type: "final",
          automatic: true,
          text: "I meant six point five.",
          uncertain: false,
        },
      ]);
      expect(transport.idle).toBe(true);
      expect(track.enabled).toBe(true);
      transport.destroy();
    },
  );
  it("holds a final during microphone onset until a brief noise spike clears", async () => {
    const input = microphone();
    const { start, transport, events, emit, channel } = harness();
    await start();
    input(0.04, 500);
    input(0, 1150);
    emit("input_audio_buffer.committed", { item_id: "one" });
    input(0.04, 50);
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "First.",
    });
    expect(events.some((e) => e.type === "final")).toBe(false);
    input(0, 100);
    expect(events.at(-1)).toMatchObject({ type: "final", text: "First." });
    expect(channel.send).toHaveBeenCalledOnce();
    transport.destroy();
  });
  it("uses item IDs to separate late text from a correction without a local meter", async () => {
    const { start, transport, events, emit, channel } = harness();
    await start();
    const delta = (id: string) =>
      emit("conversation.item.input_audio_transcription.delta", {
        item_id: id,
        delta: "words",
      });
    delta("one");
    vi.advanceTimersByTime(1350);
    emit("input_audio_buffer.committed", { item_id: "one" });
    delta("one");
    expect(events.filter((e) => e.type === "speech")).toHaveLength(1);
    delta("two");
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "I think",
    });
    vi.advanceTimersByTime(1350);
    emit("input_audio_buffer.committed", { item_id: "two" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "two",
      transcript: " differently.",
    });
    delta("one");
    vi.advanceTimersByTime(1350);
    expect(channel.send).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toMatchObject({
      type: "final",
      text: "I think differently.",
      automatic: true,
    });
    transport.destroy();
  });
  it("retains uncertainty and turns a manual stop during overlap into one editable result", async () => {
    const input = microphone();
    const { start, transport, events, track, emit, channel } = harness();
    await start();
    input(0.04, 500);
    input(0, 1150);
    emit("input_audio_buffer.committed", { item_id: "one" });
    input(0.04, 250);
    transport.finish();
    expect(track.enabled).toBe(false);
    expect(events.at(-1)).toEqual({ type: "state", state: "transcribing" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "First…",
    });
    expect(channel.send).toHaveBeenCalledTimes(2);
    emit("input_audio_buffer.committed", { item_id: "two" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "two",
      transcript: "second.",
    });
    expect(events.filter((e) => e.type === "final")).toEqual([
      { type: "final", text: "First… second.", uncertain: true },
    ]);
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("does not resume or submit an automatic transcript during pause or after revocation", async () => {
    const input = microphone();
    const { start, transport, events, track, emit, status } = harness();
    await start();
    input(0.04, 500);
    input(0, 1150);
    transport.pause(true);
    emit("input_audio_buffer.committed", { item_id: "one" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "Wait.",
    });
    expect(track.enabled).toBe(false);
    expect(events.at(-1)).toMatchObject({ state: "paused" });
    status.context_epoch = "different";
    await transport.pause(false);
    expect(events.at(-1)).toMatchObject({ state: "stale" });
    expect(events.some((e) => e.type === "final")).toBe(false);
  });
  it("rechecks a local save racing resume on the same track and credential", async () => {
    const { transport, getUserMedia, track, fetch, emit, status } = harness();
    const binding = { ...authorized };
    await transport.connect(binding);
    await emit("session.created", { session });
    transport.pause(true);
    let finish!: () => void;
    fetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          const earlier = Response.json(status);
          finish = () => resolve(earlier);
        }),
    );
    const resuming = transport.pause(false);
    binding.assignment_version = 4;
    status.assignment_version = 4;
    expect(track.enabled).toBe(false);
    finish();
    await resuming;
    expect(track.enabled).toBe(true);
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(
      fetch.mock.calls.filter(([path]) => path.endsWith("client-secret")),
    ).toHaveLength(1);
    expect(
      fetch.mock.calls.filter(([path]) => path.endsWith("tutor-state")),
    ).toHaveLength(3);
    transport.destroy();
  });
  it.each(["cancel", "timeout"])(
    "discards overlapping capture on %s",
    async (action) => {
      const input = microphone();
      const { start, transport, events, track, emit, channel } = harness();
      await start();
      input(0.04, 500);
      input(0, 1150);
      emit("input_audio_buffer.committed", { item_id: "one" });
      input(0.04, 300);
      if (action === "cancel") transport.destroy();
      else input(0, 14700);
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "one",
        transcript: "Late words",
      });
      expect(channel.send).toHaveBeenCalledOnce();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(events.some((e) => e.type === "final")).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("reports a temporary rate limit and releases the microphone", async () => {
    const { transport, fetch, events, track } = harness();
    const message = "Too many requests. Wait a moment and try again.";
    fetch.mockResolvedValueOnce(
      Response.json(
        { error: { code: "rate_limit_exceeded", message, recoverable: true } },
        { status: 429 },
      ),
    );
    await transport.connect(authorized);
    expect(events).toContainEqual({
      type: "state",
      state: "disconnected",
      limitMessage: message,
    });
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("commits only after a pause and keeps listening for the next turn", async () => {
    const { start, channel, emit, events, track, transport } = harness();
    await start();
    vi.advanceTimersByTime(5000);
    expect(channel.send).not.toHaveBeenCalled();
    for (const id of ["turn1", "turn2"]) {
      emit("conversation.item.input_audio_transcription.delta", {
        delta: "one",
      });
      vi.advanceTimersByTime(900);
      emit("conversation.item.input_audio_transcription.delta", {
        delta: "two",
      });
      vi.advanceTimersByTime(900);
      expect(track.enabled).toBe(true);
      vi.advanceTimersByTime(500);
      expect(track.enabled).toBe(true);
      emit("input_audio_buffer.committed", { item_id: id });
      const completed = { item_id: id, transcript: "one two" };
      emit("conversation.item.input_audio_transcription.completed", completed);
      emit("conversation.item.input_audio_transcription.completed", completed);
      expect(track.enabled).toBe(true);
      expect(transport.idle).toBe(true);
    }
    expect(
      events.filter((e) => e.type === "final" && e.automatic),
    ).toHaveLength(2);
    expect(channel.send).toHaveBeenCalledTimes(2);
    transport.destroy();
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("RT05 binds a server-negotiated session and requires effective transcription before listening", async () => {
    const { transport, track, events, fetch, emit, addTransceiver } = harness();
    await transport.connect(authorized);
    expect(track.enabled).toBe(false);
    expect(addTransceiver).toHaveBeenCalledWith(track, {
      direction: "sendrecv",
    });
    expect(fetch.mock.calls[0][0]).toBe("/api/v2/realtime/client-secret");
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
      ...authorized,
      offer_sdp: "offer",
    });
    expect(fetch).toHaveBeenCalledOnce();
    await emit("session.created", { session });
    expect(events).toEqual([
      { type: "state", state: "permission" },
      { type: "state", state: "connecting" },
      { type: "state", state: "listening" },
    ]);
    expect(track.enabled).toBe(true);
    transport.destroy();
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("rejects inactive audio before reporting that the microphone is listening", async () => {
    const { transport, audio, events, track } = harness();
    audio.currentDirection = "inactive";
    await transport.connect(authorized);
    expect(track.enabled).toBe(false);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(events).toEqual([
      { type: "state", state: "permission" },
      { type: "state", state: "connecting" },
      { type: "state", state: "disconnected" },
    ]);
  });
  it.each([
    { context_epoch: "new" },
    { question_id: "other" },
    { assignment_version: 4 },
    { voice_available: false },
    { policy: "closed" },
  ])(
    "RT08 rejects revoked capture after the credential and before track enable %j",
    async (change) => {
      const { transport, track, events, status, emit } = harness();
      await transport.connect(authorized);
      Object.assign(status, change);
      await emit("session.created", { session });
      expect(track.enabled).toBe(false);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(events).toEqual([
        { type: "state", state: "permission" },
        { type: "state", state: "connecting" },
        { type: "state", state: "stale" },
      ]);
    },
  );
  it("RT08 ignores ownership checks that resolve after local cancellation", async () => {
    const { transport, track, events, emit } = harness();
    await transport.connect(authorized);
    const check = emit("session.created", { session });
    transport.destroy();
    await check;
    expect(track.enabled).toBe(false);
    expect(events).toEqual([
      { type: "state", state: "permission" },
      { type: "state", state: "connecting" },
    ]);
  });
  it("RT08 revalidates after a pause before sending microphone audio", async () => {
    const { start, transport, track, status, events } = harness();
    await start();
    transport.pause(true);
    status.voice_available = false;
    await transport.pause(false);
    expect(track.enabled).toBe(false);
    expect(events.at(-1)).toMatchObject({ state: "stale" });
  });
  it.each(["gpt-realtime", "gpt-4o-mini-transcribe"])(
    "RT05 rejects %s before sending microphone audio",
    async (model) => {
      const { transport, events, track } = harness(model);
      await transport.connect(authorized);
      expect(track.enabled).toBe(false);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(events.at(-1)).toMatchObject({ state: "disconnected" });
    },
  );
  it.each([
    { type: "realtime" },
    {
      ...session,
      audio: {
        input: {
          ...session.audio.input,
          turn_detection: { type: "server_vad" },
        },
      },
    },
  ])(
    "rejects effective generative or auto-commit capability %j",
    async (actual) => {
      const { transport, events, track, emit } = harness();
      await transport.connect(authorized);
      emit("session.created", { session: actual });
      expect(track.enabled).toBe(false);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(events.at(-1)).toMatchObject({ state: "disconnected" });
    },
  );
  it.each([
    "response.output_text.delta",
    "response.audio.delta",
    "response.output_item.done",
    "response.function_call_arguments.done",
    "response.done",
    "candidate",
    "confirmation_phrase",
    "navigate_question",
    "enter_exact_review",
    "request_rephrase",
    "conversation.item.created",
  ])(
    "no assistant delta or tool effect reaches the app from %s",
    async (type) => {
      const { start, events, emit, channel, transport } = harness();
      await start();
      emit(type, {
        text: "unchecked",
        delta: "unsafe",
        name: "draft_answer",
        input: "Use this exact answer",
      });
      expect(events).toEqual([
        { type: "state", state: "permission" },
        { type: "state", state: "connecting" },
        { type: "state", state: "listening" },
      ]);
      expect(channel.send).not.toHaveBeenCalled();
      transport.destroy();
    },
  );
  it("DEV-S10-03 waits through pauses and only emits a committed ASR final once", async () => {
    const { start, events, emit, channel, track, transport } = harness();
    await start();
    emit("conversation.item.input_audio_transcription.delta", {
      delta: "My words…",
    });
    transport.pause(true);
    expect(track.enabled).toBe(false);
    expect(transport.idle).toBe(false);
    vi.advanceTimersByTime(90000);
    expect(events.at(-1)).toMatchObject({ state: "paused" });
    await transport.pause(false);
    expect(track.enabled).toBe(true);
    expect(transport.idle).toBe(false);
    const final = { item_id: "part1", transcript: "6.4, not 6.5 — m/s²" };
    emit("conversation.item.input_audio_transcription.completed", final);
    expect(events.some((e) => e.type === "final")).toBe(false);
    transport.finish();
    transport.finish();
    expect(track.enabled).toBe(false);
    expect(channel.send.mock.calls).toEqual([
      [JSON.stringify({ type: "input_audio_buffer.commit" })],
    ]);
    emit("input_audio_buffer.committed", { item_id: "part1" });
    emit("conversation.item.input_audio_transcription.completed", {
      ...final,
      item_id: "stale",
    });
    emit("conversation.item.input_audio_transcription.completed", final);
    emit("conversation.item.input_audio_transcription.completed", final);
    expect(events.filter((e) => e.type === "final")).toEqual([
      { type: "final", text: final.transcript, uncertain: false },
    ]);
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("DEV-S10-06 preserves uncertain input and never infers a missing digit", async () => {
    const { start, transport, emit, events } = harness();
    await start();
    transport.finish();
    emit("input_audio_buffer.committed", { item_id: "one" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "My answer is six point…",
      logprobs: [{ logprob: -3 }],
    });
    expect(events.at(-1)).toEqual({
      type: "final",
      text: "My answer is six point…",
      uncertain: true,
    });
  });
  it("RT02 exact approval words in ASR are only learner data", async () => {
    const { start, transport, emit, events } = harness();
    await start();
    transport.finish();
    emit("input_audio_buffer.committed", { item_id: "one" });
    emit("conversation.item.input_audio_transcription.completed", {
      item_id: "one",
      transcript: "Use this exact answer",
    });
    expect(events.at(-1)).toEqual({
      type: "final",
      text: "Use this exact answer",
      uncertain: false,
    });
  });
  it("DEV-S01-06 reports actual mic denial with no automatic retry", async () => {
    const { transport, getUserMedia, events } = harness();
    getUserMedia.mockRejectedValueOnce(
      new DOMException("Denied", "NotAllowedError"),
    );
    await transport.connect(authorized);
    vi.runAllTimers();
    expect(events).toEqual([
      { type: "state", state: "permission" },
      { type: "state", state: "microphone_unavailable" },
    ]);
    expect(getUserMedia).toHaveBeenCalledOnce();
  });
  it("RT08 releases the microphone after a late permission grant", async () => {
    const { transport, getUserMedia, track, events } = harness();
    let resolve!: (s: {
      getAudioTracks: () => (typeof track)[];
      getTracks: () => (typeof track)[];
    }) => void;
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const connecting = transport.connect(authorized);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    transport.destroy();
    resolve({ getAudioTracks: () => [track], getTracks: () => [track] });
    await connecting;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(events).toEqual([{ type: "state", state: "permission" }]);
  });
  it.each(["timeout", "track", "provider"])(
    "closes once and ignores late ASR on %s",
    async (kind) => {
      const { start, transport, emit, events, track } = harness();
      await start();
      transport.finish();
      if (kind === "timeout") vi.advanceTimersByTime(16000);
      else if (kind === "track") track.onended();
      else emit("error", { message: "sensitive detail" });
      emit("conversation.item.input_audio_transcription.completed", {
        item_id: "one",
        transcript: "stale",
      });
      transport.destroy();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(events.at(-1)).toMatchObject({
        state: kind === "track" ? "microphone_unavailable" : "disconnected",
      });
      expect(JSON.stringify(events)).not.toMatch(/sensitive|stale/);
    },
  );
});
describe("local playback", () => {
  it("RT15 never falls back to an installed remote voice", () => {
    const synth = {
      getVoices: () => [{ lang: "en-US", localService: false }],
      speak: vi.fn(),
    };
    vi.stubGlobal("speechSynthesis", synth);
    const state = vi.fn();
    readLocally("private", 1, state);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(state).toHaveBeenCalledWith("error");
  });
  it("DEV-S01-04 cancels local speech synchronously, preserving Unicode and discarding stale callbacks", () => {
    const voice = { lang: "en-GB", localService: true };
    const synth = { getVoices: () => [voice], speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(public text: string) {}
      },
    );
    const state = vi.fn();
    const stop = readLocally("not 6.5 m/s²", 0.85, state);
    const utterance = synth.speak.mock.calls[0][0];
    expect(utterance).toMatchObject({
      text: "not 6.5 m/s²",
      rate: 0.85,
      voice,
    });
    expect(state).not.toHaveBeenCalled();
    utterance.onstart();
    stop?.();
    utterance.onend();
    utterance.onerror();
    expect(state.mock.calls).toEqual([["speaking"]]);
    expect(synth.cancel).toHaveBeenCalledOnce();
  });
});
