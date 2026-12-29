/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppProviders } from "../src/v2/AppProviders";
import RootApp from "../src/v2/RootApp";
import type { WorksheetPreview } from "../src/v2/features/question-setup/readPreview";

const readPreview = vi.hoisted(() => vi.fn());
vi.mock("../src/v2/features/question-setup/readPreview", () => ({
  readPreview,
}));
vi.mock("../src/v2/features/question-setup/QuestionSetupWorkspace", () => ({
  QuestionSetupWorkspace: ({
    checking,
    assignment,
    preview,
  }: {
    checking?: React.ReactNode;
    assignment?: { id: string; version: number };
    preview?: WorksheetPreview;
  }) =>
    checking ?? (
      <h1>
        {assignment?.id} v{assignment?.version} {preview?.sha256 ?? "remote"}
      </h1>
    ),
}));

await import("../src/v2/WorkspaceShell");

const worksheet = (id: string, version = 1) => ({
  assignment_id: id,
  version,
  status: "ready",
  title: "Worksheet",
  source: { filename: "test.pdf", sha256: id, page_count: 1 },
  questions: [],
});
const questions = (version = 1) => ({
  version,
  verified: false,
  provenance: "detected",
  pages: [{ page_number: 1, width_mpt: 612000, height_mpt: 792000 }],
  questions: [],
});
const setup = (version = 1) => Response.json(questions(version));

async function open() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/app"]}>
      <AppProviders>
        <RootApp />
      </AppProviders>
    </MemoryRouter>,
  );
  await user.click(
    await screen.findByRole("button", { name: "Try the biology sample" }),
  );
  return user;
}

afterEach(() => {
  cleanup();
  readPreview.mockReset();
  vi.unstubAllGlobals();
});

it.each([1, 2])(
  "uses embedded setup only when its version matches the assignment (version %i)",
  async (version) => {
    readPreview.mockResolvedValue(undefined);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...worksheet("first"),
          initial_setup: questions(version),
        }),
      )
      .mockResolvedValueOnce(setup());
    vi.stubGlobal("fetch", fetch);
    await open();
    expect(
      await screen.findByRole("heading", { name: "first v1 remote" }),
    ).toBeVisible();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      version === 1
        ? ["/api/v2/assignments"]
        : ["/api/v2/assignments", "/api/v2/assignments/first/question-setup"],
    );
  },
);

it("recovers the same assignment after a dropped setup GET, keeping the matching local preview", async () => {
  readPreview.mockResolvedValue({ sha256: "first", bytes: new ArrayBuffer(8) });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(worksheet("first")))
    .mockRejectedValueOnce(new TypeError("Lost response"))
    .mockResolvedValueOnce(setup());
  vi.stubGlobal("fetch", fetch);
  await open();
  expect(
    await screen.findByRole("heading", { name: "first v1 first" }),
  ).toBeVisible();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v2/assignments",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments/first/question-setup",
  ]);
  expect(readPreview).toHaveBeenCalledOnce();
});

it("retries only setup after repeated failures and reconciles an updated version", async () => {
  readPreview.mockResolvedValue({ sha256: "other", bytes: new ArrayBuffer(8) });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(worksheet("first")))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new TypeError("Lost response"))
    .mockResolvedValueOnce(setup(2))
    .mockResolvedValueOnce(Response.json(worksheet("first", 2)));
  vi.stubGlobal("fetch", fetch);
  const user = await open();
  await user.click(
    await screen.findByRole("button", { name: "Retry loading questions" }),
  );
  expect(
    await screen.findByRole("heading", { name: "first v2 remote" }),
  ).toBeVisible();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v2/assignments",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments/first",
  ]);
  expect(readPreview).toHaveBeenCalledOnce();
});

it("starts a new upload and ignores a late preview from the failed assignment", async () => {
  let finish!: (preview: WorksheetPreview) => void;
  readPreview
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ sha256: "second", bytes: new ArrayBuffer(8) });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(worksheet("first")))
    .mockRejectedValueOnce(new TypeError("Offline"))
    .mockRejectedValueOnce(new TypeError("Offline"))
    .mockResolvedValueOnce(Response.json(worksheet("second")))
    .mockResolvedValueOnce(setup());
  vi.stubGlobal("fetch", fetch);
  const user = await open();
  await screen.findByRole("button", { name: "Retry loading questions" });
  await user.upload(
    screen.getByLabelText("Choose a PDF worksheet"),
    new File(["data"], "second.pdf", { type: "application/pdf" }),
  );
  await act(async () => finish({ sha256: "first", bytes: new ArrayBuffer(8) }));
  expect(
    await screen.findByRole("heading", { name: "second v1 second" }),
  ).toBeVisible();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v2/assignments",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments/first/question-setup",
    "/api/v2/assignments",
    "/api/v2/assignments/second/question-setup",
  ]);
});
