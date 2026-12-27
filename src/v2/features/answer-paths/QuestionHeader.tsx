import type { Question } from "../../domain/contracts";

export type QuestionHeaderProps = {
  question: Question;
  totalQuestions: number;
};

export function QuestionHeader({
  question,
  totalQuestions,
}: QuestionHeaderProps) {
  return (
    <header className="border-b border-[var(--claros-line)] pb-5">
      <p className="m-0 text-sm font-semibold text-[var(--claros-blue-dark)]">
        Question {question.index} of {totalQuestions}
      </p>
      <h1
        className="mt-3 max-w-[32ch] break-words font-display text-[clamp(2.1rem,4.2vw,3.65rem)] font-normal leading-[1.03] text-[var(--claros-ink)] outline-none"
        tabIndex={-1}
      >
        {question.prompt}
      </h1>
      {question.instruction ? (
        <p className="mt-3 max-w-[720px] text-[15px] leading-6 text-[var(--claros-muted)]">
          {question.instruction}
        </p>
      ) : null}
    </header>
  );
}
