# Claros V2 Design System

**Status:** Visual and interaction authority for the V2 mockup and implementation  
**Date:** 2026-09-04

---

## December tutoring amendment

Keep the question and directions first, with the original worksheet available
in a focus-managed dialog. Show current status, the latest checked reply, an
expandable transcript, independent mic, mute and stop controls, typed input and
an editable answer. Disclose processing before use. Use the accessible explicit
approval action. Display known tutor contributions and distinguish pending edits
from the exact approved version selected for export.

## 1. Design thesis

Claros combines an editorial, calm marketing surface with a direct, highly legible student workspace.

The design should communicate four ideas without relying on copy:

1. **The student is in control.**
2. **Speaking is easier than typing, but never mandatory.**
3. **The worksheet remains the source of truth.**
4. **Claros turns an approved answer into a completed document.**

The interface must not resemble an enterprise monitoring console, a generic chatbot, a PDF-debugging tool, or a children’s game.

### Brand character

- Calm
- Capable
- Accessible
- Precise
- Student-controlled
- Mature enough for high-school and college use

### Visual formula

```text
Round-inspired editorial atmosphere
+ high-contrast accessible application surfaces
+ concrete worksheet transformation
- enterprise telemetry
- AI-glow theater
- fake institutional claims
```

---

## 2. Product hierarchy

The product is organized around the student’s current question, not a permanent chatbot and not a permanent full-page PDF editor.

### Primary hierarchy during question work

1. Question progress
2. Exact question text
3. One continuous conversation with independent voice controls
4. Current answer draft or help turn
5. Exact-answer review
6. Source context

### Source worksheet behavior

- Answering at every width: one focused column with **View original worksheet** beside the question directions
- The original PDF opens in a read-only dialog with page navigation and zoom, using a full-screen treatment on mobile
- No required panel resizing
- No drag-to-place interaction
- No raw coordinates, font metrics, parser confidence, or bounding-box telemetry in the normal interface

### Question-check and recovery behavior

After document checking and before the first conversation, show a fast
`Check your questions` state. The question list is task-first; the authentic
worksheet is supporting evidence. The normal path has one dominant
accept-and-start action and one secondary `Something looks wrong` entry point.

Correction mode may add restrained numbered source highlights and temporary
selection feedback. It must not resemble a PDF annotation toolbar or expose
block IDs, geometry, confidence scores, or prompt/context terminology.

- Desktop: list and authentic page preview appear together within the existing workspace hierarchy.
- Mobile: list and correction controls remain first; the worksheet uses the existing full-screen treatment.
- Pointer: dragging may select visible question text, followed by an exact-text confirmation step.
- Keyboard/touch/screen reader: selectable page-text rows provide the same block selection and confirmation.
- Reordering provides explicit Move up and Move down actions; dragging is never required.
- Selection, focus, warnings, and active question use text and structure in addition to color.
- Reset and destructive removal require clear, lightweight confirmation appropriate to their impact.

---

## 3. Core screen: conversational worksheet workspace

Every unanswered question opens directly into the same persistent workspace. The
student does not select a mode. They may speak or type an answer, ask for concise
help, request a revision, or move to another grounded question in natural
language. Claros infers the conversational intent and clarifies ambiguity.

### Required components

- Pinned exact question text
- One Start/Stop listening control
- Independent Interrupt and Mute speaker controls
- Bounded student and Claros conversation turns
- Editable proposed-answer field in the same workspace
- **Make it clearer** only after a draft exists
- **Review answer →** only after a draft exists
- **View original worksheet** without leaving or resetting the conversation

Place the exact question first, using the landing page's Instrument Serif display
face. Follow it with the centered blue microphone, the current exchange, and the
typed conversation entry. Keep the mic position stable as the conversation
changes. Place a small audio meter beside the written status. Show the actual
microphone level while listening and the actual playback level while Claros
speaks. The meter settles in silence and is hidden while thinking. Keep written
status visible throughout. Show the student's answer in an editable line until it has
content, then expand it and reveal its review controls. Show the latest reply and keep earlier turns available in a bounded, keyboard-scrollable transcript. Reserve no space for an empty history.

