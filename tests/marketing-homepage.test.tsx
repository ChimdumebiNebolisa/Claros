// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import MarketingShell from "../src/v2/MarketingShell";

afterEach(cleanup);

function renderHomepage() {
  return render(
    <MemoryRouter>
      <MarketingShell />
    </MemoryRouter>,
  );
}

describe("Claros homepage", () => {
  it("uses the product sans-serif for the marketing headings", () => {
    renderHomepage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("font-sans");
    for (const heading of screen.getAllByRole("heading", { level: 2 })) {
      expect(heading).toHaveClass("font-sans");
    }
  });

  it("gives the homepage one primary entry into the app", () => {
    renderHomepage();
    const hero = screen.getByRole("heading", { level: 1 }).closest("section")!;
    expect(within(hero).queryByRole("img")).not.toBeInTheDocument();
    const links = within(hero).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("Try Claros");
    expect(links[0]).toHaveAttribute("href", "/app");
  });

  it("presents the workflow in order with decorative artwork", () => {
    renderHomepage();
    const workflow = screen
      .getByRole("heading", { name: "How Claros works" })
      .closest("section")!;
    const steps = within(workflow).getAllByRole("listitem");
    expect(
      steps.map((step) => within(step).getByRole("heading").textContent),
    ).toEqual(["Open a worksheet", "Speak or type", "Review and download"]);
    for (const step of steps) {
      expect(
        step.querySelector('img[src="/images/claros-paper-workflow.webp"]'),
      ).toHaveAttribute("alt", "");
    }
  });

  it("keeps the primary action and page structure", () => {
    renderHomepage();
    for (const link of screen.getAllByRole("link", { name: "Try Claros" })) {
      expect(link).toHaveAttribute("href", "/app");
    }
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((el) => el.textContent),
    ).toEqual([
      "How Claros works",
      "Speak or type at your own pace.",
      "Have a worksheet to finish?",
    ]);
  });
});
