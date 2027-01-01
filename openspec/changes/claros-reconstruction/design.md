## Context

Claros has one V2 application. The original V1 sample demonstrated exact review
and server-owned placement tokens. Its Node service and browser routes are
retired. The December 2026 deployment target is Cloudflare Workers, Containers,
and private R2. The earlier Cloud Run and GCS evidence remains historical.

The controlling sources, in descending order, are the V2 execution PRD, V2
product contract, V2 design authority, accepted tests/evaluation thresholds,
current implementation, and git history. This order resolves stale statements
in the lower authorities: the Claros-owned open-code presentation layer and EmbedPDF control V2 even where
the product/design documents still mention older component systems or React-PDF. Historical code
is a source of tested invariants, never a branch to restore wholesale.

The September delivery gates remain cumulative. The code cutover does not
establish production readiness or replace human acceptance evidence.

## Goals / Non-Goals

**Goals:**

- Deliver one complete question-grounding, adaptive conversation, exact-review,
  deterministic-placement, and derivative-export loop.
- Make source evidence, approval, geometry, and export authority server-owned
  while keeping the visible workflow accessible and recoverable.
- Preserve the original PDF and exact confirmed Unicode answer while choosing
  inline or attached-page placement deterministically.
- Keep assignment state durable across container replacement and expose a
  generated, versioned API contract to the browser.
- Make every high-risk claim observable through corpus, contract, browser,
  accessibility, visual, security, and deployed smoke evidence.

**Non-Goals:**

- OCR, scanned worksheets, multiple choice, drawing, arbitrary math/table
  layout, grading, teacher/classroom workflows, accounts, billing, LMS
  integration, collaboration, or universal PDF compatibility.
- Model-generated geometry, client-edited coordinates, drag-to-place, or
  indefinite font shrinking.
- Cross-device/shareable anonymous resume, background workers, multiple
  services, or other P1 work before all P0 gates pass.
- Maintaining a second application or legacy API.

## Decisions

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

Keep planner self-evaluation out of the independent assessment. Send the
assembled operation once, complete evidence, verified citations and affected
targets. Allow narrow deterministic vetoes for attribution, false credit and
equivalent examples before assessment. Vetoes never authorize a release.
Only explicit public diagnostics may collect closed rejection categories.
Do not retain rejected wording or return these codes in the product API.
The private turn response may report elapsed milliseconds for each planner
and assessor call. Keep the names fixed and omit content and decisions.
Instructions that reference missing lesson material are not lesson evidence.
An unrelated illustration may demonstrate a method without answering any
worksheet target. The independent assessment still checks the full release.
Use the compact active-question reference `@` only in model output and
resolve it before checking targets. Use low reasoning effort for each
independent assessment, including transcription-only replies and any repair.
Retain all required verdict fields and the same release criteria.

For active live voice, GPT-Live 1.2 owns the spoken conversation. Stream
audio and captions over the owner-bound /api/v2/realtime/live connection.
Do not wait for transcription, storage, a planner, review or resynthesis.
Teach background ideas and name requested terms in everyday language unless
doing so would supply an assessed part of any worksheet answer. Build on
the learner’s own idea without grading it. When confused, change the
explanation instead of repeating a question. Use an unrelated worked example
when a definition would give away a reason or step on any question. If the
whole worksheet cannot fit the live context, teach general skills on unrelated
material only. A failed checked text reply restores the question for a deliberate
help retry without changing the answer. Leave room for silence.
A silent receipt adds no visible reply. Mark an interrupted, unfinished
caption with an ellipsis without completing it. Luna Fast reviews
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

