// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AppProviders } from "../src/v2/AppProviders";
import RootApp from "../src/v2/RootApp";

vi.mock("../src/v2/document/DocumentCrop", () => ({ default: () => null }));
await import("../src/v2/WorkspaceShell");

const question = {
  question_id: "q_1",
  index: 1,
  page_number: 1,
  prompt: "Why do plants need sunlight?",
  placement_capability: "appendix_only",
  prompt_regions: [],
};
const original = {
  question_id: question.question_id,
  candidate_id: "original",
  candidate_version: 1,
  origin: "student_verbatim",
  text: "Plants need light.",
};
const latest = "Plants capture light energy.";
const worksheet = (version = 7) => ({
  assignment_id: "asgn_recovery",
  version,
  status: "ready",
  title: "Recovery",
  source: { filename: "worksheet.pdf", page_count: 1 },
  questions: [
    {
      ...question,
      confirmed_answer: {
        ...original,
        exact_text: version === 7 ? latest : original.text,
        revision: 1,
        placement: "appendix",
      },
    },
  ],
});
const exported = {
  version: 7,
  assignment_version: 7,
  export_id: "exp_test",
  filename: "worksheet-completed.pdf",
  status: "complete",
};

function open(
  route: string,
  answer: (path: string, init: RequestInit) => Response,
) {
  const state = {
    assignment_version: 7,
    question_id: question.question_id,
    context_epoch: "epoch_1",
    tutor_revision: 1,
    latest_turn_id: "",
    generation_available: true,
    policy: "active",
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/question-setup"))
      return Response.json({
        version: 7,
        verified: true,
        pages: [],
        questions: [question],
      });
    if (url.endsWith("/tutor-state") || url.endsWith("/tutor-context"))
      return Response.json(state);
    const response = answer(url, init);
    if (url.endsWith("/tutor-turns")) {
      const result = await response.clone().json();
      state.latest_turn_id = result.turn_id;
      state.assignment_version = result.assignment_version;
      state.tutor_revision = result.tutor_revision;
    }
    return response;
  });
  render(
    <MemoryRouter initialEntries={["/app/asgn_recovery" + route]}>
      <AppProviders>
        <RootApp />
      </AppProviders>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("refreshes a delayed answer before exporting the newer worksheet version", async () => {
  let reads = 0;
  const requests: unknown[] = [];
  const user = open("/review", (url, init) => {
    if (url.endsWith("/exports")) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json(exported);
    }
    return Response.json(worksheet(++reads === 1 ? 4 : 7));
  });
  expect(await screen.findByText(latest)).toBeInTheDocument();
  expect(screen.queryByText(original.text)).not.toBeInTheDocument();
  expect(reads).toBe(2);
  await user.click(screen.getByRole("button", { name: "Create PDF" }));
  expect(requests).toMatchObject([{ assignment_version: 7 }]);
});

it("stops after one refresh if the worksheet keeps changing", async () => {
  let reads = 0;
  open("/review", () => Response.json(worksheet(++reads === 1 ? 4 : 8)));
  expect(await screen.findByText(/changed in another tab/)).toBeInTheDocument();
  expect(reads).toBe(2);
  expect(screen.queryByRole("button", { name: "Create PDF" })).toBeNull();
});

it("distinguishes a historical PDF and links back to current answers", async () => {
  const user = open("/export/exp_test", (url) =>
    Response.json(
      url.endsWith("/exp_test")
        ? { ...exported, assignment_version: 4 }
        : worksheet(),
    ),
  );
  const link = await screen.findByRole("link", {
    name: "Download earlier PDF",
  });
  expect(link).toHaveAttribute(
    "href",
    "/api/v2/assignments/asgn_recovery/exports/exp_test/download",
  );
  expect(screen.getByText(/changed since version 4/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Review answers" }));
  expect(await screen.findByText(latest)).toBeInTheDocument();
});

it("restarts an expired export only on retry and keeps its download identity", async () => {
  const requests: unknown[] = [];
  const user = open("/export/exp_test", (url, init) => {
    if (url.endsWith("/exp_test"))
      return Response.json({
        ...exported,
        status: "failed",
        failure: {
          code: "export_interrupted",
          message: "Interrupted.",
          recoverable: true,
        },
      });
    if (url.endsWith("/exports")) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json(exported);
    }
    return Response.json(worksheet());
  });
  const retry = await screen.findByRole("button", { name: "Retry export" });
  expect(screen.getByText("Export incomplete")).toBeInTheDocument();
  expect(screen.queryByText("Completed PDF")).toBeNull();
  expect(requests).toHaveLength(0);
  await user.click(retry);
  const link = await screen.findByRole("link", {
    name: "Download completed PDF",
  });
  expect(link).toHaveAttribute(
    "href",
    "/api/v2/assignments/asgn_recovery/exports/exp_test/download",
  );
  expect(screen.getByText("Completed PDF")).toBeInTheDocument();
  expect(requests).toMatchObject([{ assignment_version: 7 }]);
});

it("restores the original as a current edit if saving a suggestion succeeded but review failed", async () => {
  const suggestion = {
    ...original,
    text: "Light helps plants.",
    candidate_id: "suggestion",
    candidate_version: 2,
    origin: "claros_rephrase",
  };
  const restored = {
    ...original,
    candidate_id: "restored",
    candidate_version: 3,
    origin: "student_edited",
  };
  const saves: unknown[] = [];
  const reviews: unknown[] = [];
  let turns = 0;
  const user = open("", (url, init) => {
    if (url.endsWith("/tutor-turns")) {
      turns++;
      return Response.json({
        question_id: question.question_id,
        turn_id: JSON.parse(String(init.body)).turn_id,
        assignment_version: 8,
        tutor_revision: 3,
        context_epoch: "epoch_1",
        policy: "active",
        status: "released",
        action: "rephrase",
        released_text: "Choose your wording.",
        candidate_text: suggestion.text,
        rephrase: { version: 8, original, suggestion, rephrase_id: "rp" },
      });
    }
    if (url.endsWith("/candidates")) {
      saves.push(JSON.parse(String(init.body)));
      return Response.json({
        version: 8 + saves.length,
        candidate: saves.length === 1 ? suggestion : restored,
      });
    }
    if (url.endsWith("/review")) {
      reviews.push(JSON.parse(String(init.body)));
      if (reviews.length === 1) return Response.json({}, { status: 503 });
      return Response.json({
        version: 10,
        question_id: question.question_id,
        review_token: "review_restored",
        candidate: restored,
        placement: "appendix",
        expires_at: "2040-01-01T00:00:00Z",
      });
    }
    return Response.json({
      ...worksheet(),
      questions: [{ ...question, candidate: original }],
    });
  });
  await user.click(
    await screen.findByRole("button", { name: "Make it clearer" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Use suggestion" }),
  );
  await screen.findByText("The wording was not selected");
  await user.click(screen.getByRole("button", { name: "Keep my wording" }));
  await screen.findByRole("heading", { name: "Review your exact answer" });
  expect(screen.getByText(original.text)).toBeInTheDocument();
  expect(turns).toBe(1);
  expect(saves[1]).toMatchObject({
    assignment_version: 9,
    text: original.text,
    interaction: { kind: "student_edit", prior_candidate_id: "suggestion" },
  });
  expect(reviews[1]).toMatchObject({
    assignment_version: 10,
    candidate_id: "restored",
  });
});
