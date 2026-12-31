import AxeBuilder from "@axe-core/playwright";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { inspectPdf } from "../e2e-gate3/support/server";
import { createSample } from "./support/app";

const questionOne = "Why do plants need sunlight?";
const questionTwo = "How does sunlight help a plant make food?";

test.afterEach(async ({ page }) => {
  // Let pending context changes finish before Playwright closes the browser.
  await page.unrouteAll({ behavior: "wait" });
});

async function openWorkspace(page: Page, search = "?replay=controls") {
  if (search)
    await page.route(/\/tutor-(state|context(?:\/cancel)?)$/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), voice_available: true },
      });
    });
  const created = await createSample(page);
  // Let the first activation finish before reloading into the replay harness.
  const activated = page.waitForResponse(
    (r) => r.url().endsWith("/tutor-context") && r.ok(),
  );
  await page.getByRole("button", { name: "Looks right. Start" }).click();
  await expect(page).toHaveURL(`/app/${created.assignment_id}`);
  await expect
    .poll(() =>
      page.evaluate(async (assignmentId) => {
        const response = await fetch(
          `/api/v2/assignments/${assignmentId}/question-setup`,
        );
        return ((await response.json()) as { verified: boolean }).verified;
      }, created.assignment_id),
    )
    .toBe(true);
  await activated;
  await page.goto(`/app/${created.assignment_id}${search}`);
  await expect(
    page.getByRole("heading", { level: 1, name: questionOne }),
  ).toBeVisible();
  return created;
}

async function enterReview(page: Page, answer: string) {
  await page.getByRole("textbox", { name: "Your answer" }).fill(answer);
  await page.getByRole("button", { name: "Review answer" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Review your exact answer" }),
  ).toBeVisible();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
}

async function sendMessage(page: Page, message: string) {
  const editor = page.getByRole("textbox", { name: "Message Claros" });
  if (!(await editor.isVisible()))
    await page.getByRole("button", { name: "Type", exact: true }).click();
  await editor.fill(message);
  await page.getByRole("button", { name: "Send to Claros" }).click();
}

test("the centered microphone and exact review share the light workspace at 320px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openWorkspace(page);
  const mic = page.getByRole("button", { name: "Start speaking" });
  const review = page.getByRole("link", { name: "Review answers" });
  const header = page.locator(".v2-topbar");
  await expect(mic).toBeEnabled();
  await expect(mic).toHaveCSS("background-color", "rgb(21, 94, 239)");
  await expect(mic).toHaveCSS("color", "rgb(255, 255, 255)");
  const circle = await mic.boundingBox();
  if (!circle) throw new Error("Microphone must be visible");
  expect(circle.width).toBeGreaterThanOrEqual(80);
  expect(circle?.height).toBe(circle?.width);
  expect(Math.abs(circle.x + circle.width / 2 - 160)).toBeLessThan(1);
  await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");
  const initial = await review.boundingBox();
  expect(initial?.height).toBe(44);
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  const settings = page.getByText("Voice settings", {
    exact: true,
  });
  await settings.click();
  await expect(
    page.getByRole("heading", { name: "Read from the worksheet", level: 2 }),
  ).toBeVisible();
  const voice = page.getByRole("combobox", { name: "Voice", exact: true });
  await expect(voice).toBeVisible();
  await voice.evaluate((select) => {
    const option = document.createElement("option");
    option.textContent =
      "Long device voice name in the system language (United Kingdom)";
    select.append(option);
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await settings.click();
  await enterReview(page, "Plants use sunlight to grow.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Review your exact answer" }),
  ).toBeFocused();
  await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");
  expect((await review.boundingBox())?.width).toBe(initial?.width);
  await settings.click();
  await expect(voice).toHaveCSS("height", "44px");
  const confirm = page.getByRole("button", { name: "Use this exact answer" });
  await expect(confirm).toHaveCSS("background-color", "rgb(21, 94, 239)");
  await expect(
    page.getByText("Attached answer page", { exact: true }),
  ).toHaveCSS("color", "rgb(14, 74, 184)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await page.getByRole("button", { name: "Change answer" }).click();
  await expect(mic).toBeEnabled();
});

test("the meter follows mic and playback levels with a stationary control", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openWorkspace(page);
  await page.getByRole("button", { name: "Start speaking" }).click();
  const mic = page.getByRole("button", { name: "Stop listening" });
  const glyph = mic.locator(":scope > svg");
  const status = page.getByLabel("Voice controls").getByRole("status");
  const meter = status.locator(".answer-voice-meter");
  const setLevel = (source: "microphone" | "playback", level: number) =>
    page.evaluate(
      (detail) =>
        window.dispatchEvent(new CustomEvent("test:voice-level", { detail })),
      { source, level },
    );
  await expect(page.locator(".answer-waves")).toHaveCount(0);
  await expect(status).toContainText("Listening");
  await expect(meter).toHaveAttribute("data-source", "microphone");
  await expect(meter).toHaveAttribute("data-level", "0");
  await setLevel("microphone", 0.05);
  await expect(meter).toHaveAttribute("data-level", "3");
  await expect(meter.locator("i").nth(2)).toHaveCSS("opacity", "1");
  await expect(glyph).toHaveCSS("animation-name", "none");
  const initial = await mic.boundingBox();
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("test:audible", { detail: true })),
  );
  await expect(status).toContainText("Claros is speaking");
  await expect(meter).toHaveAttribute("data-source", "playback");
  await expect(meter).toHaveAttribute("data-level", "0");
  expect(await mic.boundingBox()).toEqual(initial);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setLevel("playback", 0.025);
  await expect(meter).toHaveAttribute("data-level", "2");
  await expect(glyph).toHaveCSS("animation-name", "none");
  await expect(status).toContainText("Claros is speaking");
  await setLevel("microphone", 0);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("test:audible", { detail: false })),
  );
  await expect(meter).toHaveAttribute("data-source", "microphone");
  await expect(meter).toHaveAttribute("data-level", "0");
  await page.getByRole("button", { name: "Pause microphone" }).click();
  await expect(meter).toBeHidden();
  await expect(page.locator(".answer-mic")).toHaveAccessibleName(
    "Resume microphone",
  );
  await expect(page.locator(".answer-mic > svg")).toHaveCSS(
    "animation-name",
    "none",
  );
});

