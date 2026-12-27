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

### V2.1. Release only checked guidance

Keep Realtime input, grounded tool intents, and the student's exact-review controls. Request text output from Realtime and keep the provider audio element muted. Withhold the entire provisional reply from captions, history, and speech until FastAPI resolves the owned question and checks it against the source and the student's recent conversation. FastAPI keeps a bounded record of replies released for the same question and source, within the worksheet's private storage lifecycle. A reply can be released only after an atomic write to that record. The check covers answer-bearing facts, remaining reasoning, cumulative disclosure, and applicability to the student's request. The decisive fact or relationship still counts as the answer when phrased as an analogy, when only a citation remains, or when a calculation is reduced to carrying out a complete recipe on the worksheet's own numbers. A rejected reply can yield up to two question-specific alternatives. Each is checked in parallel against the same evidence and prior guidance, and the first acceptable alternative in the proposed order is the only one released. If neither passes, use application-authored recovery guidance. Play only released text using browser speech synthesis when voice is active. Interruption, superseded response IDs and context changes invalidate in-flight output. The student transcript stays in workspace memory.

The workspace places the exact question first, with a prominent voice control and current exchange. Typing and draft editing remain accessible. The draft expands after the student types or dictates an answer, and exact review keeps wording, provenance, and destination together. The landing page retains its own layout.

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

The desktop shell has a 64px header, a primary task column capped near 760px,
and a fixed 400–440px source pane. Tablet stacks source after task. Mobile puts
task first in DOM order and opens the worksheet in a full-screen modal. There is
no resizer or 50/50 editor split. Application type is Inter at a 16px body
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

### 8. Constrain Realtime to assistance, never authority

Use `@openai/agents/realtime` with WebRTC and `gpt-realtime-2.1`. FastAPI issues
a short-lived credential only after validating owner, assignment, active
question, and version. One mode-free policy infers dictation, concise help,
revision, and grounded navigation intent; it clarifies ambiguity and requires
student-intended answer content before creating a draft.

Permitted actions can fetch active context, set a student-derived candidate,
request clearer wording, enter exact review, and report a voice issue. Voice
cannot choose geometry, approve for the student, export, rewrite source, or
write a PDF. The exact phrase `Use this exact answer` may invoke the same
authenticated confirmation endpoint only while exact review is active; casual
agreement is ignored.

Expose Ready, Listening, Thinking, Speaking, Interrupted, Connection lost, and
Microphone unavailable as text. Listening reflects active microphone capture.
Provide captions, capture start/stop, output interrupt, speaker mute, retry, and
typing as independent controls. Interruption does not destroy a healthy session.
On failure preserve candidate and bounded application-owned turns, make one
automatic reconnect attempt with context, and keep typed completion immediate.
The model is never asked to guess private source-turn IDs. Deduplicate replayed
events. `Hear it` reads the displayed candidate on demand but playback success
never gates button confirmation.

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
