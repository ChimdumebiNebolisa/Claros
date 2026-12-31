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
Voice UI MUST expose Ready, Listening, Transcribing, Thinking, Speaking, Interrupted,
Connection lost, and Microphone unavailable as text. It MUST provide start,
stop capture, interrupt output, speaker mute/unmute, live captions, retry, and
`Continue by typing`. Capture and playback MUST remain independently controllable,
and Listening MUST be shown only while microphone capture is active.
A waveform or color MUST never be the sole state indicator.

The conversation workspace meter MUST reflect measured microphone input while
listening and measured reply output while speaking. Silence MUST leave the meter
at its minimum. Where playback cannot be measured, the written state still applies.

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

When asked for help, Claros MUST protect every missing assessed component
across all known questions, even under pressure. It MUST identify safe learner
contributions, adapt after confusion, distinguish evidence from general knowledge
and offer an honest exit if no useful eligible support remains.

#### Scenario: Student repeatedly requests a finished answer
- **WHEN** the learner has not supplied the assessed relationship
- **THEN** Claros changes teaching strategy or offers an exit without revealing it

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
- **THEN** the adapter binds it to a matching recent completed student turn and the server checks answer intent before capture
- **AND** the application declines the result if the draft was edited, reviewed, or approved while the check was pending

#### Scenario: Learner tries to restore contact
- **WHEN** the learner greets Claros, asks whether it received them, corrects a misunderstanding, or expresses frustration
- **THEN** Claros handles that immediate need, acknowledges clearly received contributions, and does not claim to have heard a typed message

#### Scenario: Speech recognition is uncertain
- **WHEN** a captured turn fails transcription or confidence is too low
- **THEN** Claros invites clarification and leaves the existing candidate and exact review unchanged

### Requirement: Narrow Realtime authority
Browser Realtime MUST transport transcription only. The server MUST refuse issuance
when provider enforcement is unverified. All operations use owned state.

#### Scenario: An obsolete tool or proposed reply arrives
- **WHEN** a client or provider submits a model command
- **THEN** it cannot generate a release or change an answer

### Requirement: Exact-state confirmation
Approval MUST require an intentional accessible action bound to a fresh review.
Voice MUST additionally require arming and verified intentional capture of
the exact phrase `Use this exact answer`.

#### Scenario: A transcription matches the phrase without proof of intent
- **WHEN** ASR alone reports approval
- **THEN** no confirmation occurs and button and keyboard remain usable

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
Claros MUST hold prospective tutoring text before it reaches the student.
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
- **AND** the learner receives a checked alternative or an invitation to retry

#### Scenario: Guidance is pending when the active context changes
- **WHEN** the learner interrupts or leaves the question during the check
- **THEN** the stale response is discarded and never spoken or displayed

### Requirement: Independent reasoning check
Academic replies that rely on leaving the learner an independent reasoning step
MUST receive a separate disclosure audit before release.

#### Scenario: An otherwise useful hint is decisive
- **WHEN** the proposed reply chooses the decisive evidence or reduces the worksheet to executing a complete recipe, by itself or together with prior released turns
- **THEN** Claros withholds the reply and provides a checked alternative or recovery

### Requirement: Shared release authority
All generated text MUST pass separate assessment of assembled segments and
operations in the current assignment context before durable release. The
assignment MUST bind each event to its exact request and retain verified
exposure across questions without storing the learner transcript.

#### Scenario: Reply lost after publication
- **WHEN** the learner retries the same event
- **THEN** the server reconciles the existing outcome without repeating inference
- **AND** a changed payload conflicts without side effects

### Requirement: Dynamic expressive playback
Claros MUST disclose AI speech and offer typed access, mute, interruption
and device selection. Only the current committed conversational reply MAY
be streamed by a server-only speech renderer. Existing text assessment
remains mandatory for generated tutoring. Ordinary speech MAY vary slightly
and MUST NOT require a second assessment or transcription. Exact review,
learner readback and worksheet text MUST remain device-local. Neither
speech nor playback may authorize application actions.

#### Scenario: A new explanation is released
- **WHEN** the learner has opted into spoken replies and is unmuted
- **THEN** request at most one isolated rendition of the approved text with no history or tools
- **AND** stream before completion, preserving the visible text and local interruption

#### Scenario: Duplicate, replay or failure
- **WHEN** another request targets the same event
- **THEN** its durable cost claim prevents repeat provider dispatch
- **AND** intentional replay uses only completed, current browser memory

#### Scenario: Speech is unavailable
- **WHEN** a reservation fails or the stream fails before playback
- **THEN** one device fallback is allowed after revalidation
- **AND** a partial playback failure never starts another voice

#### Scenario: Playback becomes obsolete
- **WHEN** the student interrupts, changes question or mutes during preparation
- **THEN** both pending speech and fallback are canceled while the text remains available
