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
    <li
      className={`grid max-w-[88%] gap-1 ${isStudent ? "self-end justify-items-end" : "self-start"}`}
    >
      <p className="m-0 px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--claros-muted)]">
        {isStudent ? "You" : "Claros"}
      </p>
      <p
        className={`m-0 rounded-[14px] px-4 py-3 text-[15px] leading-6 ${isStudent ? "rounded-br-[4px] bg-[var(--claros-ink)] text-white" : "rounded-bl-[4px] bg-[var(--claros-blue-soft)] text-[var(--claros-ink)]"}`}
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
  const collapsedTurns = turns.length > 6 ? turns.slice(0, -5) : [];
  const visibleTurns = turns.length > 6 ? turns.slice(-5) : turns;
  return (
    <div
      className={turns.length ? "px-4 py-4 sm:px-5" : "sr-only"}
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
        <div className="overflow-hidden rounded-[10px] border border-[var(--claros-line)] bg-white">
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
        {reviewContent}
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
      className="grid w-full max-w-[820px] gap-5 sm:gap-6"
      aria-label="Conversation workspace"
    >
      <QuestionHeader question={question} totalQuestions={totalQuestions} />
      <div className="rounded-2xl border border-[var(--claros-line-strong)] bg-white shadow-[0_4px_16px_rgba(17,32,51,.05)]">
        <div className="p-3 sm:p-5">
          <label
            htmlFor={candidateId}
            className="text-base font-semibold text-[var(--claros-ink)]"
          >
            Proposed answer
          </label>
          <p
            id={candidateHelpId}
            className="mt-1 text-sm leading-5 text-[var(--claros-muted)]"
          >
            Type or speak an answer. Review the wording before it’s added.
          </p>
          <Textarea
            id={candidateId}
            aria-describedby={candidateHelpId}
            value={candidateText}
            onChange={onCandidateChange}
            rows={3}
            placeholder="Write your answer here…"
            className="mt-3 min-h-[96px] bg-[var(--claros-paper)] placeholder:text-[var(--claros-muted)]"
          />
        </div>
        <div className="border-t border-[var(--claros-line)] bg-[var(--claros-blue-soft)]">
          <VoiceStateControl
            inAnswer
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
        <div className="flex flex-wrap justify-end gap-2 px-3 py-2.5 sm:px-5">
          {hasCandidate ? (
            <Button
              color="secondary"
              iconLeading={WandSparkles}
              onPress={onMakeClearer}
            >
              Make it clearer
            </Button>
          ) : null}
          <Button
            color="primary"
            iconTrailing={ArrowRight}
            onPress={onReview}
            isDisabled={!hasCandidate}
          >
            Review answer
          </Button>
        </div>
      </div>

      <section
        aria-label="Ask Claros"
        className="min-w-0 rounded-xl border border-[var(--claros-line)] bg-white"
      >
        <h2 className="px-3 pt-3 text-sm font-semibold sm:px-4">Ask Claros</h2>
        <ConversationHistory turns={turns} />
        <div className="flex items-end gap-2 p-3 sm:px-4">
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
            placeholder="Ask for help…"
            className="min-h-11 bg-[var(--claros-paper)] py-2.5 text-sm placeholder:text-[var(--claros-muted)]"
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
            color="primary"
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
    </section>
  );
}
