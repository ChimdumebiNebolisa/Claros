import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const preflight = process.argv[2] === "--preflight";
if (!preflight && process.argv[2] !== '--hosted') throw Error('Select a run mode');
delete process.env.DEBUG;
delete process.env.PWDEBUG;
const dir = import.meta.dirname;
const root = path.resolve(dir, '../..');
const output = path.join(dir, 'results');
const wav = path.join(dir, 'browser-mic.wav');
const python = 'python';
const origin = 'https://useclaros.tech';
const assignments = "/api/v2/assignments";
const original = "Plants use light energy for making their food.";
const flags = {
  provider_checks_requested: !preflight, synthetic_audio_verified: false,
  worker_capacity_reached: false, worker_rate_limited: false, worker_unavailable: false,
  semantic_rephrase: false, realtime_interaction: false, single_sample: false,
  single_approval: false, single_export: false, no_unexpected_confirmation: true,
  passed: false,
};
let browser, owner, page;
let samplePosts = 0, confirmations = 0, exportsStarted = 0;
let permittedConfirmation = null;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const id = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
function check(key, value) {
  flags[key] = Boolean(value);
  if (!flags[key]) throw new Error("Check failed");
}
async function save() {
  await writeFile(path.join(output, "hosted-check.json"), JSON.stringify(flags, null, 2) + "\n");
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|userprofile|localappdata|appdata|home|temp|tmp|java_home|comspec|pathext|programfiles|programfiles\(x86\)|playwright_browsers_path)$/i.test(key)
));
Object.assign(env, { PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1" });

function button(name) { return page.getByRole("button", { name, exact: true }); }
function heading(name) { return page.getByRole("heading", { name }); }
function editor() { return page.getByRole("textbox", { name: "Proposed answer" }); }
async function clickRequest(name, method, pathname, timeout = 120_000) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => {
      const url = new URL(res.url());
      return url.origin === origin && url.pathname === pathname && res.request().method() === method;
    }, { timeout }),
    button(name).click(),
  ]);
  if (!response.ok()) {
    const code = (await response.json().catch(() => null))?.error?.code;
    flags.worker_capacity_reached ||= code === "demo_capacity";
    flags.worker_rate_limited ||= response.status() === 429 && code !== "demo_capacity";
    flags.worker_unavailable ||= response.status() === 503 && code === "demo_unavailable";
  }
  return response;
}

async function protectedGet(ctx, pathname) {
  const res = await ctx.request.get(pathname, { timeout: 120_000, maxRedirects: 0 });
  if (!res.ok() || !/application\/pdf/i.test(res.headers()["content-type"] || "") ||
      !/no-store/i.test(res.headers()["cache-control"] || "")) throw new Error("Protected read failed");
  return res.body();
}
async function denied(ctx, pathname) {
  const response = await ctx.request.get(pathname, { timeout: 60_000, maxRedirects: 0 });
  return response.status() === 404 && (await response.json()).error?.code === "assignment_not_found";
}
async function isolation(source, download, afterIdle) {
  const outsider = await browser.newContext({ baseURL: origin, serviceWorkers: "block" });
  try {
    const suffix = afterIdle ? "_after_idle" : "";
    check("source_denied_to_other_session" + suffix, await denied(outsider, source));
    check("download_denied_to_other_session" + suffix, await denied(outsider, download));
  } finally {
    await outsider.close();
  }
}

async function checkVoice() {
  let issued = false, exchanged = false;
  const observe = (response) => {
    const url = new URL(response.url());
    if (response.request().method() !== "POST") return;
    if (url.origin === origin && url.pathname === "/api/v2/realtime/client-secret") {
      issued ||= response.status() === 200;
    }
    if (url.origin === "https://api.openai.com" && url.pathname === "/v1/realtime/calls") {
      exchanged ||= response.ok();
    }
  };
  page.on("response", observe);
  try {
    await button("Start speaking").click();
    const captions = page.getByRole("region", { name: "Live captions" });
    await captions.locator("p").filter({ has: page.getByText("You", { exact: true }) })
      .filter({ hasText: /short hint.*sunlight/i }).waitFor({ timeout: 45_000 });
    flags.student_caption_matched = true;
    await captions.locator("p").filter({ has: page.getByText("Claros", { exact: true }) })
      .locator("span").filter({ hasText: /\w{4,}/ }).waitFor({ timeout: 30_000 });
    flags.assistant_caption_received = true;
    {
      check("realtime_credential_issued", issued);
      check("realtime_call_connected", exchanged);
      await page.waitForFunction(async () => {
        for (const peer of window.__checkedPeers) {
          if (peer.connectionState !== "connected" && !["connected", "completed"].includes(peer.iceConnectionState)) continue;
          let incoming = false, outgoing = false;
          for (const row of (await peer.getStats()).values()) {
            if ((row.kind ?? row.mediaType) !== "audio") continue;
            if (row.type === "inbound-rtp" && row.packetsReceived > 0 && row.totalAudioEnergy > 0) incoming = true;
            if (row.type === "outbound-rtp" && row.packetsSent > 0) outgoing = true;
          }
          if (incoming && outgoing) return true;
        }
        return false;
      }, null, { polling: 250, timeout: 15_000 });
      flags.webrtc_two_way_audio = true;
    }
    await button("Stop listening").click({ timeout: 8_000 });
    await button("Start speaking").waitFor({ timeout: 8_000 });
    flags.realtime_interaction = true;
  } finally {
    page.off("response", observe);
    // Dispose every voice connection even if the provider or microphone failed.
    await page.reload({ waitUntil: "domcontentloaded" });
  }
}

