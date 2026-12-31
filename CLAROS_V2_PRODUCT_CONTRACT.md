# Claros V2 Product Contract

**Status:** Build contract for the Nerdy AI Hackathon submission  
**Product category:** Accessibility-first, voice-first worksheet completion workspace  
**Primary product sentence:** Claros helps students who find typing difficult talk naturally with one worksheet agent, review the exact final wording, and place only the approved answer into a completed PDF.

---

## Live voice amendment

This amendment supersedes earlier pre-release assessment rules for active
live speech only. It does not change closed assessment, scribe-only, typing,
student approval, deterministic PDF placement or export requirements.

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
Keep standalone “hmm” and “I see” in the history without playing a reply.
Questions and longer thoughts beginning with those words still get a turn.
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

Measure each turn from the student's last audible speech to meaningful
tutor audio. Report follow-ups separately, including interruptions, missing
replies and any disclosure of assessed content. Target less than two seconds.

## Tutoring amendment · 28 December 2026

The owner-supplied Claros v1.0 reconstruction pack, red-team revision 1, governs
tutoring, consent, provenance, release and evaluation. Its RT01–RT22 amendments
take precedence over prior progressive-help levels, per-question checks, model
tools, inferred dictation and unarmed voice approval. Keep the current worksheet,
private storage, review, deterministic placement and derivative export contracts.
Follow the [active design](openspec/changes/claros-reconstruction/design.md).

Respond to the learner's actual intent. Protect every missing assessed component
across the whole assignment. Recognize specific contributions when nondecisive,
adapt to confusion and yield to deliberate composition. Preserve even an incorrect
answer. Flag known tutor wording at review and export without changing approved
PDF text. No correctness oracle, compulsory teaching, or unlocking after pressure.
Known closed assessments require approved accommodations. Scribe-only excludes
coaching and automatic rewriting. Stop excluded use without asking for a diagnosis.

## 1. Product thesis

Many students can formulate an answer more easily than they can type it into a worksheet. The problem is not always comprehension; it is often the physical and operational burden of entering text, moving between a tutor and a PDF, and placing the result into the correct answer area.

Claros closes that loop:

```text
worksheet context
→ one continuous conversation that adapts to the student's intent
→ reviewable final wording
→ explicit student approval
→ reliable PDF completion
```

Claros is not primarily a chatbot and not primarily a PDF editor. It is a **question-by-question learning and completion workspace whose input and output are worksheets**.

---

## 2. Positioning and audience

### 2.1 Primary audience

Students who can express ideas more easily by speaking than by typing, including students affected by:

- dysgraphia;
- motor limitations;
- temporary injury;
- fatigue or pain;
- other barriers to sustained keyboard input.

A diagnosis is not required to use the product.

### 2.2 Age framing

Claros V2 is demonstrated with middle-school and high-school short-answer worksheets, but the product is **not positioned as an all-purpose K–12 platform**.

Current framing:

> Built for students who find typing harder than thinking through the answer.

Nerdy demo framing:

> Starting with secondary-school short-answer worksheets.

Out of scope for V2:

- a child-directed under-13 consumer product;
- elementary reading instruction;
- district administration, teacher dashboards, grading, or classroom rostering.

### 2.3 Core promise

> **The answer is yours. Getting it onto the page can be easier.**

Supporting explanation:

> Say what you know or talk through what you do not. Claros turns your input into a reviewable answer and places only the version you approve onto the worksheet.

Trust statement:

> Nothing is written to the completed PDF until the student approves the exact text.

---

## 3. One adaptive conversation

Every active question opens directly in one persistent conversation. It
supports speaking a known answer, discussing a question, and
working through a misconception. Help leaves a meaningful decision or inference
for the learner. A definition, example, analogy or follow-up hint can be the
whole answer to a short question. Claros considers earlier guidance on that
question before releasing a new reply. A student who already supplied their own
answer can move directly to wording review.

Claros infers whether the student is stating an answer, asking for help,
revising wording, or moving to another question. If intent is ambiguous,
Claros asks one short clarifying question.

Contact checks, misunderstandings, corrections, and unclear transcripts receive a response to the conversation before worksheet coaching. A draft comes from an intentional student quote. An incoming turn preserves existing editor text.