Send mono PCM16 at 24 kHz in 40 ms frames. Keep the microphone open while
listening and during playback. Local activity cuts playback immediately.
Count quiet on the captured microphone timeline. Hold early sound and captions
together for the first 1.08 seconds of quiet while GPT-Live generates. On
resumed speech discard the provisional reply and drain stale audio through
silence. Later replies stream immediately. Finalize the transcript separately.
After a completed sentence and 2.4 seconds of silent output audio, leave the
floor to the learner until new speech. Keep inference warm for 15 seconds
of inactivity to reduce wake-up delays on follow-ups.
After explicit start with a prior permission grant, open the socket and device
in parallel. Where supported, run capture on a silent audio clock and
warm the speaker after the first frame to avoid blocking the microphone.
On a new grant, wait for permission. Enable local capture only
after owner, worksheet and rate checks. Show listening on the first actual
microphone frame. Buffer at most two seconds of opening speech in tab
memory while reserving the budget. Send nothing from the microphone
until the reservation succeeds, the provider connects and the server rechecks
ownership and worksheet state. Clear buffered audio on pause, stop or failure.
Measure click to capture, provider readiness and end of speech to playback
separately. Keep a large microphone centered between Type and Mute replies.
Bounce the icon gently only during active listening. Pulse the rings and
waves during spoken playback. Keep the hit target still, show text for every
state, and disable animation with reduced motion. When paused, make Resume
the central action and keep Stop available beside the other controls. Clear pending sound on pause, interruption or loss of
authority. Render live captions separately from the signed record.
No browser command can select the provider model or inject a tool result.
Reserve five minutes plus shutdown against the speech ceiling before opening
the connection. Settle by duration and retain the claim on missing usage.

For transcription-only WebRTC, count observed quiet samples to
end the utterance. Delayed transcript fragments cannot extend that pause.
Allow 1,150 ms for short openings and 700 ms after two seconds of voiced
samples. Leave the interruption detector independent of this pause.
Use a transcript timer when local activity is unavailable. The output device
may open silently while a voice turn is checked. Only a current release can
start speech.

On commit, sign the server event and exact released reply for eligible
conversational output. A same-origin tutor-speech POST must match the owner,
question, version, epoch, revision, policy and latest event. Claim the event
and reserve the maximum cost atomically in the persistent billing object.
Only a successful conditional write can authorize spending. A previously
acknowledged generation may seed that write. Reload on conflict or refusal.
For an active mic with output ready, the speech endpoint's pre-header check
can also validate the new reply for display. Check again before dispatch
and first audio. Abort stale streams. Keep the state read for other paths
and never reissue a failed speech POST automatically.
Only the server holds the Realtime key. Reuse a bounded owner-scoped socket
with no tools or turn detection. Set conversation to none and supply one
text item. Discard transcript events. Reject conversation writes and mismatched
response IDs. Stream PCM deltas with explicit completion. No generated audio
assessment is required after text release. Never stream exact readback.

Cancel fetch, close output and discard the upstream socket on interruption.
A completed current stream may be replayed from browser memory. No new
generation on failure or replay. Retain the full reservation when usage is
unknown. Device voices handle exact content, speed overrides and pre-start
failures. Offline static clips remain bound to their reviewed bytes.

### 1. Serve one workspace and one API

The 17 December 2026 consolidation moves the code cutover ahead of cloud
promotion. V2 owns `/`, `/app`, assignment review and export. The Worker serves
the Vite bundle and routes `/api/v2` to FastAPI. The Node API, V1 UI and styles, and direct
React-PDF viewer dependencies have been retired. Historical evidence remains
in version control. Restore an earlier revision separately if required.

V1's printed-label, footer, single-rule, mixed-size page and restored-work
checks carry forward. A rule with a full clear band above its painted stroke
can support a short answer. A covered region, unsafe rule or live field may
require an attached page. Always disclose the resulting placement at review.
The student can regain a draft only on its own question. A delayed response
must match the active question and review. A voice command must start within
the active listening review and stay bound to it until receipt.

### 2. Use one V2 visual foundation and load expensive capabilities on demand

Use React 19, Vite, TypeScript, Tailwind 4, XState, and Storybook from the current
foundation. Ordinary V2 controls use a small Claros-owned, shadcn-style open-code
layer with Lucide icons. Radix may supply focused accessibility primitives such
as dialogs without defining a competing visual theme. MIT-licensed 21st.dev and
Beautiful UI compositions may be adapted after removing demo state and unsupported
features. Claros-specific document and voice treatments remain specialized.
The workspace and marketing entry share the V2 foundation.

