import { type TutorTurnResult } from "../api/client";
import type { Capture, InputEvent } from "./openai-realtime-adapter";
import workletUrl from "./live-capture.js?url&no-inline";
import { createPlaybackMeter } from "./playback-meter";

const rate = 24000;

export function createLiveAdapter(emit: (event: InputEvent) => void) {
  let audio: AudioContext | undefined;
  let capture: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let input: AudioWorkletNode | undefined;
  let socket: WebSocket | undefined;
  // 50 capture frames = two seconds, the relay's maximum startup burst.
  const opening: ArrayBuffer[] = [];
  let online = false;
  let authorized = false;
  let receiving = false;
  let awaitingResume = false;
  let closed = false;
  let muted = false;
  let skipAudio = false;
  let paused = false;
  let cut = false;
  let native = false;
  let text = "";
  let caption = "";
  let turn: string | undefined;
  let cursor = 0;
  let inputLevel = 0;
  let lastInputAt = -Infinity;
  let playbackMeter: ReturnType<typeof createPlaybackMeter> | undefined;
  let loud = 0;
  let speaking = false;
  let timeout: number | undefined;
  let quiet: number | undefined;
  const playing = new Set<AudioBufferSourceNode>();

  function audible(active: boolean) {
    if (active === speaking) return;
    speaking = active;
    if (!closed) emit({ type: "audible", active });
  }
  function silence() {
    window.clearTimeout(quiet);
    for (const source of playing) source.stop();
    playing.clear();
    cursor = 0;
    audible(false);
  }
  function interrupt() {
    if (turn && caption && !/[.!?…]["’”']?$/u.test(caption))
      emit({ type: "caption", sourceTurnId: turn, text: caption + "…" });
    silence();
    cut = true;
    turn = undefined;
  }
  function destroy() {
    closed = true;
    opening.length = 0;
    window.clearTimeout(timeout);
    silence();
    if (input) input.port.onmessage = null;
    stream?.getTracks().forEach((t) => t.stop());
    socket?.close();
    if (capture && capture !== audio) void capture.close().catch(() => {});
    if (audio) void audio.close().catch(() => {});
  }
  function fail(
    state:
      | "microphone_unavailable"
      | "unavailable"
      | "disconnected" = "disconnected",
    limitMessage?: string,
  ) {
    if (closed) return;
    destroy();
    emit({ type: "state", state, limitMessage });
  }
  function send(value: object) {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(value));
  }
  function play(data: ArrayBuffer) {
    if (!audio || muted || skipAudio || paused || cut || closed) return;
    const samples = new Int16Array(data);
    const sound = samples.some((n) => Math.abs(n) > 150);
    const queued = cursor - audio.currentTime;
    // Sideband audio can arrive in bursts. Skip surplus silence. A stalled
    // speaker may lose this reply but must never disconnect the microphone.
    if (!sound && (!speaking || queued > 0.4)) return;
    if (queued > 4) {
      skipAudio = true;
      silence();
      return;
    }
    const buffer = audio.createBuffer(1, samples.length, rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    playbackMeter ??= createPlaybackMeter(audio);
    source.connect(playbackMeter.input);
    playing.add(source);
    source.onended = () => playing.delete(source);
    cursor = Math.max(audio.currentTime + 0.015, cursor);
    source.start(cursor);
    cursor += buffer.duration;
    if (sound) {
      audible(true);
      window.clearTimeout(quiet);
      quiet = window.setTimeout(
        () => audible(false),
        (cursor - audio.currentTime) * 1000 + 340,
      );
    }
  }
  function listen() {
    if (closed || paused || !input || !authorized) return;
    const track = stream?.getAudioTracks()[0];
    if (track?.readyState !== "live") return fail("microphone_unavailable");
    if (track.enabled) return;
    track.enabled = true;
  }

  function negotiate(binding: Capture) {
    if (closed || socket) return;
    const url = new URL("/api/v2/realtime/live", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    socket = ws;
    timeout = window.setTimeout(() => fail(), 18000);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => send(binding);
    ws.onclose = () => fail();
    ws.onerror = () => fail();
    ws.onmessage = ({ data }) => {
      if (closed) return;
      if (data instanceof ArrayBuffer) return play(data);
      const event = JSON.parse(data);
      if (event.type === "capture_ready") {
        authorized = true;
        listen();
      } else if (event.type === "listening") {
        online = true;
        if (receiving) window.clearTimeout(timeout);
        // A pause during setup must wait for its own resume authorization.
        if (event.model && awaitingResume) return;
        awaitingResume = false;
        authorized = true;
        if (!paused) {
          for (const frame of opening) ws.send(frame);
          opening.length = 0;
          listen();
        }
      } else if (event.type === "provider_rejected") {
        fail(
          "unavailable",
          event.reason === "busy"
            ? "Voice is busy. Try again in a moment or keep typing."
            : "Claros couldn’t start a voice session. You can still type and save your answer.",
        );
      } else if (event.type === "provider_limit") {
        fail(
          "unavailable",
          "Claros reached its tutoring limit. You can still write and save your answer.",
        );
      } else if (event.type === "unavailable") {
        fail(
          "disconnected",
          "Live voice has reached its limit. You can keep typing.",
        );
      } else if (event.type === "disconnected") fail();
      else if (event.type === "cut") {
        interrupt();
        if (event.continuing) {
          caption = "";
          cut = false;
        }
      } else if (!paused) {
        if (event.type === "speech") {
          interrupt();
          native = false;
          skipAudio = muted;
          cut = false;
          caption = text = "";
          emit({ type: "speech" });
        } else if (event.type === "partial") {
          text += event.text;
          emit({ type: "partial", text: event.text });
        } else if (event.type === "caption") {
          caption = event.text.trim();
          if (turn && caption && !cut)
            emit({ type: "caption", sourceTurnId: turn, text: caption });
        } else if (event.type === "final") {
          text = "";
          native = event.native;
          emit({
            type: "final",
            text: event.text,
            uncertain: event.uncertain,
            automatic: true,
          });
        }
      }
    };
  }

  async function openMic(binding: Capture) {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    if (closed) {
      mic.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = mic;
    const track = stream.getAudioTracks()[0];
    track.enabled = false;
    track.onended = () => fail("microphone_unavailable");
    emit({ type: "state", state: "connecting" });
    negotiate(binding);
    return track;
  }

  async function connect(binding: Capture) {
    emit({ type: "state", state: "permission" });
    try {
      // Only an explicit start with an existing grant can overlap device
      // startup and negotiation. New grants wait for getUserMedia.
      void navigator.permissions
        ?.query({ name: "microphone" as PermissionName })
        .then(({ state }) => {
          if (state === "granted") negotiate(binding);
        })
        .catch(() => {});
      const options = { sampleRate: rate, latencyHint: "interactive" } as const;
      // Opening the speaker can block a cold browser's microphone service.
      // Start capture on a silent clock first where the browser supports it.
      if ("sinkId" in AudioContext.prototype) {
        const silent = { ...options, sinkId: { type: "none" } } as const;
        try {
          capture = new AudioContext(silent);
        } catch {
          // Some browsers only support a string device ID.
        }
      }
      if (!capture) {
        audio = new AudioContext(options);
        capture = audio;
      }
      const [track] = await Promise.all([
        openMic(binding),
        capture.resume(),
        capture.audioWorklet.addModule(workletUrl),
      ]);
      if (closed || !track || !stream) return;
      input = new AudioWorkletNode(capture, "claros-live", {
        numberOfOutputs: 0,
      });
      input.onprocessorerror = () => fail();
      capture.createMediaStreamSource(stream).connect(input);
      input.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (closed || !track.enabled || socket?.readyState !== WebSocket.OPEN)
          return;
        // An enabled track may still be warming up. Only promise listening
        // once the capture worklet has actually delivered a frame.
        if (!receiving) {
          if (!audio) {
            try {
              audio = new AudioContext(options);
              void audio.resume().catch(() => fail());
            } catch {
              return fail();
            }
          }
          receiving = true;
          if (online) window.clearTimeout(timeout);
          emit({ type: "state", state: "listening" });
        }
        const samples = new Int16Array(data);
        let energy = 0;
        for (let i = 0; i < samples.length; i += 8) energy += samples[i] ** 2;
        inputLevel = Math.sqrt((8 * energy) / samples.length) / 32768;
        lastInputAt = performance.now();
        if (!online) {
          // Skip digital silence before the first sample, never drop words.
          if (!opening.length && !samples.some((x) => x !== 0)) return;
          if (opening.length === 50) return fail();
          opening.push(data);
          return;
        }
        if (socket.bufferedAmount > 96000) return fail();
        socket.send(data);
        // Cut the speaker locally while the new words are still in flight.
        loud = energy > (500 ** 2 * samples.length) / 8 ? loud + 1 : 0;
        if (loud === 3 && !text) {
          interrupt();
          emit({ type: "speech" });
        }
      };
      listen();
    } catch (e) {
      fail(
        e instanceof DOMException &&
          ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(
            e.name,
          )
          ? "microphone_unavailable"
          : "disconnected",
      );
    }
  }

  return {
    connect,
    destroy,
    interrupt,
    microphoneLevel() {
      return !closed && receiving && performance.now() - lastInputAt < 120
        ? inputLevel
        : 0;
    },
    playbackLevel() {
      if (!speaking) return;
      return playing.size ? playbackMeter?.level() : 0;
    },
    advance(version: number) {
      send({ type: "advance", version });
    },
    mute(value: boolean) {
      muted = value;
      if (value) {
        skipAudio = true;
        silence();
      }
    },
    get native() {
      return native;
    },
    deliver(reply: TutorTurnResult) {
      if (!native || cut || paused || closed) return;
      turn = reply.turn_id;
      return caption;
    },
    get idle() {
      return !text.trim();
    },
    pause(value: boolean) {
      paused = value;
      if (paused) {
        opening.length = 0;
        authorized = false;
        awaitingResume = true;
        receiving = false;
        text = "";
        interrupt();
        stream?.getTracks().forEach((t) => {
          t.enabled = false;
        });
        emit({ type: "state", state: "paused" });
      }
      send({ type: paused ? "pause" : "resume" });
    },
    finish() {
      if (!closed && text.trim())
        emit({
          type: "final",
          text: text.trim(),
          uncertain: true,
          automatic: false,
        });
    },
  };
}
