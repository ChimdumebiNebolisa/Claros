// Local-only synthetic test of production playback. Instrument native calls
// without replacing a renderer, simulating events or opening a microphone.
import { chromium, expect } from "@playwright/test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
const [origin, output, channel] = process.argv.slice(2);
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
  !["chrome", "msedge"].includes(channel)
)
  throw Error("Local only");
const log = (row) =>
  appendFileSync(join(output, "events.jsonl"), JSON.stringify(row) + "\n");
const browser = await chromium.launch({ channel, headless: true });
const context = await browser.newContext({
  viewport: { width: 1250, height: 920 },
});
const page = await context.newPage();
const button = (name) =>
  page.getByRole("button", { name, exact: true }).first();
const message = page.getByRole("textbox", { name: "Message Claros" });
const editor = page.getByRole("textbox", { name: "Your answer" });
const options = page
  .getByText("Read aloud and speaking speed", { exact: true })
  .first();
const voice = page
  .getByRole("combobox", { name: "Voice", exact: true })
  .first();
const read = page.getByLabel("Read replies to typed messages aloud").first();
const exact = "It did not increase by 3.5 kg.";
const errors = [];
page.on("pageerror", (e) => errors.push(e.name));
page.on("response", (r) => {
  if (r.url().endsWith(".pcm")) log({ pack: r.status() });
});
page.setDefaultTimeout(18000);
await page.addInitScript(() => {
  window.renders = [];
  window.stopped = [];
  let start;
  document.addEventListener(
    "click",
    () => {
      start = performance.now();
    },
    true,
  );
  const mark = (kind, props = {}) =>
    window.renders.push({ kind, ms: performance.now() - start, ...props });
  const speak = SpeechSynthesis.prototype.speak;
  SpeechSynthesis.prototype.speak = function (u) {
    u.addEventListener("start", () =>
      mark("device", { voice: u.voice?.name, text: u.text, rate: u.rate }),
    );
    return speak.call(this, u);
  };
  const play = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    mark("marin", {
      duration: this.buffer.duration,
      rate: this.buffer.sampleRate,
    });
    const ctx = this.context;
    ctx.addEventListener("statechange", () => {
      if (ctx.state === "closed")
        window.stopped.push(performance.now() - start);
    });
    // Only the synthetic tutor source goes to this silent parallel analyser.
    const tap = ctx.createScriptProcessor(2048, 1, 1);
    this.connect(tap);
    tap.connect(ctx.destination);
    window.graph = [];
    window.rate = ctx.sampleRate;
    tap.onaudioprocess = (e) => {
      const signal = e.inputBuffer.getChannelData(0);
      if (!window.graph.length && signal.some((x) => Math.abs(x) > 0.005)) {
        window.renders.at(-1).graphMs = performance.now() - start;
      }
      if (window.graph.length || signal.some((x) => Math.abs(x) > 0.005))
        window.graph.push(...signal);
    };
    return play.apply(this, args);
  };
});
const reset = async () =>
  page.evaluate(() => {
    window.renders = [];
    window.stopped = [];
  });
