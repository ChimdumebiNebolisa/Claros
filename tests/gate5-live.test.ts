// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createLiveAdapter } from "../src/v2/realtime/live-adapter";
import type { InputEvent } from "../src/v2/realtime/openai-realtime-adapter";

const binding = {
  assignment_id: "owned",
  question_id: "first",
  context_epoch: "epoch",
  assignment_version: 1,
  mode: "conversation" as const,
};

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const events: InputEvent[] = [];
  const adapter = createLiveAdapter((event) => events.push(event));
  const track = { stop: vi.fn(), enabled: true, readyState: "live" };
  const mic = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn(async () => mic);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const send = vi.fn(),
    close = vi.fn();
  const ws = {
    send,
    close,
    readyState: 1,
    onmessage: vi.fn(),
    onopen: vi.fn(),
    onclose: vi.fn(),
  };
  vi.stubGlobal(
    "WebSocket",
    Object.assign(
      vi.fn(function () {
        return ws;
      }),
      { OPEN: 1 },
    ),
  );
  const port = { onmessage: vi.fn() };
  vi.stubGlobal(
    "AudioWorkletNode",
    vi.fn(function () {
      return { port };
    }),
  );
  const start = vi.fn(),
    stop = vi.fn();
  const readPlayback = vi.fn((samples: Float32Array) => samples.fill(0));
  vi.stubGlobal(
    "AudioContext",
    vi.fn(function () {
      return {
        currentTime: 1,
        state: "running",
        resume: vi.fn(),
        close: async () => {},
        audioWorklet: { addModule: vi.fn() },
        createMediaStreamSource: () => ({ connect: vi.fn() }),
        createAnalyser: () => ({
          connect: vi.fn(),
          getFloatTimeDomainData: readPlayback,
        }),
        createBuffer: () => ({
          duration: 0.1,
          getChannelData: () => new Float32Array(2400),
        }),
        createBufferSource: () => ({ connect: vi.fn(), start, stop }),
      };
    }),
  );
  const event = (type: string, fields = {}) =>
    ws.onmessage({ data: JSON.stringify({ type, ...fields }) });
  return { events, adapter, track, ws, event, port, start, stop, readPlayback };
}

it("reads the captured mic and rendered speaker levels and clears them on pause or mute", async () => {
  const { adapter, ws, event, port, readPlayback } = setup();
  await adapter.connect(binding);
  const data = new Int16Array(960).fill(4096).buffer;
  port.onmessage({ data });
  expect(adapter.microphoneLevel()).toBe(0);
  event("listening");
  port.onmessage({ data });
  expect(adapter.microphoneLevel()).toBe(0.125);
  port.onmessage({ data: new ArrayBuffer(1920) });
  expect(adapter.microphoneLevel()).toBe(0);

  ws.onmessage({ data });
  expect(adapter.playbackLevel()).toBe(0);
  readPlayback.mockImplementation((samples) => samples.fill(0.25));
  expect(adapter.playbackLevel()).toBe(0.25);
  adapter.mute(true);
  expect(adapter.playbackLevel()).toBeUndefined();

  port.onmessage({ data });
  adapter.pause(true);
  expect(adapter.microphoneLevel()).toBe(0);
  adapter.destroy();
});

it("waits for server permission and mutes input until reauthorized", async () => {
  const { events, adapter, track, ws, event, port } = setup();
  await adapter.connect(binding);
  ws.onopen();
  const data = new ArrayBuffer(1920);
  port.onmessage({ data });
  expect(ws.send.mock.calls).toEqual([[JSON.stringify(binding)]]);
  expect(track.enabled).toBe(false);
  event("listening");
  port.onmessage({ data });
  expect(ws.send).toHaveBeenLastCalledWith(data);
  adapter.pause(true);
  adapter.pause(false);
  expect(track.enabled).toBe(false);
  event("listening");
  expect(track.enabled).toBe(true);
  event("partial", { text: "unfinished" });
  adapter.finish();
  expect(events.at(-1)).toEqual({
    type: "final",
    text: "unfinished",
    uncertain: true,
    automatic: false,
  });
  adapter.destroy();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(ws.close).toHaveBeenCalledOnce();
});

it("cuts queued sound on speech and never accepts a provider action", async () => {
  const { adapter, ws, port, start, stop, event, events } = setup();
  await adapter.connect(binding);
  event("listening");
  event("speech");
  const pcm = new Int16Array(2400).fill(2000).buffer;
  ws.onmessage({ data: pcm });
  expect(start).toHaveBeenCalledOnce();
  for (let i = 0; i < 3; i++)
    port.onmessage({ data: new Int16Array(960).fill(2000).buffer });
  expect(stop).toHaveBeenCalledOnce();
  ws.onmessage({ data: pcm });
  expect(start).toHaveBeenCalledOnce();
  const count = events.length;
  event("session.delegation.created", { action: "confirm" });
  expect(events).toHaveLength(count);
  adapter.destroy();
});