test("deterministic Realtime replay preserves capture intent, typed continuity, and question drafts", async ({
  page,
}) => {
  await openWorkspace(page);
  const draft = "Plants use light energy to make food.";
  await page.getByRole("textbox", { name: "Your answer" }).fill(draft);

  await page.getByRole("button", { name: "Start speaking" }).click();
  const stopListening = page.getByRole("button", { name: "Stop listening" });
  await expect(stopListening).toBeVisible();
  await expect(
    page.getByLabel("Voice controls").getByRole("status"),
  ).toContainText("Listening");

  await page.getByRole("button", { name: "Pause microphone" }).click();
  await expect(page.getByLabel("Voice controls")).toContainText(
    "Microphone paused",
  );
  await page.getByRole("button", { name: "Resume microphone" }).click();
  await page.getByRole("button", { name: "Mute spoken output" }).click();
  await expect(
    page.getByRole("button", { name: "Unmute spoken output" }),
  ).toBeVisible();
  await stopListening.click();
  const message = page.getByRole("textbox", { name: "Message Claros" });
  await expect(message).toHaveValue("Can you hear me?");
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    draft,
  );
  await page.getByRole("button", { name: "Send to Claros" }).click();
  await expect(page.getByLabel("Conversation with Claros")).toContainText(
    "I heard you",
  );
  await page.locator(".answer-history summary").click();
  await expect(page.getByLabel("Conversation transcript")).toContainText(
    "Can you hear me?",
  );
  await expect(page.getByLabel("Conversation transcript")).toContainText(
    "I heard you",
  );
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeVisible();
  await sendMessage(page, "Go to question 2");
  await expect(
    page.getByRole("heading", { level: 1, name: questionTwo }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    "",
  );
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeVisible();

  await sendMessage(page, "Go to question 1");
  await expect(
    page.getByRole("heading", { level: 1, name: questionOne }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    draft,
  );
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeVisible();
});

test("refresh retains a confirmed answer and restores the reviewed draft only on question two", async ({
  page,
}) => {
  await openWorkspace(page, "");
  const confirmed = "Plants use light energy to make food.";
  const draft = "Sunlight supplies energy for photosynthesis.";
  await enterReview(page, confirmed);
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await page.getByRole("button", { name: "Continue to Question 2" }).click();
  await enterReview(page, draft);

  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: questionTwo }),
  ).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Your answer" });
  await expect(editor).toHaveValue(draft);
  await expect(
    page.getByRole("button", { name: "Use this exact answer" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Review answers" }).click();
  const questions = page.getByRole("list", { name: "Worksheet questions" });
  const first = questions
    .getByRole("listitem")
    .filter({ hasText: questionOne });
  const second = questions
    .getByRole("listitem")
    .filter({ hasText: questionTwo });
  await expect(first).toContainText(confirmed);
  await expect(first).not.toContainText(draft);
  await second.getByRole("button", { name: "Review draft" }).click();
  await expect(editor).toHaveValue(draft);
});

test("disconnect preserves the question-bound draft and hands control to typing", async ({
  page,
}) => {
  await openWorkspace(page, "?replay=disconnect");
  const draft = "Plants need sunlight because my current thought is";
  const completed =
    "Plants need sunlight because it supplies energy for photosynthesis.";
  const candidate = page.getByRole("textbox", { name: "Your answer" });
  await candidate.fill(draft);

  await page.getByRole("button", { name: "Start speaking" }).click();
  await expect(
    page.getByLabel("Voice controls").getByRole("status"),
  ).toContainText("Connection lost");
  await expect(candidate).toHaveValue(draft);
  await page.getByRole("button", { name: "Continue by typing" }).click();
  await expect(candidate).toHaveValue(draft);
  await sendMessage(page, "Go to question 2");
  await expect(
    page.getByRole("heading", { level: 1, name: questionTwo }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Stop listening" }),
  ).toHaveCount(0);
  await sendMessage(page, "Go to question 1");
  await expect(
    page.getByRole("heading", { level: 1, name: questionOne }),
  ).toBeVisible();
  await expect(candidate).toHaveValue(draft);
  await page.getByRole("button", { name: "Start speaking" }).click();
  await expect(
    page.getByLabel("Voice controls").getByRole("status"),
  ).toContainText("Connection lost");
  await page.evaluate(() =>
    history.replaceState({}, "", location.pathname + "?replay=controls"),
  );
  await page.getByRole("button", { name: "Retry voice" }).click();
  await expect(
    page.getByLabel("Voice controls").getByRole("status"),
  ).toContainText("Listening");
  await page.getByRole("button", { name: "Cancel microphone" }).click();
  await expect(
    page.getByRole("button", { name: "Start speaking" }),
  ).toBeVisible();
  await expect(candidate).toHaveValue(draft);
  await candidate.fill(completed);
  await enterReview(page, completed);
});

test("review is exact, stale approval is invalidated by revision, and acknowledgement stays conversational", async ({
  page,
}) => {
  const created = await openWorkspace(page);
  const original =
    "Plants need sunlight because chlorophyll captures energy for photosynthesis.";
  const revision =
    "Plants capture sunlight and use that energy to make glucose during photosynthesis.";
  const confirmationRequests: string[] = [];
  const confirmationStatuses: number[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/confirm")) {
      confirmationRequests.push(request.url());
    }
  });
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      response.url().endsWith("/confirm")
    ) {
      confirmationStatuses.push(response.status());
    }
  });
  await page.getByRole("button", { name: "Start speaking" }).click();
  const firstReviewResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/review"),
  );
  await enterReview(page, original);
  const firstReview = (await (await firstReviewResponse).json()) as {
    version: number;
    review_token: string;
    candidate: { candidate_id: string; candidate_version: number };
  };
  await expect(
    page.getByRole("button", { name: "Stop listening" }),
  ).toHaveCount(0);
  await expect(
    page.getByText(
      /answer (?:fits on the worksheet|will appear on an attached answer page)/i,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await expect(
    page.getByRole("heading", { name: /Answer added/ }),
  ).toBeVisible();
  expect(confirmationRequests).toHaveLength(1);
  await expect(page.getByLabel("Conversation workspace")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Stop listening" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Edit answer" }).click();
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    original,
  );
  const staleAttempt = await page.evaluate(
    async ({ assignmentId, questionId, review }) => {
      // Keep this tab's active epoch valid, so the check specifically exercises
      // the invalidated approval rather than the missing-epoch guard.
      const state = await (
        await fetch(`/api/v2/assignments/${assignmentId}/tutor-state`)
      ).json();
      const response = await fetch(
        `/api/v2/assignments/${assignmentId}/questions/${questionId}/confirm`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            context_epoch: state.context_epoch,
            assignment_version: review.version,
            review_token: review.review_token,
            candidate_id: review.candidate.candidate_id,
            candidate_version: review.candidate.candidate_version,
          }),
        },
      );
      return { status: response.status, body: await response.json() };
    },
    {
      assignmentId: created.assignment_id,
      questionId: created.questions[0].question_id,
      review: firstReview,
    },
  );
  expect(staleAttempt.status).toBe(409);
  expect(staleAttempt.body.error.code).toMatch(/review|version|candidate/iu);
  await expect.poll(() => confirmationStatuses).toEqual([200, 409]);

  await enterReview(page, revision);
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await expect(page.getByText(revision, { exact: true })).toBeVisible();
  expect(confirmationRequests).toHaveLength(3);
  await expect.poll(() => confirmationStatuses).toEqual([200, 409, 200]);
});