Speech and typed input remain available in the same workspace. Changing input
method or conversational intent does not discard the current draft, bounded
conversation, active-question binding, or a healthy voice session.

### 3.1 Known-answer intent

Purpose: remove the typing bottleneck when the student already knows the answer.

Flow:

```text
student speaks or types
→ Claros produces a draft
→ student may keep or improve the wording
→ student reviews exact text
→ student approves
→ Claros writes the answer into the completed PDF
```

Default behavior:

- Preserve the student’s meaning and wording.
- Normalize punctuation, capitalization, and obvious speech disfluencies.
- Do not introduce a new factual claim.
- Do not silently replace the draft with polished model language.

Available actions:

- **Use my words** - keep the normalized transcription.
- **Make it clearer** - request a visibly labeled suggested rephrasing.
- **Edit** - manually change the draft.
- **Use this exact answer** - explicitly approve the exact visible text.

### 3.2 Guided-help intent

Purpose: provide contextual tutoring without turning the product into an automatic answer generator.

Start from the current intent, verified learner contributions, task and available
evidence. Teach a nondecisive prerequisite, demonstrate a distinct example,
decompose, diagnose or give focused feedback as useful. Change strategy after
stagnation. Acknowledge missing evidence. Offer skip or human help when safe
teaching runs out. Never supply even one separately assessed missing component.
Stop on request and preserve the learner's own intended wording.

### 3.3 The conversation reaches mandatory review

Dictation, contextual help, and typed input all reach the same mandatory review state:

```text
FINAL ANSWER
[exact answer text]

This exact text will be added to Question N.

[ Change answer ]   [ Use this exact answer ]
```

No conversational intent bypasses exact review and approval.

---

## 4. Answer provenance and student control

### 4.1 Claros may

- transcribe speech;
- apply only lossless transcription cleanup that preserves numeric, operator,
  identifier, and other meaning-bearing punctuation;
- ask guiding questions;
- suggest clearer wording when requested;
- show a suggestion beside the student’s original wording;
- place the selected answer into the completed PDF;
- route long answers to an attached answer page.

### 4.2 Claros may not

- silently create a final answer from the worksheet alone;
- treat tutoring conversation as answer approval;
- hide that wording was suggested or changed by the model;
- infer approval from casual phrases such as “yeah” or “okay” during tutoring;
- write an answer before explicit confirmation;
- claim that model-rephrased text was verbatim student language;
- invent PDF coordinates or unsupported document structure.

### 4.3 Candidate origin

Every answer candidate carries one origin value:

```text
student_verbatim
student_normalized
claros_rephrase
student_after_guidance
student_edited
```

The user interface exposes the meaningful distinction:

- **Your words**
- **Suggested wording**

Internal provenance is retained for validation and testing, not displayed as technical telemetry.

### 4.4 Rephrasing contract

When the student selects **Make it clearer**, the interface shows both versions:

```text
YOUR WORDS
Plants need sunlight because it helps them make their food.

SUGGESTED WORDING
Sunlight helps plants make their food.

[ Keep my wording ]   [ Use suggestion ]
```

Selection creates a new candidate. Only a subsequent exact review and explicit approval can place it. Preserve qualifiers, units, uncertainty, claims and attribution. Never introduce assessed vocabulary.

---

## 5. Voice interaction contract

### 5.1 Voice-first, never voice-only

The complete workflow must remain usable through:

- speech;
- keyboard;
- pointer or touch;
- accessible switch/keyboard navigation where supported by the browser.

### 5.2 Explicit voice confirmation

A transcript alone cannot confirm. Use the dedicated accessible button or
keyboard action. Voice approval can only be enabled with verified intentional
capture, explicit arming for a fresh exact review and the exact phrase
**Use this exact answer**. Playback, edits, interruption, navigation, expiry or
uncertainty disarm it. No current ASR-only transport meets that condition.

### 5.3 Required voice states

The interface exposes text labels for:

```text
Ready
Listening
Thinking
Speaking
Interrupted
Connection lost
Microphone unavailable
```

A waveform or color change may supplement these labels but may not replace them.

