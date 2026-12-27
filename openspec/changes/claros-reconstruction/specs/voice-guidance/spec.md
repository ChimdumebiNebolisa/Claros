## Purpose

Defines one adaptive voice conversation, captions, constrained Realtime
authority, exact-state voice confirmation, and typed recovery without data loss.

## ADDED Requirements

### Requirement: Authorized short-lived Realtime sessions
The browser MUST connect to OpenAI Realtime over WebRTC using a short-lived
credential issued only after the server validates owner, assignment, active
question and assignment version. A standard provider API key
MUST never reach the browser.

#### Scenario: Authorized student starts voice
- **WHEN** the active assignment, question, version, and owner all match
- **THEN** Claros issues a short-lived client credential and the browser may open that bounded Realtime session

#### Scenario: Context is stale
- **WHEN** the requested question or assignment version is no longer active
- **THEN** credential issuance fails safely and no provider credential is returned

### Requirement: Explicit accessible voice controls and states
Voice UI MUST expose Ready, Listening, Thinking, Speaking, Interrupted,
Connection lost, and Microphone unavailable as text. It MUST provide start,
stop capture, interrupt output, speaker mute/unmute, live captions, retry, and
`Continue by typing`. Capture and playback MUST remain independently controllable,
and Listening MUST be shown only while microphone capture is active.
A waveform or color MUST never be the sole state indicator.

#### Scenario: Claros begins speaking
- **WHEN** playback begins for checked guidance
- **THEN** the UI displays `Speaking`, exposes an interrupt and mute control, and keeps matching text available

### Requirement: One agent adapts to conversational intent
The agent MUST infer whether a turn requests answer capture, concise help,
revision, or grounded question navigation. It MUST minimize interruption when
capturing a known answer, offer concise grounded help when requested, and ask a
short clarification when intent is ambiguous. It MUST NOT introduce a
materially new fact or make a fragment more complete without student choice.

#### Scenario: Student provides a complete direct answer
- **WHEN** the captured turn contains a usable answer
- **THEN** Claros creates one student-derived candidate and moves toward review without adding substantive content

The conversation MUST remain grounded in the exact active question and allowed
source context, ask one focused question at a time when help is wanted, avoid
unsolicited lectures, and stop tutoring when the student intends an answer.
Discussion and command turns MUST NOT become the candidate automatically.

When a student asks what the question means, Claros MUST explain the task
without automatically supplying a polished worksheet response. It MAY explain
relevant terms, facts, concepts, and missing relationships, including a concept
central to the prompt, and MUST choose the least demanding useful intervention
according to the student's difficulty. When the student requests a
ready-to-submit answer, including repeatedly, Claros MUST help the student
construct it from the active question and their existing reasoning rather than
supply a complete response disguised as an example or ask the student to
repeat model-authored wording. This boundary MUST NOT become a lecture,
accusation, fixed hint sequence, or quiz after the student has already supplied
a usable intended answer.

On an initial direct ready-answer request, Claros MAY ask one focused question
without also supplying its conclusion. If that intervention does not work,
Claros MUST use recent conversation history and change strategy rather than ask
a substantially equivalent question. Progressive help MAY explain one missing
concept, identify the small set of concepts the response needs without
composing the response, and invite the student's own wording. Claros MUST skip
unnecessary levels, keep each turn concise, ask at most one question per
response, and use only one assistance level per turn. After a direct answer
demand, a concept explanation MUST cover only one component and omit at least
one substantive idea, evidence item, or reasoning link required to satisfy the
full prompt. It MAY repeat a guiding question only when the student asks for
repetition or when a later question introduces genuinely new information.

After repeated pressure for a finished answer, Claros MAY state one brief,
non-moralizing capability boundary once per active question. It MUST
immediately continue in the same response with one useful progressive-help
level, MUST NOT repeat the boundary, and MUST NOT mention policy or cheating or
leave the student with a bare refusal. If the student presses again without
supplying intended answer content, Claros MUST use terse needed-concept labels
or fragments and MUST NOT explain another concept or connect those concepts
into a response.

#### Scenario: Student repeatedly requests a finished answer
- **WHEN** the student asks Claros to provide a ready-to-submit response to the active question
- **THEN** Claros gives useful grounded help toward constructing the response without supplying the finished worksheet answer in the student's place
- **AND** after an ineffective guiding question, Claros changes to a concise concept explanation or another more supportive assistance level instead of paraphrasing the same question
- **AND** it may state the answer-writing boundary once before immediately continuing with useful help
- **AND** another demand after that boundary receives only terse needed-concept labels or fragments rather than another connected explanation

#### Scenario: Student remains stuck after concept explanation
- **WHEN** the student still needs help after Claros has explained the missing concept
- **THEN** Claros may identify the small set of concepts the response needs and invite the student's own wording without composing a complete response

#### Scenario: Student already states a usable answer
- **WHEN** the student supplies usable intended wording during progressive help
- **THEN** Claros stops tutoring and immediately creates a student-derived candidate unless a genuinely necessary clarification is required by the worksheet

#### Scenario: Student asks what the question means
- **WHEN** the student asks for comprehension help rather than stating an intended answer
- **THEN** Claros explains what the question asks and does not automatically create a candidate from that explanation