test("RT02 never interprets readback or captured phrases as intentional approval", async ({
  page,
}) => {
  await openWorkspace(page);
  const answer = "Plants use sunlight as energy to make their own food.";
  const confirmationRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/confirm")) {
      confirmationRequests.push(request.url());
    }
  });
  await page.getByRole("button", { name: "Start speaking" }).click();
  await expect(
    page.getByRole("button", { name: "Stop listening" }),
  ).toBeVisible();
  await enterReview(page, answer);

  for (const rejected of [
    "okay",
    "Don't use this exact answer",
    "Use this exact answer?",
    "Please use this exact answer",
    "Use this exact answer",
  ]) {
    await page.evaluate((phrase) => {
      window.dispatchEvent(
        new CustomEvent("test:late-final", { detail: phrase }),
      );
    }, rejected);
    await page.getByRole("button", { name: "Hear it" }).click();
    await expect(
      page.getByRole("heading", { name: "Review your exact answer" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Hear it" })).toBeVisible();
    expect(confirmationRequests).toHaveLength(0);
  }

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("test:late-final", { detail: "Use this exact answer!" }),
    );
  });
  await page.getByRole("button", { name: "Hear it" }).click();
  await expect(
    page.getByRole("heading", { name: "Review your exact answer" }),
  ).toBeVisible();
  expect(confirmationRequests).toHaveLength(0);
  await page
    .getByRole("button", { name: "Use this exact answer" })
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: /Answer added/ }),
  ).toBeVisible();
  expect(confirmationRequests).toHaveLength(1);
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  await expect(
    page.getByText("Use this exact answer!", { exact: true }),
  ).not.toBeVisible();
});