### 5.4 Required voice controls

- Start speaking
- Stop listening
- Interrupt Claros
- Mute/unmute spoken output
- View live captions
- Continue by typing

Voice disconnection must preserve the current draft and conversation state.

---

## 6. Worksheet and PDF contract

### 6.1 Supported V2 document class

V2 supports native-text, sequential short-answer PDF worksheets in which question text can be grounded to source content.

Initial limits:

- up to 8 pages;
- up to 40 questions;
- machine-readable text;
- short-answer prompts;
- no required freehand drawing;
- no claim of arbitrary PDF compatibility.

Scanned/image-only PDFs are rejected with a clear explanation in V2. OCR is a later capability.

### 6.2 Source immutability

The uploaded source PDF is never overwritten.

Claros creates a derivative completed file from:

```text
immutable original PDF
+ exact confirmed answers
+ validated placement decisions
```

### 6.3 Physical and semantic separation

The document engine has three responsibilities:

1. **Physical extraction** - deterministic text, page, line, rectangle, form-field, and coordinate evidence.
2. **Semantic mapping** - an OpenAI model groups existing source blocks into questions and context using block identifiers.
3. **Geometry resolution** - deterministic code decides whether and where an answer can be placed.

The model may identify source block IDs. It may not generate authoritative coordinates.

### 6.4 Question fidelity

- Question wording is copied exactly from source evidence.
- Claros does not paraphrase questions in the completed document.
- Question order follows the original document.
- Questions that cannot be grounded confidently cause a controlled rejection rather than an invented mapping.

### 6.4A Student-verifiable question setup

Automatic question detection remains the normal path. After analysis, the
student sees the ordered questions Claros found and accepts them with one action
when they are correct. Before answering begins, the student may repair a missed,
incorrectly grouped, false, or visibly misordered question.

- The original validated automatic mapping remains immutable analysis evidence.
- The active mapping may be corrected only through server-known physical text block IDs.
- A pointer rectangle is only a way to choose visible blocks; it is never stored as semantic or placement truth.
- The server reconstructs and previews exact question wording before a correction is saved.
- Unchanged and reordered questions retain stable identity; visible numbers derive from current order.
- Added or corrected questions receive a fresh deterministic placement-capability decision.
- Dragging has an equivalent keyboard, touch, and screen-reader block-selection path.
- Reset restores the retained automatic mapping without another model call.
- Structural correction is locked once candidate, review, confirmed-answer, revision, rephrase, or export state exists.

### 6.5 Placement outcomes

Every confirmed answer receives one of three outcomes:

#### Inline placement

Used when the original worksheet contains a validated answer region with adequate readable space.

#### Attached answer page

Used when the question is understood but the original page has no safe region or the approved answer cannot fit at a readable size.

The attached page includes:

- exact original question text;
- original source page number;
- exact approved answer;
- a stable question identifier.

#### Rejection

Used when the question or relevant source context cannot be grounded safely.

Claros never shrinks text indefinitely, overlaps surrounding content, or guesses where an answer belongs.

### 6.6 Export behavior

- Export is available after at least one answer has been confirmed.
- Unanswered questions remain blank.
- The student may review and revise confirmed answers before export.
- Revising an answer invalidates the old confirmation and requires approval again.
- Export preserves ordinary Unicode text and punctuation.
- The final PDF must open in current Chrome and Adobe Acrobat Reader.

### 6.7 Default artifact

The default output is one completed PDF containing:

1. original worksheet pages with safe answers placed inline; and
2. attached answer pages for answers that could not safely fit inline.

A fully reconstructed worksheet is not the default because it can detach questions from instructions, diagrams, equations, and surrounding context.

---

## 7. Student interface contract

### 7.1 State sequence

```text
upload
→ document check
→ check detected questions
→ question focus
→ persistent conversation and editable draft
→ exact review
→ answer added
→ next question / all-answer review
→ export
```

### 7.2 Question-first workspace

During learning, the active question is the primary unit. The interface shows:

- exact question text;
- the relevant directions and a **View original worksheet** action that opens the authentic read-only PDF;
- the continuous conversation;
- the current editable draft or help state.

