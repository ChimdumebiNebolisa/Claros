import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createSample } from "./support/app";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const supportedWorksheet = join(
  repositoryRoot,
  "backend",
  "tests",
  "corpus",
  "01-biology-polished.pdf",
);

test("landing CTA reaches the real application without loading document or Realtime code", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));

  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      name: "Finish worksheets in your own words.",
    }),
  ).toBeVisible();
  const artwork = page.locator('img[src="/images/claros-paper-hero.webp"]');
  await expect(artwork).toBeInViewport({ ratio: 0.5 });
  await expect
    .poll(() =>
      artwork.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  expect(
    requests.filter((url) => /(?:pdfium|embedpdf|realtime)/iu.test(url)),
  ).toEqual([]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  const tryClaros = page.getByRole("link", { name: "Try Claros" }).first();
  await expect(tryClaros).toBeInViewport({ ratio: 1 });
  await tryClaros.click();
  await expect(page).toHaveURL("/app");
  await expect(
    page.getByRole("heading", { level: 1, name: "Bring in a worksheet." }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Try the biology sample" }),
  ).toBeVisible();
});

test("resizing an open mobile menu restores desktop navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open navigation" });
  await open.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 680 });
  await expect(page.getByRole("dialog", { includeHidden: true })).toHaveCount(
    0,
  );
  const how = page.getByRole("link", { name: "How it works" });
  await expect(how).toBeFocused();
  await how.click();
  await expect(page.locator("#how-it-works")).toBeInViewport();

  await page.setViewportSize({ width: 390, height: 844 });
  await open.click();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

test("landing paper motion follows the reduced-motion preference", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");

  const hero = page.locator('img[src="/images/claros-paper-hero.webp"]');
  const nearLayer = page.locator(".claros-hero-layer-near");
  const farLayer = page.locator(".claros-hero-layer-far");
  const workflow = page.locator(".claros-workflow-art").first();
  const fold = page.locator(
    'img[src="/images/claros-paper-accessibility.webp"]',
  );
  const closingFold = page.locator('img[src="/images/claros-paper-cta.webp"]');
  const heroFrame = page.locator(".claros-paper-hero");
  const measureHeroEdges = () =>
    heroFrame.evaluate((frame) => {
      const { left, right } = frame.getBoundingClientRect();
      return { left, rightInset: document.documentElement.clientWidth - right };
    });

  expect(await measureHeroEdges()).toEqual({ left: 0, rightInset: 0 });
  await expect(heroFrame.getByRole("button")).toHaveCount(0);
  await expect(hero).toHaveCSS("animation-name", "none");
  await expect(hero).toHaveCSS("transform", "none");
  await expect(nearLayer).toHaveCSS("animation-iteration-count", "infinite");
  await expect(farLayer).toHaveCSS("animation-iteration-count", "infinite");
  const [farTravel, nearTravel] = await heroFrame
    .locator(".claros-hero-layer-far, .claros-hero-layer-near")
    .evaluateAll((layers) =>
      layers.map((layer) => {
        const [drift] = layer.getAnimations();
        const initialTime = drift.currentTime;
        const xAt = (time: number) => {
          drift.currentTime = time;
          return new DOMMatrixReadOnly(getComputedStyle(layer).transform).m41;
        };
        const travel = xAt(1_000) - xAt(0);
        drift.currentTime = initialTime;
        return travel / document.documentElement.clientWidth;
      }),
    );
  expect(farTravel).toBeLessThan(-0.075);
  expect(nearTravel).toBeGreaterThan(0.105);
  await expect(workflow).toHaveCSS("animation-name", "claros-workflow-rise");
  await expect(workflow).toHaveCSS("translate", "0px 22px");
  await expect(fold).toHaveCSS("animation-name", "claros-ribbon-flex");
  await expect(closingFold).toHaveCSS("animation-name", "claros-corner-flex");

  const footer = page.getByRole("contentinfo");
  await expect(footer.getByRole("button", { name: /motion/i })).toHaveCount(0);
  await expect(nearLayer).toHaveCSS("animation-play-state", "running");
  await expect(farLayer).toHaveCSS("animation-play-state", "running");

  await page.getByRole("link", { name: "How it works", exact: true }).click();
  await expect(workflow).toBeInViewport();
  await expect(workflow).toHaveCSS("translate", /^0px(?: 0px)?$/);
  await workflow.hover();
  await expect(workflow.locator("img")).toHaveCSS("scale", "1.055");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(hero).toHaveCSS("animation-name", "none");
  await expect(nearLayer).toHaveCSS("animation-name", "none");
  await expect(farLayer).toHaveCSS("animation-name", "none");
  await expect(workflow).toHaveCSS("animation-name", "none");
  await expect(workflow.locator("img")).toHaveCSS("scale", "none");
  await expect(fold).toHaveCSS("animation-name", "none");
  await expect(closingFold).toHaveCSS("animation-name", "none");

  const start = page.getByRole("link", { name: "Try Claros" }).first();
  await start.focus();
  await expect(start.locator("svg")).toHaveCSS("translate", "none");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await measureHeroEdges()).toEqual({ left: 0, rightInset: 0 });
});

