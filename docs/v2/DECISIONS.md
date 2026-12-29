# Claros V2 Architecture and Delivery Decisions

- **Status** — Gate 0 decisions with amendments through 2026-12-17
- **First recorded** — 2026-09-04
- **Change:** `claros-reconstruction`

**D-029 governs the current Cloudflare target.** Gate 3 records below describe
the earlier Google Cloud deployment. Its test results apply to that release.

## Product and migration

### D-001 - Authority and branch

Use the V2 authority order in `BASELINE_AUDIT.md`. The original V2 work
started on `codex/claros-v2-nerdy` from `5fb2177`.

The three authority files use the SHA-256 values recorded in
`BASELINE_AUDIT.md`. They were intentionally rebaselined on 2026-09-11 for the
product-owner interaction correction described in D-005.

### D-002 - OpenSpec strategy

Update `openspec/changes/claros-reconstruction` in place. Rewrite
`worksheet-contract`, `answer-integrity`, `student-workspace`, and
`safe-export`; add `document-understanding`, `deterministic-placement`,
`assignment-lifecycle`, and `voice-guidance`. The previous 17/19 task record is
V1 disposition history and contributes zero V2 completion credit.

### D-003 - Cutover boundary

V1 was temporarily available at `/legacy` with `/api/v1`. The December
consolidation retired those routes, the Node server and legacy styles. V2
owns the entire application. Deployment acceptance remains separate.

### D-004 - P0 boundary

P0 is the exact worksheet-to-approved-PDF loop. Same-browser reload through a
signed session is included because production truth must survive instance
replacement. Cross-device/shareable resume, OCR, accounts, educator features,
multiple choice, complex tables/math, manual placement, and arbitrary PDF
support remain P1 or deferred.

### D-005 - One real conversational application

The product owner's 2026-09-11 decision supersedes mandatory direct/guided path
selection and fixture-default `/app` behavior. Ordinary `/app` uses one
persistent agent conversation and the real FastAPI/provider adapters. The agent
infers dictation, concise-help, revision, and grounded-navigation intent while
the application owns question, transcript, draft, approval, and placement
bindings. Fixtures and fake adapters remain only for explicit tests/previews.

This decision does not change immutable source storage, exact-answer review,
signed-owner authorization, deterministic placement, OpenPDF rendering,
qpdf/PDFBox publication validation, or confirmed-answer-only derivative export.

## Public routes, API, and ownership

### D-005 - Routes

Final routes are:

```text
/                                                marketing
/app                                             upload/check/ready
/app/:assignmentId                               active question
/app/:assignmentId/review                        worksheet review
/app/:assignmentId/export/:exportId               export result
```

The Worker serves the public routes and sends enabled `/api/v2` requests to
FastAPI. Public `/health` checks only the Worker. The container has its own
readiness probe. Local FastAPI can serve the same Vite bundle.

### D-006 - `/api/v2` contract

Implement assignment creation/status, Range-capable authorized source
streaming, page context, candidate creation, rephrase, exact review,
confirmation, answer revision, idempotent export creation/status/download, and
Realtime client-secret issuance. FastAPI OpenAPI is the transport authority;
generate TypeScript types plus a thin `openapi-fetch` client and fail CI on
drift.

Every mutation includes `assignment_version`. Responses return the effective
version and `ETag`. Errors use:

```json
{
  "error": {
    "code": "stable_code",
    "message": "student-safe text",
    "recoverable": true
  }
}
```

### D-007 - State ownership

- XState owns visible workflow and recoverable product states.
- TanStack Query owns server reads/mutations, cancellation, retry, and cache
  invalidation.
- The Realtime adapter owns media/connection/transcript/model events.
- Local component state owns only disclosure, focus, dialog/menu visibility,
  and non-authoritative animation.
- FastAPI plus persisted manifests own assignment, candidate, confirmation,
  placement, and export truth.

### D-008 - Candidate and confirmation integrity

Candidate origins are exactly `student_verbatim`, `student_normalized`,
`claros_rephrase`, `student_after_guidance`, and `student_edited`. The server
derives or validates origin from the interaction path; clients cannot assert
arbitrary provenance. The UI exposes only **Your words** and **Suggested
wording**.