async function checkReview(endpoint, buttonName, questionId) {
  const review = await clickRequest(buttonName, "POST", endpoint + "/review");
  if (!review.ok()) throw new Error("Exact review unavailable");
  const data = await review.json();
  await heading("Review your exact answer").waitFor();
  const shown = await page.locator("blockquote").textContent();
  if (shown !== original || data.question_id !== questionId ||
      data.candidate?.question_id !== questionId || data.candidate.text !== original ||
      confirmations !== 0 || !id(data.candidate.candidate_id)) throw new Error("Review mismatch");
  return {
    id: data.candidate.candidate_id, version: data.candidate.candidate_version, placement: data.placement,
  };
}

import { request } from 'playwright';
const expected={
  "entry": "/assets/index-G5NEQfOn.js",
  "style": "/assets/index-DQW84FAC.css",
  "assets": {
    "/assets/openai-realtime-adapter-VNGdgg64.js": "4fbe8df3fef8118a10887788f4faa7312c5728a39dea9260f05cd62ab45a25ba",
    "/assets/WorkspaceShell-BHuPLfw2.js": "3e3ac538e01230ae60a3ea1a6463066be030d2ad6c4701a11e0649958459261d",
    "/app": "1d50842be61f6c2af862bcbb84eb8a4b1bb5a9cf7b6fd52ccafed2e10e198971",
    "/": "1d50842be61f6c2af862bcbb84eb8a4b1bb5a9cf7b6fd52ccafed2e10e198971",
    "/assets/WorkspaceShell-CM5Jy1of.css": "d4a7a462cee0db9d96e39bad5e5dd3cb1998d674ac6bfc16f22ddb93b8569502",
    "/assets/index-G5NEQfOn.js": "f6157a5b7abec2d7984c94fcadda6d106360efee75c2be5a13f5678016f7c4a2",
    "/assets/index-DQW84FAC.css": "9db3ddabb90c6f5c6941a5046ed481b4e1041950332e29a8414a8eb835db9883"
  }
};
function must(x,label){if(!x) throw Error(label)}
async function verifyRelease(phase){
 const client=await request.newContext({baseURL:origin,extraHTTPHeaders:{'Cache-Control':'no-cache'}});
 const verified={};
 try{
  for(const [route,digest] of Object.entries(expected.assets)){
   const res=await client.get(route,{maxRedirects:0,timeout:30000});
   must(res.status()===200,'failed to load '+route);
   const hash=createHash('sha256').update(await res.body()).digest('hex');
   must(digest===hash,'asset mismatch '+route);
   verified[route]=hash;
  }
  const health=await client.get('/health',{maxRedirects:0});
  const state=await health.json();
  must(health.status()===200 && state.status==='ok' && state.layer==='edge','edge health');
 }finally{await client.dispose();}
 await writeFile(path.join(output,phase+'.json'),JSON.stringify({at:new Date().toISOString(),verified},null,2));
}
async function verifyBrowser(page){
 const paths=await page.locator('script[type=module][src],link[rel=stylesheet]').evaluateAll(els=>els.map(el=>el.getAttribute('src')??el.getAttribute('href')));
 must(paths.includes(expected.entry) && paths.includes(expected.style),'browser has stale entry assets');
 return true;
}


