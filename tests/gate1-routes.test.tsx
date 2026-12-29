// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppProviders } from "../src/v2/AppProviders";
import RootApp from "../src/v2/RootApp";

vi.mock("../src/v2/document/DocumentCrop", () => ({
  default: () => <div data-testid="document-crop">Authentic document crop</div>,
}));

vi.mock("../src/v2/document/WorksheetDialog", () => ({
  default: () => (
    <div role="dialog" aria-label="Worksheet">
      Worksheet viewer
    </div>
  ),
}));

await import("../src/v2/WorkspaceShell");

afterEach(cleanup);

function renderRoute(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProviders>
        <RootApp />
      </AppProviders>
    </MemoryRouter>,
  );
}

describe("V2 route shell", () => {
  it("renders the landing page without starting a PDF viewer", () => {
    const { container } = renderRoute("/");

    expect(
      screen.getByRole("heading", {
        name: "Finish worksheets in your own words.",
      }),
    ).toBeInTheDocument();
    expect(container.querySelector("canvas")).not.toBeInTheDocument();
    expect(container.querySelector("iframe")).not.toBeInTheDocument();
  });

  it("renders the empty /app route without a source document", async () => {
    renderRoute("/app");

    expect(
      await screen.findByRole(
        "heading",
        { name: "Bring in a worksheet." },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("document-crop")).not.toBeInTheDocument();
  });

  it.each([
    [
      "/app/assignment_123?fixture=question-choice",
      "Why do plants need sunlight?",
      false,
    ],
    [
      "/app/assignment_123/review?fixture=worksheet-review",
      "Review answers",
      true,
    ],
    [
      "/app/assignment_123/export/export_456?fixture=export-complete",
      "Your completed PDF is ready",
      true,
    ],
  ])(
    "renders %s as a V2 workspace route",
    async (path, heading, previewsWorksheet) => {
      renderRoute(path);

      expect(
        await screen.findByRole(
          "heading",
          { name: heading },
          { timeout: 5_000 },
        ),
      ).toBeInTheDocument();
      if (previewsWorksheet) {
        expect(
          await screen.findByTestId("document-crop", {}, { timeout: 5_000 }),
        ).toBeInTheDocument();
      } else {
        expect(screen.queryByTestId("document-crop")).not.toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "View original worksheet" }),
        ).toBeInTheDocument();
      }
    },
  );

  it.each(["/legacy", "/legacy/demo", "/not-a-route"])(
    "shows an explicit not-found screen for %s",
    (path) => {
      renderRoute(path);
      expect(
        screen.getByRole("heading", { name: "That page is not available." }),
      ).toBeInTheDocument();
    },
  );
});