Use EmbedPDF packages pinned to one version for both authentic source rendering
and controlled page-region crops. The full viewer is read-only and disables
annotation, forms, redaction, print, export, capture, document-open, and
document-close controls. A headless `renderPageRect` adapter renders only a
backend-authorized region; the browser never selects or changes placement.
Marketing loads neither PDF nor Realtime code. The ordinary `/app` route uses
the real FastAPI and provider adapters; fixtures and fake Realtime remain
explicit test/preview inputs only.

The answering shell centers a task column capped near 780px at every width.
The existing EmbedPDF dialog opens the full original on demand and restores
focus. Mobile uses the full-screen treatment. Correction and copy review
retain task-specific previews. Fragment navigation focuses the rendered
accessibility or PDF-support target on the public route. Application type is Inter at a 16px body
target, 32px desktop/28px mobile question target, and 13px minimum supporting
text. Motion is limited to voice state, placement, question progression, and
the mobile sheet, with an immediate announced reduced-motion result.

### 3. Separate visible workflow, server state, transport, and disclosure state

XState owns upload/check/readiness, active question, one conversation with
independent capture intent and assistant activity, question-scoped local drafts,
comparison, one active exact review, confirmation, answer-added, worksheet
review, and export/error states. The API adapter owns typed transport and
server-version boundaries. TanStack Query may replace ordinary read/poll
lifecycle code only through a parity-tested pilot; it does not own draft,
review, confirmation, or provenance truth. The Realtime adapter owns WebRTC,
tracks, captions, turns, interruptions, and reconnect. Local React state owns
only focus-neutral disclosure and animation details.

Completed transcripts and the editor have explicit application-owned bindings;
discussion and command turns never become the final candidate automatically.
The conversation converges on the same review and confirmation mutations. MSW
and a fake Realtime adapter remain explicit preview/test inputs only.

### 4. Make FastAPI OpenAPI the transport authority

The Worker serves assets and public `/health` at `https://useclaros.tech`
without starting the container. When API traffic is enabled, one named
Durable Object starts the FastAPI container and checks its internal `/health`.
Public health alone cannot prove worksheet readiness. Local FastAPI can serve
the same built application. API requests never use the SPA fallback.

The Worker ignores legacy demo counters on cold and warm requests. No
worksheet action depends on a shared daily allowance or a UTC reset. Voice
starts are rate-limited per owner without a shared hourly quota. IP traffic
limits, concurrent request bounds and the separate cumulative speech ledger
remain in effect.

The API covers assignment creation/status, Range-capable authorized source
streaming, page context, candidate creation, optional rephrasing, review,
confirmation, revision, idempotent export/status/download, and Realtime client
credentials. Upload analysis and export remain bounded synchronous operations
in P0; status resources make reload and future async work safe. FastAPI OpenAPI
generates TypeScript types and an `openapi-fetch` client; CI rejects schema
drift. The stable error shape is
`{ "error": { "code": string, "message": string, "recoverable": boolean } }`.

Every mutation supplies `assignment_version`, and every state response returns
the updated version and `ETag`. A version mismatch returns a stable conflict
without overwriting newer state. Expensive analysis and Realtime-secret routes
are rate-limited.

Candidate input includes exact text and interaction evidence; the server
derives or validates origin rather than accepting arbitrary provenance. Review
returns a snapshot and token bound to owner, assignment, question, candidate ID
and version, exact-text hash, placement hash, assignment version, and a 10-minute
expiry. The first confirmation changes state once. An identical retry returns
the original result; altered, stale, expired, or cross-boundary use fails.

### 5. Persist anonymous assignments and immutable artifacts in private R2

Issue a signed `HttpOnly`, `SameSite=Lax` owner cookie and add `Secure` in the
production HTTPS environment. Store an owner hash in the manifest rather than
a browser bearer secret. Require same-origin mutation requests and enforce
owner binding on every assignment object.
Same-browser reload restoration is P0; shareable or cross-device access is P1.

The private R2 bucket retains the established assignment keys.

```text
assignments/{assignment_id}/source/original.pdf
assignments/{assignment_id}/analysis/physical-ir.json
assignments/{assignment_id}/manifest/assignment.json
assignments/{assignment_id}/previews/page-{page_number}.png
assignments/{assignment_id}/exports/{export_id}/completed.pdf
assignments/{assignment_id}/exports/{export_id}/manifest.json
```