---

## 4. Answer capture in the conversation

### Required components

- Pinned exact question text
- Disclose OpenAI speech and possible differences from the displayed reply.
  Keep device-only selection, mute and cancellation available during preparation.
  Offer Replay reply for the current completed stream. Never restart a partial reply.
- Explicit voice state based on actual capture/playback state: Ready, Listening, Thinking, Speaking, Interrupted, or unavailable
- Live/finished transcript labeled **Your words**
- Editable typed field
- Secondary actions:
  - **Edit words**
  - **Make it clearer**
- Primary action:
  - **Review answer →**

### Rephrasing comparison

When **Make it clearer** is selected, show two selectable cards:

```text
YOUR WORDS                     SUGGESTED WORDING
[student-derived version]      [AI rephrasing]
```

The selected card has a clear border and background change. The final-answer preview updates immediately.

---

## 5. Contextual help in the same conversation

### Required components

- Pinned exact question text
- Student and Claros turns with distinct but restrained surfaces
- One focused Claros prompt at a time
- Live captions and interruption controls in the functional product
- An editable answer proposal only when the student intends answer content
- Exact-answer review after the student states or types an intended final response

### Conversation styling

- Align both speakers on the same reading rail with visible speaker names.
- Set Claros's newest guidance in ink and use muted text for student turns.
- Do not use avatars, animated mascots, or decorative chat wallpaper
- Do not let the transcript extend indefinitely; collapse prior turns when the active task requires more space

---

## 6. Exact-answer review

This is the most important control state in the product.

### Required hierarchy

1. Heading: **Review your exact answer**
2. Approval instruction.
3. Provenance label:
   - **Your words**
   - **Suggested wording**
4. Exact final-answer text
5. Destination status:
   - **This answer fits on the original worksheet**
   - **This answer will use an attached answer page**
6. Actions:
   - **Change answer**
   - **Use this exact answer →**

### Forbidden copy

- Commit
- Inject
- Stamp
- Author lock
- Target space
- Placement token
- Semantic validation
- Immutable vector layer

These may exist internally but must not appear in the student experience.

---

## 7. Answer-added transition

The preferred transition visually connects the approved answer card to the answer area in the worksheet.

### Motion sequence

1. Primary approval button enters a brief loading state.
2. The answer card contracts or fades toward the document pane.
3. The answer region highlights.
4. The exact text appears in the destination.
5. Status appears: **Answer added to the worksheet.**

### Reduced-motion behavior

Immediately update both states and announce the result through an accessible status region. No essential meaning depends on animation.

---

## 8. Marketing-page structure

### Navigation

```text
Claros   How it works   Accessibility
```

Do not show sign-in, pricing, integrations, educator portals, or compliance pages until they exist.

### Hero

**Headline**

> Finish worksheets in your own words.

**Supporting copy**

> Speak or type your answers. Review the wording, then download a new PDF.

Center the headline, supporting copy, and one action to open the app above the
folded-paper illustration. Use neutral whites around the existing cobalt and
lavender artwork. Introduce the workflow on the landing page, then present the
sample and worksheet upload inside the app.

### Workflow and accessibility

Explain opening a worksheet, speaking or typing an answer, and reviewing the
exact text before downloading a new PDF. Describe supported files and make
clear that typing can replace voice and that the original PDF stays intact.

### Final CTA

> Have a worksheet to finish?

---

## 9. Color system

The landing page and the entire worksheet flow use the same white and blue
palette. The centered microphone uses the primary blue with a white icon.
Keep the original PDF colors intact in every preview and export.

The shared values live in `src/styles/v2.css`.