test("OpenPDF export contains confirmed answers only and preserves the source", async ({
  page,
}, testInfo) => {
  const created = await openWorkspace(page);
  const confirmed =
    "Plants need sunlight because light provides energy for photosynthesis.";
  const unconfirmed = "This second-question draft must not be published.";
  const sourceBefore = await page.evaluate(async (assignmentId) => {
    const response = await fetch(`/api/v2/assignments/${assignmentId}/source`);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, created.assignment_id);
  expect(
    createHash("sha256").update(Uint8Array.from(sourceBefore)).digest("hex"),
  ).toBe(created.source.sha256);

  await enterReview(page, confirmed);
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await page.getByRole("button", { name: "Continue to Question 2" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: questionTwo }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "Your answer" }).fill(unconfirmed);
  await page.getByRole("link", { name: "Review answers" }).click();
  await expect(
    page.getByRole("heading", { name: "Review answers" }),
  ).toBeVisible();
  await expect(page.locator(".v2-task").getByRole("status")).toContainText(
    "1 of 3 answered. Unanswered questions will stay blank.",
  );

  await page.getByRole("button", { name: "Create PDF" }).click();
  await expect(
    page.getByRole("heading", { name: "Your completed PDF is ready" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Worksheet source context" }),
  ).toContainText(confirmed);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download completed PDF" }).click();
  const download = await downloadPromise;
  const downloadPath = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(downloadPath);
  const bytes = await readFile(downloadPath);
  expect(bytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  const inspected = inspectPdf(downloadPath);
  expect(inspected.warnings).toEqual([]);
  expect(inspected.pageCount).toBeGreaterThanOrEqual(1);
  expect(inspected.text).toContain(confirmed);
  expect(inspected.text).not.toContain(unconfirmed);

  const sourceAfter = await page.evaluate(async (assignmentId) => {
    const response = await fetch(`/api/v2/assignments/${assignmentId}/source`);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, created.assignment_id);
  expect(
    createHash("sha256").update(Uint8Array.from(sourceAfter)).digest("hex"),
  ).toBe(created.source.sha256);
});

test("mobile review keeps exact wording, visible focus and partial export reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openWorkspace(page);
  const answer = "Plants use light.\n  Two spaces.";
  await enterReview(page, answer);
  await expect(
    page.getByRole("heading", { name: "Review your exact answer" }),
  ).toBeFocused();
  await expect(page.locator("blockquote")).toHaveCSS("white-space", "pre-wrap");
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await expect(
    page.getByRole("heading", { name: /Answer added/ }),
  ).toBeFocused();
  await page.getByRole("link", { name: "Review answers" }).click();
  await expect(page.getByRole("button", { name: "Create PDF" })).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBe(0);
});

test("workspace supports keyboard-only review and has no automated axe violations", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWorkspace(page);
  const answer = "Plants use light energy to make glucose.";
  const editor = page.getByRole("textbox", { name: "Your answer" });
  await editor.focus();
  await page.keyboard.insertText(answer);
  const review = page.getByRole("button", { name: "Review answer" });
  await review.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Review your exact answer" }),
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  const confirm = page.getByRole("button", { name: "Use this exact answer" });
  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: /Answer added/ }),
  ).toBeVisible();
});

