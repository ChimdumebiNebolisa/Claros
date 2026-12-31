import { History, ChevronRight, PencilLine, Send, Volume2 } from "lucide-react";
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
  inputFocus?: { field: "focus_answer" | "focus_message" };
  canRewrite?: boolean;
  draftState?: "saving" | "saved" | "unsaved";
  onRetrySave?: () => void;
  onReadDraft?: () => void;
  turns: readonly ConversationTurnType[];
  message: string;
  retryHelp?: boolean;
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
  | "readVoiceLevel"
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
  const region = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [unread, setUnread] = useState(false);
  const latest = turns.at(-1)?.id;
  function jumpToLatest() {
    const el = region.current;
    if (el) el.scrollTop = el.scrollHeight;
    follow.current = true;
    setUnread(false);
  }
  useLayoutEffect(() => {
    if (!expanded) return;
    if (follow.current) jumpToLatest();
    else setUnread(true);
  }, [expanded, latest]);
  return (
    <details
      onToggle={(event) => {
        follow.current = true;
        setExpanded(event.currentTarget.open);
      }}
      className={
        centered ? "answer-history" : "mt-2 text-sm text-[var(--claros-muted)]"
      }
    >
      <summary className="min-h-11 cursor-pointer py-3 font-semibold focus-visible:outline-2 focus-visible:outline-[var(--claros-blue)]">
        {centered ? (
          <>
            <History size={16} aria-hidden="true" />
            <span className="sr-only">
              {expanded ? "Hide" : "Show"} conversation transcript
            </span>
            <span aria-hidden="true">
              {expanded ? "Close history" : "History"}
            </span>
          </>
        ) : (
          "Conversation transcript"
        )}
      </summary>
      {expanded ? (
        <div
          ref={region}
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            if (follow.current) setUnread(false);
          }}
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
      {expanded && unread && (
        <Button color="link-color" onPress={jumpToLatest}>
          Jump to latest
        </Button>
      )}
    </details>
  );
}
/* eslint-enable jsx-a11y/no-noninteractive-tabindex */