A review token lives for 10 minutes and binds owner, assignment, question,
candidate ID/version, exact-text hash, placement hash, and assignment version.
The first confirmation mutates once; an exact request replay returns the
original result, while altered, expired, stale, or conflicting requests fail.
A revision keeps the last confirmed answer exportable until a replacement is
confirmed and invalidates all prior review tokens.

## Frontend and design system

### D-009 - Visible component foundation

The September 2026 frontend redesign supersedes the historical Gate 1 Untitled
foundation. V2 now uses a small Claros-owned, shadcn-style open-code layer under
`src/v2/ui`, Tailwind composition, Lucide icons, and Radix accessibility
primitives where their behavior is useful. The approved local primitives are:

```text
button
textarea
loading-indicator
```

Compose Claros-specific notices, cards, and workflow surfaces from these
primitives and direct Tailwind classes. Keep product state and handlers outside
the primitive layer. Adapt only useful composition ideas from open-code sources;
do not import their demo state, model/source pickers, or approval authority. Do
not add another visible component system without evidence that it is materially
better than this one.

### D-010 - PDF rendering

Pin the EmbedPDF family to one `2.15.0` version. Use
`@embedpdf/react-pdf-viewer` for the lazy full-document dialog and the
headless render plugin’s `renderPageRect` for authentic, backend-authorized
context crops. Disable annotation, form, redaction, print, export, capture,
open, and close capabilities that bypass Claros. The landing route and direct
typed path must not load PDF/Realtime code prematurely.

### D-011 - Layout and visual constants

- Desktop: 64px top bar, task-first DOM order, task content up to 760px, fixed
  400–440px source pane, no resizer.
- Tablet: task first, source card below, full PDF in a dialog/route.
- Mobile: single column, sticky compact progress, task first, full-screen PDF
  dialog, stacked wording cards.
- Inter is the application font. Use 32px desktop and 28px mobile question
  text, 16px body text, and at least 13px supporting text.
- Use the authority colors, an 8px rhythm, 10–12px controls, 14–18px workflow
  cards, and 20–24px major shells.
- Motion is limited to voice state, answer placement, question progress, and
  the supplied mobile-dialog transition; reduced motion updates immediately
  and announces the result.

### D-012 - Exact review and audio

The review state uses the execution PRD’s exact strings, including **Use this
exact answer**. **Hear it** is functional on demand in P0, but playback success
does not gate button/keyboard confirmation. Automatic read-before-confirm is
P1. Casual agreement is ignored in every state.

## Backend, persistence, and document engine

### D-013 - Service and request lifecycle

Use one FastAPI application in the Cloudflare Container. Upload analysis and export are bounded,
synchronous P0 requests with truthful indeterminate UI. Status endpoints remain
reload-safe and permit later async evolution. Do not use FastAPI background
tasks, a second service, or a queue as the sole owner of assignment truth.

### D-014 - Storage and anonymous ownership

The Cloudflare container uses private R2. Development and tests can use a filesystem adapter.
Production startup fails on local or in-memory storage. Store immutable source,
physical IR, previews, exports, and export manifests; update the assignment
manifest by generation-aware compare-and-swap. Use a signed `HttpOnly`, `SameSite=Lax`
owner cookie, set `Secure` in production HTTPS, and enforce origin checks for
mutations. No bearer secret is stored in browser storage.

Anonymous assignments have a 24-hour absolute logical TTL. Authorization fails
immediately after logical expiry. Bucket lifecycle cleanup runs asynchronously.

### D-015 - Physical IR

Canonical coordinates are crop-box-relative top-left integer milli-points.
Each page records media/crop boxes, rotation, user unit, and the affine
transform. Blocks record stable SHA-256-derived IDs, exact UTF-8 text, kind
(`text`, `line`, `rect`, `form_field`, `image`), bounding box, reading order,
`join_after` (`none`, `space`, or `newline`), and ambiguity flags. The renderer
alone converts to the PDF/ReportLab bottom-left system through tested affine
transforms.

### D-016 - Document pipeline and placement

Use pikepdf preflight/normalization, pdfplumber extraction, strict block-ID
semantic mapping, deterministic geometry, ReportLab overlays/appendices, pypdf
source-page cloning/assembly, then pikepdf validation. Geometry priority is
writable form field, safe rectangle, answer-line group, bounded whitespace,
then appendix. A non-identity rotation/crop transform is appendix-only in P0
unless the gold corpus proves it end to end.

