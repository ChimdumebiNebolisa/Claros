// No provider or simulated speech interface. Physical sound measurements are separate.
import { chromium, expect } from "@playwright/test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const [origin, output, channel] = process.argv.slice(2);
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
  !["chrome", "msedge"].includes(channel)
)
  throw Error("Unexpected target");
const browser = await chromium.launch({ channel, headless: true });
const page = await browser.newPage({ viewport: { width: 1250, height: 920 } });
const log = (data) =>
  appendFileSync(join(output, "events.jsonl"), JSON.stringify(data) + "\n");
const button = (name) =>
  page.getByRole("button", { name, exact: true }).first();
const state = () =>
  page.evaluate(() => ({
    speaking: speechSynthesis.speaking,
    pending: speechSynthesis.pending,
    ms: performance.now(),
  }));
log({
  channel,
  version: browser.version(),
  measurement: "Local synthesis events only. No microphone or recorded sound.",
});
try {
  await page.goto(origin + "/app");
  await page
    .getByLabel("Choose a PDF worksheet")
    .setInputFiles("public/fixtures/claros-biology-short-answer.pdf");
  await button("Looks right. Start").click({ timeout: 60000 });
  const editor = page.getByRole("textbox", { name: "Your answer" });
  const exact = "It did not increase by 3.5 kg.";
  await editor.fill(exact);
  await page
    .getByText("Read aloud and speaking speed", { exact: true })
    .first()
    .click();
  await page.waitForFunction(() =>
    speechSynthesis
      .getVoices()
      .some((v) => v.localService && v.lang.startsWith("en")),
  );
  await page.getByRole("combobox", { name: /Speed/i }).first().selectOption("0.65");
  log({ event: "before", ...(await state()) });
  await button("Read question").click();
  await button("Interrupt Claros").waitFor({ timeout: 15000 });
  log({ event: "question", ...(await state()) });
  await page.screenshot({ path: join(output, "speaking.png"), fullPage: true });
  log({ event: "interrupt requested", ...(await state()) });
  await button("Interrupt Claros").click({ timeout: 7000 });
  await page.waitForFunction(
    () => !speechSynthesis.speaking && !speechSynthesis.pending,
  );
  log({ event: "canceled", ...(await state()) });
  await expect(editor).toHaveValue(exact);
  await page.getByRole("combobox", { name: /Speed/i }).first().selectOption("1");
  await button("Spell it").click();
  await page.waitForFunction(() => speechSynthesis.speaking);
  log({ event: "spell", ...(await state()) });
  await page.waitForFunction(
    () => !speechSynthesis.speaking && !speechSynthesis.pending,
  );
  log({ event: "finished", ...(await state()) });
  await expect(editor).toHaveValue(exact);
} catch (e) {
  log({ event: "failed", name: e.name, ...(await state()) });
  await page.screenshot({ path: join(output, "failure.png"), fullPage: true });
  throw e;
} finally {
  await browser.close();
}