FastAPI reaches the Worker’s private R2 binding through intercepted outbound
HTTP. The bridge has no public route. A Durable Object per key serializes
create-only writes, manifest compare-and-swap and generation-checked deletes.
Each write gets a fresh generation even for identical bytes. Export retries
for the same assignment version remain idempotent across container restarts.
If a write fails or its lease expires, the next attempt keeps the export ID
and appends `_retry_{reservation_generation}` to its private directory name.
Only the current reservation can record success or failure. Downloads use
the immutable object reference recorded on success.

Local development and tests can use the filesystem. Production rejects local
storage. Owner access expires after 24 hours. R2 lifecycle deletion happens
asynchronously.

Operational logs contain bounded identifiers, stages, timing, and error codes,
never raw PDF/question/answer text, audio, transcript, provider payload,
credentials, review tokens, or cookies. Raw audio is never stored.

### 6. Keep physical truth deterministic and semantic output closed-world

Preflight uses pikepdf to enforce a valid readable PDF, content-based type,
10 MiB byte limit, 1–8 pages, no encryption/password requirement, selectable
text, supported rotations/crop boxes, and bounded extracted text. pdfplumber
emits canonical physical IR containing source hash, media/crop boxes, rotation,
user unit, affine transform, exact UTF-8 text, stable reading order, and blocks
of kind `text`, `line`, `rect`, `form_field`, or `image`.

Canonical display coordinates are crop-relative top-left integer milli-points.
Stable block IDs derive from document/page/type/order/content/box evidence.
Text blocks carry explicit `join_after: none|space|newline`; exact question text
is reconstructed by code from selected blocks in physical order. Rendering
adapters alone convert canonical geometry into renderer-specific PDF
bottom-left coordinates through tested affine transforms.

OpenAI Responses receives stable IDs, exact text, kind, page, order, and bounded
deterministic relation hints. It returns strict structured question mappings
containing existing block IDs and semantic warnings, never coordinates.
Post-validation rejects unknown/duplicate/overlapping/reordered IDs,
unsupported types, missing or merged numbered prompts, unsafe ambiguity, and
failed exact reconstruction. Calls use
`store: false`, no tools, and treat worksheet text as untrusted data.

On a classified provider outage, the isolated parser may recover sequential
text questions. Apply the same evidence checks and require student verification.
Refusals, malformed responses and rejected mappings remain failures.

Benchmark semantic models in the order `gpt-5.6-luna`, `gpt-5.6-terra`, then
`gpt-5.6-sol`. Select the first with 100% required-gold correctness, zero
invalid IDs across three runs, and acceptable recorded p95 latency; keep the
result environment-configurable. Recorded responses drive deterministic CI.

### 7. Resolve placement and export without changing student text

Geometry priority is safe writable form field, rectangular answer box,
answer-line group, bounded whitespace, then attached answer page. Outcomes are
`inline`, `appendix`, or `reject`; lack of inline space selects `appendix`, not
`reject`. Ambiguous competing regions also select the appendix when the
question is grounded. Non-identity rotation/crop transforms are appendix-only
in P0 until the gold corpus proves their complete affine path.

Use vendored Noto Sans Regular/Bold with its OFL license. Fit exact approved
Unicode at 12pt down to a 10pt floor, wrapping at word boundaries with 1.2
leading, padding, bounds, and collision checks. Run fit on a scratch surface
before authorizing review. Overflow routes to appendix; unsupported glyphs
fail before confirmation. Never truncate, normalize, paraphrase, white out, or
overwrite source content.

Export reloads the immutable source generation, current confirmed answers, and
their evidence and revalidates every hash and placement before invoking the
selected renderer. Local startup and the Cloudflare container configuration
select OpenPDF. Startup verifies Java 21+, the shaded worker JAR, the
allowlisted Noto Sans font, and qpdf during application startup. Missing
dependencies fail startup, and there is no silent renderer fallback.