export function ConversationWorkspace({
  question,
  totalQuestions,
  turns: recordedTurns,
  message,
  retryHelp,
  candidateText,
  voiceState,
  readVoiceLevel,
  inputFocus,
  canRewrite = true,
  draftState,
  onReadDraft,
  onRetrySave,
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
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const [lastFocus, setLastFocus] = useState(inputFocus);
  if (inputFocus !== lastFocus) {
    setLastFocus(inputFocus);
    if (inputFocus) setTyping(inputFocus.field === "focus_message");
  }
  const showMessage = typing || Boolean(message);
  useLayoutEffect(() => {
    if (inputFocus?.field === "focus_answer") answerRef.current?.focus();
    if (inputFocus?.field === "focus_message") {
      messageRef.current?.focus();
    }
  }, [inputFocus]);
  useLayoutEffect(() => {
    if (typing) messageRef.current?.focus();
  }, [typing]);
  // Live receipts can arrive before a caption, or stay silent. Keep the
  // receipt in the machine for late captions, never show an empty speaker.
  const turns = recordedTurns.filter((turn) => turn.text.trim());
  const latestReply = turns.filter((turn) => turn.speaker === "claros").at(-1);
  const captionHint =
    !voiceAvailable && captureState !== "active"
      ? "You can still type your message or edit your answer."
      : {
          listening: "Take your time. I’ll listen.",
          thinking:
            captureState === "active"
              ? "You can keep talking."
              : "Give me a moment to think.",
          permission: "Choose Allow in your browser to start talking.",
          connecting: "You can type while I connect.",
          captured: "Edit your message or send it when you’re ready.",
          paused: "Resume when you’re ready.",
          disconnected: "Retry voice or keep typing.",
          microphone_unavailable: "Retry voice or keep typing.",
          unavailable: "You can still type your message or edit your answer.",
          transcribing: "Turning your speech into text.",
          interrupted: "You can continue when ready.",
          speaking: "Interrupt at any time.",
          ready: "Tell me your answer, or let’s work it out together.",
        }[voiceState];
  const hasMessage = /\S/u.test(message);
  const hasCandidate = /\S/u.test(candidateText);
  const announceTutor = Boolean(
    muted || (captureState !== "active" && voiceState !== "speaking"),
  );

  if (reviewContent) {
    return (
      <section
        className="answer-column answer-review"
        aria-label="Conversation workspace"
      >
        <QuestionHeader
          question={question}
          totalQuestions={totalQuestions}
          sourceAction={sourceAction}
          reviewing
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
                    className={
                      latestReply &&
                      (voiceState === "ready" || voiceState === "listening")
                        ? "answer-latest"
                        : undefined
                    }
                    aria-live={announceTutor ? "polite" : "off"}
                    aria-atomic="true"
                  >
                    {[
                      "connecting",
                      "permission",
                      "disconnected",
                      "microphone_unavailable",
                      "unavailable",
                      "captured",
                    ].includes(voiceState) ||
                    (voiceState === "thinking" && captureState !== "suspended")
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
              readVoiceLevel={readVoiceLevel}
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
                iconLeading={retryHelp ? undefined : Send}
                onPress={() => {
                  // Send disables when the message clears. Keep the next turn
                  // reachable without overriding a later focus request.
                  messageRef.current?.focus();
                  onSendMessage();
                }}
                isDisabled={!hasMessage}
                className={retryHelp ? "min-h-11" : "size-11 min-h-11 p-0"}
                aria-label={retryHelp ? "Retry message" : "Send to Claros"}
                aria-keyshortcuts="Control+Enter Meta+Enter"
              >
                {retryHelp ? "Retry" : undefined}
              </Button>
            </div>
            {turns.length > 0 && (
              <ConversationTranscript turns={turns} centered />
            )}
          </section>
          {additionalControls}
          <section className="answer-editor" aria-label="Your answer">
            <div className="answer-label">
              <label
                htmlFor={candidateId}
                className="text-base font-semibold text-[var(--claros-ink)]"
              >
                Your answer
              </label>
              {hasCandidate && onReadDraft && (
                <Button
                  color="link-color"
                  iconLeading={Volume2}
                  onPress={onReadDraft}
                >
                  Read draft
                </Button>
              )}
            </div>
            <p id={candidateHelpId} className="sr-only">
              Edit your answer here. Review its exact wording before adding it
              to the worksheet.
            </p>
            <Textarea
              id={candidateId}
              textAreaRef={answerRef}
              autoComplete="off"
              aria-describedby={candidateHelpId}
              value={candidateText}
              onChange={onCandidateChange}
              rows={hasCandidate ? 3 : 1}
              placeholder="Type an answer"
              className="mt-2 min-h-11 bg-white text-base placeholder:text-[var(--claros-muted)]"
            />
            <div className="answer-actions">
              <span aria-live="polite">
                {draftState === "unsaved"
                  ? hasCandidate
                    ? "Unsaved changes"
                    : "Draft not cleared. Your previous words may still be saved."
                  : draftState === "saving"
                    ? "Saving…"
                    : draftState === "saved"
                      ? "Draft saved"
                      : hasCandidate
                        ? "Ready for review"
                        : "Only words you approve go into the PDF."}
              </span>
              {draftState === "unsaved" && onRetrySave && (
                <Button color="link-color" onPress={onRetrySave}>
                  Retry save
                </Button>
              )}
              {hasCandidate && (
                <>
                  {canRewrite ? (
                    <Button
                      color="secondary"
                      iconLeading={PencilLine}
                      onPress={onMakeClearer}
                    >
                      Make it clearer
                    </Button>
                  ) : (
                    <span className="rewrite-off">
                      Rewriting unavailable. You can still edit.
                    </span>
                  )}
                  <Button
                    color="primary"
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
                OpenAI may process speech, messages, drafts and worksheet
                details. Your conversation stays in this tab. Claros saves
                drafts, approved answers and guidance from checked text replies
                with the worksheet. Live replies play immediately. AI reviews
                them afterward and can miss mistakes.
              </p>
              <p>
                At normal speed, GPT-Live can listen while Claros talks. Speak
                to interrupt. Mute silences replies only. Stop turns off the
                microphone. Live sessions last up to five minutes.
              </p>
            </details>
          </div>
        </>
      )}
    </section>
  );
}
