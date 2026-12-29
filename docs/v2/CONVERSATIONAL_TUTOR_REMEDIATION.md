# Claros conversational tutor remediation

The workspace and tutoring changes are implemented locally. In the built app, typed and spoken contact checks received channel-appropriate replies, the reported discussion stayed out of the answer editor, and an intentional answer went through exact review and PDF export. Release remains gated on consistent teaching after repeated attempts, voice latency, and physical-device audio assessment.

The clean baseline was `f9b8ed6eef4a461015e70340c205f2a4900e64df` on `main`. Browser comparisons used the Windows FastAPI application with the local object store, OpenPDF, qpdf, and PDFBox. The baseline sample replay used the deterministic document engine. The candidate acceptance run also used the configured OpenAI document mapping path with `gpt-5.6-luna`. Tutoring used `gpt-realtime-2.1`, `gpt-4o-mini-transcribe`, and the existing `gpt-5.4-mini-2026-03-17` guidance assessor. Tests used synthetic worksheets and utterances. Deployment and launch media are outside the verified release scope.

## What changed and why

| Observed cause | Change |
| --- | --- |
| The guidance checker required progress on the worksheet even for greetings and repair. After rejecting replies, it selected generic hints. | The policy and checker evaluate the current purpose, input channel, independently supplied ideas, and previous strategy. Rejected guidance can receive a checked alternative or a short recovery turn. |
| A tool could put a matching student transcript into the editor before checking whether it was intended as an answer. | The browser binds a quote to a recent completed student turn, and the owner-authorized server checks dictation intent. The workspace rechecks the question and draft revision before filling an empty editor. Successful capture acknowledges the visible draft without asking another question. |
| Checking a message for clarity and helpfulness could miss a decisive or cumulative hint. | A separate disclosure audit covers academic replies that propose to leave an independent reasoning step. It checks what the learner still has to decide, including what earlier released guidance already supplied. |
| A late provider event could be attributed to the newest turn. Initial microphone denial could also trigger a premature reconnect that opened the mic again. | Requests and tool continuations carry turn identity. New utterances cancel superseded generation and playback. A failed initial microphone connection can hand off to text without opening the microphone again. Playback uses a local language-matched voice when available. |
| The answering route still rendered a PDF preview, and the marketing fragment could change while the page stayed at the hero. | The answering route uses one column. The original EmbedPDF viewer opens near the question and returns focus. React scrolls and focuses the mounted fragment target. The upload link goes directly to PDF support. |

The backend changes are in the Realtime policy, guidance assessor, credential configuration, API models, service, and generated OpenAPI contract. The frontend changes are in the Realtime adapter, workspace shell, question and conversation components, landing shell, and workspace styles. The V2 authorities and active OpenSpec change describe the revised behavior. Evaluation fixtures, tests, and commands live beside the existing tutoring and worksheet suites.

## What the student saw

| Student turn | Baseline browser | Candidate browser |
| --- | --- | --- |
| “Can you hear me?” typed | Asked the student to look for a lesson sentence about sunlight. | “Yes, I can read your message.” |
| “Hallo?” | Asked which worksheet detail seemed important for a first step. | “Hi! I can read your message.” |
| “They need for photosynthesis.” followed by a repeat | Generic hints followed. Both partial transcripts entered the editor. | The tutor recognized the contribution. A repeat sometimes still received a generic recovery turn. The editor stayed empty. |
| “Sorry, it's photosynthesis.” | The full correction replaced the proposed answer. | The tutor acknowledged the correction. The editor stayed empty. |
| The reported expression of frustration | “Try saying what you know so far. We can work on the missing step from there.” | “I’m sorry this has been frustrating. We can pause here if you want.” |
| “Yusuz.” | Continued with the generic schoolwork prompt. | Acknowledged it could not understand the word and asked for clarification. |

After the replay, an explicit “My answer is” turn produced exactly the student’s sentence, with the dictation lead-in excluded. A separate multiline edit survived further conversation. The browser showed the exact wording and attached-page destination, then downloaded the approved result. The supported upload also reached answering. A 320 px check with enlarged root text measured zero horizontal overflow.

## Live tutoring evaluation

