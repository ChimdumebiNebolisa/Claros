## Purpose

Defines the question-first, responsive, accessible student experience from
worksheet upload through exact review, answer revision, and PDF download.

## ADDED Requirements

### Requirement: Truthful upload and readiness flow
The workspace MUST expose distinct upload, document-checking, rejected, and
worksheet-ready states. Client checks MUST validate file type and size promptly,
while server validation remains authoritative. Progress MUST be event-derived;
when stages are unavailable the UI MUST show an indeterminate message rather
than invented percentages.

#### Scenario: Student uploads a worksheet
- **WHEN** a file passes the immediate browser checks
- **THEN** the UI submits it, announces analysis, and displays only backend-reported stages or one truthful indeterminate state

#### Scenario: Worksheet is ready
- **WHEN** analysis completes successfully
- **THEN** the UI shows title, page count, supported-question count, safe warnings, `Start Question 1`, and `View worksheet`

### Requirement: Fast question verification before answering
After analysis, newly created assignments MUST present `Check your questions`
with the detected ordered questions, page numbers, authentic worksheet source,
one obvious accept-and-start action, and one repair entry point. Correct
detection MUST require only that single acceptance action and MUST NOT require
per-question confirmation.

#### Scenario: Detected questions are correct
- **WHEN** the student chooses the primary accept-and-start action
- **THEN** Claros version-authorizes the detected mapping and opens the first question without loading correction-block evidence

#### Scenario: Student opens repair
- **WHEN** the student indicates that something looks wrong
- **THEN** Claros enters a dedicated correction state without turning the normal worksheet viewer into a general PDF editor

### Requirement: Equivalent correction operations
Before answering, correction mode MUST support adding a missed question,
fixing an existing question's source selection, removing a false question,
reordering by stable identity, and resetting to the detected mapping. The
student MUST see exact server-reconstructed wording before an add or replace is
saved.

#### Scenario: Keyboard-only correction
- **WHEN** dragging is unavailable or not preferred
- **THEN** the student can select the same page text blocks, preview exact wording, save, reorder, reset, and finish setup using keyboard-operable controls

#### Scenario: Pointer selection is used
- **WHEN** the student drags across the worksheet preview
- **THEN** the browser maps the temporary rectangle to server-projected blocks, the server revalidates their identifiers, and selection is communicated by text and controls as well as color

### Requirement: Question-first responsive hierarchy
The active question MUST precede source context in reading and DOM order and
MUST remain the primary task at every viewport. The answering workspace MUST
use one task column with directions, current exchange, a bounded expandable
transcript and the editable answer. The full original PDF MUST be available
on demand in a keyboard-accessible dialog.

#### Scenario: Active question is opened
- **WHEN** the student opens an active question
- **THEN** the question workspace has no persistent PDF crop or reserved column and offers View original worksheet near the question

#### Scenario: Mobile worksheet is opened
- **WHEN** the student invokes `View original worksheet` below 768 CSS pixels
- **THEN** an accessible full-screen dialog renders the actual source, traps focus, and restores focus to the invoking control when closed

### Requirement: One persistent conversational workspace
Every unanswered question MUST open directly in one conversational workspace
without a mandatory mode selection. The same agent MUST infer whether the
student is dictating, asking for concise help, revising, or requesting grounded
question navigation, and MUST clarify ambiguous intent before drafting or
navigating. Changing intent or input method MUST preserve the healthy session,
bounded conversation, exact question binding, and current draft.

#### Scenario: Unanswered question receives focus
- **WHEN** an unanswered question receives focus
- **THEN** conversation, typing, voice, the editable draft area, and `View original worksheet` are understandable and keyboard reachable without onboarding or a path choice

### Requirement: Complete typed operation
Typed input MUST complete the same conversation at every voice state,
including when microphone permission or Realtime fails. Failure MUST preserve
the candidate and relevant conversation state and MUST NOT require upload or
page reload.