it("stops the microphone when session creation is rejected without requesting transcription", async () => {
  const { adapter, track, events, ws, event } = setup();
  await adapter.connect(binding);
  event("provider_rejected", { reason: "busy" });
  ws.onclose();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(events.at(-1)).toMatchObject({ type: "state", state: "unavailable" });
  expect(
    events.some((e) => e.type === "state" && e.state === "disconnected"),
  ).toBe(false);
});

it("stops the microphone on a provider limit without requesting transcription", async () => {
  const { adapter, track, events, ws, event } = setup();
  await adapter.connect(binding);
  event("provider_limit");
  ws.onclose();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(events.at(-1)).toMatchObject({
    type: "state",
    state: "unavailable",
    limitMessage: expect.stringContaining("tutoring limit"),
  });
  expect(
    events.some((e) => e.type === "state" && e.state === "disconnected"),
  ).toBe(false);
});

it("releases a late microphone grant without opening a socket", async () => {
  const { adapter, track } = setup();
  const starting = adapter.connect(binding);
  adapter.destroy();
  await starting;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(WebSocket).not.toHaveBeenCalled();
});

it("keeps streaming captions when the receipt arrives first and output is muted", async () => {
  const { adapter, ws, start, event, events } = setup();
  await adapter.connect(binding);
  event("listening");
  event("speech");
  event("final", { text: "Why?", native: true, uncertain: false });
  adapter.mute(true);
  expect(
    adapter.deliver({ turn_id: "signed" } as Parameters<
      typeof adapter.deliver
    >[0]),
  ).toBe("");
  event("caption", { text: "Wet pavement suggests rain." });
  ws.onmessage({ data: new Int16Array(2400).fill(2000).buffer });
  adapter.mute(false);
  ws.onmessage({ data: new Int16Array(2400).fill(2000).buffer });
  expect(start).not.toHaveBeenCalled();
  expect(events.at(-1)).toEqual({
    type: "caption",
    sourceTurnId: "signed",
    text: "Wet pavement suggests rain.",
  });
  adapter.destroy();
});

it("marks an unfinished caption once when the student speaks over it", async () => {
  const { adapter, event, events } = setup();
  await adapter.connect(binding);
  event("listening");
  event("speech");
  event("final", { text: "What is evidence?", native: true, uncertain: false });
  adapter.deliver({ turn_id: "reply" } as Parameters<
    typeof adapter.deliver
  >[0]);
  event("caption", { text: "One clue is" });
  event("speech");
  adapter.interrupt();
  expect(events.filter((e) => e.type === "caption").map((e) => e.text)).toEqual(
    ["One clue is", "One clue is…"],
  );
  adapter.destroy();
});

it("absorbs an audio burst and leaves the mic usable after a playback stall", async () => {
  const { adapter, ws, event, start, track } = setup();
  await adapter.connect(binding);
  event("listening");
  event("speech");
  const data = new Int16Array(2400).fill(2000).buffer;
  for (let n = 0; n < 23; n++) ws.onmessage({ data });
  expect(start).toHaveBeenCalledTimes(23);
  for (let n = 0; n < 25; n++) ws.onmessage({ data });
  expect(track.enabled).toBe(true);
  expect(ws.close).not.toHaveBeenCalled();
  const count = start.mock.calls.length;
  event("speech");
  ws.onmessage({ data });
  expect(start).toHaveBeenCalledTimes(count + 1);
  adapter.destroy();
});

it("negotiates while loading the worklet and waits for both before listening", async () => {
  const { adapter, event, track, ws, events, port } = setup();
  let ready!: () => void;
  const module = new Promise<void>((done) => {
    ready = done;
  });
  const context = new AudioContext();
  context.audioWorklet.addModule = () => module;
  vi.stubGlobal("AudioContext", function () {
    return context;
  });
  const starting = adapter.connect(binding);
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalledOnce());
  ws.onopen();
  event("listening");
  expect(track.enabled).toBe(false);
  ready();
  await starting;
  expect(track.enabled).toBe(true);
  expect(events.at(-1)).toEqual({ type: "state", state: "connecting" });
  port.onmessage({ data: new ArrayBuffer(1920) });
  expect(events.at(-1)).toEqual({ type: "state", state: "listening" });
  adapter.destroy();
});