### D-017 - Text fitting and export

Vendor Noto Sans Regular/Bold and the OFL license. Preserve word boundaries and
explicit newlines; fit from 12pt to a 10pt floor with 1.2 leading, padding, and
collision checks. Failure to fit routes to appendix; an unsupported glyph is
an explicit pre-confirmation/export error. The appendix may span pages and
contains the exact question, page, stable identifier, and approved answer; it
needs no source-page marker in P0.

Export clones immutable source pages, renders only confirmed text, appends
answer pages, validates source generation/hash, evidence, text, bounds, page
count, and openability, and uploads an immutable version-derived export object.

## OpenAI, privacy, and deployment

### D-018 - Semantic mapping and rephrase

Responses calls use strict structured output, `store: false`, and no tools.
Worksheet text is untrusted data. The semantic model can select only provided
block IDs; the server rejects unknown, duplicate, overlapping, reordered,
ambiguous, or malformed results and reconstructs exact question text locally.
Rephrasing is separate, preserves the original candidate, and fails when
postvalidation detects a new unsupported factual claim.

Benchmark `gpt-5.6-luna`, then `gpt-5.6-terra`, then `gpt-5.6-sol`; select the
first candidate with 100% required-gold correctness, zero invalid IDs over
three runs, and acceptable recorded p95 latency. Gate 4 selected
`gpt-5.6-luna` after a closed-world prompt correction: the accepted fingerprint
produced 33/33 correct live results, zero invalid IDs, and 7,142 ms p95 latency
against the 30,000 ms semantic timeout budget. The accepted Luna run used
135,678 input tokens and 7,678 output tokens at an estimated cost of $0.036350.
Terra and Sol were not rerun after Luna passed.

### D-019 - Realtime

Use `@openai/agents/realtime` over WebRTC with
`CLAROS_REALTIME_MODEL=gpt-realtime-2.1`. A short-lived credential is issued
only after assignment/question/mode/version validation. Both typed and voice
turns enter the same adapter/candidate boundary. Realtime may fetch context,
set a candidate, request rephrase, enter review, or report a voice issue; it
cannot approve, select coordinates, mutate a PDF, or export. One bounded
automatic reconnect is permitted; failure preserves state and exposes
**Retry voice** and **Continue by typing**.

### D-020 - Privacy and production defaults

Operational logs contain no raw PDF/question/answer text, audio, transcripts,
provider payloads, API keys, review tokens, or session secrets. Persist only
bounded conversation text required for the student’s active task; never store
raw audio. The Worker rate-limits API traffic by IP. FastAPI
also limits expensive requests within each process.

The original Cloud Run profile used 2 CPU, 2 GiB, concurrency 4, a 300-second
timeout and one instance while rate limiting was process-local.

### D-021 - Gate 1 frontend runtime and toolchain result

The frontend declares Node `>=22.12 <23`; the clean Gate 1 evidence run used
Node `v22.23.2`. Every direct npm dependency is exact-pinned and the lockfile
freezes transitives. ESLint remains on exact `9.39.4` because the selected JSX
accessibility plugin does not accept ESLint 10; this is a compatibility choice,
not permission for floating dependencies.

At Gate 1, the official Untitled CLI `0.1.64` was run with library version 8 and
only the seven then-approved primitives were accepted. That record is historical:
the September redesign superseded the Gate 1 foundation and removed its generated
layer after regression proof. `@openai/agents` was absent at Gate 1 and was added
at Gate 5 for Realtime. React strict-mode double mounting is not enabled at the
application root because pinned EmbedPDF 2.15.0 duplicates its document registry
during the development-only mount/unmount probe; deterministic unit, Storybook,
and fresh-server browser tests instead exercise teardown and remount behavior.

Development CSP permits inline React Refresh code while production does not.
Both permit `wasm-unsafe-eval` and blob workers required by PDFium. Production
browser smoke, rather than configuration inspection alone, is the acceptance
test for this exception.

### D-022 - Pinned EmbedPDF accessibility boundary