// Compare the amplitude envelopes, allowing a small alignment shift for
// resampling. A clipped first word can pass source and transcript checks.
function checkGreeting(graph) {
  const pack = readFileSync("src/v2/realtime/marin.pcm");
  const [entry] = JSON.parse(
    readFileSync("src/v2/realtime/marin.json", "utf8"),
  );
  const envelope = (samples, rate) => {
    const values = [];
    for (let i = 0; i < samples.length - rate / 100; i += rate / 100) {
      let total = 0;
      for (let j = Math.floor(i); j < Math.floor(i + rate / 100); j++)
        total += samples[j] ** 2;
      values.push(Math.sqrt(total));
    }
    return values;
  };
  const input = envelope(
    new Int16Array(
      pack.buffer,
      pack.byteOffset + entry.start,
      entry.length / 2,
    ),
    24000,
  );
  const actual = envelope(graph.audio, graph.rate);
  let best = 0;
  for (let shift = -5; shift <= 5; shift++) {
    let product = 0;
    for (let i = 0; i < input.length; i++)
      product += input[i] * (actual[i + shift] ?? 0);
    best = Math.max(
      best,
      product /
        Math.sqrt(
          input.reduce((s, v) => s + v * v, 0) *
            actual.reduce((s, v) => s + v * v, 0),
        ),
    );
  }
  log({ duration: graph.audio.length / graph.rate, envelopeCorrelation: best });
  expect(best).toBeGreaterThan(0.95);
  expect(Math.abs(actual.length - input.length)).toBeLessThan(10);
}
async function onset(tag, expected) {
  await page.waitForFunction(() => window.renders.length);
  const [r] = await page.evaluate(() => window.renders);
  if (r.kind === "marin")
    await page.waitForFunction(() => window.renders[0]?.graphMs);
  const results = await page.evaluate(() => window.renders);
  log({ tag, ...results[0] });
  expect(results).toHaveLength(1);
  expect(r.kind).toBe(expected);
  return r;
}
async function send(text) {
  await reset();
  await message.fill(text);
  const done = page.waitForResponse((r) => r.url().endsWith("/tutor-turns"));
  await button("Send to Claros").click();
  const response = await done;
  const result = await response.json();
  log({
    input: text,
    http: response.status(),
    text: result.released_text,
    action: result.action,
    status: result.status,
  });
  expect(response.ok()).toBe(true);
  return result;
}
async function interrupt() {
  await button("Interrupt Claros").click();
  await page.waitForFunction(
    () => !speechSynthesis.speaking && !speechSynthesis.pending,
  );
  await button("Interrupt Claros").waitFor({ state: "hidden" });
}
async function start() {
  await page.goto(origin + "/app");
  await page
    .getByLabel("Choose a PDF worksheet")
    .setInputFiles("public/fixtures/claros-biology-short-answer.pdf");
  await button("Looks right. Start").click({ timeout: 60000 });
  await message.waitFor();
  await options.click();
  await page.waitForFunction(() =>
    speechSynthesis
      .getVoices()
      .some((v) => v.localService && v.lang.startsWith("en")),
  );
}
log({ channel, version: browser.version(), synthetic: true });
try {
  await start();
  const baseline = process.argv[5] === "--baseline";
  await expect(read).toHaveCount(baseline ? 0 : 1);
  for (let i = 0; i < 4; i++) {
    await reset();
    await button("Read question").click();
    await onset("question", "device");
    await interrupt();
  }
  if (!baseline) {
    await send("Hello");
    await expect(page.getByLabel("Conversation with Claros")).toContainText(
      "Hi, I'm here.",
    );
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.renders)).toHaveLength(0);
    log({ optIn: "silent" });
    await read.check();
    await page.screenshot({
      path: join(output, "settings.png"),
      fullPage: true,
    });
    const a11y = await new AxeBuilder({ page })
      .include("details[open]")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    log({ readbackViolations: a11y.violations.map((v) => v.id) });
    expect(a11y.violations).toHaveLength(0);
    for (const mode of ["", "local", "", "local", "", "local", ""]) {
      await voice.selectOption(mode);
      const result = await send("Hi");
      const rendered = await onset("greeting", mode ? "device" : "marin");
      if (mode) expect(rendered.text).toBe(result.released_text);
      else if (!(await page.evaluate(() => window.heardGreeting))) {
        await page.evaluate(() => (window.heardGreeting = true));
        await button("Interrupt Claros").waitFor({ state: "hidden" });
        const graph = await page.evaluate(() => ({
          rate: window.rate,
          audio: window.graph.map((x) =>
            Math.max(-32768, Math.min(32767, Math.round(x * 32768))),
          ),
        }));
        writeFileSync(
          join(output, "rendered-" + graph.rate + ".pcm"),
          Buffer.from(Int16Array.from(graph.audio).buffer),
        );
        checkGreeting(graph);
        continue;
      }
      await interrupt();
      if (!mode) {
        await page.waitForFunction(() => window.stopped.length);
        log({ cancelToClosed: await page.evaluate(() => window.stopped[0]) });
      }
    }
    for (const text of [
      "Can you hear me?",
      "You misunderstood me",
      "This is frustrating",
      "I will type instead",
    ]) {
      await send(text);
      await onset("conversation", "marin");
      await message.fill("Actually, wait");
      await page.waitForFunction(() => window.stopped.length);
      await button("Interrupt Claros").waitFor({ state: "hidden" });
      log({ typedInterruption: true });
    }
    const recovery = await send("Could you give me an analogy?");
    const local = await onset("unavailable model", "device");
    expect(local.text).toBe(recovery.released_text);
    await interrupt();
  }
  await editor.fill(exact);
  await reset();
  await button("Review answer").click();
  await button("Hear it").click();
  const readback = await onset("exact", "device");
  expect(readback.text).toBe("Answer under review. " + exact);
  await expect(button("Use this exact answer")).toBeVisible();
  await page.waitForFunction(
    () => !speechSynthesis.speaking && !speechSynthesis.pending,
  );
  await button("Use this exact answer").click();
  await expect(
    page.getByRole("link", { name: "Review answers" }),
  ).toBeVisible();
  log({ approval: "explicit", baseline, errors });
  if (!baseline) {
    // New page, no in-memory clip. Failures exercise the real local renderer.
    await start();
    await read.check();
    const pack = readFileSync("src/v2/realtime/marin.pcm");
    const entries = JSON.parse(
      readFileSync("src/v2/realtime/marin.json", "utf8"),
    );
    // Wrong words at the right offset, preserving file size and HTTP status.
    const swapped = Buffer.from(pack);
    pack.copy(
      swapped,
      0,
      entries[1].start,
      entries[1].start + entries[0].length,
    );
    for (const test of ["swapped", "offline", "timeout", "cancel", "mute"]) {
      let requested;
      const intercepted = new Promise((resolve) => {
        requested = resolve;
      });
      await page.route(
        "**/*.pcm",
        async (route) => {
          requested();
          if (test === "offline") return route.abort();
          if (test !== "swapped") await new Promise((r) => setTimeout(r, 1900));
          await route
            .fulfill({
              body: test === "swapped" ? swapped : pack,
              status: 200,
              contentType: "application/octet-stream",
            })
            .catch(() => {});
        },
        { times: 1 },
      );
      const result = await send("Hi");
      await Promise.race([
        intercepted,
        page.waitForTimeout(4000).then(() => {
          throw Error("Missing clip request");
        }),
      ]);
      if (test === "cancel" || test === "mute") {
        await button(
          test === "cancel" ? "Cancel playback" : "Mute spoken output",
        ).click();
        await page.waitForTimeout(2200);
        expect(await page.evaluate(() => window.renders)).toHaveLength(0);
        log({ test, silent: true });
      } else {
        const local = await onset(test, "device");
        expect(local.text).toBe(result.released_text);
        await interrupt();
      }
    }
  }
  expect(errors).toEqual([]);
} catch (e) {
  log({
    failure: e.message.slice(0, 300),
    errors,
    renders: await page.evaluate(() => window.renders),
  });
  await page.screenshot({ path: join(output, "failure.png"), fullPage: true });
  throw e;
} finally {
  await browser.close();
}
