import { ArrowRight, Send, WandSparkles } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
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
  captureState?: CaptureState;
  muted?: boolean;
  onMessageChange: (value: string) => void;
  onSendMessage: () => void;
  onCandidateChange: (value: string) => void;
  onMakeClearer: () => void;
  onReview: () => void;
  reviewContent?: ReactNode;
  liveCaptions?: ReactNode;
} & Pick<
  VoiceStateControlProps,
  | "onStart"
  | "onStop"
  | "onRetry"
  | "onContinueByTyping"
  | "onInterrupt"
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
        className={`m-0 break-words text-base leading-relaxed ${isStudent ? "text-[var(--claros-muted)]" : "font-medium text-[var(--claros-ink)]"}`}
      >
        {turn.text}
      </p>
    </li>
  );
}

function ConversationHistory({
  turns,
}: {
  turns: readonly ConversationTurnType[];
}) {
  const collapsedTurns = turns.slice(0, Math.max(0, turns.length - 2));
  const visibleTurns = turns.slice(-2);
  return (
    <div
      className={turns.length ? "py-3 sm:py-4" : "sr-only"}
      role="region"
      aria-label="Conversation with Claros"
    >
      {collapsedTurns.length ? (
        <details className="mb-4 border-b border-[var(--claros-line)] pb-3 text-sm text-[var(--claros-muted)]">
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">
            Show {collapsedTurns.length} earlier turns
          </summary>
          <ol className="flex list-none flex-col gap-3 p-0">
            {collapsedTurns.map((turn) => (
              <ConversationTurn key={turn.id} turn={turn} />
            ))}
          </ol>
        </details>
      ) : null}
      <ol
        className="flex list-none flex-col gap-4 p-0"
        aria-live="polite"
        aria-relevant="additions"
      >
        {visibleTurns.map((turn) => (
          <ConversationTurn key={turn.id} turn={turn} />
        ))}
      </ol>
    </div>
  );
}

export function ConversationWorkspace({
  question,
  totalQuestions,
  turns,
  message,
  candidateText,
  voiceState,
  captureState,
  muted,
  onMessageChange,
  onSendMessage,
  onCandidateChange,
  onMakeClearer,
  onReview,
  reviewContent,
  liveCaptions,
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
  const hasMessage = /\S/u.test(message);
  const hasCandidate = /\S/u.test(candidateText);

  if (reviewContent) {
    return (
      <section
        className="grid w-full max-w-[820px] gap-7"
        aria-label="Conversation workspace"
      >
        <QuestionHeader question={question} totalQuestions={totalQuestions} />
        {reviewContent}
        <div className="rounded-xl bg-[var(--claros-blue-soft)]">
          <VoiceStateControl
            state={voiceState}
            captureState={captureState}
            muted={muted}
            onStart={onStart}
            onStop={onStop}
            onRetry={onRetry}
            onContinueByTyping={() => {
              onContinueByTyping?.();
              messageRef.current?.focus();
            }}
            onInterrupt={onInterrupt}
            onToggleMute={onToggleMute}
          />
        </div>
        {turns.length ? (
          <details className="rounded-[10px] border border-[var(--claros-line)] bg-white">
            <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-[var(--claros-muted)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--claros-blue)]">
              Conversation for this question
            </summary>
            <div className="border-t border-[var(--claros-line)]">
              <ConversationHistory turns={turns} />
            </div>
          </details>
        ) : null}
      </section>
    );
  }

  return (
    <section
      className="grid w-full max-w-[780px] gap-6 sm:gap-8"
      aria-label="Conversation workspace"
    >
      <QuestionHeader question={question} totalQuestions={totalQuestions} />
      <section aria-label="Ask Claros" className="min-w-0">
        <div className="rounded-xl bg-[var(--claros-blue-mist)]">
          <VoiceStateControl
            prominent
            state={voiceState}
            captureState={captureState}
            muted={muted}
            onStart={onStart}
            onStop={onStop}
            onRetry={onRetry}
            onContinueByTyping={() => {
              onContinueByTyping?.();
              messageRef.current?.focus();
            }}
            onInterrupt={onInterrupt}
            onToggleMute={onToggleMute}
          />
        </div>
        {liveCaptions}
        <ConversationHistory turns={turns} />
        <div className="mt-3 flex items-end gap-2">
          <p id={messageHelpId} className="sr-only">
            Dictate an answer, ask for help, request a revision, or type what
            you want to say.
          </p>
          <Textarea
            aria-label="Message Claros"
            aria-describedby={messageHelpId}
            value={message}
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
      </section>

      <section
        className="border-t border-[var(--claros-line)] pt-5"
        aria-label="Your answer"
      >
        <label
          htmlFor={candidateId}
          className="text-base font-semibold text-[var(--claros-ink)]"
        >
          Proposed answer
        </label>
        <p id={candidateHelpId} className="sr-only">
          Edit your answer here. Review its exact wording before adding it to
          the worksheet.
        </p>
        <Textarea
          id={candidateId}
          aria-describedby={candidateHelpId}
          value={candidateText}
          onChange={onCandidateChange}
          rows={hasCandidate ? 3 : 1}
          placeholder="Type an answer"
          className="mt-2 min-h-11 bg-white text-base placeholder:text-[var(--claros-muted)]"
        />
        {hasCandidate ? (
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button
              color="secondary"
              iconLeading={WandSparkles}
              onPress={onMakeClearer}
            >
              Make it clearer
            </Button>
            <Button
              color="primary"
              iconTrailing={ArrowRight}
              onPress={onReview}
            >
              Review answer
            </Button>
          </div>
        ) : null}
      </section>
    </section>
  );
}
