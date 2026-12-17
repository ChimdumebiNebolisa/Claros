# Claros

Claros helps students who find typing difficult put their own answers into short-answer worksheets. Students can type or speak, check the detected questions against the source, review their exact wording, and approve each answer before it reaches a new PDF.

Open the [public demo](https://useclaros.tech/app) with a synthetic worksheet. The demo has a shared daily limit that resets at midnight UTC. Use the local setup below when all three ten-minute windows have been used.

![Claros landing page on desktop](docs/images/claros-home.png)

## Try the workflow

1. Open the workspace and upload a supported worksheet or choose the [synthetic biology sample](public/fixtures/claros-biology-short-answer.pdf).
2. Inspect the detected questions and correct any source selections before accepting the mapping.
3. Answer by typing, or start voice when a microphone and the live service are available.
4. Review the exact words and their placement, then approve the answer.
5. Download a new PDF. A partial export contains only approved answers. Your original file is preserved.

![Detected questions beside the original worksheet](docs/images/claros-question-check.png)

Use a selectable-text, sequential short-answer PDF up to 10 MiB, eight pages, and forty questions. Scans, password-protected PDFs, and unsupported layouts may be rejected. When a grounded answer cannot safely fit on the original page, Claros shows that it will use an attached answer page before asking for approval.

## Run locally

Use Node 22, Python 3.11 or 3.12, Java 21, Maven 3.9.11, and qpdf. The Windows launcher can obtain the pinned qpdf distribution if needed.

~~~sh
python -m venv .venv
# Activate the environment for your shell.
python -m pip install --require-hashes -r requirements-dev.txt
npm ci
~~~

Copy `.env.example` to `.env` for local use. The default configuration supports typed answers without an API key. To use live question mapping or speech, set `CLAROS_OPENAI_API_KEY` on the server and select `openai` for `CLAROS_SEMANTIC_ENGINE` or `CLAROS_REALTIME_ENGINE` respectively. Keep keys out of Git and the frontend. Run the application and open [the local workspace](http://127.0.0.1:8080/app).

~~~sh
npm start
~~~

FastAPI serves the built Vite frontend and the V2 API. OpenPDF produces the completed worksheet. The browser suite uses fictional worksheets and replayed voice events so it can run offline.

~~~sh
npm test
python -m pytest backend/tests -q
npx playwright install chromium
npm run test:e2e
~~~

## Architecture and user data

React, XState and EmbedPDF drive the worksheet workspace. FastAPI owns signed sessions, document validation, question mapping, exact confirmation, placement and export. The OpenPDF path checks derivatives with qpdf and PDFBox before publication. The [Cloudflare deployment](deploy/cloudflare/README.md) serves static assets on the Worker and runs the existing Docker backend on demand with a private R2 bucket. Local development uses the filesystem store.

For verification and public demo boundaries, see [supported use and privacy](docs/PUBLIC_DEMO_GUIDE.md). Product and design history remain in the [V2 contract](CLAROS_V2_PRODUCT_CONTRACT.md), [design reference](CLAROS_V2_DESIGN.md), and [Git history](https://github.com/ChimdumebiNebolisa/Claros/commits/main/).