```css
--claros-ink: #172033;
--claros-muted: #5b667a;
--claros-quiet: var(--claros-muted);
--claros-control: #7586a0;
--claros-blue-line: #bad2fa;
--claros-line: #dfe6f0;
--claros-line-strong: #c8d2e1;
--claros-paper: #fff;
--claros-canvas: #f4f7fb;
--claros-soft: #f4f7fb;
--claros-blue: #155eef;
--claros-blue-dark: #0e4ab8;
--claros-blue-soft: #f2f7ff;
--claros-blue-mist: #e8f1ff;
--claros-green: #17795b;
--claros-green-soft: #ecf9f3;
--claros-error: #b42318;
--claros-night: #111a2c;
--claros-night-card: #19243a;
```

### Usage rules

- Use blue for primary actions, focus, selected wording and the active question.
- Use pale blue for the conversation panel and exact answer under review.
- Identify both inline and attached placement with text and a blue document icon.
- Reserve green for successful outcomes and red for errors.
- Keep the same header, question progress and review link during answer review.

---

## 10. Typography

### Marketing

Use the locally bundled Inter typeface for headlines, body copy, and controls.
Distinguish the hero through scale and weight.

### Application

Use Inter or the existing product sans-serif throughout.

```css
font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
```

### Minimum sizes

- Application body: 15–16 px
- Question text: 28–38 px desktop, 26–32 px mobile
- Button text: 14–16 px
- Status/supporting text: 12–14 px
- Avoid 10 px interface text except nonessential marketing annotations

---

## 11. Shape, spacing, and elevation

### Radius

- Buttons: 10–12 px
- Small cards/fields: 10–12 px
- Workflow cards: 14–18 px
- Major app shell: 20–24 px
- Do not use full pills for every control

### Spacing

Use an 8 px base rhythm with larger 12/20/28/40 px working increments. Question screens need generous space around the prompt and answer controls.

### Elevation

- Application panels: subtle border before shadow
- Main product mockup: one broad ambient shadow
- Active review card: blue-tinted border and restrained shadow
- No glow on ordinary controls

---

## 12. Accessibility requirements

- No interaction requires dragging or resizing
- Complete keyboard flow
- Minimum 44 px primary interactive target height
- Clear focus-visible states
- Live captions for voice interaction
- Voice state is written explicitly, not shown only by a waveform
- No color-only status
- High-contrast body text on solid surfaces
- Typed fallback available at every point
- Reduced-motion behavior implemented
- Task content appears before full worksheet context on narrow screens

---

## 13. Component inventory

### Foundation

- `AppShell`
- `TopBar`
- `ProgressLabel`
- `SourceContextPane`
- `QuestionHeader`

### Conversation workspace

- `ConversationWorkspace`
- `VoiceStateControl`
- `LiveTranscript`
- `ConversationTurn`

### Answer control

- `WordingComparison`
- `AnswerReviewCard`
- `DestinationStatus`
- `ApprovalButton`
- `AnswerAddedState`

### Document

- `WorksheetPreview`
- `ActiveQuestionRegion`
- `CommittedAnswerOverlay`
- `AnswerPagePreview`

### System states

- `DocumentCheckState`
- `UnsupportedDocumentState`
- `VoiceUnavailableState`
- `ExportProgressState`
- `ExportCompleteState`

---

## 14. Implementation guidance

Keep the current React, Vite, TypeScript, Tailwind, Claros-owned open-code
primitives, Radix accessibility primitives, Lucide, XState, EmbedPDF, Storybook,
and Playwright foundation. Rebuild information architecture and component states
without replacing the product state machine or server-owned authority.

Current supporting libraries:

- Motion for limited answer-placement and state transitions
- TanStack Query for server state
- MSW for deterministic Storybook and test states
- OpenAI Agents SDK for Realtime voice integration

The mockup is a product-direction artifact, not production code. Production implementation should translate its layout into reusable React components and validate every state in Storybook before connecting live Realtime or PDF services.