The answering workspace uses one task column. Question setup and completed-copy review may show an authentic preview when it supports the task.

### 7.3 Initial question screen

Required actions:

```text
Start listening / Stop listening
Type a message or answer
Mute speaker / Interrupt
View worksheet
```

The conversation and draft controls must be understandable without onboarding or tooltips.

### 7.4 Exact-review screen

The final answer is visually separated from:

- tutoring transcript;
- rough speech transcript;
- source worksheet text;
- model explanation.

Required actions:

```text
Hear it
Edit
Use my words / Use suggestion, when applicable
Use this answer
```

### 7.5 Placement feedback

Student-facing copy:

- **Your answer fits on the worksheet.**
- **This answer will appear on an attached answer page.**
- **Claros could not safely match this question.**

Do not expose raw X/Y coordinates, font telemetry, character metrics, vector terminology, or internal plan tokens.

### 7.6 One dominant action per state

Examples:

- Start session
- Stop speaking
- Use this answer
- Continue to Question N
- Download completed PDF

Secondary actions remain visible but visually subordinate.

---

## 8. Accessibility requirements

### 8.1 Interaction

- Complete keyboard path.
- Visible focus rings.
- No drag-only or resize-only requirement.
- Minimum 44×44 CSS-pixel primary targets.
- No action represented only by color.
- No forced time limit for answering.

### 8.2 Legibility

- Application body and controls: 15–16px minimum target size.
- Question text: 20px or larger on desktop.
- Supporting status text: 13px minimum.
- Strong text/background contrast.
- Sans-serif typography throughout the application.

### 8.3 Audio and motion

- Live captions for both student and Claros speech.
- Spoken output may be muted while text remains available.
- Outside direct live voice, Claros may send the released reply to OpenAI
  for expressive AI speech. Preserve emphasis, quantities and negation. Do
  not add tutoring, filler or reactions. Stream after text assessment without
  checking synthesized speech a second time. Minor spoken variations are
  possible. The displayed text is authoritative.
- Interruption, mute and navigation stop pending and playing speech. Never
  resume automatically. Replay of the latest complete speech uses memory only.
  Fall back to a device voice before playback or to visible text after a cutout.
- Offer device-only speech. Exact review, spelling, learner wording and
  worksheet readback stay on the device. Speech cannot authorize a change.
- Respect `prefers-reduced-motion`.
- Answer-placement animation must degrade to an immediate state change.

### 8.4 Error recovery

- Microphone failure never blocks typed completion.
- Realtime failure preserves the current answer draft.
- Export failure does not erase confirmed answers.
- Unsupported PDF errors state what is unsupported and offer the sample worksheet.

---

## 9. Marketing contract

### 9.1 Approved framing

- Accessibility-first worksheet workspace
- Voice-first, not voice-only
- One agent that adapts between dictation and concise help
- Exact student approval
- Original PDF preserved
- Completed PDF returned

### 9.2 Prohibited or unsubstantiated claims

Do not publish claims such as:

- “used across 1,200+ classrooms”;
- FERPA/COPPA certification;
- teacher oversight dashboards;
- LMS integrations;
- “zero layout drift”;
- guaranteed compatibility with all worksheets;
- “every character was written by the student” when Claros can rephrase;
- free pricing, enterprise deployment, or incorporation claims unless true.

### 9.3 Recommended FAQ answer

**Does Claros answer the worksheet for me?**

> Claros can transcribe what you say, help you think through a question, and suggest clearer wording. You choose the final answer and review the exact text before Claros writes it onto the worksheet.

---

## 10. Visual design contract

### 10.1 Brand qualities

```text
calm
capable
accessible
precise
student-controlled
```

Not:

```text
enterprise-autonomous
childish
clinical PDF debugger
chatbot dashboard
```

### 10.2 Marketing surface

- editorial serif for major headings only;
- sans-serif for body text, navigation, and controls;
- white and atmospheric blue surfaces;
- cobalt primary action;
- generous whitespace;
- real workflow transformation above the fold;
- one dark trust section;
- no fabricated telemetry or social proof.

### 10.3 Application surface