test("sample selection creates a real assignment and opens one conversation", async ({
  page,
}) => {
  const created = await createSample(page);
  await page.getByRole("button", { name: "Looks right. Start" }).click();

  await expect(page).toHaveURL(`/app/${created.assignment_id}`);
  await expect(page.getByLabel("Conversation workspace")).toBeVisible();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Why do plants need sunlight?",
    }),
  ).toBeInViewport({ ratio: 1 });
  const type = page.getByRole("button", { name: "Type", exact: true });
  const message = page.getByRole("textbox", { name: "Message Claros" });
  await expect(message).toBeHidden();
  await type.press("Enter");
  await expect(message).toBeFocused();
  await type.press("Space");
  await expect(message).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("textbox", { name: "Your answer" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "Start a guided conversation" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Start answering" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /original worksheet excerpt/i }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "View original worksheet" }),
  ).toBeVisible();
});

test("a retry reports the new file error and a valid worksheet clears it", async ({
  page,
}) => {
  await page.goto("/app");
  const file = page.getByLabel("Choose a PDF worksheet");
  const picker = page.getByRole("button", { name: "Choose a PDF" });
  await expect(picker).toHaveCount(1);
  await expect(picker).toHaveAccessibleDescription(/stores your PDF.*OpenAI/);
  await expect(page.getByText(/without student records/)).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await picker.press("Enter");
  await (
    await chooser
  ).setFiles({
    name: "unreadable.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("invalid"),
  });
  await expect(page.getByRole("alert")).toContainText(
    "This worksheet could not be opened",
  );
  await file.setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("notes"),
  });
  await expect(page.getByRole("alert")).toContainText("This file isn’t a PDF");
  await expect(picker).toHaveAccessibleDescription(/PDF with selectable text/);
  await expect(picker).toHaveAccessibleDescription(/OpenAI/);
  await file.setInputFiles(supportedWorksheet);
  await expect(
    page.getByRole("button", { name: "Looks right. Start" }),
  ).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("supported upload uses the same real assignment pipeline", async ({
  page,
}) => {
  await page.goto("/app");
  const createdResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/v2/assignments",
  );
  await page
    .getByLabel("Choose a PDF worksheet")
    .setInputFiles(supportedWorksheet);
  const response = await createdResponse;
  expect(response.status()).toBe(201);
  const created = (await response.json()) as { assignment_id: string };

  await expect(
    page.getByRole("heading", { level: 1, name: "Check your questions." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Looks right. Start" }).click();
  await expect(page).toHaveURL(`/app/${created.assignment_id}`);
  await expect(page.getByLabel("Conversation workspace")).toBeVisible();
});

test("mobile worksheet dialog restores focus, reflows, and remains accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const created = await createSample(page);
  await page.getByRole("button", { name: "Looks right. Start" }).click();
  await expect(page).toHaveURL(`/app/${created.assignment_id}`);

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Why do plants need sunlight?",
    }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("textbox", { name: "Your answer" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeInViewport({ ratio: 1 });

  const viewWorksheet = page.getByRole("button", {
    name: "View original worksheet",
  });
  const answer = page.getByRole("textbox", { name: "Your answer" });
  await answer.fill("My own worksheet answer, saved in the editor.");
  await viewWorksheet.focus();
  await viewWorksheet.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("status")).toContainText(
    "Original worksheet ready. Read only.",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(viewWorksheet).toBeFocused();
  await expect(answer).toHaveValue(
    "My own worksheet answer, saved in the editor.",
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`PDF support lands in view on ${width}px direct and route navigation`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const section = page.locator("#accessibility");
    const support = page.getByRole("heading", {
      name: "Works with text-based short-answer PDFs",
    });
    await page.goto("/#pdf-support");
    await expect(support).toBeFocused();
    await expect(support).toBeInViewport();
    await page.reload();
    await expect(support).toBeFocused();
    await page.goto("/");
    await page.getByRole("link", { name: "Which PDFs work?" }).press("Enter");
    await expect(support).toBeFocused();
    await expect(support).toBeInViewport();
    await page.goto("/#accessibility");
    await expect(section).toBeFocused();
    await expect(
      section.getByRole("heading", { name: "Speak or type at your own pace." }),
    ).toBeInViewport();
    await page.reload();
    await expect(section).toBeFocused();

    await page.goto("/");
    if (width < 768)
      await page.getByRole("button", { name: "Open navigation" }).click();
    const accessibility = page.getByRole("link", {
      name: "Accessibility",
      exact: true,
    });
    await accessibility.focus();
    await page.keyboard.press("Enter");
    await expect(section).toBeFocused();

    await page.goto("/app");
    await page.getByRole("button", { name: "Which PDFs work?" }).press("Enter");
    await expect(page).toHaveURL("/#pdf-support");
    await expect(support).toBeFocused();
    await expect(support).toBeInViewport({ ratio: 1 });
    expect(
      await support.evaluate((heading) => heading.getBoundingClientRect().top),
    ).toBeGreaterThanOrEqual(0);
    await page.goBack();
    await expect(
      page.getByRole("button", { name: "Which PDFs work?" }),
    ).toBeVisible();
    await page.goForward();
    await expect(support).toBeFocused();
    await expect(support).toBeInViewport({ ratio: 1 });
  });
}
