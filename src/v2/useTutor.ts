import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ClarosApiError,
  type TutorState,
  type TutorTurnResult,
} from "./api/client";
import {
  type LiveDelivery,
  TutorSession,
  StaleContext,
  UnreconciledTurn,
} from "./api/tutor-session";
import { useWorkspaceActor, useWorkspaceSnapshot } from "./domain/useWorkspace";
import { loadOpenAIRealtimeAdapter } from "./realtime/loadOpenAIRealtime";
import type { createLiveAdapter } from "./realtime/live-adapter";
import type {
  Capture,
  InputEvent,
  createOpenAIRealtimeAdapter,
} from "./realtime/openai-realtime-adapter";
import {
  prepareVoice,
  preloadReviewedVoice,
  reviewedLine,
} from "./realtime/reviewed-voice";
import { playSpeech, type Recording } from "./realtime/dynamic-voice";
import { localVoices, readLocally } from "./realtime/readback";

export type HandleTranscript = (
  event: Extract<InputEvent, { type: "final" }>,
  draftChanged: boolean,
) => "sent" | "editable" | "separate";

export function useTutor(
  enabled: boolean,
  dialog: boolean,
  handleTranscript: HandleTranscript,
) {
  const actor = useWorkspaceActor();
  const snapshot = useWorkspaceSnapshot();
  const { context } = snapshot;
  const { assignment } = context;
  const id =
    enabled && context.questionSetup?.verified ? assignment?.id : undefined;
  const q = assignment?.questions[context.activeQuestionIndex]?.id;
  const [status, setStatus] = useState<TutorState>();
  const [notice, setNotice] = useState("");
  const [stale, setStale] = useState(false);
  const [partial, setPartial] = useState("");
  const [rate, setRate] = useState(1);
  const [readReplies, setReadReplies] = useState(false);
  const [voice, setVoice] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [heard, setHeard] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const [recording, setRecording] = useState<Recording>();
  const [hearing, setHearing] = useState(false);
  const [speechError, setSpeechError] = useState("");
  const [paused, setPaused] = useState(false);
  const live = useRef(0);
  const captureEpoch = useRef(0);
  const messageRevision = useRef(0);
  const audio = useRef(0);
  const cancellation = useRef(0);
  const microphone = useRef<ReturnType<
    typeof createOpenAIRealtimeAdapter | typeof createLiveAdapter
  > | null>(null);
  const replyMeter = useRef<(() => number) | undefined>(undefined);
  const readVoiceLevel = useCallback((source: "microphone" | "playback") => {
    const mic = microphone.current;
    if (source === "microphone") return mic?.microphoneLevel?.() ?? 0;
    if (replyMeter.current) return replyMeter.current();
    return mic && "playbackLevel" in mic ? mic.playbackLevel() : undefined;
  }, []);
  const capture = useRef<Capture | undefined>(undefined);
  const stopSpeech = useRef<(() => void) | undefined>(undefined);
  const session = useMemo(
    () => (id ? new TutorSession(id, setStatus) : undefined),
    [id],
  );
  const restricted =
    status?.policy === "closed" || status?.policy === "excluded";
  const current = useCallback(() => actor.getSnapshot().context, [actor]);
  const stopPlayback = useCallback(
    (preserveLive = false) => {
      const mic = microphone.current;
      if (!preserveLive && mic && "interrupt" in mic) mic.interrupt();
      audio.current++;
      stopSpeech.current?.();
      stopSpeech.current = undefined;
      replyMeter.current = undefined;
      setPreparing(false);
      if (preserveLive && mic && "native" in mic && mic.native) return;
      setHearing(false);
      if (current().voiceState === "speaking")
        actor.send({ type: "INTERRUPT" });
    },
    [actor, current],
  );
  const stop = useCallback(() => stopPlayback(), [stopPlayback]);
  const closeMic = useCallback(() => {
    if (microphone.current && "native" in microphone.current) {
      setHearing(false);
      if (current().voiceState === "speaking")
        actor.send({ type: "INTERRUPT" });
    }
    live.current++;
    captureEpoch.current++;
    setPartial("");
    microphone.current?.destroy();
    microphone.current = null;
    capture.current = undefined;
    if (
      current().captureState === "active" ||
      current().captureState === "suspended" ||
      [
        "listening",
        "connecting",
        "permission",
        "transcribing",
        "paused",
      ].includes(current().voiceState)
    ) {
      actor.send({ type: "VOICE_STOP" });
      if (!["thinking", "speaking"].includes(current().voiceState))
        actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
    }
  }, [actor, current]);
  useLayoutEffect(() => {
    if (
      (capture.current ||
        ["connecting", "permission"].includes(current().voiceState)) &&
      capture.current?.assignment_version !== assignment?.version
    )
      closeMic();
  }, [assignment?.version, closeMic, current]);
  const retainCaptureForDraft = useCallback(
    (previous: number, next: number) => {
      // Only a confirmed write in this tab can advance the live binding.
      // The adapter checks this same binding again before resuming audio.
      const bound = capture.current;
      const latest = current();
      if (
        bound &&
        bound.assignment_id === id &&
        bound.question_id === q &&
        bound.context_epoch === session?.epoch &&
        bound.assignment_version === previous &&
        latest.assignment?.version === previous &&
        latest.contextEpoch === context.contextEpoch &&
        next === previous + 1
      ) {
        bound.assignment_version = next;
        const mic = microphone.current;
        if (mic && "advance" in mic) mic.advance(next);
      }
    },
    [context.contextEpoch, current, id, q, session],
  );
  const failure = useCallback(
    (error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      stop();
      closeMic();
      if (
        error instanceof StaleContext ||
        (error instanceof ClarosApiError && error.status === 409)
      ) {
        if (
          actor.getSnapshot().matches("exactReview") ||
          actor.getSnapshot().matches("comparison")
        )
          actor.send({ type: "CHANGE_ANSWER" });
        setStale(true);
        setRecording(undefined);
        setNotice(
          error instanceof UnreconciledTurn
            ? error.message
            : "This worksheet changed or opened in another tab. Your words are still here.",
        );
      } else if (error instanceof ClarosApiError && error.status === 429)
        setNotice(error.detail.message);
      else
        setNotice(
          "Claros couldn’t check that action. Keep typing or try again.",
        );
    },
    [actor, closeMic, stop],
  );
  const cancel = useCallback(
    (reviewToken?: string, preserveLive = false) => {
      cancellation.current++;
      stopPlayback(preserveLive);
      const version = current().assignment?.version;
      if (version) void session?.cancel(version, reviewToken).catch(failure);
      if (current().voiceState === "thinking")
        actor.send({ type: "INTERRUPT" });
    },
    [session, stopPlayback, actor, current, failure],
  );

  const output = useRef<AudioContext | undefined>(undefined);
  const [observedSession, setObservedSession] = useState(session);
  if (observedSession !== session) {
    setObservedSession(session);
    setReadReplies(false);
    setStatus(undefined);
    setStale(false);
    setNotice("");
    setHeard(undefined);
    setPaused(false);
  }
  useLayoutEffect(() => {
    if (!session || !q) return;
    let disposed = false;
    const version = current().assignment!.version;
    void session.activate(version, q).catch((e) => {
      if (!disposed) failure(e);
    });
    return () => {
      disposed = true;
      setRecording(undefined);
      closeMic();
      stop();
      setPartial("");
      setHeard(undefined);
      setSpeechError("");
      void session
        .cancel(current().assignment?.version ?? version)
        .catch(() => {});
    };
  }, [session, q, current, closeMic, stop, failure]);
  // On some browsers the first call only starts loading the voice list.
  // Never speak or select a fallback voice while priming the enumeration.
  useEffect(() => {
    if (!session) return;
    const update = () => setVoices(localVoices());
    update();
    const synth = window.speechSynthesis;
    synth?.addEventListener?.("voiceschanged", update);
    return () => synth?.removeEventListener?.("voiceschanged", update);
  }, [session]);
  const chatting = snapshot.matches("conversation");
  // Opening the output device can take seconds on first use. Start it
  // silently on opt-in. Only a checked reply can take ownership of it.
  const prime =
    chatting &&
    (readReplies ||
      context.voiceState === "transcribing" ||
      (context.captureState === "active" &&
        context.voiceState === "thinking")) &&
    !voice &&
    rate === 1 &&
    !context.muted &&
    !dialog;
  useEffect(() => {
    if (!session || !prime) return;
    try {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      output.current = ctx;
      const release = () => {
        if (output.current !== ctx) return;
        output.current = undefined;
        void ctx.close().catch(() => {});
      };
      const timer = window.setTimeout(release, 15000);
      return () => {
        window.clearTimeout(timer);
        release();
      };
    } catch {
      // Playback can still use an installed local voice.
    }
  }, [prime, session]);

  useLayoutEffect(() => {
    if (dialog) return;
    return () => {
      closeMic();
      cancel();
    };
  }, [dialog, chatting, closeMic, cancel]);
  useEffect(() => {
    if (!session || !q) return;
    let disposed = false;
    let timer: number | undefined;
    const delay = hearing ? 1500 : 6000;
    const schedule = () => {
      if (!disposed && (hearing || context.captureState === "active"))
        timer = window.setTimeout(reconcile, delay);
    };
    let checking = false;
    const reconcile = async () => {
      if (checking || disposed) return;
      window.clearTimeout(timer);
      const version = current().assignment?.version;
      if (
        !version ||
        !session.epoch ||
        session.busy ||
        actor.getSnapshot().matches("confirming")
      )
        return schedule();
      checking = true;
      try {
        await session.check(version, q);
      } catch (e) {
        if (
          !disposed &&
          current().assignment?.version === version &&
          current().assignment?.questions[current().activeQuestionIndex]?.id ===
            q
        )
          failure(e);
      } finally {
        checking = false;
        schedule();
      }
    };
    const leave = () => {
      setRecording(undefined);
      closeMic();
      cancel(current().review?.token);
      if (current().review) actor.send({ type: "CHANGE_ANSWER" });
    };
    const hide = () => {
      if (document.hidden) closeMic();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    window.addEventListener("pagehide", leave);
    schedule();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
      window.removeEventListener("pagehide", leave);
      window.clearTimeout(timer);
    };
  }, [
    actor,
    session,
    q,
    current,
    closeMic,
    cancel,
    failure,
    hearing,
    context.captureState,
  ]);

  async function reclaim(version = assignment?.version) {
    if (!session || !q || !assignment || version === undefined) return false;
    try {
      await session.activate(version, q, true);
      setStale(false);
      setNotice("");
      return true;
    } catch {
      setNotice(
        "The saved worksheet changed. Copy any unsaved words, then reload to see the latest answers.",
      );
    }
  }
  function liveDelivery(valid: () => boolean): LiveDelivery | undefined {
    const mic = microphone.current;
    if (
      (mic && "native" in mic && mic.native) ||
      voice ||
      rate !== 1 ||
      dialog ||
      current().muted
    )
      return;
    const controller = new AbortController();
    return {
      controller,
      ready: () => {
        const ctx = output.current;
        if (
          !valid() ||
          current().muted ||
          current().captureState !== "active" ||
          ctx?.state !== "running" ||
          (ctx.getOutputTimestamp && !ctx.getOutputTimestamp().contextTime)
        )
          return false;
        stopSpeech.current = () => controller.abort();
        return true;
      },
    };
  }
  async function speak(
    content: string | TutorTurnResult,
    conversational = false,
    delivery?: LiveDelivery,
  ) {
    const reply = typeof content === "string" ? undefined : content;
    const text = typeof content === "string" ? content : content.released_text;
    const version = reply?.assignment_version ?? current().assignment?.version;
    if (!text || !session || !q || !version || stale || restricted) {
      delivery?.controller.abort();
      return;
    }
    if (current().muted) {
      delivery?.controller.abort();
      setSpeechError("Spoken output is muted. Unmute to listen.");
      return;
    }
    if (!conversational) {
      // Keep unfinished input editable. Closing invalidates any late final event.
      if (partial.trim()) {
        const outcome = handleTranscript(
          { type: "final", text: partial, uncertain: true, automatic: false },
          false,
        );
        if (outcome === "separate") {
          setNotice(
            "Finish your message or stop the mic before reading aloud.",
          );
          return;
        }
        setHeard(partial);
        setUncertain(true);
        setNotice(
          "I kept your unfinished words below. Check them before sending.",
        );
      }
      closeMic();
    }
    // Transfer the checked response to the player without aborting its fetch.
    if (delivery?.response) stopSpeech.current = undefined;
    stop();
    setSpeechError("");
    const generation = audio.current;
    const snapshot = current();
    const controller = new AbortController();
    stopSpeech.current = () => controller.abort();
    let queued = false;
    setPreparing(true);
    try {
      const line =
        reply && !voice && rate === 1 && !delivery?.response
          ? reviewedLine(reply)
          : undefined;
      const primed = output.current;
      if (line) output.current = undefined;
      const play = line
        ? await prepareVoice(line, controller.signal, primed)
        : undefined;
      if (controller.signal.aborted) return;
      const dynamic =
        !play &&
        reply?.speech_receipt &&
        reply.action === "respond" &&
        ["released", "clarify", "recovery"].includes(reply.status) &&
        !voice &&
        rate === 1
          ? reply
          : undefined;
      // send() just revalidated the released turn. For immediate dynamic
      // playback the speech endpoint also checks it before the first sample.
      // Replays, delayed preparation and device speech need a fresh read.
      const state =
        dynamic && conversational && dynamic !== recording?.reply
          ? dynamic
          : await session.check(version, q);
      if (
        audio.current !== generation ||
        current().muted ||
        current().contextEpoch !== snapshot.contextEpoch ||
        current().candidate !== snapshot.candidate ||
        current().review !== snapshot.review ||
        current().assignment?.version !== version ||
        (reply &&
          (state.latest_turn_id !== reply.turn_id ||
            state.tutor_revision !== reply.tutor_revision ||
            state.context_epoch !== reply.context_epoch ||
            state.policy !== reply.policy ||
            state.pending_turn_id ||
            !actor.getSnapshot().matches("conversation")))
      )
        return;
      if (state.policy === "closed" || state.policy === "excluded") return;
      const onState = (value: "speaking" | "done" | "error") => {
        if (generation !== audio.current) return;
        if (value !== "speaking") replyMeter.current = undefined;
        setPreparing(false);
        setHearing(value === "speaking");
        actor.send({
          type: "VOICE_STATE_CHANGED",
          state: value === "speaking" ? "speaking" : "ready",
        });
        if (value === "error")
          setSpeechError(
            "A local speaking voice isn’t available. You can still read and review the exact text.",
          );
      };
      const onMeter = (read: () => number) => {
        if (generation === audio.current) replyMeter.current = read;
      };
      if (dynamic) {
        const valid = () =>
          generation === audio.current &&
          !current().muted &&
          current().contextEpoch === snapshot.contextEpoch &&
          current().assignment?.version === version &&
          current().candidate === snapshot.candidate &&
          current().review === snapshot.review &&
          actor.getSnapshot().matches("conversation");
        if (output.current === primed) output.current = undefined;
        const result = await playSpeech(
          session.id,
          q,
          dynamic,
          controller.signal,
          primed?.state === "closed" ? undefined : primed,
          recording,
          valid,
          () => onState("speaking"),
          delivery,
          onMeter,
        );
        if (!valid()) return;
        if (result !== "unavailable") {
          onState("done");
          if (result === "interrupted") {
            setSpeechError(
              "Playback stopped early. The full reply is still here.",
            );
          } else setRecording(result);
          return;
        }
        const latest = await session.check(version, q);
        if (
          !valid() ||
          latest.latest_turn_id !== dynamic.turn_id ||
          latest.tutor_revision !== dynamic.tutor_revision ||
          latest.policy !== dynamic.policy ||
          latest.pending_turn_id
        )
          return;
        setSpeechError("Using your device voice for this reply.");
      }
      if (play?.(() => onState("done"), onMeter)) {
        queued = true;
        onState("speaking");
      } else {
        replyMeter.current = undefined;
        const cancelLocal = readLocally(text, rate, onState, voice);
        queued = !!cancelLocal;
        if (cancelLocal)
          controller.signal.addEventListener("abort", cancelLocal, {
            once: true,
          });
      }
    } catch (error) {
      if (audio.current === generation) failure(error);
    } finally {
      delivery?.controller.abort();
      if (!queued && audio.current === generation) {
        controller.abort();
        replyMeter.current = undefined;
        setPreparing(false);
      }
    }
  }
  async function begin(transcriptionOnly = false) {
    if (!session || !assignment || !q || stale || restricted || !chatting)
      return;
    cancel();
    closeMic();
    setPartial("");
    setNotice(
      transcriptionOnly
        ? "Live voice is unavailable. You can still dictate and hear checked replies."
        : "",
    );
    const generation = live.current;
    actor.send({ type: "VOICE_STATE_CHANGED", state: "connecting" });
    try {
      const active = await session.activate(assignment.version, q);
      if (generation !== live.current) return;
      // The live socket checks this exact binding before any audio is sent.
      // Refresh separately for transcription-only sessions and changed drafts.
      const canStream = (state: typeof active) =>
        !transcriptionOnly &&
        state.generation_available &&
        state.voice_available &&
        state.policy === "active" &&
        !voice &&
        rate === 1 &&
        !current().muted;
      const state =
        active.assignment_version === assignment.version && canStream(active)
          ? active
          : await session.check(assignment.version, q);
      if (generation !== live.current) return;
      if (!state.voice_available) {
        actor.send({ type: "VOICE_STATE_CHANGED", state: "unavailable" });
        return;
      }
      const useLive = canStream(state);
      if (!useLive && !voice && rate === 1 && !current().muted)
        preloadReviewedVoice();
      const transport = await loadOpenAIRealtimeAdapter(useLive);
      if (generation !== live.current) return;
      const binding: Capture = {
        assignment_id: assignment.id,
        question_id: q,
        assignment_version: assignment.version,
        context_epoch: state.context_epoch,
        mode: "conversation",
      };
      capture.current = binding;
      // Speech can span several partials and local edits before one final.
      let onset: { answer: number; message: number } | undefined;
      let started = false;
      const adapter = transport.createOpenAIRealtimeAdapter((event) => {
        const latest = current();
        if (
          generation !== live.current ||
          latest.assignment?.id !== binding.assignment_id ||
          latest.assignment?.questions[latest.activeQuestionIndex]?.id !== q ||
          latest.assignment.version !== binding.assignment_version ||
          !actor.getSnapshot().matches("conversation")
        )
          return;
        if (
          current().captureState === "suspended" &&
          event.type !== "state" &&
          !(event.type === "final" && !event.automatic)
        )
          return;
        if (event.type === "audible") {
          setHearing(event.active);
          if (event.active || current().voiceState === "speaking")
            actor.send({
              type: "VOICE_STATE_CHANGED",
              state: event.active ? "speaking" : "ready",
            });
          return;
        }
        if (event.type === "caption") {
          actor.send({
            type: "LIVE_CAPTION",
            text: event.text,
            sourceTurnId: event.sourceTurnId,
          });
          return;
        }
        if (event.type === "speech" || event.type === "partial")
          onset ??= {
            answer: latest.drafts[q]?.localRevision ?? 0,
            message: messageRevision.current,
          };
        if (event.type === "speech") {
          if (
            stopSpeech.current ||
            session.busy ||
            current().voiceState === "thinking"
          )
            cancel(undefined, true);
          actor.send({ type: "VOICE_STATE_CHANGED", state: "listening" });
        } else if (event.type === "state") {
          if (event.state === "listening") started = true;
          if (event.state === "unavailable") {
            closeMic();
            setNotice(event.limitMessage ?? "");
            actor.send({ type: "VOICE_STATE_CHANGED", state: "unavailable" });
            return;
          }
          // A disabled speech budget or unavailable live transport still
          // permits the separately authorized transcription-only path.
          if (useLive && !started && event.state === "disconnected") {
            void begin(true);
            return;
          }
          if (event.state === "paused") {
            setPartial("");
            onset = undefined;
          }
          if (event.limitMessage) setNotice(event.limitMessage);
          if (event.state === "stale") {
            failure(new StaleContext());
            return;
          }
          if (
            event.state === "microphone_unavailable" ||
            event.state === "disconnected"
          ) {
            closeMic();
            actor.send({
              type:
                event.state === "microphone_unavailable"
                  ? "MICROPHONE_UNAVAILABLE"
                  : "VOICE_DISCONNECTED",
            });
          } else {
            if (event.state === "transcribing" && !event.automatic)
              actor.send({ type: "VOICE_STOP" });
            actor.send({ type: "VOICE_STATE_CHANGED", state: event.state });
          }
        } else if (event.type === "partial")
          setPartial((old) => (old + event.text).slice(-8192));
        else {
          const changed =
            onset !== undefined &&
            (onset.answer !== (latest.drafts[q]?.localRevision ?? 0) ||
              onset.message !== messageRevision.current);
          onset = undefined;
          setPartial("");
          if (!event.automatic) closeMic();
          const outcome = handleTranscript(event, changed);
          if (outcome === "sent") return;
          if (outcome === "separate") {
            setNotice(
              `I heard “${event.text}” and kept it separate. Which words would you like to use?`,
            );
            return;
          }
          setHeard(event.text);
          setUncertain(event.uncertain);
          if (!event.automatic)
            actor.send({ type: "VOICE_STATE_CHANGED", state: "captured" });
          setNotice(
            event.uncertain
              ? "Some words were unclear. Correct the message before sending or type the missing part."
              : "You can edit what I heard before you send it.",
          );
        }
      });
      microphone.current = adapter;
      await adapter.connect(binding);
    } catch (e) {
      if (generation !== live.current) return;
      if (
        e instanceof StaleContext ||
        (e instanceof ClarosApiError && e.status === 429)
      )
        failure(e);
      else {
        closeMic();
        actor.send({ type: "VOICE_DISCONNECTED" });
      }
    }
  }
  function toggleMute() {
    stopPlayback(true);
    const mic = microphone.current;
    if (mic && "mute" in mic) mic.mute(!current().muted);
    actor.send({ type: "TOGGLE_MUTE" });
    setSpeechError("");
  }
  const micControls = {
    onStart: () => begin(),
    onRetry: () => begin(),
    onPause: () => {
      const pause = context.captureState !== "suspended";
      if (pause) captureEpoch.current++;
      void microphone.current?.pause(pause);
    },
    onStop: () => {
      if (microphone.current?.idle) closeMic();
      else microphone.current?.finish();
    },
    onCancelCapture: closeMic,
    onToggleMute: toggleMute,
    onInterrupt: () => cancel(),
    onContinueByTyping: () => {
      closeMic();
      actor.send({ type: "CONTINUE_BY_TYPING" });
    },
  };
  return {
    session,
    generation: () => cancellation.current,
    captureGeneration: () => captureEpoch.current,
    restricted,
    muted: context.muted,
    paused,
    setPaused,
    status,
    notice,
    setNotice,
    speechError,
    stale,
    reclaim,
    partial,
    rate,
    setRate: (value: number) => {
      stop();
      if (microphone.current && "deliver" in microphone.current) closeMic();
      setRate(value);
    },
    readReplies,
    setReadReplies: (value: boolean) => {
      stop();
      setReadReplies(value);
    },
    voice,
    voices,
    setVoice: (value: string) => {
      stop();
      if (microphone.current && "deliver" in microphone.current) closeMic();
      setVoice(value);
    },
    preparing,
    replay:
      recording &&
      !stale &&
      !restricted &&
      !context.muted &&
      !preparing &&
      !hearing &&
      !voice &&
      rate === 1 &&
      chatting &&
      recording.reply.turn_id === status?.latest_turn_id &&
      recording.reply.context_epoch === status?.context_epoch &&
      recording.reply.assignment_version === assignment?.version &&
      recording.reply.tutor_revision === status?.tutor_revision &&
      !status?.pending_turn_id
        ? () => void speak(recording.reply)
        : undefined,
    playbackGeneration: () => audio.current,
    heard,
    uncertain,
    setHeard,
    typingMessage: () => {
      messageRevision.current++;
      if (hearing || preparing || readReplies) stop();
      setHeard(undefined);
      if (current().voiceState === "captured")
        actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
    },
    hearing,
    readVoiceLevel,
    liveDelivery,
    nativeReply: () => {
      const mic = microphone.current;
      return !!(mic && "native" in mic && mic.native);
    },
    liveCaption: (result: TutorTurnResult) => {
      const mic = microphone.current;
      if (mic && "deliver" in mic) return mic.deliver(result);
    },
    speak,
    stop,
    cancel,
    closeMic,
    retainCaptureForDraft,
    micControls,
    failure,
  };
}