- sans-serif throughout;
- solid, high-contrast surfaces;
- large controls;
- 8–12px control radius and 12–16px card radius;
- limited status chips;
- no glass effect behind critical text;
- no tiny uppercase operational labels;
- no mascots, streaks, points, or confetti.

### 10.4 Meaningful motion

Animation is limited to:

1. voice-state transitions;
2. answer candidate moving into its worksheet destination;
3. question-to-question progression.

---

## 11. Technical boundary

```text
Claros
│
├── Cloud Run                         keep
├── Google Cloud Storage              keep
│
├── Document engine                   rebuild
│   ├── PDF preflight/normalization
│   ├── deterministic physical IR
│   ├── OpenAI semantic block mapping
│   ├── deterministic region resolver
│   └── derivative PDF assembly
│       ├── safe answers inline
│       └── unsafe answers on attached pages
│
├── React application                 rebuild the flow
│   ├── React + Vite
│   ├── Tailwind + Claros-owned open-code primitives
│   ├── XState for user-visible workflow
│   ├── TanStack Query for server state
│   ├── Motion for bounded transitions
│   ├── Storybook + MSW for states
│   └── EmbedPDF for source rendering
│
├── OpenAI Realtime
│   ├── browser WebRTC
│   ├── short-lived credential from backend
│   └── one adaptive conversation
│
└── OpenAI Responses
    ├── semantic source-block grouping
    ├── structured outputs
    └── no authoritative geometry
```

Suggested PDF stack for the permissive-license V2 path:

```text
pikepdf
pdfplumber
reportlab
pypdf
```

---

## 12. V2 state machine

```text
idle
└── uploading
    ├── rejected
    └── analyzing
        ├── rejected
        └── ready
            └── question.focus
                ├── conversation.ready
                │   ├── conversation.listening
                │   ├── conversation.thinking
                │   ├── conversation.speaking
                │   └── conversation.drafting
                ├── candidate.review
                │   ├── candidate.compare
                │   ├── candidate.edit
                │   └── candidate.confirming
                ├── placement.inline
                ├── placement.appendix
                └── answer.saved
                    ├── question.next
                    └── worksheet.review
                        ├── answer.revise
                        └── export.ready
                            ├── exporting
                            ├── export.failed
                            └── export.complete
```

---

## 13. Demo scope and acceptance criteria

### 13.1 Required demo corpus

- one polished high-school biology worksheet;
- one middle-school science worksheet;
- one non-science short-answer worksheet;
- generated variants covering line boxes, blank regions, multi-page order, long answers, Unicode, and appendix routing;
- one controlled scanned-PDF rejection.

### 13.2 Required end-to-end demonstrations

1. One real conversation that moves naturally between dictation and concise help.
2. Spoken and typed turns that preserve context and produce an editable intended-answer draft only when warranted.
3. Optional visible rephrasing comparison.
4. Exact answer approval.
5. Inline answer placement.
6. Attached answer-page fallback.
7. Revision invalidating prior confirmation.
8. Completed PDF export.
9. Microphone failure with typed continuation.

### 13.3 Pass/fail invariants

- Exported text exactly matches the approved answer.
- No model-generated coordinate is treated as physical truth.
- No answer overlaps source content.
- No answer is reduced below the configured readable-size floor.
- Overflow moves to the attached answer page.
- Original PDF bytes remain unchanged in storage.
- Question wording is copied from source evidence.
- Keyboard-only completion works.
- Realtime failure does not lose the draft.
- No unsupported product claim appears in the public mockup.

---

## 14. Build order

1. Freeze this contract and the state machine.
2. Build interface states in Storybook with fixtures while keeping fixtures outside the ordinary application runtime.
3. Implement the PDF engine against the gold corpus.
4. Connect upload, assignment, confirmation, placement, revision, and export APIs.
5. Add OpenAI Realtime after the deterministic workflow is complete.
6. Record the final demo only after the unified conversational path and both placement outcomes pass end-to-end tests.

---

## 15. Final decision rule

A feature belongs in Claros V2 only when it strengthens this loop:

```text
understand the exact worksheet question
→ let the student answer or learn
→ preserve the student’s final choice
→ return one usable completed PDF
```

Anything else is deferred.
