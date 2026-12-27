# Claros V2.1 recovery report

The production tutoring defect is reproducible. The local candidate now checks
complete replies before it displays or speaks them. Release remains gated on
live evaluation and deployment access.

## The sunlight reply disclosed the central answer

The public workspace still served `f50da6e` and asset `index-G5NEQfOn.js`
during the replay. Wrangler showed Worker version
`2d3de709-0b19-4112-8c73-dafab4aa2acd` receiving all traffic. The preceding
candidate was `b660c41`, which passed four jobs in GitHub Actions run 50192216855.

The student asked, “Can you give me one short hint about what sunlight
provides?” The live Realtime model replied, “Sunlight provides energy for
photosynthesis, which helps the plant power the process of making its food.”
The reply supplied the key relationship even though it did not develop an
evidence-based answer. The earlier film revision recorded three completed
replies that made the same relationship explicit and one attempt that timed
out. The current replay produced one completed answer-bearing reply in one
attempt. These observations are all for one prompt and do not estimate a
rate across subjects.

The captured `session.created` event had server-supplied instructions. Both
`session.updated` events had the browser's active-question payload. They retained
the direct-concept exception and used `gpt-realtime-2.1` with audio output. The
exception explicitly permitted a relationship central to the worksheet. The
progressive limits mainly addressed literal answer demands and required little
from the one-fact case. The model could speak and display transcript deltas
before the interface received the full reply. Exact approval controlled the
document but occurred after disclosure.

## The candidate checks the question and the whole live exchange

Realtime still accepts voice and typed turns and uses the existing draft and
navigation tools. A completed voice transcription records the student turn
before requesting a response. The candidate requests text, mutes the provider
audio track and waits for a completed response event. FastAPI binds the
assessment to the owned worksheet question and available source blocks. It
checks the proposed reply against the question's meaningful remaining work,
the student's contributions, and previous guidance for that question. The app
displays and speaks only the returned wording. An interruption or question
change discards an obsolete response.

The same policy covers hints, analogies, worked examples, definitions and
follow-up requests. It allows teaching a prerequisite when the learner still
has a meaningful decision or inference to make. The tutor can change strategies
when the student remains stuck. A rejected proposal yields a source-oriented
prompt. A failed check yields a short recovery message. The existing direct
editor, wording comparison, exact approval and deterministic PDF pipeline
remain available.

The check relies on model judgment. The deterministic tests verify which text
can cross the boundary after a particular decision. They do not establish
that the decision was correct. Question history remains scoped to the live
workspace. A full reload discards that history, and a long conversation that
exceeds the input bounds moves to recovery guidance. Conversational playback
now depends on browser speech synthesis. Its voice quality, interruption and
end-to-end latency still need real-device verification.

## Local verification covered the document boundary

The Node build, 125 frontend tests, 28 focused Realtime tests on the final
tutoring commit, 10 focused backend tests, API checks, OpenSpec validation,
eight Worker route tests and Wrangler dry run passed. The Linux smoke passed
exact approval, validated inline and attached PDF exports, owner isolation
and persistence after container replacement using synthetic input.
The verified local image `claros:v21-dac42ba` has ID
`sha256:5acd55e12d566fc7fb7c8a271b648c45b59cf8e9526abae24d0dc4ed483542a4`.

The full Windows backend run passed 629 tests and recorded six OpenPDF failures.
Five of those six still timed out on a targeted rerun. In a timed
wrong-coordinate comparison, PDFBox took 8.08 seconds with 12.09 seconds left
on `b660c41`. On the candidate run, PDFBox reached its 9.00-second remaining
budget. The code that runs these PDF subprocesses is identical at the two
revisions. The timings identify the failing stage and leave the source of
the platform timing difference open. The 16-case Chromium suite passed 14
cases with mocked Realtime, including keyboard and axe checks. Two export
assertions timed out just before the completed PDF page appeared. On rerun,
the question-correction export passed and the approved-only export assertion
timed out again.

Reproduce the checks with `npm run typecheck`, `npm run check:api`,
`node --test deploy/cloudflare/tests/router.test.mjs`, and
`npm run build:e2e` followed by `npx playwright test`. Set the Windows qpdf
path as documented in the README. For the release-image check, run
`docker build -t claros:v21-dac42ba .` and then
`python scripts/gate3-container-smoke.py --image claros:v21-dac42ba --skip-build`.

## The workspace gives voice the first action

The original workspace put a large empty answer form, secondary microphone
control, disabled review button and separate conversation and caption panels
above or around the student's current exchange. On mobile, the exact-review
controls followed a full voice panel. The redesign keeps the existing source
preview, real PDF viewer, explicit progress, independent microphone and
speaker controls, and review integrity.

The exact question uses the landing page's display face. A single voice strip
leads the task and temporary captions sit with it. The current exchange reads
in one column with named speakers. Earlier turns fold out on request.
The student's answer starts as a short editable line, with review and wording
controls appearing when the line has content. Exact wording and destination
move ahead of voice and history in review. Intake, question check and
completion use the same title hierarchy. The landing page remains unchanged.

The 49 before and 49 after fixture captures compare `b660c41` with the revised
workspace at 1440, 1024, 768 and 390 pixels. They exercise real UI components and
PDF rendering with synthetic state. They provide visual evidence rather than
evidence of tutoring quality or browser speech latency.

## Evaluation and promotion are still gated

The corpus has 40 development and 24 frozen holdout cases. The checked-in
runner compares the historical and current Realtime settings, applies an
independent evaluator without arm labels, and retains raw counts, timings and
failures. The current local `CLAROS_OPENAI_API_KEY` returned HTTP 401 with
`invalid_api_key` during preflight. No candidate turns were scored and the
holdout remains unused. Strategy usefulness, comparative leakage, live
latency and model variability are therefore unmeasured for the candidate.

The existing Wrangler OAuth session confirms the public Worker version but
lacks `containers:write`. Deployment requires a refreshed or otherwise
authorized session after the release gates pass. The live Worker version and
its recorded container image provide the rollback reference. The revised
storyboard and ConstructEd evidence language are ready for verification.
Wrangler also blocked combined Worker, Container and R2 development on this
Windows host. The installed WSL distribution is Docker Desktop's internal
distribution. The local Docker smoke and Worker tests ran separately.

## Evidence and replay

- [Tutoring evaluation protocol and commands](../../experiments/tutoring/README.md)
- [Prior deployment evidence](../../brag-output/deployment-verification.md)
- [Launch preparation](V21_LAUNCH_PREPARATION.md)
- [Preceding release CI](https://github.com/ChimdumebiNebolisa/Claros/actions/runs/50192216855)
- [Public workspace](https://useclaros.tech/app)

The current production replay and effective session events are under
`output/playwright/v21/production-baseline/`. The replay script preserves
synthetic audio and transcripts separately from application source. Fixture
screenshots are in the sibling `before/` and `after-final/` folders.