#### Scenario: Microphone is unavailable
- **WHEN** permission is denied before or during an answer
- **THEN** the UI announces `Microphone unavailable`, preserves current text, and offers immediate `Continue by typing`

#### Scenario: Voice disconnects after conversation turns
- **WHEN** the Realtime connection is lost after relevant turns exist
- **THEN** the UI preserves the bounded transcript and candidate and allows the student to finish the final answer by typing

### Requirement: Distinct comparison and exact-review states
Rough transcript, tutoring turns, wording comparison, and exact review MUST be
visually and semantically distinct. Mobile comparison MUST stack selectable
versions. Exact review MUST expose `Hear it`, destination, `Change answer`, and
`Use this exact answer` as its dominant action and MUST not expose internal
placement or token terminology.

#### Scenario: Student requests a rephrase
- **WHEN** a safe suggestion is available
- **THEN** the UI shows `Your words` and `Suggested wording` simultaneously with non-color selection state before entering exact review

#### Scenario: Exact review is announced
- **WHEN** a fresh review snapshot loads
- **THEN** focus and screen-reader structure identify the exact-review heading, exact text, provenance, destination, and explicit actions

### Requirement: Answer review and partial export flow
The worksheet review MUST list questions in source order with answered or
unanswered state, concise confirmed-answer preview, destination, edit, and
jump-to-question actions. It MUST offer export after at least one answer is
confirmed and MUST leave unanswered questions blank.

#### Scenario: One of several questions is confirmed
- **WHEN** the student opens worksheet review
- **THEN** the confirmed answer and remaining unanswered questions are distinguishable and `Download completed PDF` is available

### Requirement: Accessible and restrained interaction
The complete workflow MUST support keyboard, pointer, touch, semantic labels,
visible focus, at least 44x44px primary targets, captions, text voice states,
mute without lost text, no color-only meaning, no forced answering timeout,
200 percent text zoom, and reduced motion with equivalent live-region updates.
No required action may depend on dragging or resizing.

#### Scenario: Keyboard-only completion
- **WHEN** a student uses only keyboard navigation and typed input
- **THEN** upload, conversation, answering, comparison, review, confirmation, revision, export, download, and dialogs remain operable and understandable

#### Scenario: Reduced motion is requested
- **WHEN** the operating system reports reduced-motion preference
- **THEN** placement and question transitions update immediately and announce the resulting state without essential animation

### Requirement: Honest marketing surface
The public route MUST explain the adaptive one-agent conversation, exact approval, source
preservation, accessibility, supported-PDF limits, and the final CTA using an
authentic screenshot or live preview of the implemented product. It MUST NOT
publish fabricated metrics, customers, pricing, certifications, integrations,
institutional claims, or an HTML recreation presented as a worksheet.

#### Scenario: Marketing page loads
- **WHEN** a visitor opens `/`
- **THEN** the prescribed Claros navigation and product promise appear without loading PDF or Realtime runtime bundles

#### Scenario: A visitor follows a PDF support link
- **WHEN** the visitor opens the accessibility fragment or follows the PDF support link from the workspace
- **THEN** the corresponding target is brought into view and receives keyboard focus after the route renders

### Requirement: Same-browser restoration
An unexpired anonymous assignment MUST restore through a server-managed signed
session when the same browser reloads a V2 assignment URL. No assignment bearer
secret may be stored in `localStorage` or `sessionStorage`.

#### Scenario: Authorized assignment reloads
- **WHEN** the browser revisits an assignment with its valid owner session
- **THEN** Claros restores current version, confirmed answers, candidate state, and the active or next incomplete question

### Requirement: Preserve worksheet identity during setup

The workspace SHALL bind each setup result to the assignment version and
keep every selection and preview scoped to its current page and question.

#### Scenario: A setup read fails after a successful upload
- **WHEN** the student retries setup after a temporary read failure
- **THEN** the workspace requests the same assignment without a second upload

#### Scenario: A student changes page during correction
- **WHEN** a previous page has a selection or a pending preview
- **THEN** changing pages clears the selection and ignores old results