test("C05 C06 RT03 pending revision needs explicit retention and ending access clears this worksheet", async ({
  page,
}, testInfo) => {
  const created = await openWorkspace(page, "");
  const approved = "The leaves capture energy.";
  const later = "Unapproved edit, invisible in the completed PDF.";
  await enterReview(page, approved);
  await page.getByRole("button", { name: "Use this exact answer" }).click();
  await page.getByRole("button", { name: "Edit answer" }).click();
  await enterReview(page, later);
  const canceled = page.waitForResponse((r) =>
    r.url().endsWith("/tutor-context/cancel"),
  );
  await page.getByRole("button", { name: "Change answer" }).click();
  expect((await canceled).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    later,
  );
  await page.getByRole("link", { name: "Review answers" }).click();
  const create = page.getByRole("button", { name: "Create PDF" });
  await expect(page.getByText(approved, { exact: true })).toBeVisible();
  await expect(page.getByText(later, { exact: true })).toBeVisible();
  await expect(create).toBeDisabled();
  await page
    .getByRole("checkbox", { name: "Use approved version 1 in the PDF" })
    .check();
  await expect(create).toBeEnabled();
  await create.click();
  const waiting = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download completed PDF" }).click();
  const file = await waiting;
  const destination = testInfo.outputPath("retained-approval.pdf");
  await file.saveAs(destination);
  const { text, warnings } = inspectPdf(destination);
  expect(warnings).toEqual([]);
  expect(text).toContain(approved);
  expect(text).not.toContain(later);
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("button", { name: "End worksheet session" }).click();
  await expect(page).toHaveURL("/app");
  expect(
    (
      await page.request.get(`/api/v2/assignments/${created.assignment_id}`)
    ).status(),
  ).toBe(404);
  await expect(page.getByText(later, { exact: true })).toHaveCount(0);
});

