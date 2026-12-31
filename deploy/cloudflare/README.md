# Cloudflare deployment

The Worker serves the Vite build on `https://useclaros.tech`. The public
`/health` endpoint checks the Worker only and leaves the container asleep.
Worksheet API requests and live sockets share a named Durable Object per
Worker version. Each release starts its own Docker backend on demand so a
warm container cannot keep serving a previous image to the new release.
Reconnect voice after switching versions. The backend writes to a private R2 binding
through a Container outbound HTTP intercept.

## Runtime updates

The final image uses a digest-pinned Wolfi base with Python 3.11, Java 21,
qpdf and fontconfig. Python wheels are hash-checked in a separate build stage.
The PR workflow scans the same image that passed the container tests.

Wolfi's `libexpat1=2.11.0-r0` predates the
[upstream fix for CVE-2026-137992](https://github.com/libexpat/libexpat/pull/1537).
For that package revision only, the Dockerfile builds and tests a pinned
upstream revision and replaces the shared library used by Python and fontconfig.
The APK database still reports the distribution version. Check
`/usr/share/licenses/expat/upstream-commit` for the build revision. When
refreshing the base, verify the package includes the fixes before removing
this temporary build. [Trivy's Wolfi coverage](https://trivy.dev/docs/latest/coverage/os/wolfi/)
excludes unfixed issues, so compare the installed versions with upstream
advisories as well as checking the scan.

## Verify before deploying

Use Node 22, Python with the development requirements, and Docker on Linux
or WSL for the native Wrangler smoke test.

```sh
npm ci
npm run build
node --test deploy/cloudflare/tests/router.test.mjs
npx --yes wrangler@4.173.1 deploy --dry-run --config deploy/cloudflare/wrangler.toml
npx --yes wrangler@4.173.1 dev --local --config deploy/cloudflare/tests/wrangler.toml
```

While the local Worker is running, use a second terminal.

```sh
python deploy/cloudflare/tests/smoke.py
```

The smoke config is loopback-only. It tests synthetic document storage,
guarded writes and deletes, worksheet approval, both OpenPDF placements,
owner isolation and container restart with Wrangler's local R2. The evidence
records whether idle shutdown was observed or a controlled stop was needed.
Live OpenAI and TLS require separate production checks.

## Prepare resources

1. Verify the Cloudflare account, Workers Paid and Containers access, and
   remaining usage allowances. Add the domain to Cloudflare and confirm DNS
   delegation before assigning the Worker custom domain.
2. Create the private Standard R2 bucket named in the Worker config. Set and
   verify the expiry rule for assignment objects. The API independently
   enforces the 24-hour logical access window.

   ```sh
   npx --yes wrangler@4.173.1 r2 bucket lifecycle add claros-worksheets expire-assignments assignments/ --expire-days 2
   npx --yes wrangler@4.173.1 r2 bucket lifecycle list claros-worksheets
   ```

3. Set `CLAROS_COOKIE_SECRET`, `CLAROS_REVIEW_TOKEN_SECRET`, and
   `CLAROS_OPENAI_API_KEY` as Worker secrets. Generate the first two as separate
   high-entropy values. Keep production secrets out of local config, command
   arguments and the frontend. Keep the signing secrets across compatible
   releases so existing anonymous sessions retain access.

## Release and recovery

Deploy with the checked-in config first. It leaves the worksheet API disabled.
Verify HTTPS, canonical redirects and static pages. Enable traffic with
`wrangler deploy --config deploy/cloudflare/wrangler.toml --var CLAROS_API_ENABLED:true`
only after confirming authorized provider access and reviewing available usage.
Run the browser and HTTP workflow with synthetic worksheets, including a
container restart, a secure owner cookie and actual text and voice.

The container has a five-minute timeout after its Durable Object becomes inactive.
The API allows two concurrent requests and FastAPI retains its 120-second
request timeout. The Worker starts the backend on demand. It ignores the old
runtime, upload, voice, tutoring, speech, rewrite and export counters.
There is no shared daily quota or service-wide hourly voice quota.
The edge still limits requests per IP. FastAPI rate-limits uploads, voice
starts and tutoring, including **Make it clearer**, over short windows.
The cumulative Marin ceiling covers only generated speech. Transcription
and tutoring can incur charges beyond the old daily request counts.
Monitor allocated Container time, Worker and read/write usage, and OpenAI
usage separately. Published usage allowances are shared by the account.

The pinned public biology PDF reuses its blank, grounded question analysis
inside one running container. Each start still creates a private assignment.
Uploaded documents use isolated extraction and validated block mapping.
The browser can display the selected bytes during processing. After analysis
it reuses them only if the source digest matches the server's record.

GPT-Live speaks directly. Luna monitors in Fast mode after playback begins.
Typed turns use standard processing. The cumulative speech budget includes
active and standby time, background supervision and separate speech rendering.
An explicit rejection before session creation settles as refused with no
charge. Timeouts, ambiguous upstream failures and missing final usage retain the
reservation. Only a fixed category reaches the browser, never provider text.
For a provider limit, check the production API key's monthly spend limit as
well as project and organization limits and available credit. These controls
are separate from the cumulative Claros speech allowance.
The browser may play an exact, digest-verified Marin
line for fixed controls after checking that the release is current.

For an incident, redeploy with the checked-in API-disabled config to keep the
landing page available. For rollback, retain the Worker version and its matching
Container image. Keep the R2 bucket and signing secrets so compatible revisions
can recover existing sessions.

Keep a self-contained Git bundle of the release and its last compatible
rollback outside the working checkout. Record both Worker version IDs and
matching container image digests with it. Restore to a fresh directory using
`git clone --branch main <bundle> <directory>`, verify the recorded commit,
then run `python -m pytest backend/tests/integration/test_assignment_flow.py::test_typed_confirmation_partial_export_and_restart`
with the development dependencies. Require a schema 3 writer and successful
reopening, approval and download before using a restored checkout. A branch
name alone does not establish which image is serving traffic.

## Spoken tutoring

For verified server-negotiated transcription pass `--var CLAROS_TRANSCRIPTION_SCOPE_VERIFIED:true` alongside the API enable flag. Set `CLAROS_SPEECH_BUDGET_CENTS` to the authorized cumulative ceiling for the existing store. The private billing/speech.json ledger must survive deployments and assignment expiry. To stop generation, deploy the same compatible reader with `CLAROS_TUTORING_ENABLED:false`, `CLAROS_TRANSCRIPTION_SCOPE_VERIFIED:false` and `CLAROS_SPEECH_BUDGET_CENTS:0`. Keep the API available for review and export. Do not restore an older writer over v3 manifests.
