// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppProviders } from "../src/v2/AppProviders";
import RootApp from "../src/v2/RootApp";
import { WorksheetReview } from "../src/v2/features/completion/CompletionStates";
import { fixtureAssignment } from "../src/v2/domain/fixtures";
import type {
  Capture,
  InputEvent,
} from "../src/v2/realtime/openai-realtime-adapter";
import {
  ClarosApiError,
  type TutorState,
  type TutorTurn,
} from "../src/v2/api/client";
const realtimeMocks = vi.hoisted(() => ({
  load: vi.fn(),
  loadOpenAI: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  getQuestionSetup: vi.fn(),
  activateTutor: vi.fn(),
  tutorState: vi.fn(),
  cancelTutor: vi.fn(),
  submitTutorTurn: vi.fn(),
}));

vi.mock("../src/v2/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/v2/api/client")>()),
  ...apiMocks,
}));

vi.mock("../src/v2/realtime/loadRealtime", () => ({
  loadRealtimeAdapter: realtimeMocks.load,
}));

vi.mock("../src/v2/realtime/loadOpenAIRealtime", () => ({
  loadOpenAIRealtimeAdapter: realtimeMocks.loadOpenAI,
}));

vi.mock("../src/v2/document/DocumentCrop", () => ({
  default: () => <div data-testid="document-crop" />,
}));

vi.mock("../src/v2/document/WorksheetDialog", () => ({
  default: () => <div role="dialog" aria-label="Worksheet" />,
}));

// Match the established route-suite pattern: resolve the production lazy
// boundary before assertions so these tests measure API hydration, not host
// module-import speed.
await import("../src/v2/WorkspaceShell");

const assignment = {
  assignment_id: "asgn_runtime",
  version: 3,
  status: "ready",
  title: "Runtime worksheet",
  source: {
    filename: "runtime.pdf",
    size_bytes: 1024,
    sha256: "b".repeat(64),
    page_count: 1,
  },
  question_count: 1,
  placement_summary: { inline_possible: 0, appendix_only: 1 },
  warnings: [],
  questions: [
    {
      question_id: "q_runtime",
      index: 1,
      prompt: "What is the runtime question?",
      instruction: null,
      page_number: 1,
      placement_capability: "appendix_only",
      candidate: null,
      wording_comparison: null,
      confirmed_answer: null,
    },
  ],
};

const questionSetupFor = (projection: typeof assignment) => ({
  version: projection.version,
  verified: true,
  provenance: "detected",
  source_url: "/api/v2/assignments/asgn_runtime/source",
  page_count: 1,
  pages: [{ page_number: 1, width_mpt: 612_000, height_mpt: 792_000 }],
  questions: projection.questions.map((question) => ({
    question_id: question.question_id,
    index: question.index,
    prompt: question.prompt,
    instruction: question.instruction,
    page_number: question.page_number,
    placement_capability: question.placement_capability,
    prompt_regions: [
      {
        x_mpt: 72_000,
        y_mpt: 144_000,
        width_mpt: 300_000,
        height_mpt: 18_000,
      },
    ],
  })),
});

const twoQuestions = {
  ...assignment,
  question_count: 2,
  questions: [
    ...assignment.questions,
    {
      ...assignment.questions[0],
      question_id: "q_runtime_2",
      index: 2,
      prompt: "Second question?",
    },
  ],
};

let state: TutorState;
const reply = (request: TutorTurn, extra: Record<string, unknown> = {}) => {
  state = {
    ...state,
    latest_turn_id: request.turn_id,
    tutor_revision: state.tutor_revision + 2,
  };
  return {
    ...state,
    status: "released",
    turn_id: request.turn_id,
    action: "respond",
    receipt: "b".repeat(64),
    event_id: "evt_" + state.tutor_revision,
    released_text: "I received your message.",
    ...extra,
  };
};
beforeEach(() => {
  state = {
    question_id: null,
    assignment_version: 3,
    tutor_revision: 0,
    context_epoch: "",
    latest_turn_id: null,
    pending_turn_id: null,
    policy: "active",
    voice_available: true,
    generation_available: false,
    history_incomplete: false,
  };
  apiMocks.tutorState.mockImplementation(async () => state);
  apiMocks.activateTutor.mockImplementation(async (_id, q) => {
    state = {
      ...state,
      question_id: q,
      context_epoch: "epoch_" + q,
      tutor_revision: state.tutor_revision + 1,
    };
    return state;
  });
  apiMocks.cancelTutor.mockImplementation(async () => state);
  apiMocks.submitTutorTurn.mockImplementation(async (_id, _q, request) =>
    reply(request),
  );
  apiMocks.getQuestionSetup.mockResolvedValue(questionSetupFor(assignment));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  realtimeMocks.load.mockReset();
  realtimeMocks.loadOpenAI.mockReset();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
});

