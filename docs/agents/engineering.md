# Claros V2 engineering guidance

## Authority and product boundary

The root V2 execution PRD controls implementation, followed by the product
contract and then the design contract. Older OpenSpec text, tests, code, and git
history are useful only after conflicts are resolved against that order.
The December cutover leaves one V2 application. Follow
[D-029](../v2/DECISIONS.md#d-029---cloudflare-grant-deployment-target-2026-12-17)
for Cloudflare deployment. Cloud Run and GCS records describe earlier releases.

V2 supports native-text, sequential short-answer PDFs with at most eight pages
and forty questions. A grounded question may use a validated inline region or
an attached answer page. Reject a document only when its question or required
context cannot be grounded safely; scan-only, encrypted, malformed, oversized,
and unsupported question documents fail with stable reason codes.

## Modules and seams

- `src/v2/domain` owns typed product states, exact-answer integrity, placement
  outcomes, and transition guards. It does not render UI or call vendors.
- `src/v2/domain/workspaceMachine.ts` owns the XState graph; feature UI consumes
  snapshots and dispatches typed events.
- `src/v2/api` owns the generated API client and browser-facing requests.
  EmbedPDF and Realtime stay behind narrow document and voice adapters.
- `src/v2/features` owns accessible V2 presentation. It never invents coordinates,
  trusts model output, or commits answers without a server review token.
- `backend` owns FastAPI schemas, assignment services, the R2 and local storage
  adapters, OpenAI integrations, deterministic analysis, placement and export.
- `deploy/cloudflare` owns the public Worker, container lifecycle and private
  R2 bridge. Preserve create-only artifacts, generation-checked manifest
  updates and guarded deletes. Never expose an object endpoint to browsers.

## Invariants

- One persistent conversation adapts among dictation, concise help, revision,
  and grounded navigation without mandatory mode selection; typed input remains
  complete at every voice state.
- Draft, optional rephrase comparison, exact review, and confirmation are
  separate states. A revision invalidates its old confirmation.
- The only voice confirmation phrase is `Use this exact answer`, and it is
  valid only in exact-review state through the same server checks as a button.
- Candidate origin is explicit and server-validated. Suggested wording never
  silently replaces the student's words.
- Physical extraction and deterministic code own coordinates. Models may group
  existing block IDs but cannot create geometry, approve, or write a PDF.
- No safe inline region and inline overflow both route to an attached answer
  page disclosed before confirmation.
- Export is available after one confirmed answer. It uses confirmed answers
  only, leaves unanswered questions blank, preserves exact Unicode text, and
  never overwrites the immutable source object.
- Session and assignment authorization use server-managed signed cookies, not
  browser bearer storage. User and model text is rendered as text, not markup.

## Verification

Test observable behavior through stable interfaces: domain transitions,
OpenAPI contracts, review-token replay/version conflicts, physical-IR and PDF
corpora, exact-text/placement/export invariants, Storybook state stories,
keyboard and screen-reader behavior, Playwright/axe flows, visual screenshots,
and [Cloudflare persistence checks](../../deploy/cloudflare/README.md).
Verify owner isolation and recovery after a container restart. Public
`/health` checks only the Worker. Run the narrowest check after each slice and
every applicable earlier gate before handoff.

## Documentation and change hygiene

Update OpenSpec, README, environment examples, and generated API/schema docs
with durable behavior changes. Keep secrets in local environment files and
never commit private worksheets, raw provider payloads, audio, transcripts, or
unreviewed generated corpus output.

## Visual authority

`CLAROS_V2_DESIGN.md` controls visual and interaction behavior beneath the V2
execution PRD. Claros-owned open-code primitives, Tailwind composition, Lucide,
and Radix accessibility primitives form the visible V2 component foundation;
EmbedPDF renders authentic source content. The task is first in DOM and visual
order. The marketing page uses the V2 paper artwork and one primary action.
The Worker serves the Vite application and routes enabled `/api/v2`
requests to FastAPI. Local FastAPI can serve the same bundle.

### Server-owned tutoring and exact composition · December 2026

All typed and committed voice turns share one headless service. Reserve by
generation CAS in the assignment manifest. Keep the public document version
separate from the context epoch and tutor revision. Authenticate exact ordered
learner events by scoped keyed receipts in volatile browser memory. Never store
conversation text or audio. Keep allowed academic tutor segments and span
references across questions. Missing history stays unknown. Old manifests keep
approved text and restrict new help when coverage is unknown. Reject incompatible
writers. Roll back by disabling generation with the compatible reader in place.

Deterministic actions handle contact, status, explicit learner wording and
controls. For generated text outside live conversation, assemble verified Unicode spans once. A separate
structured invocation assesses those exact bytes and the proposed operation
against all known tasks, evidence, restrictions and exposure. Allow one repair
and recheck within ten seconds. Commit only if still current. No unchecked
fallback, model command, or generated automatic answer. Cap authority at 512
events and 512 KiB. Preserve direct review and export at capacity.

For active live voice, GPT-Live 1.2 owns the spoken conversation. Stream
audio and captions over the owner-bound /api/v2/realtime/live connection.
Do not wait for transcription, storage, a planner, review or resynthesis.
Tell the tutor to guide without supplying assessed work. Luna Fast reviews
completed exchanges asynchronously. Only fixed guidance for future turns
can return to the tutor. This cannot prevent or retract a spoken mistake.

The signed learner history and deterministic worksheet actions run separately.
Never trust a spoken reply, caption, supervisor result or delegation request
as a worksheet instruction. Live clients request a learner receipt without a
second reply, including when the socket and receipt reach different instances.
This preference grants no worksheet authority. The acknowledgement may
contain empty reply text and no playback receipt. Live dialogue stays in session memory.
Keep release checks for typed and transcription-only tutoring and rephrases.
Use transcription-only
WebRTC with verified provider scope for scribe mode and device playback.
Keep exact readback on the device. Stop on interruption or observed staleness. Use button or keyboard
approval unless deliberate armed capture can be attested. Retain approved
wording separately from pending edits and require deliberate export choice.
