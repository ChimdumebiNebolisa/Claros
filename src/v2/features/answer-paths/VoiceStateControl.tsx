import {
  CircleStop,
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
  permission: "Waiting for microphone access",
  paused: "Microphone paused",
  unavailable: "Voice input unavailable",
  listening: "Listening",
  transcribing: "Transcribing",
  captured: "Words captured",
  thinking: "Claros is thinking",
  speaking: "Claros is speaking",
  interrupted: "Speech stopped",
  microphone_unavailable: "Microphone unavailable",
  disconnected: "Connection lost",
};

const helpForState: Record<VoiceState, string> = {
  ready: "Speak or type below.",
  permission: "Allow microphone access or keep typing.",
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

  return (
    <div
      className={
        prominent
          ? "flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-5 sm:py-4"
          : inAnswer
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
          {prominent ? (
            <Mic size={16} />
          ) : (
            <>
              <span />
              <span />
              <span />
            </>
          )}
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
        !["transcribing", "permission"].includes(state) &&
        captureState !== "active" ? (
          <Button
            color={prominent ? "primary" : inAnswer ? "secondary" : "tertiary"}
            size={prominent ? "md" : "sm"}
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
        {state === "speaking" || (prominent && state === "thinking") ? (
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
