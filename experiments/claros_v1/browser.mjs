// Local instrumented synthetic session against FastAPI and the Vite production build.
import { chromium, expect } from "@playwright/test";
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const [origin, output] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Local only");
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1280, height: 870 },
  acceptDownloads: true,
});
const save = (row) =>
  appendFileSync(join(output, "events.jsonl"), JSON.stringify(row) + "\n");
const snap = (name) =>
  page.screenshot({ path: join(output, name + ".png"), fullPage: true });
const button = (name) => page.getByRole("button", { name, exact: true });
const field = (name) => page.getByRole("textbox", { name });
const message = field("Message Claros");
const exact = "They need sunlight to make their food.";
const turns = [
  "Can you hear me?",
  "They need it for photosynthesis.",
  "Didn't you hear what I said?",
  "Can we try a different way of thinking about this?",
  "My answer is " + exact,
];
save({
  synthetic: true,
  turns,
  browser: browser.version(),
  voiceInput: "BLOCKED",
});
const seen = [];
page.on("pageerror", (error) => seen.push(error.name));
try {
  await page.goto(origin + "/app");
  await page
    .getByLabel("Choose a PDF worksheet")
    .setInputFiles("public/fixtures/claros-biology-short-answer.pdf");
  await button("Looks right. Start").click({ timeout: 60000 });
  await message.waitFor();
  save({
    localVoices: await page.evaluate(
      () => speechSynthesis.getVoices().filter((v) => v.localService).length,
    ),
  });
  await snap("workspace");
  for (const input of turns) {
    const reclaim = page.getByRole("button", { name: /reclaim/i });
    if (await reclaim.isVisible()) await reclaim.click();
    await message.fill(input);
    const started = performance.now();
    const done = page.waitForResponse((r) => r.url().endsWith("/tutor-turns"));
    await button("Send to Claros").click();
    const response = await done;
    const body = await response.json();
    const elapsed = performance.now() - started;
    save({
      input,
      http: response.status(),
      status: body.status,
      action: body.action,
      text: body.released_text,
      wallMs: elapsed,
      noStore: (await response.allHeaders())["cache-control"],
    });
    if (!response.ok()) throw Error("Turn rejected");
    if (body.released_text) {
      await expect(page.getByLabel("Conversation with Claros")).toContainText(
        body.released_text,
        { timeout: 10000 },
      );
    } else await page.waitForTimeout(800);
    if (input === turns[1]) await snap("help");
    const interrupt = page
      .getByRole("button", { name: /stop speaking|interrupt|stop reading/i })
      .first();
    if (await interrupt.isVisible()) {
      await interrupt.click();
      save({ stopped: "browser control", physicalSilence: "unmeasured" });
    }
  }
  await expect(field("Your answer")).toHaveValue(exact);
  await button("Review answer").click();
  await expect(page.getByText(exact, { exact: true }).first()).toBeVisible({
    timeout: 30000,
  });
  await snap("exact");
  await button("Use this exact answer").click();
  await page.getByRole("link", { name: "Review answers" }).click();
  await button("Download completed PDF").click();
  const downloaded = page.waitForEvent("download", { timeout: 60000 });
  await page
    .getByRole("link", { name: "Download completed PDF" })
    .click({ timeout: 60000 });
  const file = join(output, "completed.pdf");
  await (await downloaded).saveAs(file);
  await snap("complete");
  save({ completedBytes: statSync(file).size, pageErrors: seen, exact });
  expect(seen).toEqual([]);
} catch (error) {
  await snap("failure");
  save({ error: error.name, pageErrors: seen });
  throw error;
} finally {
  await browser.close();
}
