import { assign, setup } from "xstate";
import type {
  AnswerPath,
  Assignment,
  CaptureState,
  Candidate,
  CandidateOrigin,
  ConfirmedAnswer,
  ConversationTurn,
  ExportResult,
  RecoverableError,
  ReviewSnapshot,
  QuestionSetup,
  VoiceState,
} from "./contracts";

import {
  appendixCandidateText,
  candidateFor,
  directCandidateText,
  directSuggestionText,
  fixtureAssignment,
  fixtureConfirmedAnswer,
  fixtureExportResult,
  fixtureGuidedTurns,
  guidedCandidateText,
} from "./fixtures";

export const fixtureScenarios = [
  "upload",
  "checking",
  "question-check",
  "question-editing",
  "ready",
  "unsupported",
  "question-choice",
  "conversation-empty",
  "conversation-listening",
  "conversation-turns",
  "conversation-draft",
  "direct-listening",
  "direct-captured",
  "guided-conversation",
  "wording-comparison",
  "exact-review-inline",
  "exact-review-appendix",
  "answer-added",
  "worksheet-review",
  "exporting",
  "export-failed",
  "export-complete",
  "voice-unavailable",
] as const;

export type FixtureScenario = (typeof fixtureScenarios)[number];

export type WorkspaceContext = {
  assignment: Assignment | null;
  questionSetup: QuestionSetup | null;
  activeQuestionIndex: number;
  path: AnswerPath | null;
  candidate: Candidate | null;
  originalCandidate: Candidate | null;
  suggestion: Candidate | null;
  rephraseId: string | null;
  review: ReviewSnapshot | null;
  confirmedAnswers: Readonly<Record<string, ConfirmedAnswer>>;
  guidedTurns: readonly ConversationTurn[];
  voiceState: VoiceState;
  captureState: CaptureState;
  contextEpoch: number;
  drafts: Readonly<Record<string, QuestionDraft>>;
  muted: boolean;
  error: RecoverableError | null;
  exportResult: ExportResult | null;
};

export type QuestionDraft = {
  text: string;
  origin: CandidateOrigin;
  localRevision: number;
  dirty: boolean;
  acknowledgedCandidate?: Candidate;
};

export type WorkspaceEvent =
  | { type: "START_ANALYSIS" }
  | {
      type: "ANALYSIS_READY" | "RELOAD_DRAFTS";
      assignment?: Assignment;
      questionSetup?: QuestionSetup;
      confirmedAnswers?: Readonly<Record<string, ConfirmedAnswer>>;
      activeQuestionIndex?: number;
      candidate?: Candidate | null;
      drafts?: readonly Candidate[];
    }
  | { type: "ANALYSIS_FAILED"; error: RecoverableError }
  | { type: "REQUEST_FAILED"; error: RecoverableError }
  | { type: "START_QUESTION" }
  | { type: "EDIT_QUESTIONS" }
  | { type: "CANCEL_QUESTION_EDIT" }
  | { type: "QUESTION_SETUP_UPDATED"; questionSetup: QuestionSetup }
  | { type: "QUESTION_SETUP_ACCEPTED"; questionSetup: QuestionSetup }
  | { type: "CHOOSE_DIRECT" }
  | { type: "CHOOSE_GUIDED" }
  | { type: "TYPE_INSTEAD" }
  | { type: "VOICE_START" }
  | { type: "VOICE_CONFIRMATION"; phrase: string }
  | { type: "VOICE_STOP" }
  | { type: "DRAFT_ALTERNATIVE"; text: string }
  | { type: "DISMISS_ALTERNATIVE" }
  | { type: "VOICE_CAPTURED"; text: string }
  | { type: "VOICE_STATE_CHANGED"; state: VoiceState }
  | { type: "VOICE_THINKING" }
  | { type: "VOICE_SPEAKING" }
  | { type: "MICROPHONE_UNAVAILABLE" }
  | { type: "VOICE_DISCONNECTED" }
  | { type: "RETRY_VOICE" }
  | { type: "CONTINUE_BY_TYPING" }
  | { type: "TOGGLE_MUTE" }
  | { type: "INTERRUPT" }
  | { type: "CANDIDATE_CHANGED"; value: string }
  | {
      type: "DRAFT_CLEARED";
      assignmentId: string;
      questionId: string;
      candidateId: string;
      version: number;
    }
  | {
      type: "CANDIDATE_PERSISTED";
      candidate: Candidate;
      version: number;
      questionId?: string;
      localRevision?: number;
      contextEpoch?: number;
      preserveDraft?: boolean;
    }
  | {
      type: "GUIDED_STUDENT_TURN";
      alreadySpeaking?: boolean;
      text: string;
      sourceTurnId?: string;
      sessionId?: string;
      input?: "typed" | "voice";
      uncertain?: boolean;
    }
  | { type: "LIVE_CAPTION"; sourceTurnId: string; text: string }
  | {
      type: "GUIDED_REPLY";
      text: string;
      sourceTurnId?: string;
      sessionId?: string;
    }
  | { type: "STUDENT_TURN_FAILED"; id: string }
  | { type: "GUIDED_READY_TO_ANSWER" }
  | { type: "REQUEST_REPHRASE" }
  | {
      type: "REPHRASE_READY";
      text: string;
      original?: Candidate;
      suggestion?: Candidate;
      rephraseId?: string;
      version?: number;
    }
  | { type: "REPHRASE_FAILED"; error: RecoverableError }
  | { type: "KEEP_MY_WORDING" }
  | { type: "USE_SUGGESTION" }
  | { type: "REQUEST_REVIEW" }
  | {
      type: "REVIEW_READY";
      review: ReviewSnapshot;
      candidate: Candidate;
      version: number;
    }
  | { type: "CHANGE_ANSWER" }
  | { type: "CONFIRM" }
  | {
      type: "CONFIRM_SUCCEEDED";
      answer?: ConfirmedAnswer;
      version?: number;
    }
  | { type: "CONFIRM_FAILED"; error: RecoverableError }
  | { type: "CONTINUE_TO_NEXT" }
  | { type: "OPEN_WORKSHEET_REVIEW" }
  | { type: "GO_TO_QUESTION"; questionId: string }
  | { type: "EDIT_ANSWER"; questionId: string }
  | {
      type: "REVISION_READY";
      questionId: string;
      editSeed: string;
      version: number;
    }
  | { type: "CREATE_EXPORT" }
  | { type: "EXPORT_PENDING"; version?: number }
  | { type: "EXPORT_SUCCEEDED"; result: ExportResult; version?: number }
  | { type: "EXPORT_RESTORED"; result: ExportResult; version?: number }
  | { type: "EXPORT_FAILED"; error: RecoverableError; version?: number }
  | { type: "RETRY_EXPORT" }
  | { type: "REVIEW_ANSWERS" }
  | { type: "RESET" }
  | { type: "OPEN_ASSIGNMENT_ROUTE" }
  | { type: "OPEN_REVIEW_ROUTE" }
  | { type: "OPEN_EXPORT_ROUTE" }
  | { type: "LOAD_FIXTURE_SCENARIO"; scenario: FixtureScenario };