EmbedPDF 2.15.0 renders the authentic source in a shadow root. Claros applies a
small adapter repair for observed vendor markup: decorative raster layers have
empty alt text, decorative button SVGs are hidden from the accessibility tree,
and the page-scroll viewport is a named, keyboard-focusable region. The adapter
does not label worksheet content or alter document bytes. Because the repair
uses a pinned vendor class, any EmbedPDF upgrade is blocked until Storybook axe,
keyboard/screen-reader inspection, Range loading, and the production
CSP/WASM/worker flow are rerun.

### D-023 - Gate 3 transport contract freeze

FastAPI OpenAPI uses `snake_case`; generated browser types adapt into the
existing product-domain types rather than redefining them. The sole mutation
without `assignment_version` is initial `POST /api/v2/assignments`, because no
assignment exists yet. It accepts multipart form data containing exactly one of
`file` or `sample_id`. Every other mutation requires `assignment_version`, and
every JSON success returns the effective `version` with an ETag formatted as
`"assignment-version-{version}"`.

The V2 endpoint inventory is assignment create/status, authorized `GET`/`HEAD`
source streaming, page context, candidate creation, optional rephrase, review
issuance, confirmation, begin revision, export create/status/download, and
Realtime client-secret issuance. Cross-owner access at every nested endpoint
returns the same `404 assignment_not_found` response as a nonexistent object.
FastAPI validation errors are converted to the stable Claros error envelope;
they never expose Pydantic internals or submitted worksheet/answer text.

Upload analysis remains synchronous in P0. The manifest is durably written as
`analyzing` during the request, then as `ready`; a bounded timeout or handled
failure writes `analysis_failed`. Page context requires `question_id` and may
request the confirmed derivative preview. Its display crop is a top-left
integer milli-point rectangle authorized by the server and is not placement
authority.

Candidate text is preserved exactly after UTF-8 validation and is limited to
8192 encoded bytes as a security/resource envelope. This limit never controls
placement. Beginning revision increments the assignment version, retains the
last confirmed answer, and returns a neutral edit seed; `student_edited` is
assigned only when the student submits changed text. Gate 3 exposes frozen
rephrase and Realtime schemas but returns a stable recoverable
`provider_unavailable` response until Gates 4 and 5 install their providers.

### D-024 - Gate 3 manifest, version, and idempotency freeze

Public assignment version increments once for candidate replacement, rephrase
creation or selection, first confirmation, and begin revision. Review issuance,
export creation/status, and Realtime credential issuance return the current
version without incrementing it. Internal manifest generation may still change
for these operations through storage CAS.

Review tokens are random opaque values; persistence stores only an HMAC digest
and bindings for owner, assignment, question, candidate ID/version, exact-text
hash, placement hash, assignment version, and expiry. A durable confirmation
receipt keyed by token digest plus request digest makes an exact replay return
the original confirmation after process replacement. Any changed, expired,
invalidated, or stale replay fails without mutation.

Storage exposes only immutable create, exact read/range read, generation-bound
compare-and-swap, and exact generation-bound delete. A manifest mutation loads
bytes plus generation, validates owner/expiry/version, applies one pure domain
operation, serializes deterministic UTF-8 JSON without ASCII escaping, and
writes against the observed generation. A lost generation precondition maps to
`assignment_version_conflict`; the service does not retry over newer state.
Failed request cleanup deletes only exact objects created by that request.

### D-025 - Gate 3 execution and placement outcome (historical)

Gate 3 reserved 30 seconds of Cloud Run's 300-second request timeout for
recovery. Storage and document phases shared the remaining budget. Each GCS
RPC had a five-second timeout and transient retries stayed within eight
seconds. A handled analysis failure durably records `analysis_failed` and returns
the signed owner cookie needed to reload that state.

Deterministic placement algorithm `v2.0.1` evaluates candidates in the frozen
priority order but does not stop at an unsafe candidate. Collision, occupation,
or fit failure falls through to the next lower-priority class and ultimately to
appendix. It never relaxes bounds, collision, transform, 10pt, or exact-text
requirements to preserve an inline result.

Gate 3 production code is frozen at accepted clean checkpoint
`88cda664f55abf698a1d56567e814e024708ad0a`. The checkpoint contains no semantic
or Realtime provider implementation. Its rephrase and Realtime routes remain
the frozen, recoverable `provider_unavailable` boundary required before Gates 4
and 5.