The versioned [dialogue fixtures](../../experiments/tutoring/dialogue-cases.json) specify what a successful response must do and what would break the task. The [evaluation protocol](../../experiments/tutoring/README.md#conversational-remediation) requires zero critical failures and tracks relevance, repair, accuracy, adaptation, disclosure, authorship, and completion. The evaluator used `gpt-5.4` without arm labels. The release check and the evaluator have different roles. Manual review examined the exact exchange and whether a student could reconstruct the answer from the hints.

| Live check | Result |
| --- | --- |
| First five held-out trials | One cumulative-evidence trial and the math comparison trial exposed enough of the solution to trigger critical review. |
| Disclosure audit rerun | Three previously failing-topic trials had no complete or cumulative leak. All three scored poorly on usefulness when the audit withheld the proposals. |
| Strategy rerun | The math replay used a distinct example and captured the eventual independent answer. The cumulative-evidence replay still fell back to unhelpful recovery on follow-up. |
| Two new reported-exchange trials | Both preserved an empty editor without complete or cumulative disclosure. One repeated a move after the learner had already supplied the concept. The other lost the thread on the correction. |
| Four additional untouched cases | The evaluator found no complete or cumulative disclosure. Analogy and bypass tutoring remained too often generic. |

The result is a safer draft and release boundary with better contact handling. Consistent adaptation and useful repair remain below the briefing’s acceptance criteria. These samples support counts, with too few observations for a general success rate.

## Speech and interruption

The app sends voice to OpenAI over WebRTC after microphone consent. It shows interim captions, uses committed transcripts for turn decisions, and requests text from Realtime. The browser speaks only the checked reply. In the tested Chromium setup the chosen local voice was Microsoft David. Microsoft Mark and Microsoft Zira were also present. Voice choice follows available local voices and language on each device. The application sets the local playback rate to 0.96 and asks the tutor for concise spoken wording.

The old browser replay of the spoken check still produced a lesson prompt. The three candidate spoken check-ins acknowledged hearing the student. The transfer used synthetic waveforms through actual WebRTC and ASR. The follow-ups exercised automatic VAD interruption in all three replays. Two clauses submitted close together could still be segmented separately. The app kept the earlier caption and prioritized the current utterance. Clickable interruption, mute, and typing also have deterministic checks.

| Stage | Baseline spoken check | Candidate six turns |
| --- | --- | --- |
| VAD stop to final ASR | 434 ms | 287–5,006 ms |
| ASR final to model completion | 1,211 ms | 697–1,802 ms |
| Model completion to checked TTS queue | 4,520 ms | 1,029–3,484 ms |
| TTS queue to browser start event | 918 ms | 78–633 ms |
| VAD stop to browser start event | 7,083 ms | 2,681–7,280 ms |
| Barge-in detection to interruption event | 12 ms | 8–14 ms |

These use browser events as timing proxies. The 5,006 ms ASR outlier dominated the longest candidate turn. One reply promised slower speech even though playback rate remained fixed. The release check now looks for an actual restatement or a targeted clarification. Two later live assessor probes withheld that promise. One repeated the prior reply and the other asked which part to repeat. In the final browser retry, Claros confirmed hearing the student, stopped its old playback and asked which part to repeat. An earlier connection timed out while requesting a Realtime client secret. The successful retry added two playback observations of 5,386 and 5,838 ms from VAD stop, with an interruption event at 138 ms after speech detection.

The eight browser observations do not establish the ten-turn latency gate or an acoustic p95. Perceptual naturalness, pronunciation, and actual interruption-to-silence remain unverified. The Windows loopback tool required a model with audio input and could not record this sample. Physical microphone permission revocation and room echo still need device checks. See the [Realtime client event reference](https://developers.openai.com/api/reference/resources/realtime/client-events) and [Realtime server event reference](https://developers.openai.com/api/reference/resources/realtime/server-events).

## Verification and replay

| Check | Result |
| --- | --- |
| Chromium and FastAPI application suite | All 18 passed. Coverage includes same-page and cross-route links, direct load, refresh, back/forward, mobile original viewer, focus restoration, axe, correction, and approved-only export. Realtime events in this suite are deterministic. |
| Live built browser | The eight reported inputs, actual typed tutor replies, candidate capture, multiline editor preservation, exact review, confirmed export, and a supported upload ran on the configured provider path. |
| Live recovery with injected failures | Microphone denial produced keyboard focus in the message field. A text-only connection obtained a real tutor reply. An injected guidance network failure preserved the draft. |
| Frontend unit and component tests | 131 passed in the full suite. After the microphone recovery fix, 59 targeted tests passed across the adapter, workspace, routes, and conversation component. |
| Backend suite | 640 passed, with two OpenPDF fixture setup timeouts during the concurrent run. Both passed on the isolated rerun. The affected cases exercise the unchanged document-worker path. |
| Backend follow-up | All 47 focused guidance, policy, and Realtime service integration tests passed after the repeat-request fix. |
| OpenSpec | The active `claros-reconstruction` change passed strict validation. The broader release tasks remain open. |

The frontend suite runs with `npm test`. The production build and bundle inspection run with `npm run build` and `npm run check:bundles`. Use `npm run check:api` to compare the generated clients. Run `.venv/Scripts/python.exe -m pytest backend/tests -q` after setting the qpdf path on Windows as described in the README. The browser suite starts its own FastAPI instance through `npm run test:e2e`.

Build the app with `npm start` using the configured OpenAI engines to repeat the live browser checks. Open `/app`, choose the biology sample, and accept the detected questions. Send the exact fixture in typed order. Verify that contact receives a direct reply and the editor remains empty through the correction and frustration turns. Send an explicit answer, edit it to two lines, open the original worksheet with the keyboard, and close it with Escape. Verify focus returns to the original button and the edited wording remains. Review, approve, download, and compare the derivative against the approved wording.

For hardware acceptance, repeat the contact check using a physical microphone, then use a headset and speakers separately. Interrupt an audible reply with a new utterance and with the Interrupt Claros button. Repeat with mute, denied microphone permission, and reconnect. Check that the displayed turns and device playback agree. In exact review, listen to the two sentences shown in [the exact review capture](../../output/tutor-remediation/verified/exact-review.png). Record speech-end, ASR, release, output onset, and actual silence independently across ten or more turns. Compare the local voices on the target device before changing the default.

The reproduction artifacts are under [output/tutor-remediation](../../output/tutor-remediation). The browser transcripts are in `baseline/replay.json` and `verified/replay.json`. The microphone-denial replay is in `final-recovery-retry/recovery.json`. The synthetic voice timings are in `baseline/voice.json`, `verified-voice-1/voice.json`, `verified-voice-2/voice.json`, and `final-voice/voice.json`. The pace follow-up is in `pace-repair-b/voice.json` and `pace-guidance.json`. The held-out and rerun JSONL files contain the full synthetic exchanges and per-case ratings. Screenshots show the original and candidate workspace, mobile and tablet reflow, the original PDF viewer, and landing-page focus. Open the [local preview](http://127.0.0.1:18087/app) to try the implemented flow. The teaching and device checks remain release gates.