export function createInitialWorkspaceContext(): WorkspaceContext {
  return {
    assignment: null,
    questionSetup: null,
    activeQuestionIndex: 0,
    path: null,
    candidate: null,
    originalCandidate: null,
    suggestion: null,
    rephraseId: null,
    review: null,
    confirmedAnswers: {},
    guidedTurns: [],
    voiceState: "ready",
    captureState: "inactive",
    contextEpoch: 0,
    drafts: {},
    muted: false,
    error: null,
    exportResult: null,
  };
}

const cloneAssignment = (version = fixtureAssignment.version): Assignment => ({
  ...fixtureAssignment,
  version,
  questions: fixtureAssignment.questions.map((question) => ({ ...question })),
});

const fixtureQuestionSetup = (verified = false): QuestionSetup => ({
  version: fixtureAssignment.version,
  verified,
  provenance: "detected",
  sourceUrl: "/api/v2/fixtures/biology/source",
  pages: [{ pageNumber: 1, widthMpt: 612_000, heightMpt: 792_000 }],
  questions: fixtureAssignment.questions.map((question, index) => ({
    ...question,
    regions: [
      {
        xMpt: 72_000,
        yMpt: 217_691 + index * 160_000,
        widthMpt: [184_912, 267_995, 329_381][index],
        heightMpt: 13_000,
      },
    ],
  })),
});

const createReview = (
  context: WorkspaceContext,
  candidate: Candidate,
): ReviewSnapshot => {
  const question = context.assignment?.questions[context.activeQuestionIndex];
  return {
    token: `review_${question?.id ?? "unknown"}_${candidate.version}`,
    expiresAt: "2099-01-01T00:00:00.000Z",
    questionId: candidate.questionId,
    candidateId: candidate.id,
    candidateVersion: candidate.version,
    exactText: candidate.text,
    placement: question?.placement ?? "appendix",
    assignmentVersion: context.assignment?.version ?? 0,
  };
};

function contextForScenario(scenario: FixtureScenario): WorkspaceContext {
  const context = createInitialWorkspaceContext();
  const direct = candidateFor(
    fixtureAssignment.questions[0].id,
    directCandidateText,
    "student_normalized",
  );
  const appendix = candidateFor(
    fixtureAssignment.questions[2].id,
    appendixCandidateText,
    "student_after_guidance",
  );

  if (scenario === "upload" || scenario === "checking") return context;
  if (scenario === "unsupported") {
    return {
      ...context,
      error: {
        code: "requires_ocr",
        message:
          "This PDF appears to be scanned. Claros supports PDFs with selectable text.",
        recoverable: true,
      },
    };
  }

  context.assignment = cloneAssignment();
  context.questionSetup = fixtureQuestionSetup(
    scenario !== "question-check" && scenario !== "question-editing",
  );
  if (scenario === "question-check" || scenario === "question-editing") {
    return context;
  }
  if (scenario === "conversation-empty") return context;
  if (scenario === "conversation-listening") {
    return {
      ...context,
      voiceState: "listening",
      captureState: "active",
    };
  }
  if (scenario === "conversation-turns") {
    return {
      ...context,
      activeQuestionIndex: 1,
      guidedTurns: fixtureGuidedTurns,
    };
  }
  if (scenario === "conversation-draft") {
    return {
      ...context,
      guidedTurns: fixtureGuidedTurns,
      voiceState: "captured",
      candidate: direct,
      drafts: {
        [direct.questionId]: {
          text: direct.text,
          origin: direct.origin,
          localRevision: 1,
          dirty: false,
          acknowledgedCandidate: direct,
        },
      },
    };
  }
  if (scenario === "ready" || scenario === "question-choice") return context;

  if (scenario === "direct-listening") {
    return {
      ...context,
      path: "direct",
      voiceState: "listening",
      captureState: "active",
    };
  }
  if (scenario === "direct-captured") {
    return {
      ...context,
      path: "direct",
      voiceState: "captured",
      captureState: "active",
      candidate: direct,
      drafts: {
        [direct.questionId]: {
          text: direct.text,
          origin: direct.origin,
          localRevision: 1,
          dirty: false,
          acknowledgedCandidate: direct,
        },
      },
    };
  }
  if (scenario === "voice-unavailable") {
    return {
      ...context,
      path: "direct",
      voiceState: "microphone_unavailable",
      captureState: "paused",
      candidate: candidateFor(
        fixtureAssignment.questions[0].id,
        "Plants need sunlight because",
        "student_verbatim",
      ),
      error: {
        code: "microphone_unavailable",
        message: "Microphone unavailable",
        recoverable: true,
      },
    };
  }
  if (scenario === "guided-conversation") {
    return {
      ...context,
      activeQuestionIndex: 1,
      path: "guided",
      guidedTurns: fixtureGuidedTurns,
      voiceState: "ready",
    };
  }
  if (scenario === "wording-comparison") {
    return {
      ...context,
      path: "direct",
      candidate: direct,
      originalCandidate: direct,
      suggestion: candidateFor(
        direct.questionId,
        directSuggestionText,
        "claros_rephrase",
        2,
      ),
      voiceState: "captured",
    };
  }
  if (scenario === "exact-review-inline") {
    return {
      ...context,
      path: "direct",
      candidate: direct,
      review: createReview(context, direct),
      voiceState: "captured",
    };
  }
  if (scenario === "exact-review-appendix") {
    const appendixContext = {
      ...context,
      activeQuestionIndex: 2,
      path: "guided" as const,
      candidate: appendix,
      guidedTurns: fixtureGuidedTurns,
      voiceState: "captured" as const,
    };
    return {
      ...appendixContext,
      review: createReview(appendixContext, appendix),
    };
  }
  if (scenario === "answer-added") {
    return {
      ...context,
      path: "direct",
      candidate: direct,
      review: createReview(context, direct),
      confirmedAnswers: { q_01: fixtureConfirmedAnswer },
      voiceState: "captured",
    };
  }

  const reviewContext = {
    ...context,
    confirmedAnswers: { q_01: fixtureConfirmedAnswer },
  };
  if (scenario === "worksheet-review" || scenario === "exporting") {
    return reviewContext;
  }
  if (scenario === "export-failed") {
    return {
      ...reviewContext,
      error: {
        code: "export_timed_out",
        message:
          "The completed PDF took too long to prepare. Your confirmed answers are safe.",
        recoverable: true,
      },
    };
  }
  return { ...reviewContext, exportResult: fixtureExportResult };
}