it("captures the first words locally and releases them once in order after authorization", async () => {
  const { adapter, ws, port, track, events, event } = setup();
  await adapter.connect(binding);
  event("capture_ready");
  expect(track.enabled).toBe(true);
  const a = new Int16Array(960).fill(111).buffer;
  const b = new Int16Array(960).fill(222).buffer;
  port.onmessage({ data: a });
  port.onmessage({ data: b });
  expect(ws.send).not.toHaveBeenCalled();
  event("listening", { model: "gpt-live-1.2" });
  expect(ws.send.mock.calls).toEqual([[a], [b]]);
  expect(
    events.filter((e) => e.type === "state" && e.state === "listening"),
  ).toHaveLength(1);
  adapter.destroy();
});

it("discards the opening buffer across pause and waits for explicit resume", async () => {
  const { adapter, ws, port, event, track } = setup();
  await adapter.connect(binding);
  event("capture_ready");
  const data = new Int16Array(960).fill(444).buffer;
  port.onmessage({ data });
  adapter.pause(true);
  adapter.pause(false);
  event("listening", { model: "gpt-live-1.2" });
  expect(track.enabled).toBe(false);
  event("listening");
  expect(track.enabled).toBe(true);
  expect(ws.send).not.toHaveBeenCalledWith(data);
  adapter.destroy();
});

it("stops rather than leaking or truncating a full startup buffer", async () => {
  const { adapter, event, port, track, ws } = setup();
  await adapter.connect(binding);
  event("capture_ready");
  for (let i = 0; i < 51; i++)
    port.onmessage({ data: new Int16Array(960).fill(500).buffer });
  event("listening");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(ws.send).not.toHaveBeenCalled();
});

it("overlaps opening a previously granted device and a single live session", async () => {
  const { adapter, event, track, events } = setup();
  let grant!: (s: MediaStream) => void;
  const pending = new Promise<MediaStream>((done) => {
    grant = done;
  });
  vi.stubGlobal("navigator", {
    permissions: { query: async () => ({ state: "granted" }) },
    mediaDevices: { getUserMedia: () => pending },
  });
  const starting = adapter.connect(binding);
  await vi.waitFor(() => expect(WebSocket).toHaveBeenCalledOnce());
  expect(AudioContext).toHaveBeenCalledOnce();
  event("capture_ready");
  expect(events.at(-1)).toMatchObject({ state: "permission" });
  grant({
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream);
  await starting;
  expect(WebSocket).toHaveBeenCalledOnce();
  expect(track.enabled).toBe(true);
  adapter.destroy();
});

it("drops local-only frames on budget refusal without uploading", async () => {
  const { adapter, event, port, track, ws } = setup();
  await adapter.connect(binding);
  event("capture_ready");
  port.onmessage({ data: new Int16Array(960).fill(1000).buffer });
  event("unavailable");
  event("listening");
  expect(ws.send).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
});

it("releases a late device if audio startup fails during permission", async () => {
  const { adapter, events, track } = setup();
  let grant!: (s: MediaStream) => void;
  const pending = new Promise<MediaStream>((done) => {
    grant = done;
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => pending } });
  const close = vi.fn(async () => {});
  vi.stubGlobal(
    "AudioContext",
    vi.fn(function () {
      return {
        resume: vi.fn(),
        audioWorklet: {
          addModule: async () => {
            throw new Error("unavailable");
          },
        },
        close,
      };
    }),
  );
  await adapter.connect(binding);
  expect(close).toHaveBeenCalledOnce();
  grant({ getTracks: () => [track] } as unknown as MediaStream);
  await pending;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(WebSocket).not.toHaveBeenCalled();
  expect(events.at(-1)).toMatchObject({ state: "disconnected" });
});

it("captures during speaker startup and closes both audio clocks", async () => {
  const { adapter, event, port, ws, events } = setup();
  const speaker = {
    sinkId: "",
    resume: vi.fn(() => new Promise<void>(() => {})),
    close: vi.fn(async () => {}),
  };
  const mic = {
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    audioWorklet: { addModule: vi.fn() },
    createMediaStreamSource: () => ({ connect: vi.fn() }),
  };
  const Context = vi.fn(function (options: { sinkId?: { type: string } }) {
    return options.sinkId?.type === "none" ? mic : speaker;
  });
  Context.prototype.sinkId = "";
  vi.stubGlobal("AudioContext", Context);
  await adapter.connect(binding);
  event("capture_ready");
  expect(Context).toHaveBeenCalledOnce();
  expect(mic.resume).toHaveBeenCalledOnce();
  const data = new Int16Array(960).fill(111).buffer;
  port.onmessage({ data });
  expect(events.at(-1)).toMatchObject({ state: "listening" });
  expect(speaker.resume).toHaveBeenCalledOnce();
  expect(ws.send).not.toHaveBeenCalled();
  event("listening");
  expect(ws.send).toHaveBeenCalledWith(data);
  adapter.destroy();
  expect(mic.close).toHaveBeenCalledOnce();
  expect(speaker.close).toHaveBeenCalledOnce();
});
