import {
  CircleStop,
  Keyboard,
  Square,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  X,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Button } from "@/v2/ui/Button";
import type { CaptureState, VoiceState } from "../../domain/contracts";

export type VoiceStateControlProps = {
  state: VoiceState;
  voiceAvailable?: boolean;
  captureState?: CaptureState;
  muted?: boolean;
  inAnswer?: boolean;
  prominent?: boolean;
  onCancelPlayback?: () => void;
  caption?: React.ReactNode;
  typing?: boolean;
  onType?: () => void;
  onPause?: () => void;
  onCancelCapture?: () => void;
  onStart?: () => void;
  onStop?: () => void;
  onRetry?: () => void;
  onContinueByTyping?: () => void;
  onInterrupt?: () => void;
  onToggleMute?: () => void;
};

const voiceLabels: Record<VoiceState, string> = {
  ready: "Ready to listen",
  permission: "Allow microphone access",
  connecting: "Connecting…",
  paused: "Microphone paused",
  unavailable: "Voice input unavailable",
  listening: "Listening",
  transcribing: "Transcribing",
  captured: "Message ready",
  thinking: "Claros is thinking",
  speaking: "Claros is speaking",
  interrupted: "Speech stopped",
  microphone_unavailable: "Microphone unavailable",
  disconnected: "Connection lost",
};

const helpForState: Record<VoiceState, string> = {
  ready: "Speak or type below.",
  permission: "Choose Allow or keep typing.",
  connecting: "You can keep typing.",
  paused: "Resume when you’re ready.",
  unavailable: "You can still type, review and export.",
  listening: "Pause for a reply. Speak again to interrupt.",
  transcribing: "",
  captured: "Review your words, then send your message.",
  thinking: "Checking this turn.",
  speaking: "Interrupt at any time.",
  interrupted: "You can continue when ready.",
  microphone_unavailable: "Retry voice or keep typing.",
  disconnected: "Retry voice or keep typing.",
};