test("keeps keyboard focus for replies and hands it to the editor on request", async ({
  page,
}) => {
  await openWorkspace(page, "");
  await page.getByRole("button", { name: "Type", exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message Claros" });
  const draft = page.getByRole("textbox", { name: "Your answer" });
  await message.fill("Can you hear me?");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Send to Claros" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Conversation with Claros")).toContainText(
    "We can keep typing here.",
  );
  await expect(message).toBeFocused();
  await message.fill("I want to write it by myself.");
  await message.press("Control+Enter");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("");
});

test("retries an interrupted deletion and keeps the draft empty after reload", async ({
  page,
}) => {
  await openWorkspace(page, "");
  const draft = page.getByRole("textbox", { name: "Your answer" });
  await draft.fill("Keep this until I clear it.");
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  await page.route(
    "**/clear-draft",
    (route) => route.abort("internetdisconnected"),
    { times: 1 },
  );
  await draft.clear();
  await expect(page.getByText(/Draft not cleared/)).toBeVisible();
  const cleared = page.waitForResponse(
    (r) => r.url().endsWith("/clear-draft") && r.ok(),
  );
  await page.getByRole("button", { name: "Retry save" }).click();
  await cleared;
  await expect(page.getByText(/Only words you approve/)).toBeVisible();
  await page.reload();
  await expect(draft).toHaveValue("");
});

test("keeps writing independent from pausing, restores edits and handles offline revision", async ({
  page,
}) => {
  await openWorkspace(page, "");
  const draft = page.getByRole("textbox", { name: "Your answer" });
  await expect(page.getByText("Name of worksheet")).toBeVisible();
  await expect(
    page.getByText("Photosynthesis and plant cells", { exact: true }),
  ).toBeVisible();
  await draft.fill("Light helps plants.");
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Make it clearer" }),
  ).toHaveCount(0);
  await page.reload();
  await expect(draft).toHaveValue("Light helps plants.");
  await sendMessage(page, "I want to write it myself.");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Light helps plants.");
  await page.getByRole("button", { name: "Review answer" }).click();
  await page.getByRole("button", { name: "Change answer" }).click();
  await draft.fill("Plants use light to make food.");
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(draft).toHaveValue("Plants use light to make food.");
  await page.setViewportSize({ width: 672, height: 335 });
  await draft.focus();
  await expect(
    page.getByRole("heading", { name: questionOne }),
  ).toBeInViewport();
});

test("a checked failure restores the question for a deliberate help retry", async ({
  page,
}) => {
  await openWorkspace(page, "");
  await page.route(
    "**/tutor-turns",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          status: "recovery",
          released_text: "I couldn't check a reply.",
        },
      });
    },
    { times: 1 },
  );
  await sendMessage(page, "Hello,");
  const retry = page.getByRole("button", { name: "Retry message" });
  await expect(retry).toBeVisible();
  const message = page.getByRole("textbox", { name: "Message Claros" });
  await expect(message).toHaveValue("Hello,");
  const request = page.waitForRequest((r) => r.url().endsWith("/tutor-turns"));
  await retry.click();
  expect((await request).postDataJSON()).toMatchObject({
    explicit_intent: "help",
    final_text: "Hello,",
  });
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    "",
  );
});

test("a rate-limited message can be retried once without swallowing a deliberate repeat", async ({
  page,
}) => {
  await openWorkspace(page, "");
  await page.route(
    "**/tutor-turns",
    (route) =>
      route.fulfill({
        status: 429,
        json: {
          error: {
            code: "rate_limit_exceeded",
            message: "Please wait briefly.",
            recoverable: true,
          },
        },
      }),
    { times: 1 },
  );
  await sendMessage(page, "Hello,");
  await expect(page.getByText("Please wait briefly.")).toBeVisible();
  await page.getByRole("button", { name: "Send to Claros" }).click();
  await expect(page.getByLabel("Conversation with Claros")).toContainText(
    "I'm here",
  );
  await page.locator(".answer-history summary").click();
  const rows = page
    .getByLabel("Conversation transcript")
    .getByText("Hello,", { exact: true });
  await expect(rows).toHaveCount(1);
  await sendMessage(page, "That is my answer.");
  await expect(page.getByLabel("Conversation transcript")).toContainText(
    "What would you like your answer to say?",
  );
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    "",
  );
  await sendMessage(page, "Hello,");
  await expect(rows).toHaveCount(2);
});
