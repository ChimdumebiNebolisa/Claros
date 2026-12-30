import type { ReactNode } from "react";
import type { Question } from "../../domain/contracts";

export type QuestionHeaderProps = {
  question: Question;
  totalQuestions: number;
  sourceAction?: ReactNode;
  reviewing?: boolean;
};

export function QuestionHeader({
  question,
  totalQuestions,
  sourceAction,
  reviewing,
}: QuestionHeaderProps) {
  const Heading = reviewing ? "h2" : "h1";
  const prompt = question.prompt
    .trim()
    .replace(/^(?:(?:question\s+)?\d{1,2}[.)]\s+)+(?=\p{L})/iu, "");
  const inlineDirection =
    /^(.+?\?)\s*(?:\d{1,2}\s+)?((?:use|answer|explain|write|support|include|cite|show|give|describe)\b[^?]+)$/isu.exec(
      prompt,
    );
  const stem = inlineDirection?.[1] ?? prompt;
  const instruction = question.instruction.trim();
  const trailingDirection = inlineDirection?.[2];
  const directions =
    trailingDirection && !instruction.includes(trailingDirection)
      ? [instruction, trailingDirection].filter(Boolean).join("\n")
      : instruction;
  return (
    <header className="question-heading border-b border-[var(--claros-line)] pb-3">
      {sourceAction ? null : (
        <p className="m-0 text-sm font-semibold text-[var(--claros-blue-dark)]">
          Question {question.index} of {totalQuestions}
        </p>
      )}
      <div className="question-row">
        <Heading
          className="break-words text-xl font-semibold leading-tight tracking-[-0.02em] text-[var(--claros-ink)] sm:text-2xl"
          tabIndex={-1}
        >
          {stem}
        </Heading>
        {sourceAction}
      </div>
      {directions ? (
        <p className="mt-3 max-w-[720px] whitespace-pre-line break-words text-[15px] leading-6 text-[var(--claros-muted)]">
          {directions}
        </p>
      ) : null}
    </header>
  );
}