### D-026 - Gate 3 remote-unblock decision (historical)

Passing local API, storage-contract, document, browser, audit, Terraform, and
manual PDF checks is necessary but does not substitute for production-container
and live revision-replacement evidence. A Windows Docker Desktop failure is a
bypassable local-environment problem and is not evidence against Cloud Run.
The authoritative container check is the dispatchable Ubuntu GitHub Actions job
for the exact commit: it builds the production Dockerfile, starts and restarts
the real FastAPI container, uploads a gold worksheet, exports and parser-reopens
completed PDFs, scans privacy-safe logs, and retains the logs/PDFs as workflow
artifacts.

Cloud Run, Artifact Registry, and private GCS formed the Gate 3 architecture.
The demo ran on one instance. The accepted deployment proved live GCS persistence, Cloud Run
revision persistence, cross-owner denial, and that client-supplied
`X-Forwarded-For` values cannot choose a fresh limiter key. Gates 4 and 5 may
exist only as excluded draft trees until Gate 3 is recorded; they are not
integrated, committed, or counted as Gate 3 progress. Gate 3 tasks 3.8 and 3.9
are complete against the evidence in `artifacts/v2/gate3/verification.md`.

### D-027 - Gate 3 adopted-cloud and remote-build disposition (historical)

The Gate 3 target was the billed project `claro-490122`, region
`us-central1`, service `claros`, and private bucket
`claros-assignments-490122`. Existing Cloud Run, GCS, Artifact Registry,
runtime/deployment identities, and GitHub WIF resources were imported into the
dedicated remote Terraform state.

GitHub's Ubuntu runner provided container acceptance. Google Cloud Build
used a clean committed archive and the digest-pinned BuildKit configuration
in `deploy/cloudbuild.yaml` to produce the Cloud Run image.

At that checkpoint, the proposed one-day bucket lifecycle and soft-delete
changes remained unapplied. The application enforced 24-hour logical expiry.
Removal of legacy project grants was deferred pending Gate 6 identity proof.

The Gate 0–3 feature history was re-baselined into one clean pull-request
commit after three secret-like synthetic test values were replaced. The clean
checkpoint has the exact tracked tree of the verified pre-scrub head, and both
GitGuardian and the Ubuntu container workflow pass on the re-baselined pull
request without weakening secret detection.

### D-028 - OpenPDF renderer promotion without production activation

The owner-directed 2026-09-11 migration supersedes D-016 and D-017 only for
the export rendering and final validation implementation. Python continues to
own preflight, physical IR, question grounding, deterministic fitting, placement
hashes, immutable object publication, and application state. The selected
OpenPDF path replaces ReportLab/pypdf rendering with a strict Java 21 child
process using OpenPDF 3.0.5, Apache FOP 2.11, PDFBox 3.0.8, Jackson 2.21.6, and
the existing allowlisted Noto Sans Regular font.

`CLAROS_PDF_ENGINE` accepts only `current` or `openpdf`. Selection is made once
at application construction; selecting OpenPDF verifies Java 21+, the shaded
worker JAR, the font checksum, and qpdf before serving requests. There is no
automatic fallback. The earlier Cloud Run template defaulted to `current`.
The Cloudflare configuration selects `openpdf`.

OpenPDF output is quarantined and cannot reach storage until qpdf succeeds and
the independent PDFBox process proves generated text, source preservation,
placement evidence, page counts, and renderability. Worker crashes, deadline
expiry, malformed status, output bounds, or either validator failure delete the
job directory, preserve confirmed answers, and publish nothing. PDF.js remains
a CI/release compatibility renderer and is intentionally absent from the
synchronous application request.

### D-029 - Cloudflare grant deployment target (2026-12-17)

The grant branch at `daeccd5` supplies the Worker, container and private R2
design. Its integration preserves the single V2 application and the December
PDF, authorization, typed recovery and exact-review fixes. This decision
supersedes the GCP release path. It records no deployment of these changes.

- One named Durable Object starts the container for admitted API requests.
  Static requests and public health checks leave it asleep. The demo allows
  two concurrent requests. FastAPI has a 120-second request budget.
- As of 2026-12-29 the Worker starts the backend on demand and ignores all
  legacy daily counters. Voice starts use the short per-owner rate limit
  without an hourly pool shared across visitors. The five-minute inactivity
  timeout, IP rate limit and cumulative Marin spending ceiling remain.