async function run() {
  await mkdir(output, { recursive: true });
  await save();
  check("synthetic_audio_verified", hash(await readFile(wav)) ===
    "f67b657518586adae22ebe122abe45cda3329f06d81a8891f5c6512844b5628c");
  check("pdf_tools_ready", spawnSync(python, ["-I", "-B", "-c", "import pikepdf, pypdf"], {
    env, windowsHide: true, stdio: "ignore",
  }).status === 0);
  if (!preflight) {
    const time = Date.now();
    check('reset_reached', time >= Date.parse('2026-12-18T00:01:00Z') && time < Date.parse('2026-12-18T01:00:00Z'));
  }
  await verifyRelease(preflight ? "preflight" : "before-test");
  flags.assets_verified = true;
  await save();
  const { chromium } = await import("playwright");
  browser = await chromium.launch({
    env, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
      "--use-file-for-fake-audio-capture=" + wav + "%noloop", "--autoplay-policy=no-user-gesture-required",
      "--disable-background-networking"],
  });
  owner = await browser.newContext({
    baseURL: origin, viewport: { width: 1440, height: 1000 },
    serviceWorkers: "block", acceptDownloads: true,
  });
  await owner.grantPermissions(["microphone"], { origin });
  flags.synthetic_browser_started = true;
  await owner.route("**/*", (route) => {
    const req = route.request(), url = new URL(req.url());
    if (preflight && (url.pathname.startsWith("/api/") || req.method() !== "GET" || url.origin !== origin)) {
      flags.preflight_blocked_request = true;
      return route.abort();
    }
    if (url.origin !== origin) {
      if (url.origin === "https://api.openai.com" && url.pathname === "/v1/realtime/calls") {
        return route.continue();
      }
      return route.abort();
    }
    if (req.method() === "POST") {
      if (url.pathname === assignments && ++samplePosts > 1) return route.abort();
      if (url.pathname.endsWith("/confirm")) {
        confirmations += 1;
        if (url.pathname !== permittedConfirmation || confirmations !== 1) {
          flags.no_unexpected_confirmation = false;
          return route.abort();
        }
      }
      if (url.pathname.endsWith("/exports") && ++exportsStarted > 1) return route.abort();
    }
    return route.continue();
  });
  await owner.addInitScript(() => {
    const Native = window.RTCPeerConnection;
    window.__checkedPeers = [];
    window.RTCPeerConnection = class extends Native {
      constructor(...args) { super(...args); window.__checkedPeers.push(this); }
    };
  });
  page = await owner.newPage();
  page.on("pageerror", () => { flags.page_exception = true; });
  page.on("response", (response) => {
    if (!response.ok() && response.request().resourceType() === "script") flags.bundle_load_failure = true;
  });
  page.setDefaultTimeout(35_000);
  const entry = await page.goto("/app", { waitUntil: "domcontentloaded" });
  check("workspace_route_ok", entry.ok());
  await save();
  await button("Try the biology sample").waitFor();
  flags.workspace_opened = true;
  check("browser_build_matches", await verifyBrowser(page));
  if (preflight) return;
  const mapped = await clickRequest("Try the biology sample", "POST", assignments, 160_000);
  check("sample_created_from_ui", mapped.status() === 201 && samplePosts === 1);
  const sheet = await mapped.json();
  check("biology_mapping", sheet.status === "ready" && sheet.question_count === 3 &&
    sheet.questions?.length === 3 && id(sheet.assignment_id) && id(sheet.questions[0].question_id) &&
    /sunlight/i.test(sheet.questions[0].prompt));
  const assigned = assignments + "/" + sheet.assignment_id;
  const source = assigned + "/source";
  const questionId = sheet.questions[0].question_id;
  const question = assigned + "/questions/" + questionId;
  await heading("Check your questions.").waitFor();
  const accepted = await clickRequest("Looks right. Start", "PATCH", assigned + "/question-setup");
  check("setup_verified", accepted.ok() && (await accepted.json()).verified);
  await editor().waitFor();
  check("owner_cookie_protected", (await owner.cookies(origin)).some((cookie) =>
    cookie.name === "claros_owner" && cookie.httpOnly && cookie.sameSite === "Lax" && cookie.secure));
  const before = await protectedGet(owner, source);
  check("source_matches_upload", hash(before) === sheet.source.sha256 && before.length === sheet.source.size_bytes);
  await save();

  // Continue the independent typed flow even when a provider is unavailable.
  try { await checkVoice(); } catch { flags.realtime_interaction = false; }
  await save();
  await editor().fill(original);
  try {
    const response = await clickRequest("Make it clearer", "POST", question + "/rephrase", 90_000);
    if (!response.ok()) throw new Error("Rephrase unavailable");
    const result = await response.json();
    check("wording_original_preserved", result.original?.text === original &&
      result.original?.question_id === questionId && result.suggestion?.question_id === questionId &&
      result.factual_delta_safe && result.suggestion?.text?.trim().length > 0);
    await heading("Choose the wording you want").waitFor();
    await checkReview(question, "Keep my wording", questionId);
    flags.semantic_rephrase = true;
  } catch { flags.semantic_rephrase = false; }
  await save();

  await page.reload({ waitUntil: "domcontentloaded" });
  await editor().waitFor();
  flags.draft_restored_exactly = (await editor().inputValue()) === original;
  if (!flags.draft_restored_exactly) await editor().fill(original);
  const reviewed = await checkReview(question, "Review answer", questionId);
  flags.exact_review_before_approval = true;
  permittedConfirmation = question + "/confirm";
  const confirmed = await clickRequest("Use this exact answer", "POST", permittedConfirmation);
  permittedConfirmation = null;
  check("approval_accepted", confirmed.ok());
  const { confirmed_answer: answer, replayed } = await confirmed.json();
  check("only_reviewed_text_approved", !replayed && answer?.question_id === questionId &&
    answer.candidate_id === reviewed.id && answer.candidate_version === reviewed.version &&
    answer.placement === reviewed.placement && answer.exact_text === original);
  await heading(/Answer added/).waitFor();
  await page.getByRole("link", { name: "Review answers" }).click();
  await heading("Review answers").waitFor();
  await page.getByText(original, { exact: true }).first().waitFor();
  flags.review_shows_approval = true;
  await save();
  const exported = await clickRequest("Download completed PDF", "POST", assigned + "/exports", 150_000);
  check("export_requested", exported.ok());
  const exportId = (await exported.json()).export_id;
  const downloadPath = assigned + "/exports/" + exportId + "/download";
  const link = page.getByRole("link", { name: "Download completed PDF" });
  await link.waitFor({ timeout: 100_000 });
  const href = new URL(await link.getAttribute("href"), origin);
  check("download_origin_validated", id(exportId) && href.href === origin + downloadPath);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 90_000 }),
    link.click(),
  ]);
  const filename = await download.path();
  const downloaded = await readFile(filename);
  check("browser_download", downloaded.subarray(0, 5).toString() === "%PDF-" && !before.equals(downloaded));
  const verify = spawnSync(python, ["-I", "-B", path.join(root, "tests/e2e-gate3/support/verify_pdf.py"), filename], {
    cwd: output, env, encoding: "utf8", windowsHide: true, timeout: 25_000,
  });
  check("pdf_reopened", verify.status === 0);
  const parsed = JSON.parse(verify.stdout);
  check("approved_text_in_pdf", parsed.warnings.length === 0 && parsed.pageCount >= sheet.source.page_count &&
    parsed.text.replace(/\s+/g, " ").includes(original));
  {
    const pdf = path.join(output, "hosted-approved.pdf");
    await writeFile(pdf, downloaded);
    check("synthetic_pdf_saved", downloaded.equals(await readFile(pdf)));
  }
  await page.close();
  await save();
  await isolation(source, downloadPath, false);
  {
    await sleep(95_000);
    flags.owner_idle_wait_completed = true;
  }
  check("source_unchanged_after_idle", before.equals(await protectedGet(owner, source)));
  check("download_identical_after_idle", downloaded.equals(await protectedGet(owner, downloadPath)));
  const restored = await owner.request.get(assigned, { timeout: 90_000, maxRedirects: 0 });
  const answers = (await restored.json()).questions?.filter((q) => q.confirmed_answer);
  check("only_approved_answer_recovered", restored.ok() && answers?.length === 1 &&
    answers[0].question_id === questionId && answers[0].confirmed_answer.exact_text === original);
  await isolation(source, downloadPath, true);
  {
    await verifyRelease("after-test");
    flags.assets_reverified = true;
  }
  flags.workflow_complete = true;
}

try {
  await run();
} catch {
  flags.workflow_complete = false;
} finally {
  await browser?.close().catch(() => {});

  flags.single_sample = samplePosts === 1;
  flags.single_approval = confirmations === 1;
  flags.single_export = exportsStarted === 1;
  flags.passed = flags.workflow_complete && flags.semantic_rephrase && flags.realtime_interaction &&
    flags.draft_restored_exactly && flags.single_sample && flags.single_approval &&
    flags.single_export && flags.no_unexpected_confirmation;
  if (preflight) {
    flags.passed = Boolean(flags.workspace_opened && flags.assets_verified && flags.browser_build_matches &&
      !flags.preflight_blocked_request && !samplePosts && !confirmations && !exportsStarted && !flags.page_exception);
    flags.preflight_only = true;
    flags.provider_checks_requested = false;
  }
  if (flags.page_exception || flags.bundle_load_failure) flags.passed = false;
  await save().catch(() => { flags.passed = false; });
  console.log(JSON.stringify(flags));
  process.exitCode = flags.passed ? 0 : 1;
}

