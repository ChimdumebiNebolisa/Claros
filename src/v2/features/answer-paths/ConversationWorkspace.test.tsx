// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationWorkspace } from "./ConversationWorkspace";
import { QuestionHeader } from "./QuestionHeader";

afterEach(cleanup);

it("keeps the mic usable while thinking and shows the checked reply while voice loads", () => {
  const props = {
    question: {
      id: "q",
      index: 0,
      prompt: "Why do plants need sunlight?",
      instruction: "",
      pageNumber: 1,
      placement: "inline" as const,
    },
    totalQuestions: 1,
    turns: [
      { id: "1", speaker: "claros" as const, text: "How?", questionId: "q" },
    ],
    message: "",
    candidateText: "",
    captureState: "active" as const,
    onMessageChange: vi.fn(),
    onSendMessage: vi.fn(),
    onCandidateChange: vi.fn(),
    onMakeClearer: vi.fn(),
    onReview: vi.fn(),
    onStop: vi.fn(),
    onInterrupt: vi.fn(),
  };
  const { rerender } = render(
    <ConversationWorkspace
      {...props}
      voiceState="thinking"
      voiceAvailable={false}
    />,
  );
  const status = () => screen.getByRole("status");
  const caption = screen.getByRole("region", {
    name: "Conversation with Claros",
  });
  const mic = screen.getByRole("button", { name: "Stop listening" });
  const controls = screen.getByLabelText("Voice controls");
  expect(controls).toHaveAttribute("data-voice", "thinking");
  expect(status()).toHaveTextContent("Claros is thinking · Mic on");
  expect(caption).toHaveTextContent("You can keep talking.");
  expect(mic).toBeEnabled();
  expect(mic).toHaveClass("answer-mic--thinking");
  screen.getByRole("button", { name: "Interrupt Claros" }).click();
  expect(props.onInterrupt).toHaveBeenCalledOnce();

  const cancelPlayback = vi.fn();
  rerender(
    <ConversationWorkspace
      {...props}
      voiceState="ready"
      onCancelPlayback={cancelPlayback}
    />,
  );
  expect(status()).toHaveTextContent("Getting ready to speak · Mic on");
  expect(caption).toHaveTextContent("How?");
  expect(mic).toHaveClass("answer-mic--thinking");
  screen.getByRole("button", { name: "Cancel playback" }).click();
  expect(cancelPlayback).toHaveBeenCalledOnce();
  for (const state of [
    "speaking",
    "interrupted",
    "disconnected",
    "transcribing",
  ] as const) {
    rerender(
      <ConversationWorkspace
        {...props}
        voiceState={state}
        onCancelPlayback={cancelPlayback}
      />,
    );
    expect(status()).not.toHaveTextContent("Getting ready to speak");
    expect(mic).not.toHaveClass("answer-mic--thinking");
  }
  expect(status()).toHaveTextContent("Transcribing · Mic on");
  rerender(
    <ConversationWorkspace
      {...props}
      voiceState="transcribing"
      captureState="paused"
    />,
  );
  expect(status()).toHaveTextContent(/^Transcribing$/);
  rerender(
    <ConversationWorkspace
      {...props}
      voiceState="ready"
      onCancelPlayback={cancelPlayback}
      muted
    />,
  );
  expect(status()).toHaveTextContent(/^Listening$/);
  expect(controls).toHaveAttribute("data-voice", "listening");
  rerender(<ConversationWorkspace {...props} voiceState="speaking" />);
  expect(controls).toHaveAttribute("data-voice", "speaking");
  expect(screen.getByRole("button", { name: "Stop listening" })).toBe(mic);
  rerender(<ConversationWorkspace {...props} voiceState="speaking" muted />);
  expect(controls).toHaveAttribute("data-voice", "still");
  rerender(
    <ConversationWorkspace
      {...props}
      voiceState="ready"
      onCancelPlayback={cancelPlayback}
      captureState="suspended"
    />,
  );
  expect(status()).toHaveTextContent(/^Microphone paused$/);
  expect(controls).toHaveAttribute("data-voice", "still");
  expect(mic).not.toHaveClass("answer-mic--thinking");
});

it("keeps silent voice receipts out of history and shows a later caption once", async () => {
  const turns = [
    {
      id: "1",
      speaker: "claros" as const,
      text: "A clue is something you noticed.",
    },
    { id: "2", speaker: "student" as const, text: "Hmm" },
    { id: "3", speaker: "claros" as const, sourceTurnId: "silent", text: "" },
    {
      id: "4",
      speaker: "student" as const,
      text: "What is the process called?",
    },
  ];
  const workspace = (text: string) => (
    <ConversationWorkspace
      question={{
        id: "q",
        index: 0,
        prompt: "Why do plants need sunlight?",
        instruction: "",
        pageNumber: 1,
        placement: "inline",
      }}
      totalQuestions={1}
      turns={[
        ...turns,
        { id: "5", speaker: "claros", sourceTurnId: "late", text },
      ]}
      message=""
      candidateText=""
      voiceState="listening"
      captureState="active"
      onMessageChange={vi.fn()}
      onSendMessage={vi.fn()}
      onCandidateChange={vi.fn()}
      onMakeClearer={vi.fn()}
      onReview={vi.fn()}
    />
  );
  const { rerender } = render(workspace("  "));
  const current = screen.getByRole("region", {
    name: "Conversation with Claros",
  });
  expect(current).toHaveTextContent(turns[0].text);
  fireEvent.click(screen.getByText("History"));
  const history = within(
    await screen.findByRole("region", { name: "Conversation transcript" }),
  );
  expect(history.getAllByRole("listitem")).toHaveLength(3);
  expect(history.getByText("Hmm")).toBeVisible();
  rerender(workspace("It’s called photosynthesis."));
  expect(history.getAllByRole("listitem")).toHaveLength(4);
  expect(history.getByText("It’s called photosynthesis.")).toBeVisible();
});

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