const scenarioTarget = (scenario: FixtureScenario) => {
  const targets: Record<FixtureScenario, string> = {
    upload: "#claros-v2-upload",
    checking: "#claros-v2-checking",
    "question-check": "#claros-v2-question-check",
    "question-editing": "#claros-v2-question-editing",
    ready: "#claros-v2-ready",
    unsupported: "#claros-v2-rejected",
    "question-choice": "#claros-v2-question-choice",
    "conversation-empty": "#claros-v2-conversation",
    "conversation-listening": "#claros-v2-conversation",
    "conversation-turns": "#claros-v2-conversation",
    "conversation-draft": "#claros-v2-conversation",
    "direct-listening": "#claros-v2-direct-listening",
    "direct-captured": "#claros-v2-direct-captured",
    "guided-conversation": "#claros-v2-guided-ready",
    "wording-comparison": "#claros-v2-comparison",
    "exact-review-inline": "#claros-v2-exact-review",
    "exact-review-appendix": "#claros-v2-exact-review",
    "answer-added": "#claros-v2-answer-added",
    "worksheet-review": "#claros-v2-worksheet-review",
    exporting: "#claros-v2-exporting",
    "export-failed": "#claros-v2-export-failed",
    "export-complete": "#claros-v2-export-complete",
    "voice-unavailable": "#claros-v2-direct-voice-unavailable",
  };
  return targets[scenario];
};

type FixtureScenarioEvent = Extract<
  WorkspaceEvent,
  { type: "LOAD_FIXTURE_SCENARIO" }
>;

const fixtureTransitions = fixtureScenarios.map((scenario) => ({
  guard: ({ event }: { event: FixtureScenarioEvent }) =>
    event.scenario === scenario,
  target: scenarioTarget(scenario),
  actions: "loadFixtureScenario" as const,
}));

function matchesReview(
  context: WorkspaceContext,
  review = context.review,
  candidate = context.candidate,
) {
  const question = context.assignment?.questions[context.activeQuestionIndex];
  return Boolean(
    question &&
    review &&
    candidate &&
    review.questionId === question.id &&
    candidate.questionId === question.id &&
    review.candidateId === candidate.id &&
    review.candidateVersion === candidate.version &&
    review.exactText === candidate.text &&
    review.assignmentVersion === context.assignment?.version,
  );
}

function pendingRevision(
  context: WorkspaceContext,
  id: string,
  persisted = false,
) {
  const approved = context.confirmedAnswers[id];
  if (!approved || (approved.pending && !persisted)) return {};
  return {
    confirmedAnswers: {
      ...context.confirmedAnswers,
      [id]: { ...approved, pending: true, pendingLocalOnly: !persisted },
    },
  };
}

const reviewVoiceControls = {
  MICROPHONE_UNAVAILABLE: { actions: "setMicrophoneUnavailable" },
  VOICE_DISCONNECTED: { actions: "setVoiceDisconnected" },
  RETRY_VOICE: { actions: "setVoiceReady" },
  TOGGLE_MUTE: { actions: "toggleMute" },
  INTERRUPT: { actions: "setVoiceInterrupted" },
} as const;