#### Scenario: Student moves from help to an intended answer
- **WHEN** the student indicates readiness and then states a final response
- **THEN** Claros creates a `student_after_guidance` candidate from that response and enters the normal review flow

#### Scenario: Transcript exists without final response
- **WHEN** conversation turns contain ideas but the student has not stated a final answer
- **THEN** no candidate is eligible for review or confirmation solely from the transcript

### Requirement: Application-owned turn and draft relationships
Completed transcription events MUST carry application-observed session and turn
identity. The application, not the model, MUST bind an intended draft to the
matching completed student turns and current question. The model MUST NOT be
required to guess or return private source-turn identifiers.

#### Scenario: Model proposes an answer draft
- **WHEN** the model requests a draft from student-intended answer text
- **THEN** the adapter binds it to matching completed student turns and rejects unknown or materially changed text

### Requirement: Narrow Realtime authority
Realtime MAY request active question context, set a student-derived candidate
with source-turn evidence, request clearer wording, enter exact review, or
report a voice issue. It MUST NOT approve for the student, select or alter
geometry, rewrite source questions, choose an arbitrary question, export, or
write a PDF. Every product mutation MUST pass the normal authenticated API and
version checks.

#### Scenario: A tool submits an intent
- **WHEN** the agent requests an application action
- **THEN** the tool result MUST remain pending until the application reports acceptance, failure, rejection, timeout, or supersession for the originating question and context
- **AND** the agent MUST acknowledge navigation, draft or review success only after application acceptance

#### Scenario: A student asks about progress
- **WHEN** the student requests status
- **THEN** the agent MUST use fresh application state for drafts, persistence, review, approval and export

#### Scenario: A student requests relative navigation
- **WHEN** the student requests a relative move such as `next` or `back`
- **THEN** the destination MUST be resolved from the application's actual active question

#### Scenario: Navigation is accepted by the application
- **WHEN** a grounded navigation intent is resolved and the active question changes
- **THEN** the tool result MUST report the destination's actual number and exact application-owned question text before Claros acknowledges success

#### Scenario: Application action is stale or fails
- **WHEN** the application rejects or supersedes an intent, or it no longer matches its originating question or context
- **THEN** the result reports failure or supersession and Claros MUST NOT announce success

#### Scenario: Voice tool requests PDF write
- **WHEN** a model emits a tool name or payload outside the permitted schema
- **THEN** the adapter rejects it without changing candidate, answer, placement, or export state

### Requirement: Exact-state voice confirmation
Voice confirmation MUST invoke the same server confirmation operation as the
button and MUST be accepted only while exact review is active and the student
uses the canonical phrase `Use this exact answer`. Casual agreement or the
phrase in any other state MUST NOT confirm.

#### Scenario: Exact phrase is spoken during review
- **WHEN** the active fresh review matches the candidate and the canonical phrase is recognized
- **THEN** Claros submits the bound confirmation request through the normal authenticated path

#### Scenario: Student says yes during tutoring
- **WHEN** `yes`, `okay`, or another casual agreement is spoken outside exact review
- **THEN** no confirmation request is created and the conversation continues in its current state

### Requirement: Voice failure preserves progress
On permission denial, connection failure, or audio failure, Claros MUST preserve
the current candidate and bounded relevant turns, attempt at most one automatic
reconnect, expose `Retry voice` and `Continue by typing`, and avoid duplicate
candidates from replayed events. It MUST never require worksheet re-upload.

Interrupting output MUST NOT destroy a healthy session. A necessary reconnect
MUST preserve and replay bounded application-owned conversation context.

#### Scenario: Realtime disconnects after a draft
- **WHEN** voice connectivity fails with candidate text present
- **THEN** the same exact text remains editable and the student can complete review and confirmation by typing and keyboard

#### Scenario: Replayed transcript event arrives
- **WHEN** a reconnect repeats an already processed event identity
- **THEN** Claros ignores the duplicate and retains one candidate revision

### Requirement: Exact answer playback is optional assistance
The exact-review state MUST offer `Hear it` to speak the displayed candidate on
demand. Playback failure or unavailability MUST NOT prevent button or keyboard
confirmation of the visible exact text.

#### Scenario: Playback is unavailable
- **WHEN** the student activates `Hear it` but audio output fails
- **THEN** the exact text remains visible and `Use this exact answer` remains available

### Requirement: Pre-release tutoring check
Claros MUST hold prospective Realtime guidance before it reaches the student.
The application MUST check the complete prospective message against the owned
active question, available worksheet evidence, prior released guidance and
student contributions. The application MUST keep a meaningful reasoning step
for help-seeking students and select an alternative approach when a prior
intervention failed. Direct dictation and optional wording comparison retain
their exact-answer workflow.

#### Scenario: Answer-bearing definition requested as a hint
- **WHEN** the learner asks for a hint, analogy, definition or worked example
- **AND** the proposed turn alone or with earlier Claros guidance completes the active question
- **THEN** the proposed turn is withheld from visible captions, history and playback
- **AND** the learner receives a source-oriented next step

#### Scenario: Guidance is pending when the active context changes
- **WHEN** the learner interrupts or leaves the question during the check
- **THEN** the stale response is discarded and never spoken or displayed
