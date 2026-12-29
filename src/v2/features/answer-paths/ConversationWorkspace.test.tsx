// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationWorkspace } from "./ConversationWorkspace";
import { QuestionHeader } from "./QuestionHeader";

afterEach(cleanup);

it("separates an extracted direction and removes a stray item number from the heading", () => {
  render(
    <QuestionHeader
      totalQuestions={3}
      question={{
        id: "question-1",
        index: 1,
        pageNumber: 1,
        placement: "inline",
        prompt:
          "1. Why do plants need sunlight? 1 Use evidence from the lesson in one or two sentences.",
        instruction: "Answer in your own words.",
      }}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Why do plants need sunlight?" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Use evidence from the lesson in one or two sentences\./),
  ).toBeInTheDocument();
});

describe("ConversationWorkspace exact review", () => {
  it("places exact review before the secondary conversation transcript", () => {
    render(
      <ConversationWorkspace
        question={{
          id: "question-1",
          index: 0,
          prompt: "Why do plants need sunlight?",
          instruction: "Answer in one sentence.",
          pageNumber: 1,
          placement: "inline",
        }}
        totalQuestions={2}
        turns={[
          {
            id: "turn-1",
            speaker: "student",
            text: "They use it to make food.",
            questionId: "question-1",
          },
        ]}
        message=""
        candidateText="They use sunlight to make food."
        voiceState="ready"
        captureState="inactive"
        muted={false}
        onMessageChange={vi.fn()}
        onSendMessage={vi.fn()}
        onCandidateChange={vi.fn()}
        onMakeClearer={vi.fn()}
        onReview={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
        onRetry={vi.fn()}
        onContinueByTyping={vi.fn()}
        onInterrupt={vi.fn()}
        onToggleMute={vi.fn()}
        reviewContent={
          <section data-testid="exact-review">Exact review</section>
        }
      />,
    );

    const review = screen.getByTestId("exact-review");
    const transcriptSummary = screen.getByText("Conversation transcript");

    expect(
      review.compareDocumentPosition(transcriptSummary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