export function VoiceStateControl({
  state,
  voiceAvailable = true,
  captureState = state === "listening" ? "active" : "inactive",
  muted = false,
  inAnswer = false,
  prominent = false,
  onCancelPlayback,
  caption,
  typing,
  onType,
  onStart,
  onStop,
  onPause,
  onCancelCapture,
  onRetry,
  onContinueByTyping,
  onInterrupt,
  onToggleMute,
}: VoiceStateControlProps) {
  const isFailure =
    state === "microphone_unavailable" ||
    state === "disconnected" ||
    state === "unavailable";
  const label =
    !voiceAvailable && ["ready", "captured"].includes(state)
      ? "unavailable"
      : state;
  const isActive = state === "listening" || state === "speaking";

  if (prominent) {
    const suspended = captureState === "suspended";
    const active = captureState === "active" || suspended;
    const pending =
      state === "permission" ||
      state === "connecting" ||
      (state === "transcribing" && !active);
    const retry =
      label === "disconnected" || label === "microphone_unavailable";
    const [button, press] = pending
      ? (["Cancel microphone", onCancelCapture] as const)
      : suspended && onPause
        ? (["Resume microphone", onPause] as const)
        : active
          ? (["Stop listening", onStop] as const)
          : retry
            ? (["Retry voice", onRetry] as const)
            : (["Start speaking", onStart] as const);
    const status = suspended
      ? "paused"
      : state === "ready" && active
        ? "listening"
        : label;
    const loadingVoice =
      onCancelPlayback &&
      !muted &&
      (status === "ready" || status === "listening");
    const thinking = status === "thinking" || loadingVoice;
    const motion = thinking
      ? "thinking"
      : status === "speaking" && !muted
        ? "speaking"
        : status === "listening" && captureState === "active"
          ? "listening"
          : "still";
    return (
      <div aria-label="Voice controls" data-voice={motion}>
        <div
          className="answer-status"
          data-active={status === "listening"}
          role="status"
        >
          <strong>
            {loadingVoice
              ? "Getting ready to speak"
              : status === "ready"
                ? "Ready to listen"
                : voiceLabels[status]}
          </strong>
          {captureState === "active" &&
            state !== "permission" &&
            !isFailure &&
            (loadingVoice || status !== "listening") && <span> · Mic on</span>}
          {suspended && (state === "speaking" || state === "thinking") && (
            <span> · {voiceLabels[state]}</span>
          )}
        </div>
        <div className="answer-controls">
          <Button
            color="tertiary"
            className="answer-side"
            aria-label="Type"
            aria-expanded={typing}
            onPress={onType}
          >
            <Keyboard aria-hidden="true" size={23} />
            <span>Type</span>
          </Button>
          <svg
            className="answer-waves"
            viewBox="0 0 360 76"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M0 38 Q22 38 37 34 T72 41 C109 68 123 2 154 14 S191 76 225 42 S259 8 286 33 S319 38 360 38" />
            <path d="M0 38 C40 38 51 56 79 35 S108 4 142 40 S178 86 219 38 S252 47 282 49 S314 38 360 38" />
            <path d="M0 38 Q30 38 53 40 C90 48 98 5 132 29 S193 67 217 32 S254 65 289 41 S328 38 360 38" />
          </svg>
          <Button
            color="tertiary"
            className={
              thinking ? "answer-mic answer-mic--thinking" : "answer-mic"
            }
            aria-label={button}
            isDisabled={!press || (!active && !pending && !voiceAvailable)}
            onPress={press}
          >
            {pending ? (
              <X aria-hidden="true" />
            ) : retry ? (
              <RefreshCw aria-hidden="true" />
            ) : button === "Resume microphone" ? (
              <Play aria-hidden="true" />
            ) : !voiceAvailable && !active ? (
              <MicOff aria-hidden="true" />
            ) : (
              <Mic aria-hidden="true" />
            )}
            <span className="answer-mic-label">
              {button === "Stop listening" && (
                <Square size={11} fill="currentColor" aria-hidden="true" />
              )}
              {pending
                ? "Cancel"
                : button === "Resume microphone"
                  ? "Resume"
                  : button === "Start speaking" && !voiceAvailable
                    ? "Mic off"
                    : button}
            </span>
          </Button>
          <Button
            color="tertiary"
            className="answer-side"
            onPress={onToggleMute}
            aria-label={muted ? "Unmute spoken output" : "Mute spoken output"}
          >
            {muted ? (
              <VolumeX size={21} aria-hidden="true" />
            ) : (
              <Volume2 size={21} aria-hidden="true" />
            )}
            <span>
              {muted ? "Unmute" : "Mute"}
              <span className="action-detail"> replies</span>
            </span>
          </Button>
        </div>
        {caption}
        <div className="answer-live-actions">
          {active && !pending && onPause && (
            <Button
              className="answer-pause"
              color="tertiary"
              iconLeading={suspended ? Square : Pause}
              aria-label={suspended ? "Stop listening" : "Pause microphone"}
              onPress={suspended ? onStop : onPause}
            >
              {suspended ? "Stop" : "Pause"}
            </Button>
          )}
          {(state === "speaking" ||
            state === "thinking" ||
            onCancelPlayback) && (
            <Button
              color="secondary"
              iconLeading={CircleStop}
              onPress={onCancelPlayback ?? onInterrupt}
            >
              {onCancelPlayback ? "Cancel playback" : "Interrupt Claros"}
            </Button>
          )}
          {(isFailure || retry) && (
            <Button color="tertiary" onPress={onContinueByTyping}>
              Continue by typing
            </Button>
          )}
          {active && !pending && onCancelCapture && (
            <Button
              color="tertiary"
              className="answer-discard"
              aria-label="Cancel microphone"
              onPress={onCancelCapture}
              iconLeading={X}
            >
              Discard
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        inAnswer
          ? "flex flex-wrap items-center justify-between gap-2 border-b border-[var(--claros-line)] px-3 py-2 sm:px-5"
          : "flex flex-wrap items-center justify-between gap-3 border-b border-[var(--claros-line)] px-4 py-3"
      }
      aria-label="Voice controls"
    >
      <div
        className="flex min-w-0 items-center gap-3"
        role="status"
        aria-live="polite"
      >
        <span
          className={`claros-voice-dot ${isActive ? "claros-voice-dot--active" : ""} ${isFailure ? "claros-voice-dot--error" : ""}`}
          data-answer-voice={inAnswer || undefined}
          aria-hidden="true"
        >
          <span />
          <span />
          <span />
        </span>
        <span className="min-w-0">
          <strong className="block break-words text-sm font-semibold text-[var(--claros-ink)]">
            {state === "ready" && captureState === "active"
              ? voiceLabels.listening
              : voiceLabels[label]}
          </strong>
          {(!inAnswer || state !== "ready") && (
            <small className="block break-words text-xs text-[var(--claros-muted)]">
              {captureState === "active" &&
              (state === "ready" || state === "interrupted")
                ? helpForState.listening
                : helpForState[label]}
            </small>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {!isFailure &&
        !["transcribing", "permission", "connecting"].includes(state) &&
        captureState !== "active" ? (
          <Button
            color={inAnswer ? "secondary" : "tertiary"}
            size="sm"
            iconLeading={Mic}
            onPress={onStart}
            isDisabled={!onStart || !voiceAvailable}
          >
            Start speaking
          </Button>
        ) : null}
        {!isFailure && captureState === "active" ? (
          <Button
            color="secondary"
            size="sm"
            iconLeading={CircleStop}
            onPress={onStop}
            isDisabled={!onStop}
          >
            Stop listening
          </Button>
        ) : null}
        {onCancelCapture &&
        (captureState === "active" ||
          state === "permission" ||
          state === "connecting" ||
          state === "transcribing") ? (
          <Button color="tertiary" onPress={onCancelCapture}>
            Cancel microphone
          </Button>
        ) : null}
        {onPause && captureState === "active" ? (
          <Button color="tertiary" onPress={onPause}>
            {state === "paused" ? "Resume microphone" : "Pause microphone"}
          </Button>
        ) : null}
        {state === "speaking" ? (
          <Button
            color="secondary"
            size="sm"
            iconLeading={CircleStop}
            onPress={onInterrupt}
            isDisabled={!onInterrupt}
          >
            Interrupt Claros
          </Button>
        ) : null}
        {isFailure ? (
          <>
            <Button
              color="secondary"
              size="sm"
              iconLeading={RefreshCw}
              onPress={onRetry}
              isDisabled={!onRetry}
            >
              Retry voice
            </Button>
            <Button
              color="tertiary"
              size="sm"
              iconLeading={MicOff}
              onPress={onContinueByTyping}
              isDisabled={!onContinueByTyping}
            >
              Continue by typing
            </Button>
          </>
        ) : null}
        {onToggleMute ? (
          <Button
            color="tertiary"
            size="sm"
            iconLeading={muted ? VolumeX : Volume2}
            onPress={onToggleMute}
            aria-label={muted ? "Unmute spoken output" : "Mute spoken output"}
          >
            <span className="hidden xl:inline">
              {muted ? "Unmute" : "Mute"}
            </span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
