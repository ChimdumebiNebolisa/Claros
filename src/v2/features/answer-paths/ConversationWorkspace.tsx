import { ChevronDown, ChevronRight, PencilLine, Send } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/v2/ui/Button";
import { Textarea } from "@/v2/ui/Textarea";
import type {
  ConversationTurn as ConversationTurnType,
  CaptureState,
  Question,
  VoiceState,
} from "../../domain/contracts";
import { QuestionHeader } from "./QuestionHeader";
import {
  VoiceStateControl,
  type VoiceStateControlProps,
} from "./VoiceStateControl";

export type ConversationWorkspaceProps = {
  question: Question;
  totalQuestions: number;
  turns: readonly ConversationTurnType[];
  message: string;
  candidateText: string;
  voiceState: VoiceState;
  voiceAvailable?: boolean;
  captureState?: CaptureState;
  muted?: boolean;
  onMessageChange: (value: string) => void;
  onSendMessage: () => void;
  onCandidateChange: (value: string) => void;
  onMakeClearer: () => void;
  onReview: () => void;
  reviewContent?: ReactNode;
  liveCaptions?: ReactNode;
  sourceAction?: ReactNode;
  additionalControls?: ReactNode;
  readback?: ReactNode;
  paused?: boolean;
  onResume?: () => void;
  onPause?: () => void;
  onCancelCapture?: () => void;
} & Pick<
  VoiceStateControlProps,
  | "onStart"
  | "onStop"
  | "onRetry"
  | "onContinueByTyping"
  | "onInterrupt"
  | "onCancelPlayback"
  | "onToggleMute"
>;

function ConversationTurn({ turn }: { turn: ConversationTurnType }) {
  const isStudent = turn.speaker === "student";
  return (
    <li className="grid items-baseline gap-1 border-l border-[var(--claros-line)] pl-3 sm:grid-cols-[4rem_minmax(0,1fr)] sm:gap-4 sm:pl-4">
      <p className="m-0 text-sm font-semibold text-[var(--claros-muted)]">
        {isStudent ? "You" : "Claros"}
      </p>
      <p
        className={`m-0 whitespace-pre-wrap break-words text-base leading-relaxed ${isStudent ? "text-[var(--claros-muted)]" : "font-medium text-[var(--claros-ink)]"}`}
      >
        {turn.text}
      </p>
    </li>
  );
}

/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- Keyboard users can focus and scroll the overflow region. */
function ConversationTranscript({
  turns,
  centered,
}: {
  centered?: boolean;
  turns: readonly ConversationTurnType[];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className={
        centered ? "answer-history" : "mt-2 text-sm text-[var(--claros-muted)]"
      }
    >
      <summary className="min-h-11 cursor-pointer py-3 font-semibold focus-visible:outline-2 focus-visible:outline-[var(--claros-blue)]">
        {centered ? (
          <>
            <ChevronDown size={15} aria-hidden="true" />
            {expanded ? "Hide" : "Show"} conversation transcript
          </>
        ) : (
          "Conversation transcript"
        )}
      </summary>
      {expanded ? (
        <div
          role="region"
          aria-label="Conversation transcript"
          tabIndex={0}
          className="max-h-[min(12rem,35dvh)] overflow-y-auto rounded-lg border border-[var(--claros-line)] bg-white p-3 focus-visible:outline-2 focus-visible:outline-[var(--claros-blue)]"
        >
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {!turns.length && <li>Your conversation will appear here.</li>}
            {turns.map((turn) => (
              <ConversationTurn key={turn.id} turn={turn} />
            ))}
          </ol>
        </div>
      ) : null}
    </details>
  );
}
/* eslint-enable jsx-a11y/no-noninteractive-tabindex */

