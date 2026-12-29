import {
  ClarosApiError,
  issueRealtimeCredential,
  tutorState,
} from "../api/client";
import type { components } from "../api/generated";

export type Capture = Omit<
  components["schemas"]["RealtimeCredentialRequest"],
  "offer_sdp"
>;
export type InputEvent =
  | {
      type: "state";
      limitMessage?: string;
      state:
        | "listening"
        | "paused"
        | "transcribing"
        | "stale"
        | "microphone_unavailable"
        | "disconnected";
    }
  | { type: "partial"; text: string }
  | { type: "speech" }
  | { type: "final"; text: string; uncertain: boolean; automatic?: boolean };

// The browser commits each utterance. Neither provider model output nor tool
// events have a path from this transport to the application.
export function createOpenAIRealtimeAdapter(emit: (event: InputEvent) => void) {
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let track: MediaStreamTrack | undefined;
  let closing = false;
  let committing = false;
  let ready = false;
  let binding: Capture | undefined;
  let checkId = 0;
  let committedId: string | undefined;
  let completedId: string | undefined;
  let automatic = false;
  let speaking = false;
  let uncommitted = false;
  let voicedFrames = 0;
  let speechFrames = 0;
  let quietFrames: number | undefined;
  let silenceTimer: number | undefined;
  let meter: AudioContext | undefined;
  let poll: number | undefined;
  function resetSpeech() {
    window.clearTimeout(silenceTimer);
    voicedFrames = 0;
    speechFrames = 0;
    quietFrames = undefined;
    speaking = false;
  }
  function activity(measured: boolean) {
    if (closing || committing || !ready || !track?.enabled) return;
    uncommitted = true;
    if (!speaking) {
      speaking = true;
      emit({ type: "speech" });
    }
    window.clearTimeout(silenceTimer);
    if (measured) {
      speechFrames++;
      quietFrames = 0;
    }
    // Network partials can arrive well after the speaker falls silent.
    // Use them for endpointing only if we haven't heard the mic locally.
    if (quietFrames === undefined)
      silenceTimer = window.setTimeout(() => finish(true), 1350);
  }
  function monitor(stream: MediaStream) {
    // No microphone signal is routed to the speakers. Interim transcription
    // also marks activity on devices where a local meter is unavailable.
    if (typeof AudioContext === "undefined") return;
    try {
      meter = new AudioContext();
      const analyser = meter.createAnalyser();
      analyser.fftSize = 2048;
      meter.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      poll = window.setInterval(() => {
        if (!ready || committing || !track?.enabled) return;
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        voicedFrames =
          energy / samples.length > 0.012 ** 2 ? voicedFrames + 1 : 0;
        // Require sustained input, but interrupt before waiting for network ASR.
        if (voicedFrames >= (speaking ? 2 : 4)) activity(true);
        else if (quietFrames !== undefined && !voicedFrames) {
          // Allow a 1.15s pause after a brief opening. After 2s of actual
          // speech, 700ms of observed quiet suffices. Timer stalls don't count.
          const pause = speechFrames >= 80 ? 28 : 46;
          if (++quietFrames >= pause) finish(true);
        }
      }, 25);
    } catch {
      // A partial transcript can still trigger endpointing.
    }
  }
  let timeout: number | undefined;
  const controller = new AbortController();
  function destroy() {
    if (closing) return;
    closing = true;
    resetSpeech();
    window.clearInterval(poll);
    void meter?.close().catch(() => {});
    window.clearTimeout(timeout);
    controller.abort();
    track?.stop();
    channel?.close();
    peer?.close();
  }
  function fail(
    state: "stale" | "microphone_unavailable" | "disconnected" = "disconnected",
    error?: unknown,
  ) {
    if (closing) return;
    destroy();
    const limitMessage =
      error instanceof ClarosApiError && error.status === 429
        ? error.detail.message
        : undefined;
    emit({ type: "state", state, limitMessage });
  }
  async function listen() {
    if (!binding || !track || closing || committing) return;
    const attempt = ++checkId;
    try {
      // Permission prompts and pauses can outlive the active tab or document.
      // Silence is retained until this fresh, owner-bound check succeeds.
      const state = await tutorState(binding.assignment_id);
      if (closing || committing || attempt !== checkId) return;
      if (
        state.question_id !== binding.question_id ||
        state.context_epoch !== binding.context_epoch ||
        state.assignment_version !== binding.assignment_version ||
        !state.voice_available ||
        state.policy === "closed" ||
        state.policy === "excluded"
      )
        return fail("stale");
      if (track.readyState !== "live") return fail("microphone_unavailable");
      window.clearTimeout(timeout);
      ready = true;
      track.enabled = true;
      emit({ type: "state", state: "listening" });
    } catch (error) {
      if (attempt === checkId) fail("disconnected", error);
    }
  }
  function message(event: MessageEvent) {
    if (closing) return;
    try {
      const item = JSON.parse(event.data);
      switch (item.type) {
        case "session.created":
        case "session.updated": {
          const input = item.session?.audio?.input;
          if (
            item.session?.type !== "transcription" ||
            input?.transcription?.model !== "gpt-live-transcribe" ||
            input.turn_detection !== null
          )
            return fail();
          if (!ready) return listen();
          break;
        }
        case "input_audio_buffer.committed":
          if (
            !committing ||
            typeof item.item_id !== "string" ||
            (committedId && committedId !== item.item_id)
          )
            return fail();
          committedId = item.item_id;
          break;
        case "conversation.item.input_audio_transcription.delta":
          if (
            ready &&
            typeof item.delta === "string" &&
            (!completedId || completedId !== item.item_id) &&
            (!committedId || committedId === item.item_id)
          ) {
            if (item.delta.trim()) activity(false);
            emit({ type: "partial", text: item.delta });
          }
          break;
        case "conversation.item.input_audio_transcription.completed": {
          if (!committing || !committedId || item.item_id !== committedId)
            return;
          if (typeof item.transcript !== "string" || !item.transcript.trim())
            return fail();
          const weak =
            Array.isArray(item.logprobs) &&
            item.logprobs.some(
              (part: { logprob: number }) => part.logprob < -1,
            );
          const continuous = automatic;
          if (continuous) {
            window.clearTimeout(timeout);
            committing = false;
            completedId = committedId;
            committedId = undefined;
            automatic = false;
            if (!track || track.readyState !== "live")
              return fail("microphone_unavailable");
            track.enabled = true;
            emit({ type: "state", state: "listening" });
          } else destroy();
          emit({
            type: "final",
            ...(continuous ? { automatic: true } : {}),
            text: item.transcript,
            uncertain:
              weak ||
              /\[(noise|inaudible|unclear)\]|(?:…|\.\.\.)\s*$/iu.test(
                item.transcript,
              ),
          });
          break;
        }
        case "error":
        case "conversation.item.input_audio_transcription.failed":
          fail();
      }
    } catch {
      fail();
    }
  }
  async function connect(options: Capture) {
    if (closing || peer || binding) return;
    binding = options;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (closing) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      track = stream.getAudioTracks()[0];
      track.enabled = false;
      track.onended = () => fail("microphone_unavailable");
      monitor(stream);
      timeout = window.setTimeout(() => fail(), 15000);
      peer = new RTCPeerConnection();
      // OpenAI negotiates sendonly offers as inactive. Discard remote audio
      // and allow playback only through the separately checked speech stream.
      const audio = peer.addTransceiver(track, { direction: "sendrecv" });
      peer.ontrack = (event) => event.track.stop();
      peer.onconnectionstatechange = () => {
        if (
          peer &&
          ["failed", "disconnected", "closed"].includes(peer.connectionState)
        )
          fail();
      };
      channel = peer.createDataChannel("oai-events");
      channel.onmessage = message;
      channel.onerror = channel.onclose = () => fail();
      const offer = await peer.createOffer();
      if (closing) return;
      await peer.setLocalDescription(offer);
      if (closing || !offer.sdp) return fail();
      const credential = await issueRealtimeCredential(
        { ...options, offer_sdp: offer.sdp },
        controller.signal,
      );
      if (closing) return;
      if (
        credential.model !== "gpt-live-transcribe" ||
        credential.version !== options.assignment_version ||
        !(Date.parse(credential.expires_at) > Date.now()) ||
        !credential.answer_sdp
      )
        return fail();
      await peer.setRemoteDescription({
        type: "answer",
        sdp: credential.answer_sdp,
      });
      if (!["sendrecv", "sendonly"].includes(audio.currentDirection ?? ""))
        return fail();
    } catch (error) {
      fail(
        error instanceof DOMException &&
          ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(
            error.name,
          )
          ? "microphone_unavailable"
          : "disconnected",
        error,
      );
    }
  }
  function pause(paused: boolean) {
    if (closing || committing || !ready || !track) return;
    if (track.readyState !== "live") return fail("microphone_unavailable");
    if (!paused) return listen();
    checkId++;
    resetSpeech();
    track.enabled = false;
    emit({ type: "state", state: "paused" });
  }
  function finish(continueListening = false) {
    if (closing || committing || !ready || !track) return;
    automatic = continueListening;
    resetSpeech();
    uncommitted = false;
    committing = true;
    track.enabled = false;
    emit({ type: "state", state: "transcribing" });
    if (channel?.readyState !== "open") return fail();
    try {
      channel.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      timeout = window.setTimeout(() => fail(), 15000);
    } catch {
      fail();
    }
  }
  return {
    connect,
    pause,
    finish,
    destroy,
    get idle() {
      return !uncommitted && !committing;
    },
  };
}