The OpenPDF renderer runs as a bounded child process, incrementally stamps
validated inline lines onto immutable source pages, and appends paginated answer
pages. Its strict versioned contract contains only server-derived source,
physical-IR, exact-text, placement, font, and resource-limit evidence. Output
remains quarantined until qpdf structural validation and an independent PDFBox
validator prove page rendering, source preservation, placements, and generated
text. PDF.js renders and extracts a representative output in the CI/release
compatibility job only; it is not on the synchronous publication path. Each
appendix entry contains worksheet title, question number/stable ID, exact source
question, source page, and exact answer. Any worker, timeout, validator, or
resource failure preserves confirmed state and publishes no derivative.

### 8. Transcription and playback

Use the server-owned tutoring design above for all modalities. A missing
provider or uncertain permission leaves typed operation intact.

### 9. Verification and evidence are gate outputs

Unit tests cover state transitions, provenance, token binding/invalidation,
idempotency, placement, fitting, mapping validation, and recovery. Contract
tests cover OpenAPI/client parity, error codes, manifests, provider schemas, and
Realtime tools. Integration tests cover upload through persisted export and all
version/authorization failures. Corpus tests cover the twelve authority
categories and negative files. Browser tests cover both typed paths, fake voice,
comparison, both destinations, revision, partial export, keyboard-only use,
microphone denial, disconnect, mobile viewer, and download.

The screenshot matrix uses 1440x1000, 1024x1366, and 390x844. A gate needs at
least 90/100 overall, no score category below 80%, no critical accessibility
defect, and no anti-reference violation. Evidence is tied to one commit SHA in
`artifacts/v2`; a build alone is not completion.

### 9A. Verify and repair detected questions before Realtime starts

New assignments retain the validated automatic mapping and expose a separate
active question mapping. The student first receives a lightweight setup
projection containing exact ordered prompts, page numbers, placement
capabilities, and server-projected prompt regions. Correction-safe page text
blocks are owner-authorized and lazy-loaded only in correction mode.

Pointer dragging intersects a temporary viewport rectangle with those projected
blocks and submits only the resulting ordered block IDs to a server selection
preview. The same IDs are selectable through a keyboard/touch-friendly text
list. A versioned mutation accepts, adds, replaces, removes, reorders, or resets
the setup. The server rejects arbitrary text, unknown/cross-document/non-text
blocks, duplicates, invalid order, unsafe overlap, stale versions, and every
structural mutation after downstream answer state exists.

Added questions receive server-owned identities. Existing identities survive
replacement and reorder. Every active index/display number derives from the
current order, and every added or replaced question reruns deterministic
placement capability. Realtime credentials and candidate mutations require an
accepted setup for newly analyzed assignments, ensuring corrected prompts and
order are the only runtime truth.

### 10. Freeze shared contracts before parallel implementation

The lead alone owns dependency manifests/lockfiles, routing, global tokens,
domain/state types, API/OpenAPI contracts, and integration merges. A frontend
integrator may own Claros open-code primitives and isolated feature
screens/tests. A document integrator may own PDF adapters, fixtures, and corpus
tests. A voice integrator may own the Realtime adapter and its tests only after
the relevant domain/API contracts freeze. A read-only reviewer can inspect any
area. No more than three implementation agents run concurrently after Gate 0.

## Risks / Trade-offs

- [Fourteen-day scope] → Cut P1 and ornament first; never cut source grounding,
  exact review, typed fallback, deterministic PDF integrity, or evidence.
- [PDF variability] → Fail closed on ungrounded content, use appendix for safe
  grounded ambiguity, and grow support only through checksum-pinned fixtures.
- [EmbedPDF package/license drift] → Pin one package family version, inspect
  installed tarball licenses, and exclude cloud/server components before Gate 1.
- [Unicode/font mismatch] → Vendor licensed fonts, test required glyphs before
  review, and include Unicode corpus fixtures and extracted-text assertions.
- [Provider nondeterminism] → Strict schemas, closed-world validation, recorded
  responses, a measured model gate, and typed/provider-failure fallbacks.
- [Concurrent updates] → Serialize mutations per R2 key and test stale writes,
  stale deletes, owner isolation and persistence across container replacement.
- [Large frontend bundles] → Route-level splits and assertions that `/` omits
  PDF/Realtime while fixture adapters stay outside the ordinary runtime.
- [Synchronous request limits] → Enforce input bounds and measure analysis and
  export against the container’s 120-second application budget.

## Migration Plan