- The container reaches R2 through a private outbound HTTP intercept. Each
  object key has a Durable Object that serializes create-only writes,
  conditional replacements and deletes. A fresh generation on every write
  prevents stale deletes even when the bytes are identical.
- Verify owner isolation, byte ranges and recovery after restart using the
  [Cloudflare runbook](../../deploy/cloudflare/README.md). Roll back the
  Worker and its matching image together while retaining R2 and signing keys.

## Dependency plan

The lead alone edits dependency manifests and lockfiles. Pin current compatible
versions and retain a single lockfile per ecosystem.

### Add in Gate 1

| Purpose                | Packages                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open-code UI           | `radix-ui`, `lucide-react`, `clsx`, `tailwind-merge`, locally bundled Instrument Serif; Claros-owned source under `src/v2/ui`                                                             |
| PDF rendering          | `@embedpdf/react-pdf-viewer`, `@embedpdf/core`, `@embedpdf/engines`, `@embedpdf/pdfium`, `@embedpdf/models`, `@embedpdf/plugin-document-manager`, `@embedpdf/plugin-render`, all `2.15.0` |
| Server/workflow state  | `@tanstack/react-query`, `openapi-fetch`                                                                                                                                                  |
| Bounded animation      | `motion`                                                                                                                                                                                  |
| Deterministic UI tests | `msw`, `msw-storybook-addon`, Testing Library, `user-event`, `jsdom`, Storybook/Vitest browser integration                                                                                |
| Generated API          | `openapi-typescript` as a development dependency                                                                                                                                          |
| Quality                | ESLint flat config, TypeScript ESLint, React Hooks, JSX accessibility plugins                                                                                                             |

Retain the current compatible React 19 and TypeScript lines. Preserve XState,
Zod 4, React Router, Vite, Tailwind, Inter, Storybook, Vitest,
Playwright/axe, `clsx`, and `tailwind-merge`; avoid unrelated framework
upgrades during the foundation gate.

### Add in Gate 5

Add `@openai/agents` for its `@openai/agents/realtime` browser entry point only
when the Gate 5 voice adapter is implemented. Keeping it out of Gate 1 makes
the no-Realtime direct typed bundle boundary observable and avoids an unused
runtime dependency.

### Add in Gate 3

Runtime Python dependencies: FastAPI, Uvicorn, Pydantic Settings,
`python-multipart`, `itsdangerous`, Google Cloud Storage, pikepdf, pdfplumber,
ReportLab, pypdf, and the OpenAI Python client. The maintained alternative
exporter adds a Java 21 shaded worker with OpenPDF/PDFBox dependencies plus a
separate qpdf executable; it reuses the vendored Noto Sans font. Development dependencies:
pytest, pytest-asyncio, HTTPX, coverage, Ruff, and pip-audit. Use pinned
`requirements-server.txt` and `requirements-dev.txt` plus `pyproject.toml`
tool configuration, matching the repository’s historical packaging approach.

### Legacy dependency retirement

The V1 server and direct legacy viewer dependencies were retired with
`/legacy`. V2 retains Radix and Lucide and uses EmbedPDF for source viewing.

Before finalizing locks, verify the installed EmbedPDF tarball licenses, retain
font licenses, run `npm audit --audit-level=high` and `pip-audit`, and record any
exception in `RISKS.md`. The historical Untitled CLI migration is closed and
must not be rerun; review any future registry operation's entire diff before
acceptance.

## Gate 1 ownership

| Owner                      | Exclusive write scope                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Lead                       | Dependency manifests/locks; routing; providers; semantic tokens; XState/domain contracts; API/OpenAPI types; shared configuration |
| Open-code UI integrator    | Claros-owned primitives selected in D-009, after lead freezes dependency/theme paths                                              |
| Document-viewer integrator | EmbedPDF adapter and its isolated tests, after lead freezes source/context interfaces                                             |
| Feature-screen integrator  | Feature presentation and stories against frozen fixtures; no shared contracts or tokens                                           |
| Review agents              | Read-only evidence, contract, accessibility, security, and visual review                                                          |

Implementation scopes must remain disjoint. A requested cross-boundary change
returns to the lead before either agent edits it.
