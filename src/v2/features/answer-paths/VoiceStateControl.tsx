import {
  CircleStop,
  Keyboard,
  Square,
  Mic,
  MicOff,
  RefreshCw,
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
    const button = pending
      ? "Cancel microphone"
      : active
        ? "Stop listening"
        : retry
          ? "Retry voice"
          : "Start speaking";
    const press = pending
      ? onCancelCapture
      : active
        ? onStop
        : retry
          ? onRetry
          : onStart;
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
    return (
      <div aria-label="Voice controls">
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
        {caption}
        <div className="answer-controls">
          <Button
            color="tertiary"
            className={
              thinking ? "answer-mic answer-mic--thinking" : "answer-mic"
            }
            aria-label={button}
            isDisabled={!press || (!active && !pending && !voiceAvailable)}
            onPress={press}
          >
            {active || pending ? (
              <Square size={24} fill="currentColor" aria-hidden="true" />
            ) : retry ? (
              <RefreshCw size={26} aria-hidden="true" />
            ) : (
              <Mic size={30} aria-hidden="true" />
            )}
            <span>
              {active && !pending
                ? "Stop"
                : pending
                  ? "Cancel"
                  : retry
                    ? "Retry"
                    : "Speak"}
            </span>
            {thinking && (
              <span className="answer-thinking-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            )}
          </Button>
          {active && onPause && (
            <Button
              className="answer-pause"
              color="tertiary"
              aria-label={suspended ? "Resume microphone" : "Pause microphone"}
              onPress={onPause}
            >
              {suspended ? "Resume" : "Pause"}
            </Button>
          )}
          {active && !pending && onCancelCapture && (
            <Button
              color="tertiary"
              className="answer-discard"
              aria-label="Cancel microphone"
              onPress={onCancelCapture}
            >
              Discard
            </Button>
          )}
          <Button
            color="tertiary"
            className="answer-side"
            aria-label="Type"
            aria-expanded={typing}
            onPress={onType}
          >
            <Keyboard aria-hidden="true" size={21} />
            Type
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
        <div className="answer-live-actions">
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
