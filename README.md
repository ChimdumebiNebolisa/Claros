# Claros

Claros helps students who find typing difficult put their own answers into short-answer worksheets. Students can type or speak, check the detected questions against the source, review their exact wording, and approve each answer before it reaches a new PDF.

**[Try Claros in your browser](https://useclaros.tech/app)** and select **Try the biology sample**. Use fictional worksheets only. Worksheet text and drafts may go to OpenAI, and starting voice sends audio to OpenAI Realtime. See [how the demo handles your data](docs/PUBLIC_DEMO_GUIDE.md).

Worksheets, voice, tutoring, rewrites and PDF exports have no shared daily quota. Short-term request limits still apply. Generated speech uses a separate cumulative spending allowance.

![Claros landing page on desktop](docs/images/claros-home.png)

## Try the workflow

1. Choose the [biology sample](public/fixtures/claros-biology-short-answer.pdf) or upload a supported worksheet.
2. Check each question against the original PDF. Correct any selections, then choose **Looks right. Start**.
3. Type an answer or use **Start speaking** if voice is available. You can finish the whole worksheet without a microphone.
4. Choose **Review answer**. Check the wording and placement, then select **Use this exact answer**.
5. Open **Review answers** and choose **Create PDF**, then **Download completed PDF**. You can export after one approval. Unanswered questions stay blank, and the original PDF stays unchanged.

In the conversation, “I want to write it by myself” moves the cursor to **Your answer**. Typing `Write: Go back.` puts “Go back.” in an empty draft without switching questions. If clearing a draft fails, choose **Retry save** before reloading.

![Detected questions beside the original worksheet](docs/images/claros-question-check.png)

Use a selectable-text, sequential short-answer PDF up to 10 MiB, eight pages, and forty questions. Scans, password-protected PDFs, and unsupported layouts may be rejected. When a grounded answer cannot safely fit on the original page, Claros shows that it will use an attached answer page before asking for approval.

## Run locally

Read the [local reconstruction handoff](docs/v2/RECONSTRUCTION.md) for the
current tutoring contract, migration, release blocks and safe rollback. The
[public evaluation runner](experiments/claros_v1/README.md) separates fixed
diagnostics from independent assessment. The earlier V2.1 study is historical.

Use **Python 3.11**, **Node.js 22.12 or later in the 22.x series**, JDK 21 and Maven 3.9.11. Install qpdf on macOS or Linux. On Windows the launcher downloads and verifies qpdf if needed.

From the repository root, create and activate a virtual environment.

**Windows PowerShell**

~~~powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
$env:CLAROS_TEST_QPDF_PATH = powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-qpdf.ps1
~~~

**macOS or Linux**

~~~sh
python3.11 -m venv .venv
. .venv/bin/activate
qpdf --version
~~~

On macOS and Linux, both the launcher and the tests find qpdf on `PATH`. On Windows, keep the PowerShell session open so pytest can find the downloaded executable through `CLAROS_TEST_QPDF_PATH`. Otherwise it can skip PDF integration tests.

**Install and start**

~~~sh
python -m pip install --require-hashes -r requirements-dev.txt
npm ci
npm start
~~~

Once the frontend and OpenPDF worker finish building, open [the local workspace](http://127.0.0.1:8080/app). Try approving one answer and downloading the sample. Typed answers and PDF export work without an API key.

### Optional live features

Use [.env.example](.env.example) as a template for a local `.env` file. Preserve any existing settings. Set `CLAROS_OPENAI_API_KEY` on the server and enable the features you want, then restart the server with `npm start`.

| Feature | Setting |
| --- | --- |
| Question mapping and checked tutoring via OpenAI | `CLAROS_SEMANTIC_ENGINE=openai` |
| Checked tutoring with local mapping | `CLAROS_REALTIME_ENGINE=openai` with `CLAROS_TRANSCRIPTION_SCOPE_VERIFIED=false` |

Keep keys out of Git and the frontend.

## Run the tests

Stop the local server with Ctrl+C and use the same shell. The browser suite starts its own server on port 18080 and uses fictional worksheets and replayed voice events. No live provider key is required.

~~~sh
npm test
python -m pytest backend/tests -q
npx playwright install chromium
npm run test:e2e
~~~

## Architecture and user data

React, XState and EmbedPDF drive the worksheet workspace. FastAPI owns signed sessions, document validation, question mapping, exact confirmation, placement and export. The OpenPDF path checks derivatives with qpdf and PDFBox before publication. The [Cloudflare deployment](deploy/cloudflare/README.md) serves static assets on the Worker and runs the existing Docker backend on demand with a private R2 bucket. Local development uses the filesystem store.

The question workspace keeps the current exchange and answer editor on one screen. **View original worksheet** opens the read-only PDF with navigation and zoom. Conversation and answer review are separate. An inferred contribution can produce a separate suggestion. Only deliberate composition or selection changes the draft. The exact answer still needs approval. Wait for **Draft saved** before reloading. If two tabs edit the same question, use **Compare drafts** to choose which wording to keep. Clearing a saved draft also clears it from draft readback. It leaves separately approved wording available for review.

Typed and transcription-only messages follow one checked server path. Set `CLAROS_TRANSCRIPTION_SCOPE_VERIFIED=true` only after verifying the server-negotiated transcription session. With paid speech enabled, normal-speed conversation uses GPT-Live 1.2 through a same-origin FastAPI WebSocket. GPT-Live speaks directly. Claros explains unfamiliar words in plain language and leaves assessed answers to the student. When an explanation would solve another question, Claros should demonstrate the reasoning on a different topic. If a checked typed reply fails, edit the message or choose **Retry** to ask again. History omits silent replies and marks interrupted phrases with an ellipsis. Luna Fast monitors completed exchanges in the background. Prompts guide the conversation and cannot guarantee that a spoken answer stays within tutoring policy. Neither model can edit the worksheet through the live channel. The server owns all provider credentials. Scribe mode and device playback use transcription-only WebRTC. Choose **Start speaking** once. Pause to send a completed utterance. Speak again while Claros is thinking or talking to interrupt and continue in the same conversation. A spoken “stop” ends capture and pauses the worksheet. Resume the worksheet and choose **Start speaking** to open the mic again. **Pause microphone** stays in effect when a reply finishes. **Stop listening** ends capture and leaves unfinished words for review. Uncertain transcripts stay editable. Switching tabs closes the microphone. Under **Voice settings**, opt into spoken replies to typed messages. At 1×, the server can stream approved replies in OpenAI’s Marin voice. Set an authorized cumulative speech limit with `CLAROS_SPEECH_BUDGET_CENTS` and enable the OpenAI Realtime engine. Zero disables paid speech. Device voices handle fallback and all answer review. See [playback verification](docs/v2/RECONSTRUCTION.md#spoken-replies). Use keyboard or button approval in the exact review. Reload restores saved work and academic exposure. It cannot recover missing conversation text.

For implementation decisions, start with the [V2 execution PRD](CLAROS_V2_SOL_ULTRA_EXECUTION_PRD.md), [product contract](CLAROS_V2_PRODUCT_CONTRACT.md), [design reference](CLAROS_V2_DESIGN.md) and [engineering guide](docs/agents/engineering.md).