describe("Gate 3 runtime boundaries", () => {
  it("restores each saved candidate only under its own verified question", async () => {
    apiMocks.getQuestionSetup.mockResolvedValue(questionSetupFor(twoQuestions));
    const candidate = {
      question_id: "q_runtime_2",
      candidate_id: "second",
      candidate_version: 1,
      origin: "student_verbatim",
      text: "Only for number two.",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...twoQuestions,
          questions: [
            assignment.questions[0],
            { ...twoQuestions.questions[1], candidate },
          ],
        }),
      ),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );
    await screen.findByRole(
      "heading",
      { name: "Second question?" },
      { timeout: 5000 },
    );
    const proposed = () => screen.getByRole("textbox", { name: "Your answer" });
    expect(proposed()).toHaveValue(candidate.text);
    await user.click(screen.getByRole("link", { name: "Review answers" }));
    await user.click(
      screen.getAllByRole("button", { name: "Answer question" })[0],
    );
    expect(proposed()).toHaveValue("");
    await user.click(screen.getByRole("link", { name: "Review answers" }));
    await user.click(
      screen.getAllByRole("button", {
        name: /^(Answer question|Review draft)$/,
      })[1],
    );
    expect(proposed()).toHaveValue(candidate.text);
  });

  it("keeps the original draft when a suggestion saves after Change answer", async () => {
    state.generation_available = true;
    const original = {
      question_id: "q_runtime",
      candidate_id: "first",
      candidate_version: 1,
      origin: "student_verbatim",
      text: "My wording.",
    };
    const suggestion = {
      ...original,
      candidate_id: "suggested",
      candidate_version: 2,
      origin: "claros_rephrase",
      text: "A suggestion.",
    };
    let finishSave!: (response: Response) => void;
    const pendingSave = new Promise<Response>((resolve) => {
      finishSave = resolve;
    });
    const saves: { assignment_version: number; text: string }[] = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/candidates")) {
          saves.push(JSON.parse(String(init?.body)));
          if (saves.length === 2) return pendingSave;
          return Response.json({
            version: saves.length === 1 ? 4 : 7,
            candidate: original,
          });
        }
        if (url.endsWith("/rephrase"))
          return Response.json({
            version: 5,
            original,
            rephrase_id: "rp",
            suggestion,
          });
        if (url.endsWith("/review"))
          return Response.json({
            version: 7,
            candidate: original,
            placement: "appendix",
            question_id: "q_runtime",
            review_token: "review-original",
            expires_at: "2040-01-01T00:00:00Z",
          });
        return Response.json(assignment);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );
    await user.type(
      await screen.findByRole("textbox", { name: "Your answer" }),
      original.text,
    );
    state.assignment_version = 4;
    apiMocks.submitTutorTurn.mockImplementationOnce(
      async (_id, _q, request) => {
        const comparison = await (await fetch("/fixture/rephrase")).json();
        state.assignment_version = comparison.version;
        return reply(request, {
          action: "rephrase",
          candidate_text: comparison.suggestion.text,
          rephrase: comparison,
        });
      },
    );
    await user.click(screen.getByRole("button", { name: "Make it clearer" }));
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(1);
    expect(apiMocks.submitTutorTurn.mock.calls[0][2]).toMatchObject({
      explicit_intent: "rephrase",
    });
    await user.click(
      await screen.findByRole("button", { name: "Use suggestion" }),
    );
    expect(saves[1]).toMatchObject({
      assignment_version: 5,
      text: suggestion.text,
    });
    await user.click(screen.getByRole("button", { name: "Change answer" }));
    await act(async () => {
      finishSave(Response.json({ version: 6, candidate: suggestion }));
    });
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(
      original.text,
    );
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/review")),
    ).toBe(false);
    await user.click(screen.getByRole("button", { name: "Review answer" }));
    expect(saves[2]).toMatchObject({
      assignment_version: 6,
      text: original.text,
    });
    expect(
      await screen.findByRole("heading", { name: "Review your exact answer" }),
    ).toBeInTheDocument();
  });

  it("ignores a late wording selection review after moving to another question", async () => {
    apiMocks.getQuestionSetup.mockResolvedValue(questionSetupFor(twoQuestions));
    state.generation_available = true;
    const original = {
      question_id: "q_runtime",
      candidate_id: "first",
      candidate_version: 1,
      origin: "student_verbatim",
      text: "Only for number one.",
    };
    let finishReview!: (response: Response) => void;
    const pendingReview = new Promise<Response>((resolve) => {
      finishReview = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/candidates"))
        return Response.json({ version: 4, candidate: original });
      if (url.endsWith("/rephrase"))
        return Response.json({
          version: 5,
          original,
          rephrase_id: "rp",
          suggestion: {
            ...original,
            candidate_id: "other",
            text: "A suggestion.",
            origin: "claros_rephrase",
          },
        });
      if (url.endsWith("/review")) return pendingReview;
      return Response.json(twoQuestions);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );
    await user.type(
      await screen.findByRole("textbox", { name: "Your answer" }),
      original.text,
    );
    state.assignment_version = 4;
    apiMocks.submitTutorTurn.mockImplementationOnce(
      async (_id, _q, request) => {
        const comparison = await (await fetch("/fixture/rephrase")).json();
        state.assignment_version = comparison.version;
        return reply(request, {
          action: "rephrase",
          candidate_text: comparison.suggestion.text,
          rephrase: comparison,
        });
      },
    );
    await user.click(screen.getByRole("button", { name: "Make it clearer" }));
    await user.click(
      await screen.findByRole("button", { name: "Keep my wording" }),
    );
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/review")),
    ).toBe(true);
    await user.click(screen.getByRole("link", { name: "Review answers" }));
    await user.click(
      screen.getAllByRole("button", {
        name: /^(Answer question|Review draft)$/,
      })[1],
    );
    await act(async () => {
      finishReview(
        Response.json({
          version: 5,
          candidate: original,
          placement: "appendix",
          question_id: "q_runtime",
          review_token: "review-first",
          expires_at: "2040-01-01T00:00:00Z",
        }),
      );
    });
    expect(
      screen.getByRole("heading", { name: "Second question?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(
      "",
    );
    expect(
      screen.queryByRole("button", { name: "Use this exact answer" }),
    ).not.toBeInTheDocument();
  });
  it("polls a reload-safe analyzing assignment until it is ready", async () => {
    const analyzing = {
      ...assignment,
      status: "analyzing",
      question_count: 0,
      questions: [],
      source: { ...assignment.source, page_count: null },
    };
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const payload = init?.method === "POST" ? analyzing : assignment;
        return new Response(JSON.stringify(payload), {
          status: init?.method === "POST" ? 201 : 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/app"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole(
        "button",
        { name: "Try the biology sample" },
        { timeout: 5_000 },
      ),
    );
    expect(
      await screen.findByRole(
        "heading",
        { name: "Check your questions." },
        { timeout: 3_000 },
      ),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "/fixtures/claros-biology-short-answer.pdf",
      "/api/v2/assignments",
      "/api/v2/assignments/asgn_runtime",
    ]);
  });

  async function openTutor() {
    apiMocks.getQuestionSetup.mockResolvedValue(questionSetupFor(twoQuestions));
    const fetchMock = vi.fn(async () => Response.json(twoQuestions));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );
    await screen.findByRole(
      "heading",
      { name: "What is the runtime question?" },
      { timeout: 5_000 },
    );
    await waitFor(() => expect(apiMocks.activateTutor).toHaveBeenCalled());
    await user.click(button("Type"));
    return {
      user,
      fetchMock,
      message: screen.getByRole("textbox", { name: "Message Claros" }),
      editor: screen.getByRole("textbox", { name: "Your answer" }),
    };
  }
  function voice() {
    let emit!: (e: InputEvent) => void;
    const emitState = (state: "listening" | "paused") =>
      emit({ type: "state", state });
    const adapter = {
      connect: vi.fn<(capture: Capture) => void>(() => emitState("listening")),
      destroy: vi.fn(),
      finish: vi.fn(),
      pause: (pause: boolean) => emitState(pause ? "paused" : "listening"),
    };
    realtimeMocks.loadOpenAI.mockResolvedValue({
      createOpenAIRealtimeAdapter: (callback: typeof emit) => {
        emit = callback;
        return adapter;
      },
    });
    return {
      adapter,
      send: (event: InputEvent) =>
        act(() => {
          emit(event);
        }),
    };
  }
  const button = (name: string) => screen.getByRole("button", { name });
  it("C05 C06 requires a deliberate decision before exporting the old approval while a new edit is pending", async () => {
    const onExport = vi.fn();
    const user = userEvent.setup();
    const id = fixtureAssignment.questions[0].id;
    render(
      <AppProviders>
        <WorksheetReview
          assignment={fixtureAssignment}
          confirmedAnswers={{
            [id]: {
              questionId: id,
              revision: 1,
              text: "Previously approved.",
              origin: "student_verbatim",
              placement: "appendix",
              confirmationId: "approval-1",
              pending: true,
              provenance: "tutor_origin_known",
            },
          }}
          drafts={{ [id]: { text: "Not yet approved." } }}
          onExport={onExport}
          onEdit={vi.fn()}
          onGoToQuestion={vi.fn()}
        />
      </AppProviders>,
    );
    expect(screen.getByText("Previously approved.")).toBeVisible();
    expect(screen.getByText("Not yet approved.")).toBeVisible();
    expect(screen.getByText(/previously supplied by Claros/)).toBeVisible();
    expect(screen.getByText("Selected wording")).toBeVisible();
    expect(screen.queryByText("Your words")).toBeNull();
    const download = button("Create PDF");
    expect(download).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", {
        name: "Use approved version 1 in the PDF",
      }),
    );
    expect(download).toBeEnabled();
    await user.click(download);
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("P3 describes possible word overlap without asserting who supplied it", () => {
    const id = fixtureAssignment.questions[0].id;
    render(
      <AppProviders>
        <WorksheetReview
          assignment={fixtureAssignment}
          confirmedAnswers={{
            [id]: {
              questionId: id,
              revision: 1,
              text: "The telescope has a mirror.",
              origin: "student_after_guidance",
              placement: "appendix",
              confirmationId: "approval-1",
              provenance: "mixed",
            },
          }}
          drafts={{}}
          onExport={vi.fn()}
          onEdit={vi.fn()}
          onGoToQuestion={vi.fn()}
        />
      </AppProviders>,
    );
    expect(screen.getByText(/may match the worksheet/)).toBeVisible();
    expect(screen.queryByText(/previously supplied by Claros/)).toBeNull();
    expect(screen.queryByText("Your words")).toBeNull();
  });

  it("C04 keeps suggested words reversible before review", async () => {
    const { user, message, editor } = await openTutor();
    apiMocks.submitTutorTurn.mockImplementationOnce(async (_id, _q, request) =>
      reply(request, {
        action: "suggest",
        candidate_text: "My original words.",
      }),
    );
    await user.type(message, "Use my earlier words");
    await user.click(button("Send to Claros"));
    await screen.findByText("My original words.");
    expect(editor).toHaveValue("");
    await user.click(button("Use these words in my draft"));
    expect(editor).toHaveValue("My original words.");
    await user.click(button("Undo draft change"));
    expect(editor).toHaveValue("");
  });

  it("waits for the saved draft to clear before sending readback", async () => {
    const { user, editor, message, fetchMock } = await openTutor();
    fetchMock.mockImplementationOnce(async () => {
      state = { ...state, assignment_version: 4 };
      return Response.json({
        version: 4,
        candidate: {
          candidate_id: "saved",
          candidate_version: 1,
          question_id: "q_runtime",
          origin: "student_verbatim",
          text: "First draft",
        },
      });
    });
    await user.type(editor, "First draft");
    await user.type(message, "Read my draft");
    await user.click(button("Send to Claros"));
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce(),
    );
    let finish!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => {
            state = { ...state, assignment_version: 5 };
            resolve(Response.json({ question_id: "q_runtime", version: 5 }));
          };
        }),
    );
    await user.clear(editor);
    await waitFor(() => expect(finish).toBeDefined());
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v2/assignments/asgn_runtime/questions/q_runtime/clear-draft",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"candidate_id":"saved"'),
      }),
    );
    await user.type(message, "Read my draft");
    await user.click(button("Send to Claros"));
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce();
    await act(async () => finish());
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2),
    );
    expect(apiMocks.submitTutorTurn.mock.calls[1][2]).toMatchObject({
      assignment_version: 5,
      final_text: "Read my draft",
    });
    expect(editor).toHaveValue("");
  });

  it("RT08 cancels the tutor request while the explicit draft save is still pending", async () => {
    const { user, editor, message, fetchMock } = await openTutor();
    let finish!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = () =>
            resolve(
              Response.json({
                version: 4,
                candidate: {
                  question_id: "q_runtime",
                  candidate_id: "saved",
                  candidate_version: 1,
                  text: "Saved draft",
                  origin: "student_verbatim",
                },
              }),
            );
        }),
    );
    await user.type(editor, "Saved draft");
    await user.type(message, "Please discuss this");
    await user.click(button("Send to Claros"));
    await waitFor(() => expect(finish).toBeDefined());
    await user.click(button("Interrupt Claros"));
    await act(async () => finish());
    expect(editor).toHaveValue("Saved draft");
    expect(message).toHaveValue("Please discuss this");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
  });
  it("RT08 explains a duplicate without automatic replay or a second call", async () => {
    const { user, message, editor } = await openTutor();
    apiMocks.submitTutorTurn.mockImplementationOnce(async (_id, _q, request) =>
      reply(request, {
        status: "duplicate",
        reconciliation: "committed",
        released_text: "late generated content",
      }),
    );
    await user.type(message, "Please use my earlier words");
    await user.click(button("Send to Claros"));
    await screen.findByText(/reply can’t be replayed/);
    expect(screen.queryByText("late generated content")).toBeNull();
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce();
    expect(editor).toHaveValue("");
    await user.click(button("Reclaim this tab"));
    await user.clear(message);
    await user.type(message, "Continue");
    await user.click(button("Send to Claros"));
    await screen.findByText("I received your message.");
    expect(
      apiMocks.submitTutorTurn.mock.calls[1][2].verified_student_history,
    ).toEqual([
      expect.objectContaining({
        text: "Please use my earlier words",
        event_id: "evt_3",
      }),
    ]);
  });

  it("DEV-S10-06 forwards evidence of uncertainty even after manual send", async () => {
    const { send } = voice();
    const { user, editor } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "final", text: "I said six point…", uncertain: true });
    await user.click(button("Send to Claros"));
    await screen.findByText("I received your message.");
    expect(apiMocks.submitTutorTurn.mock.calls[0][2]).toMatchObject({
      modality: "voice_final",
      uncertain: true,
    });
    expect(editor).toHaveValue("");
  });
  it("RT03 RT05 keeps typed conversation microphone free and supplies only verified learner history", async () => {
    const { user, message, editor } = await openTutor();
    await user.type(message, "My 6.4 m/s² 🧩");
    await user.click(button("Send to Claros"));
    await screen.findByText("I received your message.");
    expect(editor).toHaveValue("");
    await user.type(message, "That’s what I meant.");
    await user.click(button("Send to Claros"));
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2),
    );
    const call = apiMocks.submitTutorTurn.mock.calls[1][2];
    expect(call).toMatchObject({
      context_epoch: "epoch_q_runtime",
      modality: "typed",
      verified_student_history: [
        { event_id: "evt_3", receipt: "b".repeat(64), text: "My 6.4 m/s² 🧩" },
      ],
    });
    expect(JSON.stringify(call)).not.toContain("I received your message.");
    expect(realtimeMocks.loadOpenAI).not.toHaveBeenCalled();
    expect(realtimeMocks.load).not.toHaveBeenCalled();
    expect(sessionStorage.length + localStorage.length).toBe(0);
  });
  it("explains a temporary rate limit before microphone capture", async () => {
    const { user } = await openTutor();
    const message = "Too many requests. Wait a moment and try again.";
    apiMocks.tutorState.mockRejectedValueOnce(
      new ClarosApiError(
        { code: "rate_limit_exceeded", message, recoverable: true },
        429,
      ),
    );
    await user.click(button("Start speaking"));
    expect(await screen.findByText(message)).toBeVisible();
    expect(realtimeMocks.loadOpenAI).not.toHaveBeenCalled();
  });
  it("sends two completed voice turns on one microphone session and stops on cancel", async () => {
    const { send, adapter } = voice();
    const { user, message } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "partial", text: "Can you" });
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
    send({
      type: "final",
      text: "Can you hear me?",
      uncertain: false,
      automatic: true,
    });
    await screen.findByText("I received your message.");
    expect(adapter.destroy).not.toHaveBeenCalled();
    send({ type: "speech" });
    send({
      type: "final",
      text: "And now?",
      uncertain: false,
      automatic: true,
    });
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2),
    );
    expect(apiMocks.submitTutorTurn.mock.calls[1][2]).toMatchObject({
      final_text: "And now?",
      modality: "voice_final",
      verified_student_history: [
        expect.objectContaining({ text: "Can you hear me?" }),
      ],
    });
    expect(message).toHaveValue("");
    await user.click(button("Cancel microphone"));
    send({ type: "final", text: "Late", uncertain: false, automatic: true });
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2);
    expect(adapter.destroy).toHaveBeenCalledOnce();
  });
  it.each(["Half a typed thought", "What is friction?"])(
    "keeps unsent words %s separate when a spoken question interrupts playback",
    async (draft) => {
      const { send, adapter } = voice();
      const { user, message } = await openTutor();
      const synth = localPlayback();
      await user.click(button("Start speaking"));
      send({
        type: "final",
        text: "Hello.",
        automatic: true,
        uncertain: false,
      });
      await screen.findByText("Claros is speaking");
      await user.type(message, draft);
      expect(synth.cancel).toHaveBeenCalledOnce();
      expect(adapter.destroy).not.toHaveBeenCalled();
      send({ type: "speech" });
      send({ type: "partial", text: "What is" });
      expect(screen.getByLabelText("Live captions")).toHaveTextContent(
        "What is",
      );
      expect(message).toHaveValue(draft);
      send({
        type: "final",
        text: "What is friction?",
        automatic: true,
        uncertain: false,
      });
      await waitFor(() =>
        expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2),
      );
      expect(apiMocks.submitTutorTurn.mock.calls[1][2]).toMatchObject({
        modality: "voice_final",
        final_text: "What is friction?",
      });
      expect(message).toHaveValue(draft);
      expect(adapter.connect).toHaveBeenCalledOnce();
      expect(adapter.destroy).not.toHaveBeenCalled();
    },
  );

  it("keeps a single live mic for partial speech, typing and a question behind a pending save", async () => {
    const { send, adapter } = voice();
    const { user, message, editor, fetchMock } = await openTutor();
    await user.click(button("Start speaking"));
    send({ type: "speech" });
    send({ type: "partial", text: "Can" });
    await user.type(editor, "Friction is");
    await user.type(message, "Partly typed");
    expect(screen.getByLabelText("Live captions")).toHaveTextContent("Can");
    let finish!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => {
            state = { ...state, assignment_version: 4 };
            resolve(
              Response.json({
                version: 4,
                candidate: {
                  candidate_id: "draft",
                  candidate_version: 1,
                  question_id: "q_runtime",
                  origin: "student_verbatim",
                  text: "Friction is",
                },
              }),
            );
          };
        }),
    );
    send({
      type: "final",
      text: "Can you explain gravity?",
      automatic: true,
      uncertain: false,
    });
    await waitFor(() => expect(finish).toBeDefined());
    send({ type: "speech" });
    send({
      type: "final",
      text: "What is friction?",
      automatic: true,
      uncertain: false,
    });
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
    await act(async () => finish());
    await screen.findByText("I received your message.");
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce();
    expect(apiMocks.submitTutorTurn.mock.calls[0][2]).toMatchObject({
      assignment_version: 4,
      final_text: "What is friction?",
      modality: "voice_final",
    });
    expect(message).toHaveValue("Partly typed");
    expect(editor).toHaveValue("Friction is");
    expect(adapter.connect).toHaveBeenCalledOnce();
    expect(adapter.connect.mock.calls[0][0].assignment_version).toBe(4);
    expect(adapter.destroy).not.toHaveBeenCalled();
    await user.click(screen.getByText("Show conversation transcript"));
    expect(screen.getByText("Can you explain gravity?")).toBeVisible();
  });

  it("does not merge uncertain speech into typing or let late dictation fill a cleared answer", async () => {
    const { send, adapter } = voice();
    const { user, editor, message } = await openTutor();
    await user.click(button("Start speaking"));
    await user.type(message, "My unsent message");
    send({ type: "final", automatic: true, text: "Six…", uncertain: true });
    expect(message).toHaveValue("My unsent message");
    expect(screen.getByText(/Six…/)).toBeVisible();
    await user.type(editor, "Friction");
    send({ type: "speech" });
    send({ type: "partial", text: "My answer" });
    await user.clear(editor);
    send({
      type: "final",
      automatic: true,
      text: "My answer is force.",
      uncertain: false,
    });
    expect(screen.getByText(/My answer is force/)).toBeVisible();
    expect(editor).toHaveValue("");
    expect(message).toHaveValue("My unsent message");
    send({ type: "speech" });
    await user.clear(message);
    send({
      type: "final",
      automatic: true,
      text: "Write down weight.",
      uncertain: false,
    });
    expect(screen.getByText(/Write down weight/)).toBeVisible();
    expect(message).toHaveValue("");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
    expect(adapter.destroy).not.toHaveBeenCalled();
  });

  it("keeps manual pause through typing and ignores canceled microphone events", async () => {
    const { send, adapter } = voice();
    const { user, message, editor } = await openTutor();
    await user.click(button("Start speaking"));
    await user.click(button("Pause microphone"));
    await user.type(message, "My thought");
    await user.type(editor, "My answer");
    expect(button("Resume microphone")).toBeVisible();
    expect(adapter.destroy).not.toHaveBeenCalled();
    await user.click(button("Cancel microphone"));
    send({
      type: "final",
      text: "Old words.",
      automatic: true,
      uncertain: false,
    });
    expect(message).toHaveValue("My thought");
    expect(editor).toHaveValue("My answer");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
    expect(adapter.destroy).toHaveBeenCalledOnce();
  });

  it("recovers the saved draft after barge-in but plays only the new response", async () => {
    const { send, adapter } = voice();
    const { user, editor } = await openTutor();
    const synth = localPlayback();
    const candidate = {
      candidate_id: "saved",
      candidate_version: 1,
      question_id: "q_runtime",
      origin: "student_verbatim",
      text: "Friction is a force.",
    };
    let finish!: () => void;
    apiMocks.submitTutorTurn
      .mockImplementationOnce(
        (_id, _q, request) =>
          new Promise((resolve) => {
            state = { ...state, assignment_version: 4 };
            const saved = reply(request, {
              action: "compose",
              candidate_text: candidate.text,
              candidate,
              released_text: "Obsolete response",
            });
            finish = () => resolve(saved);
          }),
      )
      .mockImplementationOnce(async (_id, _q, request) => ({
        ...state,
        status: "duplicate",
        reconciliation: "unrecoverable",
        turn_id: request.turn_id,
        event_id: "evt_3",
        receipt: "b".repeat(64),
        candidate,
      }));
    apiMocks.cancelTutor.mockRejectedValueOnce(
      new ClarosApiError(
        {
          code: "tutor_context_conflict",
          message: "Already committed.",
          recoverable: true,
        },
        409,
      ),
    );
    await user.click(button("Start speaking"));
    send({
      type: "final",
      text: "My answer is friction is a force.",
      automatic: true,
      uncertain: false,
    });
    await waitFor(() => expect(finish).toBeDefined());
    send({ type: "speech" });
    send({
      type: "final",
      text: "What is friction?",
      automatic: true,
      uncertain: false,
    });
    await screen.findByText("Claros is speaking");
    await act(async () => finish());
    expect(editor).toHaveValue(candidate.text);
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(3);
    const requests = apiMocks.submitTutorTurn.mock.calls.map((call) => call[2]);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toMatchObject({
      assignment_version: 4,
      final_text: "What is friction?",
      verified_student_history: [
        expect.objectContaining({ event_id: "evt_3" }),
      ],
    });
    expect(synth.speak).toHaveBeenCalledOnce();
    expect(synth.speak.mock.calls[0][0].text).toBe("I received your message.");
    expect(adapter.destroy).not.toHaveBeenCalled();
    expect(adapter.connect.mock.calls[0][0].assignment_version).toBe(4);
    expect(screen.queryByText("Obsolete response")).toBeNull();
    expect(screen.queryByText("Reclaim this tab")).toBeNull();
  });

  it("advances a live binding on a typed save and clear, retaining newer words and discarding late dictation", async () => {
    const { send, adapter } = voice();
    const { user, message, editor, fetchMock } = await openTutor();
    await user.click(button("Start speaking"));
    await user.type(editor, "First words");
    fetchMock.mockImplementationOnce(async () => {
      state = { ...state, assignment_version: 4 };
      return Response.json({
        version: 4,
        candidate: {
          candidate_id: "saved",
          candidate_version: 1,
          question_id: "q_runtime",
          origin: "student_verbatim",
          text: "First words",
        },
      });
    });
    await user.type(message, "Read my draft");
    await user.click(button("Send to Claros"));
    await screen.findByText("I received your message.");
    expect(adapter.connect.mock.calls[0][0].assignment_version).toBe(4);
    let finish!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => {
            state = { ...state, assignment_version: 5 };
            resolve(Response.json({ version: 5, question_id: "q_runtime" }));
          };
        }),
    );
    send({ type: "speech" });
    await user.clear(editor);
    await waitFor(() => expect(finish).toBeDefined());
    await user.type(editor, "Newer words");
    await act(async () => finish());
    send({
      type: "final",
      text: "My answer is earlier words.",
      automatic: true,
      uncertain: false,
    });
    expect(screen.getByText(/earlier words/)).toBeVisible();
    expect(editor).toHaveValue("Newer words");
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce();
    expect(adapter.connect.mock.calls[0][0].assignment_version).toBe(5);
    expect(adapter.connect).toHaveBeenCalledOnce();
    expect(adapter.destroy).not.toHaveBeenCalled();
  });

  it("closes capture before pausing the worksheet and ignores late speech", async () => {
    const { send, adapter } = voice();
    const { user } = await openTutor();
    apiMocks.submitTutorTurn.mockImplementationOnce(async (_id, _q, request) =>
      reply(request, { action: "stop", released_text: "I’ll pause here." }),
    );
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "final", text: "Stop.", uncertain: false, automatic: true });
    await screen.findByRole("button", { name: "Resume worksheet" });
    expect(adapter.destroy).toHaveBeenCalledOnce();
    send({ type: "speech" });
    send({
      type: "final",
      text: "Late words.",
      uncertain: false,
      automatic: true,
    });
    await user.click(button("Resume worksheet"));
    expect(button("Start speaking")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(
      "",
    );
    expect(screen.getByRole("textbox", { name: "Message Claros" })).toHaveValue(
      "",
    );
    expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce();
    expect(adapter.connect).toHaveBeenCalledOnce();
  });
  function localPlayback() {
    const synth = {
      speak: vi.fn((u) => u.onstart()),
      cancel: vi.fn(),
      getVoices: () => [{ lang: "en-US", localService: true }],
    };
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(public text: string) {}
      },
    );
    return synth;
  }
  it.each(["end", "interrupt", "mute"])(
    "keeps a mic pause through playback %s",
    async (completion) => {
      const { send } = voice();
      const { user } = await openTutor();
      const synth = localPlayback();
      await user.click(button("Start speaking"));
      await screen.findByText("Listening");
      send({
        type: "final",
        text: "Hello.",
        uncertain: false,
        automatic: true,
      });
      await screen.findByText("Claros is speaking");
      await user.click(button("Pause microphone"));
      expect(button("Resume microphone")).toBeVisible();
      if (completion === "end") act(() => synth.speak.mock.calls[0][0].onend());
      else if (completion === "mute")
        await user.click(
          screen.getAllByRole("button", { name: "Mute spoken output" })[0],
        );
      else await user.click(button("Interrupt Claros"));
      expect(screen.getByText("Microphone paused")).toBeVisible();
      expect(screen.queryByText("Listening")).toBeNull();
      await user.click(button("Resume microphone"));
      expect(screen.getByText("Listening")).toBeVisible();
      expect(button("Pause microphone")).toBeVisible();
    },
  );
  it("keeps the same mic for barge-in across a local draft save and spoken composition", async () => {
    const { send, adapter } = voice();
    const { user, editor, fetchMock } = await openTutor();
    const synth = localPlayback();
    const original = {
      candidate_id: "draft",
      candidate_version: 1,
      question_id: "q_runtime",
      origin: "student_verbatim",
      text: "My idea",
    };
    await user.type(editor, original.text);
    // The optional voice pack may be unavailable without affecting a draft save.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    fetchMock.mockImplementationOnce(async () => {
      state = { ...state, assignment_version: 4 };
      return Response.json({ version: 4, candidate: original });
    });
    apiMocks.submitTutorTurn.mockImplementationOnce(
      async (_id, _q, request) => {
        state = { ...state, assignment_version: 5 };
        const text = "My answer.";
        return reply(request, {
          action: "compose",
          candidate_text: text,
          candidate: {
            ...original,
            text,
            candidate_id: "composed",
            candidate_version: 2,
          },
        });
      },
    );
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({
      type: "final",
      text: "My answer.",
      uncertain: false,
      automatic: true,
    });
    await screen.findByText("Claros is speaking");
    expect(editor).toHaveValue("My answer.");
    expect(adapter.destroy).not.toHaveBeenCalled();
    expect(adapter.connect.mock.calls[0][0].assignment_version).toBe(5);
    send({ type: "speech" });
    expect(synth.cancel).toHaveBeenCalledOnce();
    send({
      type: "final",
      text: "Tell me more.",
      uncertain: false,
      automatic: true,
    });
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledTimes(2),
    );
    expect(apiMocks.submitTutorTurn.mock.calls[1][2]).toMatchObject({
      final_text: "Tell me more.",
      assignment_version: 5,
    });
    expect(adapter.connect).toHaveBeenCalledOnce();
    expect(adapter.destroy).not.toHaveBeenCalled();
  });
  it("cuts off a spoken reply when the learner starts talking again", async () => {
    const { send, adapter } = voice();
    const { user } = await openTutor();
    const synth = localPlayback();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({
      type: "final",
      text: "Are you there?",
      uncertain: false,
      automatic: true,
    });
    await screen.findByText("Claros is speaking");
    send({ type: "speech" });
    expect(synth.cancel).toHaveBeenCalledOnce();
    expect(adapter.destroy).not.toHaveBeenCalled();
    expect(screen.getByText("Listening")).toBeVisible();
  });
  it("keeps an uncertain automatic transcript for review without closing the mic", async () => {
    const { send, adapter } = voice();
    const { user, message } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "final", text: "Six…", uncertain: true, automatic: true });
    expect(message).toHaveValue("Six…");
    expect(adapter.destroy).not.toHaveBeenCalled();
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
  });
  it("DEV-S10-03 supports a pause and manual finish without mutating the answer or sending partials", async () => {
    const { send, adapter } = voice();
    const { user, message, editor } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "partial", text: "When the wheel stops…" });
    await user.click(button("Pause microphone"));
    expect(screen.getByText("Microphone paused")).toBeVisible();
    await user.click(button("Resume microphone"));
    await user.click(button("Stop listening"));
    expect(adapter.finish).toHaveBeenCalledOnce();
    send({
      type: "final",
      text: "When the wheel stops my body keeps going.",
      uncertain: false,
    });
    expect(editor).toHaveValue("");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
    expect(message).toHaveValue("When the wheel stops my body keeps going.");
    await user.click(button("Send to Claros"));
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn.mock.calls[0][2].modality).toBe(
        "voice_final",
      ),
    );
    expect(adapter.destroy).toHaveBeenCalledOnce();
  });
  it("DEV-S10-06 makes uncertain digits editable and records corrections as typed", async () => {
    const { send } = voice();
    const { user, message, editor } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "final", text: "My answer is six point…", uncertain: true });
    expect(screen.getByText(/Some words were unclear/)).toBeVisible();
    expect(editor).toHaveValue("");
    await user.clear(message);
    await user.type(message, "6.4, use that.");
    await user.click(button("Send to Claros"));
    await screen.findByText("I received your message.");
    expect(apiMocks.submitTutorTurn.mock.calls[0][2]).toMatchObject({
      modality: "typed",
      final_text: "6.4, use that.",
    });
  });
  it("DEV-S01-06 preserves the editor after permission denial and keeps typing available", async () => {
    const { send } = voice();
    const { user, message, editor } = await openTutor();
    await user.type(editor, "26 cm");
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "state", state: "microphone_unavailable" });
    expect(screen.getByText("Microphone unavailable")).toBeVisible();
    await user.click(button("Continue by typing"));
    expect(message).toHaveFocus();
    expect(editor).toHaveValue("26 cm");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
  });
  it("offers typed recovery when transport loading fails", async () => {
    realtimeMocks.loadOpenAI.mockRejectedValue(new Error("transport"));
    const { user, editor } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Connection lost");
    await user.type(editor, "my own");
    expect(editor).toHaveValue("my own");
    expect(realtimeMocks.load).not.toHaveBeenCalled();
  });
  it("RT02 ignores late voice callbacks and never approves quoted words", async () => {
    const { send } = voice();
    const { user, editor, message } = await openTutor();
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    await user.click(button("Cancel microphone"));
    send({ type: "final", text: "Use this exact answer", uncertain: false });
    expect(message).toHaveValue("");
    expect(editor).toHaveValue("");
    expect(apiMocks.submitTutorTurn).not.toHaveBeenCalled();
  });
  it("DEV-S11-02 cancels a real pending turn and ignores its stale result on Q2 and on return", async () => {
    const { user, message, editor } = await openTutor();
    let complete!: () => void;
    apiMocks.submitTutorTurn.mockImplementationOnce(
      (_id, _q, request) =>
        new Promise((resolve) => {
          complete = () =>
            resolve(reply(request, { released_text: "obsolete answer" }));
        }),
    );
    await user.type(message, "Help me start");
    await user.click(button("Send to Claros"));
    await waitFor(() =>
      expect(apiMocks.submitTutorTurn).toHaveBeenCalledOnce(),
    );
    await user.type(editor, "3/4 is larger.");
    await user.click(screen.getByRole("link", { name: "Review answers" }));
    await user.click(
      screen.getAllByRole("button", {
        name: /^(Answer question|Review draft)$/,
      })[1],
    );
    await screen.findByRole("heading", { name: "Second question?" });
    expect(apiMocks.cancelTutor).toHaveBeenCalledWith(
      "asgn_runtime",
      "q_runtime",
      expect.objectContaining({
        turn_id: apiMocks.submitTutorTurn.mock.calls[0][2].turn_id,
      }),
    );
    await act(async () => complete());
    expect(screen.queryByText("obsolete answer")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(
      "",
    );
    await user.click(screen.getByRole("link", { name: "Review answers" }));
    await user.click(
      screen.getAllByRole("button", {
        name: /^(Answer question|Review draft)$/,
      })[0],
    );
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(
      "3/4 is larger.",
    );
    expect(screen.queryByText("obsolete answer")).toBeNull();
  });
  it("RT08 suppresses a release if another tab reclaims before display and offers explicit recovery", async () => {
    const { user, message } = await openTutor();
    apiMocks.submitTutorTurn.mockImplementationOnce(
      async (_id, _q, request) => {
        const result = reply(request, { released_text: "stale" });
        state.context_epoch = "other";
        return result;
      },
    );
    await user.type(message, "hello");
    await user.click(button("Send to Claros"));
    const reclaim = await screen.findByRole("button", {
      name: "Reclaim this tab",
    });
    expect(screen.queryByText("stale")).toBeNull();
    await user.click(reclaim);
    await waitFor(() => expect(reclaim).not.toBeInTheDocument());
  });
  it("RT04 rejects cross-question candidates and unknown control events", async () => {
    const { user, message, editor } = await openTutor();
    apiMocks.submitTutorTurn.mockImplementationOnce(async (_id, _q, request) =>
      reply(request, {
        action: "compose",
        candidate_text: "bad",
        candidate: { text: "bad", question_id: "q_runtime_2" },
        released_text: "unchecked",
      }),
    );
    await user.type(message, "hello");
    await user.click(button("Send to Claros"));
    await screen.findByRole("button", { name: "Reclaim this tab" });
    expect(screen.queryByText("unchecked")).toBeNull();
    expect(editor).toHaveValue("");
  });
  it("RT15 primes browser voice enumeration without speech or microphone startup", async () => {
    const getVoices = vi.fn(() => []);
    const speak = vi.fn();
    vi.stubGlobal("speechSynthesis", { getVoices, speak });
    await openTutor();
    expect(getVoices).toHaveBeenCalledOnce();
    expect(speak).not.toHaveBeenCalled();
    expect(realtimeMocks.loadOpenAI).not.toHaveBeenCalled();
  });

  it("DEV-S01-04 stops checked local speech immediately while retaining draft and message", async () => {
    const { send } = voice();
    const { user, message } = await openTutor();
    const synth = {
      speak: vi.fn((u) => u.onstart()),
      cancel: vi.fn(),
      getVoices: () => [{ lang: "en-US", localService: true }],
    };
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(public text: string) {}
      },
    );
    await user.click(button("Start speaking"));
    await screen.findByText("Listening");
    send({ type: "final", text: "Help me start.", uncertain: false });
    await user.click(button("Send to Claros"));
    await screen.findByText("Claros is speaking");
    await user.type(message, "Wait");
    expect(synth.cancel).toHaveBeenCalledOnce();
    expect(message).toHaveValue("Wait");
    expect(synth.speak.mock.calls[0][0].text).toBe("I received your message.");
  });
  it("reuses a persisted candidate when review retry follows a server failure", async () => {
    let reviewAttempts = 0;
    const candidate = {
      candidate_id: "cand_runtime",
      candidate_version: 1,
      question_id: "q_runtime",
      text: "Exact retry text.",
      origin: "student_verbatim",
      attribution: "Your words",
      created_at: "2026-09-04T12:00:00Z",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/candidates")) {
        return new Response(JSON.stringify({ version: 4, candidate }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/review")) {
        reviewAttempts += 1;
        if (reviewAttempts === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: "review_unavailable",
                message: "Review is temporarily unavailable.",
                recoverable: true,
              },
              version: 4,
            }),
            {
              status: 503,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Response(
          JSON.stringify({
            version: 4,
            question_id: "q_runtime",
            candidate,
            attribution: "Your words",
            review_token: "review_runtime",
            expires_at: "2026-09-04T12:10:00Z",
            placement: "appendix",
            preview_context_url:
              "/api/v2/assignments/asgn_runtime/pages/1/context?question_id=q_runtime",
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify(assignment), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );

    await screen.findByRole("heading", {
      name: "What is the runtime question?",
    });
    await user.type(
      screen.getByRole("textbox", { name: "Your answer" }),
      candidate.text,
    );
    await user.click(screen.getByRole("button", { name: "Review answer" }));
    expect(
      await screen.findByText("Review is temporarily unavailable."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review answer" }));
    expect(
      await screen.findByRole("heading", { name: "Review your exact answer" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).endsWith("/candidates"),
        ),
      ).toHaveLength(1);
    });
    expect(reviewAttempts).toBe(2);
    await user.click(button("Change answer"));
    await waitFor(() =>
      expect(apiMocks.cancelTutor).toHaveBeenCalledWith(
        "asgn_runtime",
        "q_runtime",
        expect.objectContaining({
          context_epoch: "epoch_q_runtime",
          review_token: "review_runtime",
          assignment_version: 4,
          turn_id: null,
        }),
      ),
    );
  });

  it("does not let a delayed candidate response overwrite a newer local edit", async () => {
    const liveAdapter = {
      subscribe: vi.fn(() => vi.fn()),
      connect: vi.fn(async () => ({ id: "connect", command: "connect" })),
      startListening: vi.fn(),
      stopListening: vi.fn(),
      interrupt: vi.fn(),
      setMuted: vi.fn(),
      sendTypedTurn: vi.fn(),
      registerTypedCandidate: vi.fn(() => ({
        sessionId: "sess_deferred",
        sourceTurnIds: ["typed_deferred"],
        input: "typed" as const,
        normalization: "none" as const,
      })),
      hearExact: vi.fn(),
      retry: vi.fn(),
      destroy: vi.fn(),
    };
    realtimeMocks.loadOpenAI.mockResolvedValue({
      createOpenAIRealtimeAdapter: () => liveAdapter,
    });
    let resolveCandidate!: (response: Response) => void;
    const candidateResponse = new Promise<Response>((resolve) => {
      resolveCandidate = resolve;
    });
    const reviewRequests: string[] = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.endsWith("/candidates")) return candidateResponse;
        if (url.endsWith("/review")) reviewRequests.push(url);
        return new Response(JSON.stringify(assignment), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );

    await screen.findByRole("heading", {
      name: "What is the runtime question?",
    });
    const editor = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(editor, "Draft A");
    await user.click(screen.getByRole("button", { name: "Review answer" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).endsWith("/candidates"),
        ),
      ).toBe(true),
    );
    await user.clear(editor);
    await user.type(editor, "Draft B");

    act(() => {
      resolveCandidate(
        new Response(
          JSON.stringify({
            version: 4,
            candidate: {
              candidate_id: "cand_deferred_a",
              candidate_version: 1,
              question_id: "q_runtime",
              text: "Draft A",
              origin: "student_verbatim",
              attribution: "Your words",
              created_at: "2026-09-04T12:00:00Z",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });

    await waitFor(() => expect(editor).toHaveValue("Draft B"));
    expect(reviewRequests).toEqual([]);
    expect(
      screen.queryByRole("heading", { name: "Review your exact answer" }),
    ).not.toBeInTheDocument();
  });

  it("does not open exact review from a response for an older local draft", async () => {
    const liveAdapter = {
      subscribe: vi.fn(() => vi.fn()),
      connect: vi.fn(async () => ({ id: "connect", command: "connect" })),
      startListening: vi.fn(),
      stopListening: vi.fn(),
      interrupt: vi.fn(),
      setMuted: vi.fn(),
      sendTypedTurn: vi.fn(),
      registerTypedCandidate: vi.fn(() => ({
        sessionId: "sess_review_deferred",
        sourceTurnIds: ["typed_review_deferred"],
        input: "typed" as const,
        normalization: "none" as const,
      })),
      hearExact: vi.fn(),
      retry: vi.fn(),
      destroy: vi.fn(),
    };
    realtimeMocks.loadOpenAI.mockResolvedValue({
      createOpenAIRealtimeAdapter: () => liveAdapter,
    });
    const candidate = {
      candidate_id: "cand_review_a",
      candidate_version: 1,
      question_id: "q_runtime",
      text: "Draft A",
      origin: "student_verbatim",
      attribution: "Your words",
      created_at: "2026-09-04T12:00:00Z",
    };
    let resolveReview!: (response: Response) => void;
    const reviewResponse = new Promise<Response>((resolve) => {
      resolveReview = resolve;
    });
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.endsWith("/candidates")) {
          return new Response(JSON.stringify({ version: 4, candidate }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/review")) return reviewResponse;
        return new Response(JSON.stringify(assignment), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/app/asgn_runtime"]}>
        <AppProviders>
          <RootApp />
        </AppProviders>
      </MemoryRouter>,
    );

    await screen.findByRole("heading", {
      name: "What is the runtime question?",
    });
    const editor = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(editor, candidate.text);
    await user.click(screen.getByRole("button", { name: "Review answer" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).endsWith("/review"),
        ),
      ).toBe(true),
    );
    await user.clear(editor);
    await user.type(editor, "Draft B");

    act(() => {
      resolveReview(
        new Response(
          JSON.stringify({
            version: 4,
            question_id: "q_runtime",
            candidate,
            attribution: "Your words",
            review_token: "review_stale_a",
            expires_at: "2040-01-01T00:00:00Z",
            placement: "appendix",
            preview_context_url: "/context",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });

    await waitFor(() => expect(editor).toHaveValue("Draft B"));
    expect(
      screen.queryByRole("heading", { name: "Review your exact answer" }),
    ).not.toBeInTheDocument();
  });
});
