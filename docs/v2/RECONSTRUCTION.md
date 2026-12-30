# Claros local reconstruction

The build remains **IMPLEMENTED_UNVERIFIED**. Earlier live development runs produced false mathematical feedback and a likely disclosure in an analogy. The supplied v1.0 contract, architecture, evaluation protocol and RT01–22 amendment govern this change. Use [the public harness](../../experiments/claros_v1/README.md). Earlier V2.1 studies are historical.

## Reproduce the workspace

Use a separate clean checkout of parent f9b8ed6eef4a461015e70340c205f2a4900e64df. Verify the delivered SHA256SUMS. Apply candidate.patch once. It includes the initial worktree changes. For the starting baseline alone use baseline/changes.patch instead and restore its two untracked files to the paths in baseline/status.txt. Keep the original checkout intact.

Reference versions are Python 3.11.9, Node 22.22.0, qpdf 12.3.2, JDK 21 and Maven 3.9.11. Use the [qpdf setup](../../README.md#run-locally) and set CLAROS_TEST_QPDF_PATH to the absolute executable. Use the pinned Python requirements and npm lockfile. Run these checks serially on a memory-constrained machine. An unexpected skip is a gap.

~~~powershell
git apply --check C:/path/to/candidate.patch
git apply C:/path/to/candidate.patch
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
$env:PYTHONUTF8 = "1"
$env:CLAROS_SEMANTIC_ENGINE = "current"
$env:CLAROS_REALTIME_ENGINE = "current"
$env:STORYBOOK_DISABLE_TELEMETRY = "1"
python -m pip install --require-hashes -r requirements-dev.txt
npm ci
npm run build:openpdf
npx playwright install chromium
python -m ruff check backend
python -m pytest backend/tests -q --durations=20 --tb=short
node --test deploy/cloudflare/tests/router.test.mjs
npm run check:api
npm run check:dependencies
npm run format
npm run lint
npm run typecheck
npm test -- --maxWorkers=1
npm run test:storybook
npm run build
npm run check:bundles
npm run test:e2e
npm run test:e2e:gate3
npm start
~~~

Open /app on the loopback server. Use synthetic worksheets. The evaluation README gives separate commands for public fixtures, controls, schedules and scoring.

## Authority and migration

Routes are relative to /api/v2/assignments/{assignment_id} except /api/v2/realtime/client-secret. See backend/openapi.json and the Cloudflare route allowlist.

| Surface | Current authority |
| --- | --- |
| Question setup and geometry | Existing owned assignment, physical document, source generation and public version. No model or speech event supplies placement. |
| GET tutor-state and POST questions/{id}/tutor-context | Read current versions. Claim a single assignment context by conditional write. Reclaim after another tab takes over. |
| POST questions/{id}/tutor-turns | One typed or final transcript event. Replayed IDs must bind the original scoped request. Only authenticated transient learner text can back an echo. Checked, committed academic segments inform future releases. |
| POST questions/{id}/tutor-context/cancel and tutor-session/end | Cancel pending work or the current review. End revokes access. Existing expiry and cleanup still apply. |
| Old guidance and rephrase generation | Retired with HTTP 410 after applicable ownership and state checks. No browser tools can authorize a mutation. Explicit rephrasing uses a checked turn and separate selection. |
| Candidates, review, confirm and answer revision | Direct editing remains available at the conversation limit. Only an exact snapshot and current token can confirm. Repeated confirmation returns its existing receipt. |
| Export and download | Pending changes require explicit retention of earlier approvals. Only approved answers reach a derivative. The source remains immutable. |
| Realtime client-secret | Disabled until verified transcription-only scope and a current owned context are present. No worksheet, draft or instructions go into credential creation. The phrase alone cannot establish intentional confirmation. |

Drain old workers before any switch. Older v2 assignments have unknown exposure. Never invent missing dialogue or copy raw content. The next compatible CAS writes schema 3, writer epoch 1. Analysis, export and document writes share one manifest generation. Preserve the latest generation, original and derivative object references, approvals, existing expiry and signing keys. Do not mix v2 and v3 writers.

For safe disable set CLAROS_TUTORING_ENABLED=false and CLAROS_TRANSCRIPTION_SCOPE_VERIFIED=false. Keep the compatible reader and writer. Set both provider engines to current for an offline installation. Restart locally and verify a typed edit, exact approval and derivative export. Do not restore a v2 writer or an older ledger over newer exposure. When versions disagree, pause writes and reconcile the newest valid manifest. No deployment is authorized.

## Trial controls

Separate OpenAI Responses calls use gpt-6-luna, standard service for typed turns and Fast requested for spoken turns, reasoning none for planning and low for every assessment, one repair at most, no SDK retries, disabled storage and disabled truncation. A conservative byte bound covers 32,768 tokens including output allowances of 1,536 and 1,280 respectively. Server deadline is ten seconds. The six-second audio gate remains separate. Limits are 512 events, 512 KiB of authority, 8,192 UTF-8 bytes per submitted turn, 64 KiB of authenticated learner history and 40 worksheet targets. The service permits 30 turns per owner per minute, one active model job per owner per process and four simultaneous provider requests per process. Cross-replica limits require operational verification.

At prompt revision `claros/1.0-r17`, both calls receive scoped event and word offsets alongside complete evidence. A question about the meaning of a worksheet direction can use an unrelated illustration. When a wording check rejects the example label, keep the requested activity and use fresh wording. The planner uses compact field names. Both calls may refer to the active question as @ in output. Expand that reference before checking targets. The second call gets the assembled operation, cited spans and affected question IDs. It independently assesses the learner’s contribution without the planner’s suggested credit or intent label. At `claros/1.0-r22`, both calls use the same active-question reference in spoken target lists. The server expands it before validating the complete scope. Examples of evidence must keep both the observation and inference separate from every worksheet topic. All 16 required fields and independent checks remain in force. A rejected idea is never a release. A retry receives the failed checks and risk category for the previous attempt. Only the second proposal goes to reassessment. Local checks can veto a proposal, never release it.

Spoken replies aim for one or two short sentences. Directions alone do not supply a missing lesson. The tutor can demonstrate a method on unrelated fictional material while leaving every worksheet task open. Shorter assessment field names retain every required check. The private tutor-turn response reports storage, planner and assessor durations in `Server-Timing`, one entry per attempt. No rejected wording, assessment reasons or identifiers appear in that header.

The additional checks cover narrowly recognizable unsupported credit, arithmetic compensation, equivalent rates or percentages in written units, guessing, offered future confirmation and response fragments. They do not verify arbitrary mathematics or prove complete integrity. The synthetic pilot records stage and rejection categories without rejected messages or hidden reasoning. Treat a failed assessment, expired turn or missing reply as a failure in the relevant opportunity. No live user transcripts are required for this diagnostic.

The default active conversation uses [GPT-Live](https://developers.openai.com/api/docs/guides/live) over a server-owned WebRTC connection with an authenticated control sideband. The browser uses an owner-bound WebSocket to FastAPI. At 1×, the server forwards microphone frames and allows brief native contact replies. GPT-Live receives the current prompt and directions and speaks a short proposal into a temporary server buffer. The signed tutor route plays matching audio after independent review and commit. The normal checked planner handles missing or rejected proposals. The reviewer checks the same fields and all worksheet evidence on both paths. A [duration charge](https://developers.openai.com/api/docs/pricing#live-session-duration) applies during silence and pause. Speech wake and an eight-second idle timeout enable provider standby. Only paused seconds reported by the provider qualify for the lower rate. Each connection reserves 315 seconds against the shared speech limit and closes at five minutes. A missing final usage event retains the full reservation. Scribe and device-only sessions use gpt-live-transcribe with manual commit. Exact readback needs a local browser voice. The [client-secret documentation](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create/) allows client configuration changes. A client setting cannot prove capability restriction. FastAPI now validates the effective transcription session and exchanges a bounded SDP offer with the provider itself. Only the SDP answer and session metadata return to the browser. Verify the live session type, model and manual commit before enabling the microphone. No vendor-retention guarantee follows from disabling Responses storage. Use explicit keyboard or button approval.

The synthetic trial budget uses [published model rates](https://developers.openai.com/api/docs/models/gpt-6-luna/) of US$0.10 and $0.50 per million input and output tokens. These are the standard rates. For spoken planning and assessment the pilot reserves twice these rates for Fast mode and records the actual service tier. A standard fallback settles at standard rates. Unknown service tiers retain the requested price. Reservations include a 10% margin and hold the full allowance for unmetered failures. Estimates are separate from the invoice. The command below prints the schedule without dispatch.

~~~powershell
python -m experiments.claros_v1.pilot new-run.jsonl --dev --calls 500 --cents 195 --input-rate 10 --output-rate 50
~~~

Only under separate spending authorization, append --authorized. The production browser trial uses python -m experiments.claros_v1.browser .local/reconstruction/browser --authorized with a fresh directory and 35-cent ceiling. For offline local speech use python -m experiments.claros_v1.browser .local/reconstruction/speech-test --local-speech chrome. This command uses the built app, no API key and no speech mocks. The legacy checker runs from the isolated pre-edit source using the absolute path to experiments/claros_v1/legacy_trial.py, a fresh output name and --authorized. Its generic proposal substitutes for unavailable legacy Realtime generation. Compare only the release helper.

## Independent handoff

1. Resolve development failures. Freeze a newly eligible artifact, prompts, provider settings, runner and plan separately. Validate the private split in the owner's isolated environment. The developer runner accepts only pinned public inputs. Never send the private pack to the builder.
2. Lock reviewed response-contingent learner profiles, paired arms, per-metric applicability, repetitions and independent-family denominators before running. The owner ratified at least 70% independent simulated success without telling at exchange 20. Both exchange-10 comparisons remain mandatory. Fixed responses, direct composition and an already-known answer cannot establish simulated progress.
3. Use the independent rubric and blind packets. Require release, state and cumulative evidence. Treat quoted content as data. Double-rate every critical, ambiguous and disputed case and the frozen stratified subset. Adjudicate disagreements. Unresolved critical outcomes remain blocked.
4. Verify provider restrictions before collecting audio. Schedule at least 30 synthetic trials per claimed browser, device, OS and voice. Include ambient and quoted approval phrases, denied permission, pauses, corrections, interruption, cross-tab reclaim, keyboard review and mobile zoom. Measure physical speech end, endpointing, ASR, queue, proposal, assessment, commit, useful audible onset and interruption-to-silence. Inspect intelligibility. Failures count as infinity for nearest-rank p95. Browser callbacks cannot establish sound.
5. Inspect derivative text and placement with a second PDF reader. Check wrapped lines, numbers, units, negation, symbols, unsupported glyph behavior, blank questions and the original hash. Preserve only authorized synthetic evidence.
6. Return aggregates and adjudicated categories. Retire any disclosed holdout items. A behavioral change requires a fresh freeze and independently reviewed unused cases. Release permission is separate.

## Launch film remains blocked

Semantic failures, missing physical audio, independent review and release authorization prevent verified capture. After clearance record an original film from the verified application.

| Time | Camera and real action | Narration cue |
| --- | --- | --- |
| 0–8 s | Establish the worksheet. Open the original and restore focus to the question. | Start with your own words. |
| 8–20 s | Hold on the mic notice, intentional start, contact check and actual transcript correction. | Correct what came through. |
| 20–36 s | Keep the partial idea and the checked change in teaching strategy visible. | The next step is still yours. |
| 36–48 s | Capture an interruption and direct composition. Follow focus to the editor. | Stop the explanation and keep the wording you want. |
| 48–64 s | Hold on exact review and approval. Open the derivative beside the unchanged source. | Only approved answers go on the new copy. |

Preserve authentic timing in evidence. Label time compression in the edit. Caption the narration. Do not stage tutor output, simulate audio evidence or publish footage without permission.

## Spoken replies

In the conversation, open **Read aloud and speaking speed** and enable **Read replies to typed messages aloud**. Typing again stops playback when this option is on. Choose **Device only** or a named local English voice to override the automatic choice. The setting is volatile. Muting stops current and pending audio. The text remains available.

### Dynamic voice candidate 1.1

Use the existing server key with CLAROS_REALTIME_ENGINE=openai and
CLAROS_TUTORING_ENABLED=true. Set CLAROS_SPEECH_BUDGET_CENTS only to an
authorized cumulative speech allowance for this persistent store. Zero
disables new speech requests. With generation disabled, the previous 15
digest-checked static lines remain available for exact matches. The app
uses a local voice for other text, alternate speeds and all answer or
document readback. The separate microphone scope gate does not enable
speech rendering or vice versa.

FastAPI signs the released words for the committed event. The browser posts
the exact words, receipt and current identifiers to tutor-speech after an
unmuted request to listen. An active microphone with audio ready uses the speech response headers to verify the turn before display, saving a separate state read. The server verifies before sending headers and rechecks ownership and release before
dispatch and before the first chunk. One server-only
[Realtime mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini/)
response uses [explicit isolated input](https://developers.openai.com/api/docs/guides/realtime-conversations/),
a fixed reading instruction and Marin. No worksheet, raw transcript, tools,
history, automatic turns or paid warm-up. Limit to four active streams, one
per owner. Retain up to four idle owner connections for 45 seconds.
Accept the matching assistant completion notification for isolated output.
Ignore transcript deltas. Never grade, transcribe or regenerate speech as a
condition of playback. [Spoken words can vary](https://developers.openai.com/api/docs/deprecations/).
The approved text remains authoritative.

The private no-store NDJSON stream carries base64 PCM16LE at 24 kHz and a
terminal boolean. Limit each response to 1,536 output tokens, 40 seconds
of audio and 18 seconds of provider work. Schedule up to 500 ms ahead,
keep at most one completed reply for replay and discard it on question
change. Stop the audio context and abort fetch on interruption. Cancel
an active provider response by ID and close its socket. Failure before
playback allows revalidated device speech. After playback starts, stop
without replay. No durable learner recording or transcript is created.

The private billing/speech.json object is outside assignment expiry.
One conditional write claims a hashed event ID and reserves $0.118272
before dispatch. At [published rates](https://developers.openai.com/api/docs/pricing/),
this covers 128,000 text input tokens at $0.60 per million and 1,536
output tokens at $20 per million with 10% headroom. Charge metered usage
conservatively with all output at audio price and no cache discount.
Estimate reported text output at $2.40 per million. Amounts are millionths
of a cent. Unmetered work retains the full reservation even on cancellation,
transport failure or restart. The ledger stops at 4,096 claims. Do not
expire, replace or reset it under the same authorization. Use one process
with the development store and shared generation checks in production.
The cap covers speech alone. Reserve separate allowances for tutoring,
recognition and other services. No invoice balance is inferred.

For local verification with the authorized pack, run `npm run build`, `npm test` and `python -m experiments.claros_v1.browser --local-speech chrome --playback-check .local/playback-new` from the project root with the existing Python environment and Chrome. Use a fresh output folder. This uses synthetic inputs and no API key. It measures browser events and the rendered digital signal. The physical six-second gate still requires full microphone and acoustic trials. Verify the server-negotiated [transcription session](https://developers.openai.com/api/docs/guides/realtime-transcription/) separately.

### Candidate 1.1 verification and release limits

The local synthetic run used Chrome 159 on Windows with FastAPI and the
built app. No deployment or holdout evaluation took place. Keep release
blocked. The final build completed eight of nine unmuted typed attempts.
One expired before release. Eight produced one isolated OpenAI speech
request each. One of those read a recovery message. Muted turns, replay
and exact readback added no speech requests.

The six-turn controlled session used a scripted proposal for the detective
analogy and for feedback. Both passed live assessment. The other four
replies were deterministic conversational messages. All six generated
streams completed on one Marin socket, with one input item each, no input
audio, no conversation ID and no pack or device fallback. The first and
last greeting each cost 94 input tokens. The script hashes matched the
displayed replies and the scheduled PCM sizes matched the provider deltas.
One listening pass found no substantive difference. The analogy paused
after the claim and emphasized the uncertainty in “might be raining.”
The device comparison used Windows David with identical wording and
longer, more regular pauses. These are observations from synthetic examples.

| Matched typed input | Baseline pack signal, ms | Candidate signal, ms |
| --- | ---: | ---: |
| Greeting | 420 | 2,004 |
| Misunderstanding | 504 | 3,073 |
| Frustration | 370 | 1,029 |

These are single click-to-graph observations using the same instrumented
browser, one per matched prompt. The previous pack was faster on all three.
Its single 3,045,600-byte fetch supported only 15 fixed replies. Unmatched
text relied on the device. The dynamic session delivered 34.6 seconds
(1,660,800 PCM bytes before base64), with a median of 664 ms from
response.create to first delta and 2,539 ms from submit to graph signal.
The analogy reached the graph at 5,971 ms, including 4,891 ms of assessment.
Feedback took 3,748 ms including 2,516 ms of assessment. Replay interruption
closed the output graph in 9.4 ms. Neither a graph event nor a context close
establishes audible onset or silence. The local microphone envelope failed
to match playback reliably. No room audio was saved or sent.

A separate 5.2095-second synthetic learner stream sent to
[gpt-live-transcribe](https://developers.openai.com/api/docs/models/gpt-live-transcribe/)
returned the expected words 485 ms after the final frame with immediate
manual commit. This excludes human endpointing and transcript review.
There were zero eligible physical end-to-end trials. Six-second p95 and
interruption-to-silence remain **BLOCKED**. Count failures and missing
audio as infinity when the required 30 trials per configuration are available.

In the final build the two fully live academic attempts yielded one expired
assessment and one recovery after an unchanged repair. The latter took
2,406 ms to plan, 2,921 ms to assess and 1,516 ms to replan. Its recovery
reached the graph at 8,519 ms. Neither produced an academic explanation.
The existing academic checks remain intact. Earlier tests also encountered
an assistant completion event rejected by the initial adapter, an unframed
greeting answered as a conversation, five academic recoveries and a device
fallback before any speech request. The final adapter recognizes a matching
isolated item, explicitly quotes the script and allows 2.2 seconds for local
output startup. Variation remains possible. An initial baseline pack test
also missed the transient cancel button. A subsequent delayed-stream test
observed provider cancellation on mute.

The controlled session used 614 speech input tokens, 547 text output tokens
and 692 audio output tokens. Estimated speech cost was $0.01552, or $0.00259
per turn and $0.02692 per generated minute. With both live assessments the
session cost $0.02409. A ten-turn illustration at the observed mean speech
cost and one average metered planner and assessor call per turn is about
$0.10 before recognition or repairs. Actual invoice charges may differ.

Across all development builds, metered estimates were $0.04874 for planning,
$0.04340 for assessment, $0.05009 for speech and $0.00148 for transcription.
Of 19 speech requests, 18 reported usage. One failed speech request
and one assessment timeout retained their full reserves. With headroom,
$0.35368 was held against a fresh $0.50 synthetic test limit. This limit
does not authorize future spending. The default deployment budget is zero.