1. Verify the single V2 build, generated API client, Worker routes and private
   R2 bridge using synthetic worksheets and a container restart.
2. Keep API traffic disabled until the candidate passes the release checks in
   [the Cloudflare runbook](../../../deploy/cloudflare/README.md). Verify the
   actual typed and voice flows separately from static health.
3. Roll back the Worker and its matching container image together. Preserve
   the private bucket and signing secrets so compatible sessions can resume.

## Open Questions

None. Package-license confirmation, semantic-model selection, PDF thresholds,
and live-provider quality are specified gate measurements with deterministic
fallbacks, not unresolved implementation choices.

## Production WebRTC signaling

The existing owner-bound client-secret endpoint accepts a WebRTC SDP offer. FastAPI validates the manual gpt-live-transcribe session, exchanges the offer with OpenAI and returns the answer without exposing either key. The browser checks the negotiated transcription session and current worksheet before sending audio. Capture stays off unless the operator verifies this scope.

An accepted stop command ends capture before hiding the controls. A manual
microphone pause survives playback completion and keeps uncommitted input for
manual finish. Only a checked draft write by this tab on the same question
and epoch advances the live microphone binding. Speech activity interrupts
playback locally without waiting for transcription. The turn reservation
checks context and revision, the client checks the release before display,
and the speech service checks again before sending audio.

## Review and recovery

Display answers and question setup from the same assignment version. A
second mismatch during restore requires reload. An earlier derivative stays
downloadable with its version identified. Choosing the original after a
saved suggestion restores it as a student edit before fresh exact review.
Status reads report an expired export lease without writing. Only an explicit
retry can reclaim the same export identity. Back off and bound status reads.
Check remaining container time before dispatch and count only admitted work.

## Worksheet recovery and saved drafts

A successful assignment creation may include the question setup projection
from the same committed manifest and immutable analysis. Use it only at the
matching version. Older responses still use the setup read. Retain the
assignment ID and matching local preview on a transient read failure.
A retry reads that assignment without uploading a second copy.

Question context can contain image references. Preserve them for placement
and source review. Reconstruct text only from validated text blocks. When a
visual detail is unavailable, the tutor may explain that limitation and
continue helping on other questions.

Clear a saved draft explicitly with POST to the question's clear-draft
endpoint. Bind the command to the acknowledged candidate and assignment
version. Preserve any prior approval and require the usual explicit choice
for an unfinished revision. Never turn an empty string into a candidate.
On ambiguous storage writes, reread the manifest before cleanup. A failed
read does not prove a referenced object is safe to delete.

### Conversation and draft recovery

Keep the worksheet name separate from the question. Put reading actions beside their text and group playback preferences under Voice settings. Show permission only while requesting access, connection while negotiating the session and listening once capture is live. Preserve unfinished speech for editing before manual readback. Keep the newest exchange in view unless the student is reading earlier turns.

The server may direct focus to the answer or the message field without composing or pausing. These actions come from deterministic controls. Greetings and connection checks never supply answer text. Retries reuse the existing transcript entry. Autosave uses the versioned candidate path, and conflicting edits require a choice between the two versions. Saving a draft never confirms it. Exact review precedes approval and the PDF download becomes available after creation.

After Send, keep focus in the message field unless the learner asks to switch tasks. Requests to work independently and input controls cannot become answer text through a later reference. Explicit literal dictation preserves command words. A typed greeting or microphone check must work even when speaking is unavailable.

An empty first edit has nothing to save. If a save completes after erasure, clear the acknowledged version and retain any newer local words. Show a failed deletion and its retry beside the editor.

Disclose worksheet storage and possible OpenAI processing before file selection or drop. Keep the question number and instructions visible in the preview, stop before the next question on the page and reserve the completed status for a downloadable PDF.

### Direct voice over WebRTC

FastAPI negotiates WebRTC and uses the authenticated sideband for streamed
audio and captions. No peer credentials or provider controls reach the UI.
Silero VAD and Smart Turn help segment transcripts independently of playback.
Stop on pause, interruption or observed loss of authority. Cache only immutable
document data for the session. Settle active and paused seconds plus metered
Luna supervision. Keep the reservation when final usage is missing.