export const workspaceMachine = setup({
  types: {
    context: {} as WorkspaceContext,
    events: {} as WorkspaceEvent,
  },
  guards: {
    hasCandidate: ({ context }) =>
      Boolean(context.candidate?.text.match(/\S/u)),
    hasCurrentReview: ({ context }) => matchesReview(context),
    receivedCurrentReview: ({ context, event }) =>
      event.type === "REVIEW_READY" &&
      event.version === context.assignment?.version &&
      event.candidate.id === context.candidate?.id &&
      event.candidate.version === context.candidate.version &&
      event.candidate.text === context.candidate.text &&
      matchesReview(context, event.review, event.candidate),
    hasConfirmedAnswer: ({ context }) =>
      Object.keys(context.confirmedAnswers).length > 0,
    hasNextQuestion: ({ context }) =>
      Boolean(
        context.assignment &&
        context.activeQuestionIndex < context.assignment.questions.length - 1,
      ),
    cameFromGuided: ({ context }) => context.path === "guided",
    reportedVoiceIsReady: ({ event }) =>
      event.type === "VOICE_STATE_CHANGED" && event.state === "ready",
  },
  actions: {
    loadFixtureScenario: assign(({ event }) =>
      event.type === "LOAD_FIXTURE_SCENARIO"
        ? contextForScenario(event.scenario)
        : {},
    ),
    clearForAnalysis: assign(() => createInitialWorkspaceContext()),
    setAnalysisReady: assign(({ event }) =>
      (event.type === "ANALYSIS_READY" || event.type === "RELOAD_DRAFTS") &&
      event.assignment
        ? {
            assignment: event.assignment,
            questionSetup: event.questionSetup ?? null,
            confirmedAnswers: event.confirmedAnswers ?? {},
            activeQuestionIndex: event.activeQuestionIndex ?? 0,
            candidate: event.candidate ?? null,
            drafts: Object.fromEntries(
              (event.drafts ?? (event.candidate ? [event.candidate] : [])).map(
                (candidate) => [
                  candidate.questionId,
                  {
                    text: candidate.text,
                    origin: candidate.origin,
                    localRevision: 0,
                    dirty: false,
                    acknowledgedCandidate: candidate,
                  },
                ],
              ),
            ),
            error: null,
          }
        : {
            assignment: cloneAssignment(),
            questionSetup: fixtureQuestionSetup(),
            error: null,
          },
    ),
    applyQuestionSetup: assign(({ context, event }) => {
      if (
        event.type !== "QUESTION_SETUP_UPDATED" &&
        event.type !== "QUESTION_SETUP_ACCEPTED"
      ) {
        return {};
      }
      return {
        questionSetup: event.questionSetup,
        assignment: context.assignment
          ? {
              ...context.assignment,
              version: event.questionSetup.version,
              questions: event.questionSetup.questions.map((question) => ({
                id: question.id,
                index: question.index,
                prompt: question.prompt,
                instruction: question.instruction,
                pageNumber: question.pageNumber,
                placement: question.placement,
              })),
            }
          : null,
        activeQuestionIndex: context.questionSetup?.verified
          ? context.activeQuestionIndex
          : 0,
        error: null,
      };
    }),
    setError: assign({
      error: ({ event }) => ("error" in event ? event.error : null),
    }),
    chooseDirect: assign({
      path: () => "direct" as const,
      voiceState: () => "ready" as const,
      error: () => null,
    }),
    chooseGuided: assign({
      path: () => "guided" as const,
      voiceState: () => "ready" as const,
      guidedTurns: ({ context }) =>
        context.guidedTurns.length
          ? context.guidedTurns
          : [
              {
                id: "turn_prompt_01",
                speaker: "claros" as const,
                text: "What do you already know about this question?",
              },
            ],
      error: () => null,
    }),
    chooseConversation: assign({
      path: () => "conversation" as const,
      voiceState: () => "ready" as const,
      error: () => null,
    }),
    setVoiceReady: assign({
      voiceState: () => "ready" as const,
      error: () => null,
    }),
    setVoiceListening: assign({
      voiceState: () => "listening" as const,
      captureState: () => "active" as const,
      error: () => null,
    }),
    setVoiceThinking: assign(({ event }) =>
      event.type === "GUIDED_STUDENT_TURN" && event.alreadySpeaking
        ? {}
        : { voiceState: "thinking" as const },
    ),
    setVoiceSpeaking: assign({ voiceState: () => "speaking" as const }),
    setReportedVoiceState: assign(({ context, event }) => {
      if (event.type !== "VOICE_STATE_CHANGED") return {};
      if (event.state === "paused" || event.state === "listening") {
        const captureState: CaptureState =
          event.state === "paused" ? "suspended" : "active";
        return {
          captureState,
          voiceState:
            context.voiceState === "speaking" ||
            context.voiceState === "thinking"
              ? context.voiceState
              : event.state,
        };
      }
      return { voiceState: event.state };
    }),
    setCapturePaused: assign({ captureState: () => "paused" as const }),
    setVoiceInterrupted: assign({
      voiceState: () => "interrupted" as const,
    }),
    setMicrophoneUnavailable: assign({
      voiceState: () => "microphone_unavailable" as const,
      captureState: () => "paused" as const,
      error: () => ({
        code: "microphone_unavailable",
        message: "Microphone unavailable",
        recoverable: true,
      }),
    }),
    setVoiceDisconnected: assign({
      voiceState: () => "disconnected" as const,
      captureState: () => "paused" as const,
      error: () => ({
        code: "realtime_disconnected",
        message: "Voice disconnected. Your work is still here.",
        recoverable: true,
      }),
    }),
    toggleMute: assign({ muted: ({ context }) => !context.muted }),
    updateCandidate: assign(({ context, event }) => {
      if (event.type !== "CANDIDATE_CHANGED") return {};
      const question =
        context.assignment?.questions[context.activeQuestionIndex];
      if (!question) return {};
      const changed = context.candidate?.text !== event.value;
      const priorDraft = context.drafts[question.id];
      const origin = context.candidate
        ? changed
          ? "student_edited"
          : context.candidate.origin
        : context.path === "guided"
          ? "student_after_guidance"
          : "student_verbatim";
      const candidate = candidateFor(
        question.id,
        event.value,
        origin,
        (context.candidate?.version ?? 0) + (changed ? 1 : 0),
      );
      const localRevision =
        (priorDraft?.localRevision ?? 0) + (changed ? 1 : 0);
      return {
        candidate,
        ...(changed ? pendingRevision(context, question.id) : {}),
        drafts: {
          ...context.drafts,
          [question.id]: {
            text: candidate.text,
            origin: candidate.origin,
            localRevision,
            // A late save acknowledgement will mark this edit dirty again.
            dirty: Boolean(
              candidate.text.trim() || priorDraft?.acknowledgedCandidate,
            ),
            acknowledgedCandidate: priorDraft?.acknowledgedCandidate,
          },
        },
        review: null,
        suggestion: null,
        originalCandidate: null,
        rephraseId: null,
        error: null,
      };
    }),
    acknowledgeDraftClear: assign(({ context, event }) => {
      if (event.type !== "DRAFT_CLEARED") return {};
      const draft = context.drafts[event.questionId];
      if (
        context.assignment?.id !== event.assignmentId ||
        event.version !== context.assignment.version + 1 ||
        draft?.acknowledgedCandidate?.id !== event.candidateId
      )
        return {};
      // A newer local edit may already be in the editor. Keep it intact.
      return {
        ...pendingRevision(context, event.questionId, true),
        assignment: { ...context.assignment, version: event.version },
        drafts: {
          ...context.drafts,
          [event.questionId]: {
            ...draft,
            dirty: !!draft.text.trim(),
            acknowledgedCandidate: undefined,
          },
        },
      };
    }),
    setPersistedCandidate: assign(({ context, event }) => {
      if (event.type !== "CANDIDATE_PERSISTED") return {};
      const questionId = event.questionId ?? event.candidate.questionId;
      if (
        event.candidate.questionId !== questionId ||
        !context.assignment ||
        event.version < context.assignment.version ||
        !context.assignment.questions.some((item) => item.id === questionId)
      )
        return {};
      const draft = context.drafts[questionId];
      const isCurrentDraft =
        !event.preserveDraft &&
        context.assignment?.questions[context.activeQuestionIndex]?.id ===
          questionId &&
        (event.localRevision === undefined ||
          (draft?.localRevision ?? 0) === event.localRevision) &&
        (event.contextEpoch === undefined ||
          context.contextEpoch === event.contextEpoch);
      return {
        ...(event.candidate.id !==
        context.confirmedAnswers[questionId]?.candidateId
          ? pendingRevision(context, questionId, true)
          : {}),
        assignment: context.assignment
          ? { ...context.assignment, version: event.version }
          : null,
        drafts: {
          ...context.drafts,
          [questionId]: {
            text: isCurrentDraft
              ? event.candidate.text
              : (draft?.text ?? event.candidate.text),
            origin: isCurrentDraft
              ? event.candidate.origin
              : (draft?.origin ?? event.candidate.origin),
            localRevision: draft?.localRevision ?? event.localRevision ?? 0,
            dirty: !isCurrentDraft,
            acknowledgedCandidate: event.candidate,
          },
        },
        ...(isCurrentDraft
          ? { candidate: event.candidate, review: null, error: null }
          : {}),
      };
    }),
    captureVoiceCandidate: assign(({ context, event }) => {
      if (event.type !== "VOICE_CAPTURED") return {};
      const question =
        context.assignment?.questions[context.activeQuestionIndex];
      if (!question) return {};
      const candidate = candidateFor(
        question.id,
        event.text,
        context.path === "guided"
          ? "student_after_guidance"
          : "student_normalized",
        (context.candidate?.version ?? 0) + 1,
      );
      const priorDraft = context.drafts[question.id];
      return {
        candidate,
        ...pendingRevision(context, question.id),
        drafts: {
          ...context.drafts,
          [question.id]: {
            text: candidate.text,
            origin: candidate.origin,
            localRevision: (priorDraft?.localRevision ?? 0) + 1,
            dirty: true,
            acknowledgedCandidate: priorDraft?.acknowledgedCandidate,
          },
        },
        review: null,
        originalCandidate: null,
        suggestion: null,
        rephraseId: null,
        voiceState: "captured" as const,
        error: null,
      };
    }),
    appendStudentTurn: assign(({ context, event }) =>
      event.type === "GUIDED_STUDENT_TURN"
        ? {
            suggestion: null,
            guidedTurns: [
              ...context.guidedTurns,
              {
                id: `turn_${context.guidedTurns.length + 1}`,
                speaker: "student" as const,
                text: event.text,
                questionId:
                  context.assignment?.questions[context.activeQuestionIndex]
                    ?.id,
                sourceTurnId: event.sourceTurnId,
                sessionId: event.sessionId,
                input: event.input,
                uncertain: event.uncertain,
              },
            ],
          }
        : {},
    ),
    captionClarosTurn: assign(({ context, event }) => {
      const last = context.guidedTurns.at(-1);
      if (
        event.type !== "LIVE_CAPTION" ||
        last?.speaker !== "claros" ||
        last.sourceTurnId !== event.sourceTurnId
      )
        return {};
      return {
        guidedTurns: [
          ...context.guidedTurns.slice(0, -1),
          { ...last, text: event.text },
        ],
      };
    }),
    appendClarosTurn: assign(({ context, event }) =>
      event.type === "GUIDED_REPLY"
        ? {
            guidedTurns: [
              ...context.guidedTurns,
              {
                id: `turn_${context.guidedTurns.length + 1}`,
                speaker: "claros" as const,
                text: event.text,
                questionId:
                  context.assignment?.questions[context.activeQuestionIndex]
                    ?.id,
                sourceTurnId: event.sourceTurnId,
                sessionId: event.sessionId,
              },
            ],
            voiceState:
              context.voiceState === "speaking"
                ? ("speaking" as const)
                : ("ready" as const),
          }
        : {},
    ),
    showAlternative: assign(({ context, event }) =>
      event.type === "DRAFT_ALTERNATIVE" && context.assignment
        ? {
            suggestion: candidateFor(
              context.assignment.questions[context.activeQuestionIndex].id,
              event.text,
              "student_verbatim",
              1,
            ),
          }
        : {},
    ),
    setRephrase: assign(({ context, event }) => {
      if (event.type !== "REPHRASE_READY" || !context.candidate) return {};
      return {
        originalCandidate: event.original ?? context.candidate,
        suggestion:
          event.suggestion ??
          candidateFor(
            context.candidate.questionId,
            event.text,
            "claros_rephrase",
            context.candidate.version + 1,
          ),
        rephraseId: event.rephraseId ?? null,
        assignment:
          event.version && context.assignment
            ? { ...context.assignment, version: event.version }
            : context.assignment,
        error: null,
      };
    }),
    setServerReview: assign(({ context, event }) =>
      event.type === "REVIEW_READY"
        ? {
            candidate: event.candidate,
            review: event.review,
            originalCandidate: null,
            suggestion: null,
            rephraseId: null,
            assignment: context.assignment
              ? { ...context.assignment, version: event.version }
              : null,
            error: null,
          }
        : {},
    ),
    selectOriginalAndReview: assign(({ context }) => {
      const selected = context.originalCandidate ?? context.candidate;
      if (!selected) return {};
      return {
        candidate: selected,
        review: createReview(context, selected),
        suggestion: context.suggestion,
      };
    }),
    selectSuggestionAndReview: assign(({ context }) => {
      if (!context.suggestion) return {};
      return {
        candidate: context.suggestion,
        review: createReview(context, context.suggestion),
      };
    }),
    createCurrentReview: assign(({ context }) =>
      context.candidate
        ? { review: createReview(context, context.candidate), error: null }
        : {},
    ),
    clearReview: assign({
      review: () => null,
      suggestion: () => null,
      originalCandidate: () => null,
      rephraseId: () => null,
      error: () => null,
    }),
    confirmCurrentAnswer: assign(({ context, event }) => {
      const candidate = context.candidate;
      const question =
        context.assignment?.questions[context.activeQuestionIndex];
      if (!candidate || !question) return {};
      const previous = context.confirmedAnswers[question.id];
      const confirmed =
        event.type === "CONFIRM_SUCCEEDED" && event.answer
          ? event.answer
          : {
              questionId: question.id,
              revision: (previous?.revision ?? 0) + 1,
              text: candidate.text,
              origin: candidate.origin,
              placement: question.placement,
            };
      return {
        review: null,
        confirmedAnswers: {
          ...context.confirmedAnswers,
          [question.id]: confirmed,
        },
        assignment: context.assignment
          ? {
              ...context.assignment,
              version:
                event.type === "CONFIRM_SUCCEEDED" && event.version
                  ? event.version
                  : context.assignment.version + 1,
            }
          : null,
        error: null,
      };
    }),
    continueToNext: assign(({ context }) => ({
      activeQuestionIndex: Math.min(
        context.activeQuestionIndex + 1,
        Math.max((context.assignment?.questions.length ?? 1) - 1, 0),
      ),
      path: "conversation" as const,
      contextEpoch: context.contextEpoch + 1,
      candidate: (() => {
        const nextIndex = Math.min(
          context.activeQuestionIndex + 1,
          Math.max((context.assignment?.questions.length ?? 1) - 1, 0),
        );
        const questionId = context.assignment?.questions[nextIndex]?.id;
        const draft = questionId ? context.drafts[questionId] : undefined;
        return draft
          ? draft.acknowledgedCandidate && !draft.dirty
            ? draft.acknowledgedCandidate
            : candidateFor(
                questionId!,
                draft.text,
                draft.origin,
                draft.localRevision,
              )
          : null;
      })(),
      originalCandidate: null,
      suggestion: null,
      rephraseId: null,
      review: null,
      voiceState: "ready" as const,
      error: null,
    })),
    goToQuestion: assign(({ context, event }) => {
      if (event.type !== "GO_TO_QUESTION") return {};
      const index =
        context.assignment?.questions.findIndex(
          (question) => question.id === event.questionId,
        ) ?? -1;
      if (index < 0 || index === context.activeQuestionIndex) return {};
      const draft = context.drafts[event.questionId];
      return index < 0
        ? {}
        : {
            activeQuestionIndex: index,
            path: "conversation" as const,
            contextEpoch: context.contextEpoch + 1,
            candidate: draft
              ? draft.acknowledgedCandidate && !draft.dirty
                ? draft.acknowledgedCandidate
                : candidateFor(
                    event.questionId,
                    draft.text,
                    draft.origin,
                    draft.localRevision,
                  )
              : null,
            originalCandidate: null,
            suggestion: null,
            rephraseId: null,
            review: null,
            voiceState: "ready" as const,
            error: null,
          };
    }),
    beginRevision: assign(({ context, event }) => {
      if (event.type !== "EDIT_ANSWER") return {};
      const index =
        context.assignment?.questions.findIndex(
          (question) => question.id === event.questionId,
        ) ?? -1;
      const answer = context.confirmedAnswers[event.questionId];
      if (index < 0 || !answer) return {};
      return {
        activeQuestionIndex: index,
        confirmedAnswers: {
          ...context.confirmedAnswers,
          [event.questionId]: {
            ...answer,
            pending: true,
            pendingLocalOnly: false,
          },
        },
        drafts: {
          ...context.drafts,
          [event.questionId]: {
            text: answer.text,
            dirty: true,
            localRevision:
              (context.drafts[event.questionId]?.localRevision ?? 0) + 1,
            origin: "student_edited" as const,
          },
        },
        contextEpoch:
          index === context.activeQuestionIndex
            ? context.contextEpoch
            : context.contextEpoch + 1,
        path: "conversation" as const,
        candidate: candidateFor(
          event.questionId,
          answer.text,
          "student_edited",
          answer.revision + 1,
        ),
        originalCandidate: null,
        suggestion: null,
        rephraseId: null,
        review: null,
        voiceState: "captured" as const,
        error: null,
      };
    }),
    applyServerRevision: assign(({ context, event }) => {
      if (event.type !== "REVISION_READY") return {};
      const index =
        context.assignment?.questions.findIndex(
          (question) => question.id === event.questionId,
        ) ?? -1;
      const answer = context.confirmedAnswers[event.questionId];
      if (index < 0 || !answer) return {};
      return {
        activeQuestionIndex: index,
        confirmedAnswers: {
          ...context.confirmedAnswers,
          [event.questionId]: {
            ...answer,
            pending: true,
            pendingLocalOnly: false,
          },
        },
        drafts: {
          ...context.drafts,
          [event.questionId]: {
            text: answer.text,
            dirty: true,
            localRevision:
              (context.drafts[event.questionId]?.localRevision ?? 0) + 1,
            origin: "student_edited" as const,
          },
        },
        contextEpoch:
          index === context.activeQuestionIndex
            ? context.contextEpoch
            : context.contextEpoch + 1,
        path: "conversation" as const,
        candidate: candidateFor(
          event.questionId,
          event.editSeed,
          "student_edited",
          answer.revision + 1,
        ),
        assignment: context.assignment
          ? { ...context.assignment, version: event.version }
          : null,
        originalCandidate: null,
        suggestion: null,
        rephraseId: null,
        review: null,
        voiceState: "captured" as const,
        error: null,
      };
    }),
    setExportResult: assign(({ context, event }) =>
      event.type === "EXPORT_SUCCEEDED" || event.type === "EXPORT_RESTORED"
        ? {
            exportResult: event.result,
            assignment:
              event.version && context.assignment
                ? { ...context.assignment, version: event.version }
                : context.assignment,
            error: null,
          }
        : {},
    ),
    setExportPending: assign(({ context, event }) =>
      event.type === "EXPORT_PENDING"
        ? {
            exportResult: null,
            assignment:
              event.version && context.assignment
                ? { ...context.assignment, version: event.version }
                : context.assignment,
            error: null,
          }
        : {},
    ),
    setExportError: assign(({ context, event }) =>
      event.type === "EXPORT_FAILED"
        ? {
            error: event.error,
            exportResult: null,
            assignment:
              event.version && context.assignment
                ? { ...context.assignment, version: event.version }
                : context.assignment,
          }
        : {},
    ),
    clearError: assign({ error: () => null }),
    clearExportError: assign({ error: () => null }),
    openAssignmentRoute: assign(({ context }) => ({
      ...context,
      assignment: context.assignment ?? cloneAssignment(),
      activeQuestionIndex: context.assignment ? context.activeQuestionIndex : 0,
      path: "conversation" as const,
      originalCandidate: null,
      suggestion: null,
      rephraseId: null,
      review: null,
      voiceState: "ready" as const,
      error: null,
      exportResult: null,
    })),
    openReviewRoute: assign(({ context }) => ({
      ...context,
      review: null,
      error: null,
    })),
    openExportRoute: assign(({ context }) => ({
      ...context,
      error: null,
    })),
  },
}).createMachine({
  id: "claros-v2-workspace",
  initial: "upload",
  context: createInitialWorkspaceContext,
  on: {
    RESET: { target: ".upload", actions: "clearForAnalysis" },
    OPEN_ASSIGNMENT_ROUTE: {
      target: ".conversation",
      actions: "openAssignmentRoute",
    },
    OPEN_REVIEW_ROUTE: {
      target: ".worksheetReview",
      actions: "openReviewRoute",
    },
    OPEN_EXPORT_ROUTE: {
      target: ".exportComplete",
      actions: "openExportRoute",
    },
    LOAD_FIXTURE_SCENARIO: fixtureTransitions,
    REQUEST_FAILED: { actions: "setError" },
    CANDIDATE_PERSISTED: { actions: "setPersistedCandidate" },
    DRAFT_CLEARED: { actions: "acknowledgeDraftClear" },
    REVIEW_READY: {
      guard: "receivedCurrentReview",
      target: ".exactReview",
      actions: "setServerReview",
    },
    REVISION_READY: {
      target: ".conversation",
      actions: "applyServerRevision",
    },
    EXPORT_RESTORED: {
      target: ".exportComplete",
      actions: "setExportResult",
    },
    EXPORT_PENDING: {
      target: ".exporting",
      actions: "setExportPending",
    },
    EXPORT_FAILED: {
      target: ".exportFailed",
      actions: "setExportError",
    },
    VOICE_STATE_CHANGED: { actions: "setReportedVoiceState" },
    VOICE_STOP: { actions: "setCapturePaused" },
  },
  states: {
    upload: {
      id: "claros-v2-upload",
      on: {
        START_ANALYSIS: { target: "checking", actions: "clearForAnalysis" },
      },
    },
    checking: {
      id: "claros-v2-checking",
      on: {
        ANALYSIS_READY: {
          target: "questionCheck",
          actions: "setAnalysisReady",
        },
        ANALYSIS_FAILED: { target: "rejected", actions: "setError" },
      },
    },
    questionCheck: {
      id: "claros-v2-question-check",
      on: {
        EDIT_QUESTIONS: "questionEditing",
        QUESTION_SETUP_UPDATED: { actions: "applyQuestionSetup" },
        QUESTION_SETUP_ACCEPTED: {
          target: "conversation",
          actions: ["applyQuestionSetup", "chooseConversation"],
        },
      },
    },
    questionEditing: {
      id: "claros-v2-question-editing",
      on: {
        CANCEL_QUESTION_EDIT: "questionCheck",
        QUESTION_SETUP_UPDATED: { actions: "applyQuestionSetup" },
        QUESTION_SETUP_ACCEPTED: {
          target: "conversation",
          actions: ["applyQuestionSetup", "chooseConversation"],
        },
      },
    },
    rejected: {
      id: "claros-v2-rejected",
      on: {
        START_ANALYSIS: { target: "checking", actions: "clearForAnalysis" },
      },
    },
    ready: {
      id: "claros-v2-ready",
      on: {
        START_QUESTION: {
          target: "conversation",
          actions: "chooseConversation",
        },
      },
    },
    conversation: {
      id: "claros-v2-conversation",
      on: {
        CHOOSE_DIRECT: { target: "direct.ready", actions: "chooseDirect" },
        CHOOSE_GUIDED: { target: "guided.ready", actions: "chooseGuided" },
        DRAFT_ALTERNATIVE: { actions: "showAlternative" },
        DISMISS_ALTERNATIVE: { actions: assign({ suggestion: () => null }) },
        VOICE_START: { actions: "setVoiceListening" },
        VOICE_CAPTURED: { actions: "captureVoiceCandidate" },
        VOICE_STATE_CHANGED: { actions: "setReportedVoiceState" },
        VOICE_SPEAKING: { actions: "setVoiceSpeaking" },
        GUIDED_STUDENT_TURN: {
          actions: ["appendStudentTurn", "setVoiceThinking"],
        },
        RELOAD_DRAFTS: {
          guard: ({ context, event }) =>
            !!event.assignment &&
            event.assignment.id === context.assignment?.id &&
            event.assignment.version >= context.assignment.version,
          actions: [
            "setAnalysisReady",
            assign(({ context }) => ({
              contextEpoch: context.contextEpoch + 1,
              suggestion: null,
              review: null,
              rephraseId: null,
              originalCandidate: null,
            })),
          ],
        },
        STUDENT_TURN_FAILED: {
          actions: assign(({ context, event }) => ({
            guidedTurns: context.guidedTurns.filter(
              (turn) => turn.id !== event.id,
            ),
          })),
        },
        LIVE_CAPTION: { actions: "captionClarosTurn" },
        GUIDED_REPLY: { actions: "appendClarosTurn" },
        CANDIDATE_CHANGED: { actions: "updateCandidate" },
        GO_TO_QUESTION: { target: "conversation", actions: "goToQuestion" },
        MICROPHONE_UNAVAILABLE: { actions: "setMicrophoneUnavailable" },
        VOICE_DISCONNECTED: { actions: "setVoiceDisconnected" },
        RETRY_VOICE: { actions: "setVoiceReady" },
        CONTINUE_BY_TYPING: { actions: "setVoiceReady" },
        TOGGLE_MUTE: { actions: "toggleMute" },
        INTERRUPT: { actions: "setVoiceInterrupted" },
        REPHRASE_READY: { target: "comparison", actions: "setRephrase" },
        REQUEST_REPHRASE: {
          guard: "hasCandidate",
          target: "rephrasing",
        },
        REQUEST_REVIEW: {
          guard: "hasCandidate",
          target: "exactReview",
          actions: "createCurrentReview",
        },
        OPEN_WORKSHEET_REVIEW: "worksheetReview",
      },
    },
    questionChoice: {
      id: "claros-v2-question-choice",
      on: {
        CHOOSE_DIRECT: { target: "direct", actions: "chooseDirect" },
        TYPE_INSTEAD: { target: "direct.captured", actions: "chooseDirect" },
        CHOOSE_GUIDED: { target: "guided", actions: "chooseGuided" },
        OPEN_WORKSHEET_REVIEW: "worksheetReview",
      },
    },
    direct: {
      initial: "ready",
      states: {
        ready: {
          on: {
            VOICE_START: { target: "listening", actions: "setVoiceListening" },
            CANDIDATE_CHANGED: {
              target: "captured",
              actions: "updateCandidate",
            },
            MICROPHONE_UNAVAILABLE: {
              target: "voiceUnavailable",
              actions: "setMicrophoneUnavailable",
            },
          },
        },
        listening: {
          id: "claros-v2-direct-listening",
          on: {
            VOICE_STATE_CHANGED: [
              {
                guard: "reportedVoiceIsReady",
                target: "ready",
                actions: "setReportedVoiceState",
              },
              { actions: "setReportedVoiceState" },
            ],
            VOICE_CAPTURED: {
              target: "captured",
              actions: "captureVoiceCandidate",
            },
            CANDIDATE_CHANGED: {
              target: "captured",
              actions: "updateCandidate",
            },
            MICROPHONE_UNAVAILABLE: {
              target: "voiceUnavailable",
              actions: "setMicrophoneUnavailable",
            },
            VOICE_DISCONNECTED: {
              target: "voiceUnavailable",
              actions: "setVoiceDisconnected",
            },
          },
        },
        captured: {
          id: "claros-v2-direct-captured",
          on: {
            VOICE_START: { target: "listening", actions: "setVoiceListening" },
            CANDIDATE_CHANGED: { actions: "updateCandidate" },
            MICROPHONE_UNAVAILABLE: {
              target: "voiceUnavailable",
              actions: "setMicrophoneUnavailable",
            },
            VOICE_DISCONNECTED: {
              target: "voiceUnavailable",
              actions: "setVoiceDisconnected",
            },
          },
        },
        voiceUnavailable: {
          id: "claros-v2-direct-voice-unavailable",
          on: {
            RETRY_VOICE: { target: "ready", actions: "setVoiceReady" },
            CONTINUE_BY_TYPING: { target: "captured" },
            CANDIDATE_CHANGED: {
              target: "captured",
              actions: "updateCandidate",
            },
          },
        },
      },
      on: {
        TOGGLE_MUTE: { actions: "toggleMute" },
        INTERRUPT: { actions: "setVoiceInterrupted" },
        REQUEST_REPHRASE: {
          guard: "hasCandidate",
          target: "rephrasing",
        },
        REQUEST_REVIEW: {
          guard: "hasCandidate",
          target: "exactReview",
          actions: "createCurrentReview",
        },
      },
    },
    guided: {
      initial: "ready",
      states: {
        ready: {
          id: "claros-v2-guided-ready",
          on: {
            VOICE_START: { target: "listening", actions: "setVoiceListening" },
            GUIDED_REPLY: { actions: "appendClarosTurn" },
            GUIDED_STUDENT_TURN: {
              target: "thinking",
              actions: ["appendStudentTurn", "setVoiceThinking"],
            },
            GUIDED_READY_TO_ANSWER: "finalizing",
            MICROPHONE_UNAVAILABLE: {
              target: "voiceUnavailable",
              actions: "setMicrophoneUnavailable",
            },
          },
        },
        listening: {
          on: {
            VOICE_STATE_CHANGED: [
              {
                guard: "reportedVoiceIsReady",
                target: "ready",
                actions: "setReportedVoiceState",
              },
              { actions: "setReportedVoiceState" },
            ],
            GUIDED_STUDENT_TURN: {
              target: "thinking",
              actions: ["appendStudentTurn", "setVoiceThinking"],
            },
            VOICE_DISCONNECTED: {
              target: "voiceUnavailable",
              actions: "setVoiceDisconnected",
            },
          },
        },
        thinking: {
          on: {
            GUIDED_REPLY: {
              target: "ready",
              actions: "appendClarosTurn",
            },
            VOICE_DISCONNECTED: {
              target: "voiceUnavailable",
              actions: "setVoiceDisconnected",
            },
          },
        },
        speaking: {
          on: {
            INTERRUPT: { target: "ready", actions: "setVoiceInterrupted" },
            GUIDED_REPLY: { actions: "appendClarosTurn" },
            VOICE_STATE_CHANGED: [
              {
                guard: "reportedVoiceIsReady",
                target: "ready",
                actions: "setReportedVoiceState",
              },
              { actions: "setReportedVoiceState" },
            ],
            GUIDED_READY_TO_ANSWER: "finalizing",
          },
        },
        finalizing: {
          on: {
            CANDIDATE_CHANGED: { actions: "updateCandidate" },
            VOICE_CAPTURED: { actions: "captureVoiceCandidate" },
          },
        },
        voiceUnavailable: {
          on: {
            RETRY_VOICE: { target: "ready", actions: "setVoiceReady" },
            CONTINUE_BY_TYPING: { target: "finalizing" },
            GUIDED_READY_TO_ANSWER: "finalizing",
            CANDIDATE_CHANGED: {
              target: "finalizing",
              actions: "updateCandidate",
            },
          },
        },
      },
      on: {
        TOGGLE_MUTE: { actions: "toggleMute" },
        VOICE_SPEAKING: { target: ".speaking", actions: "setVoiceSpeaking" },
        MICROPHONE_UNAVAILABLE: {
          target: ".voiceUnavailable",
          actions: "setMicrophoneUnavailable",
        },
        VOICE_DISCONNECTED: {
          target: ".voiceUnavailable",
          actions: "setVoiceDisconnected",
        },
        CANDIDATE_CHANGED: {
          target: ".finalizing",
          actions: "updateCandidate",
        },
        REQUEST_REPHRASE: {
          guard: "hasCandidate",
          target: "rephrasing",
        },
        REQUEST_REVIEW: {
          guard: "hasCandidate",
          target: "exactReview",
          actions: "createCurrentReview",
        },
      },
    },
    rephrasing: {
      on: {
        REPHRASE_READY: { target: "comparison", actions: "setRephrase" },
        REPHRASE_FAILED: { actions: "setError" },
        REQUEST_REPHRASE: { actions: "clearError" },
        KEEP_MY_WORDING: {
          target: "exactReview",
          actions: "createCurrentReview",
        },
      },
    },
    comparison: {
      id: "claros-v2-comparison",
      on: {
        KEEP_MY_WORDING: {
          target: "exactReview",
          actions: "selectOriginalAndReview",
        },
        USE_SUGGESTION: {
          target: "exactReview",
          actions: "selectSuggestionAndReview",
        },
        CHANGE_ANSWER: [
          {
            guard: "cameFromGuided",
            target: "guided.finalizing",
            actions: "clearReview",
          },
          { target: "conversation", actions: "clearReview" },
        ],
      },
    },
    exactReview: {
      id: "claros-v2-exact-review",
      on: {
        ...reviewVoiceControls,
        CONTINUE_BY_TYPING: {
          target: "conversation",
          actions: ["clearReview", "setVoiceReady"],
        },
        CHANGE_ANSWER: [
          {
            guard: "cameFromGuided",
            target: "guided.finalizing",
            actions: "clearReview",
          },
          { target: "conversation", actions: "clearReview" },
        ],
        CONFIRM: { guard: "hasCurrentReview", target: "confirming" },
      },
    },
    confirming: {
      on: {
        CONFIRM_SUCCEEDED: {
          target: "answerAdded",
          actions: "confirmCurrentAnswer",
        },
        CONFIRM_FAILED: { target: "exactReview", actions: "setError" },
      },
    },
    answerAdded: {
      id: "claros-v2-answer-added",
      on: {
        ...reviewVoiceControls,
        CONTINUE_TO_NEXT: [
          {
            guard: "hasNextQuestion",
            target: "conversation",
            actions: "continueToNext",
          },
          { target: "worksheetReview" },
        ],
        CHANGE_ANSWER: [
          {
            guard: "cameFromGuided",
            target: "guided.finalizing",
            actions: "clearReview",
          },
          { target: "conversation", actions: "clearReview" },
        ],
        OPEN_WORKSHEET_REVIEW: "worksheetReview",
        GO_TO_QUESTION: { target: "conversation", actions: "goToQuestion" },
        CONTINUE_BY_TYPING: {
          target: "conversation",
          actions: "setVoiceReady",
        },
      },
    },
    worksheetReview: {
      id: "claros-v2-worksheet-review",
      on: {
        GO_TO_QUESTION: { target: "conversation", actions: "goToQuestion" },
        EDIT_ANSWER: { target: "conversation", actions: "beginRevision" },
        CREATE_EXPORT: {
          guard: "hasConfirmedAnswer",
          target: "exporting",
          actions: "clearExportError",
        },
      },
    },
    exporting: {
      id: "claros-v2-exporting",
      on: {
        EXPORT_SUCCEEDED: {
          target: "exportComplete",
          actions: "setExportResult",
        },
      },
    },
    exportFailed: {
      id: "claros-v2-export-failed",
      on: {
        RETRY_EXPORT: { target: "exporting", actions: "clearExportError" },
        REVIEW_ANSWERS: "worksheetReview",
      },
    },
    exportComplete: {
      id: "claros-v2-export-complete",
      on: { REVIEW_ANSWERS: "worksheetReview" },
    },
  },
});

export const fixtureMachineValues: Record<FixtureScenario, string> =
  Object.fromEntries(
    fixtureScenarios.map((scenario) => [scenario, scenarioTarget(scenario)]),
  ) as Record<FixtureScenario, string>;

export const fixtureRephraseText = directSuggestionText;
export const fixtureGuidedCandidateText = guidedCandidateText;
export const fixtureExport = fixtureExportResult;
