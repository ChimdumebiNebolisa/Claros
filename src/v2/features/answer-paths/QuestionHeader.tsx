import type { ReactNode } from "react";
import type { Question } from "../../domain/contracts";

export type QuestionHeaderProps = {
  question: Question;
  totalQuestions: number;
  sourceAction?: ReactNode;
};

export function QuestionHeader({
  question,
  totalQuestions,
  sourceAction,
}: QuestionHeaderProps) {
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
    <header className="border-b border-[var(--claros-line)] pb-5">
      {sourceAction ? null : (
        <p className="m-0 text-sm font-semibold text-[var(--claros-blue-dark)]">
          Question {question.index} of {totalQuestions}
        </p>
      )}
      <h1
        className="mt-3 max-w-[32ch] break-words font-display text-[clamp(2.1rem,4.2vw,3.65rem)] font-normal leading-[1.03] text-[var(--claros-ink)] outline-none"
        tabIndex={-1}
      >
        {stem}
      </h1>
      {directions ? (
        <p className="mt-3 max-w-[720px] whitespace-pre-line break-words text-[15px] leading-6 text-[var(--claros-muted)]">
          {directions}
        </p>
      ) : null}
      {sourceAction ? <div className="mt-2">{sourceAction}</div> : null}
    </header>
  );
}