export function ConversationWorkspace({
  question,
  totalQuestions,
  turns,
  message,
  candidateText,
  voiceState,
  onCancelPlayback,
  voiceAvailable = true,
  captureState,
  muted,
  onMessageChange,
  onSendMessage,
  onCandidateChange,
  onMakeClearer,
  onReview,
  reviewContent,
  liveCaptions,
  sourceAction,
  additionalControls,
  readback,
  paused,
  onResume,
  onPause,
  onCancelCapture,
  onStart,
  onStop,
  onRetry,
  onContinueByTyping,
  onInterrupt,
  onToggleMute,
}: ConversationWorkspaceProps) {
  const messageHelpId = useId();
  const candidateHelpId = useId();
  const candidateId = useId();
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const [typing, setTyping] = useState(false);
  const showMessage = typing || Boolean(message);
  useLayoutEffect(() => {
    if (typing) messageRef.current?.focus();
  }, [typing]);
  const latestReply = turns.filter((turn) => turn.speaker === "claros").at(-1);
  const captionHint =
    !voiceAvailable && captureState !== "active"
      ? "You can still type your message or edit your answer."
      : {
          listening: "Pause for a reply. Speak again to interrupt.",
          thinking:
            captureState === "active"
              ? "You can keep talking."
              : "Checking this turn.",
          permission: "Allow microphone access or keep typing.",
          captured: "Check your words before sending.",
          paused: "Resume when you’re ready.",
          disconnected: "Retry voice or keep typing.",
          microphone_unavailable: "Retry voice or keep typing.",
          unavailable: "You can still type your message or edit your answer.",
          transcribing: "Turning your speech into text.",
          interrupted: "You can continue when ready.",
          speaking: "Interrupt at any time.",
          ready: "Say your answer or ask for help with this question.",
        }[voiceState];
  const hasMessage = /\S/u.test(message);
  const hasCandidate = /\S/u.test(candidateText);
  const announceTutor = Boolean(
    muted || (captureState !== "active" && voiceState !== "speaking"),
  );

  if (reviewContent) {
    return (
      <section
        className="grid w-full max-w-[820px] gap-7"
        aria-label="Conversation workspace"
      >
        <QuestionHeader
          question={question}
          totalQuestions={totalQuestions}
          sourceAction={sourceAction}
        />
        {reviewContent}
        {readback}
        {voiceState === "speaking" ? (
          <Button color="secondary" onPress={onInterrupt}>
            Stop playback
          </Button>
        ) : null}
        {turns.length ? <ConversationTranscript turns={turns} /> : null}
      </section>
    );
  }

  return (
    <section className="answer-column" aria-label="Conversation workspace">
      <QuestionHeader
        question={question}
        totalQuestions={totalQuestions}
        sourceAction={sourceAction}
      />
      {paused ? (
        <section aria-label="Paused conversation">
          <p className="answer-caption">{latestReply?.text}</p>
          <ConversationTranscript turns={turns} centered />
          <Button onPress={onResume}>Resume worksheet</Button>
        </section>
      ) : (
        <>
          <section aria-label="Ask Claros" className="answer-panel">
            <VoiceStateControl
              prominent
              onCancelPlayback={onCancelPlayback}
              typing={showMessage}
              onType={() => {
                if (message) messageRef.current?.focus();
                else setTyping(!typing);
              }}
              caption={
                <div
                  className="answer-caption"
                  role="region"
                  aria-label="Conversation with Claros"
                >
                  <p
                    aria-live={announceTutor ? "polite" : "off"}
                    aria-atomic="true"
                  >
                    {voiceState === "thinking" && captureState !== "suspended"
                      ? captionHint
                      : (latestReply?.text ?? captionHint)}
                  </p>
                  {liveCaptions}
                </div>
              }
              voiceAvailable={voiceAvailable}
              onPause={onPause}
              onCancelCapture={onCancelCapture}
              state={voiceState}
              captureState={captureState}
              muted={muted}
              onStart={onStart}
              onStop={onStop}
              onRetry={onRetry}
              onContinueByTyping={() => {
                onContinueByTyping?.();
                setTyping(true);
                messageRef.current?.focus();
              }}
              onInterrupt={onInterrupt}
              onToggleMute={onToggleMute}
            />
            <div hidden={!showMessage} className="answer-message">
              <p id={messageHelpId} className="sr-only">
                Dictate an answer, ask for help, request a revision, or type
                what you want to say.
              </p>
              <Textarea
                autoComplete="off"
                spellCheck={false}
                aria-label="Message Claros"
                aria-describedby={messageHelpId}
                value={message}
                onFocus={() => setTyping(true)}
                onChange={onMessageChange}
                textAreaRef={messageRef}
                rows={1}
                placeholder="Type to Claros"
                className="min-h-11 bg-transparent py-2.5 text-base placeholder:text-[var(--claros-muted)]"
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key === "Enter" &&
                    hasMessage
                  )
                    onSendMessage();
                }}
              />
              <Button
                color="tertiary"
                size="sm"
                iconLeading={Send}
                onPress={onSendMessage}
                isDisabled={!hasMessage}
                className="size-11 min-h-11 p-0"
                aria-label="Send to Claros"
                aria-keyshortcuts="Control+Enter Meta+Enter"
              />
            </div>
            <ConversationTranscript turns={turns} centered />
          </section>
          {additionalControls}
          <section className="answer-editor" aria-label="Your answer">
            <label
              htmlFor={candidateId}
              className="text-base font-semibold text-[var(--claros-ink)]"
            >
              Your answer
            </label>
            <p id={candidateHelpId} className="sr-only">
              Edit your answer here. Review its exact wording before adding it
              to the worksheet.
            </p>
            <Textarea
              id={candidateId}
              autoComplete="off"
              aria-describedby={candidateHelpId}
              value={candidateText}
              onChange={onCandidateChange}
              rows={hasCandidate ? 3 : 1}
              placeholder="Type an answer"
              className="mt-2 min-h-11 bg-white text-base placeholder:text-[var(--claros-muted)]"
            />
            <div className="answer-actions">
              <span>
                {voiceAvailable
                  ? "Edit or continue speaking."
                  : "Edit your answer here."}
              </span>
              {hasCandidate && (
                <>
                  <Button
                    color="secondary"
                    iconLeading={PencilLine}
                    onPress={onMakeClearer}
                  >
                    Make it clearer
                  </Button>
                  <Button
                    color="primary"
                    className="answer-review"
                    iconTrailing={ChevronRight}
                    onPress={onReview}
                  >
                    Review answer
                  </Button>
                </>
              )}
            </div>
          </section>
          <div className="answer-options">
            {readback}
            <details>
              <summary>Voice and privacy</summary>
              <p>
                OpenAI may process messages, worksheet details and drafts for
                help, and audio for transcription. This tab keeps your
                transcript in memory. Claros saves answers and academic guidance
                with the worksheet. After you start speaking, pause for a reply.
                The microphone stays on until you stop it. Claros uses an
                AI-generated voice.
              </p>
            </details>
          </div>
        </>
      )}
    </section>
  );
}
