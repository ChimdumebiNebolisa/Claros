import { createActor } from "xstate";
import { describe, expect, it } from "vitest";
import {
  fixtureExport,
  fixtureRephraseText,
  workspaceMachine,
} from "../src/v2/domain/workspaceMachine";
import confirmationCases from "./fixtures/voice-confirmation-cases.json";

const startAssignment = () => {
  const actor = createActor(workspaceMachine).start();
  actor.send({ type: "OPEN_ASSIGNMENT_ROUTE" });
  return actor;
};

describe("Claros V2 workspace machine", () => {
  it("requires accepted canonical question setup before answering", () => {
    const actor = createActor(workspaceMachine).start();
    actor.send({ type: "LOAD_FIXTURE_SCENARIO", scenario: "question-check" });
    expect(actor.getSnapshot().matches("questionCheck")).toBe(true);
    const original = actor.getSnapshot().context.questionSetup!;

    actor.send({ type: "EDIT_QUESTIONS" });
    expect(actor.getSnapshot().matches("questionEditing")).toBe(true);
    const reordered = {
      ...original,
      version: original.version + 1,
      provenance: "student_corrected" as const,
      questions: [...original.questions]
        .reverse()
        .map((question, index) => ({ ...question, index: index + 1 })),
    };
    actor.send({ type: "QUESTION_SETUP_UPDATED", questionSetup: reordered });
    expect(actor.getSnapshot().context.assignment?.questions[0].id).toBe(
      original.questions.at(-1)?.id,
    );

    actor.send({ type: "CANCEL_QUESTION_EDIT" });
    expect(actor.getSnapshot().matches("questionCheck")).toBe(true);
    actor.send({
      type: "QUESTION_SETUP_ACCEPTED",
      questionSetup: {
        ...reordered,
        version: reordered.version + 1,
        verified: true,
      },
    });
    expect(actor.getSnapshot().matches("conversation")).toBe(true);
    expect(actor.getSnapshot().context.assignment?.version).toBe(
      reordered.version + 1,
    );
    actor.stop();
  });

  it("settles an empty first edit and still clears a late save", () => {
    const actor = startAssignment();
    const draft = () => actor.getSnapshot().context.drafts.q_01;
    actor.send({ type: "CANDIDATE_CHANGED", value: "First edit" });
    const candidate = actor.getSnapshot().context.candidate!;
    const localRevision = draft().localRevision;
    actor.send({ type: "CANDIDATE_CHANGED", value: "" });
    expect(draft()).toMatchObject({ text: "", dirty: false });

    const assignment = actor.getSnapshot().context.assignment!;
    actor.send({
      type: "CANDIDATE_PERSISTED",
      candidate,
      localRevision,
      version: assignment.version + 1,
    });
    expect(draft()).toMatchObject({
      text: "",
      dirty: true,
      acknowledgedCandidate: candidate,
    });
    actor.send({
      type: "DRAFT_CLEARED",
      assignmentId: assignment.id,
      candidateId: candidate.id,
      questionId: "q_01",
      version: assignment.version + 2,
    });
    expect(draft()).toMatchObject({ text: "", dirty: false });
    expect(draft().acknowledgedCandidate).toBeUndefined();
    actor.stop();
  });

  it("preserves exact Unicode and makes exact review unavoidable", () => {
    const actor = startAssignment();
    const exact = "  Café’s leaves use CO₂ \u2014 not ASCII.\nSecond line.  ";

    actor.send({ type: "TYPE_INSTEAD" });
    actor.send({ type: "CANDIDATE_CHANGED", value: exact });
    actor.send({ type: "CONFIRM" });
    expect(actor.getSnapshot().matches("conversation")).toBe(true);
    expect(actor.getSnapshot().context.confirmedAnswers).toEqual({});
    expect(actor.getSnapshot().context.candidate?.text).toBe(exact);

    actor.send({ type: "REQUEST_REVIEW" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    expect(actor.getSnapshot().context.review?.exactText).toBe(exact);
    actor.send({ type: "CONFIRM" });
    expect(actor.getSnapshot().matches("confirming")).toBe(true);
    actor.send({ type: "CONFIRM_SUCCEEDED" });

    expect(actor.getSnapshot().matches("answerAdded")).toBe(true);
    expect(actor.getSnapshot().context.confirmedAnswers.q_01.text).toBe(exact);
    expect(actor.getSnapshot().context.assignment?.version).toBe(3);
    actor.stop();
  });

  it("C06 marks changes after previous-question navigation and retains v1 through undo and a new candidate", () => {
    const actor = startAssignment();
    actor.send({ type: "CANDIDATE_CHANGED", value: "Initial text" });
    actor.send({ type: "REQUEST_REVIEW" });
    actor.send({ type: "CONFIRM" });
    actor.send({ type: "CONFIRM_SUCCEEDED" });
    actor.send({ type: "CONTINUE_TO_NEXT" });
    actor.send({ type: "GO_TO_QUESTION", questionId: "q_01" });
    actor.send({ type: "CANDIDATE_CHANGED", value: "Later draft" });
    const answer = () => actor.getSnapshot().context.confirmedAnswers.q_01;
    expect(answer()).toMatchObject({
      text: "Initial text",
      pending: true,
      pendingLocalOnly: true,
    });
    actor.send({ type: "CANDIDATE_CHANGED", value: "Initial text" });
    expect(answer().pending).toBe(true);
    actor.send({
      type: "CANDIDATE_PERSISTED",
      version: 4,
      questionId: "q_01",
      candidate: {
        ...actor.getSnapshot().context.candidate!,
        text: "Replacement",
        id: "new",
        version: 2,
      },
    });
    expect(answer()).toMatchObject({
      text: "Initial text",
      pending: true,
      pendingLocalOnly: false,
    });
    actor.send({ type: "CANDIDATE_CHANGED", value: "Initial text" });
    expect(answer()).toMatchObject({
      text: "Initial text",
      pending: true,
      pendingLocalOnly: false,
    });
    actor.stop();
  });

  it("RT02 requires deliberate button activation even after an exact ASR transcript", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_DIRECT" });
    actor.send({ type: "VOICE_START" });
    actor.send({
      type: "VOICE_CAPTURED",
      text: "Plants need sunlight to make food.",
    });

    actor.send({ type: "VOICE_CONFIRMATION", phrase: "Use this exact answer" });
    expect(actor.getSnapshot().matches({ direct: "captured" })).toBe(true);
    actor.send({ type: "REQUEST_REVIEW" });
    actor.send({ type: "VOICE_CONFIRMATION", phrase: "okay" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    actor.send({
      type: "VOICE_CONFIRMATION",
      phrase: "Use this exact answer.",
    });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    actor.send({ type: "CONFIRM" });
    expect(actor.getSnapshot().matches("confirming")).toBe(true);
    actor.stop();
  });

  it("RT02 rejects all unarmed ASR words including canonical variants", () => {
    for (const phrase of confirmationCases.rejected) {
      const rejected = startAssignment();
      rejected.send({
        type: "CANDIDATE_CHANGED",
        value: "Plants need sunlight to make food.",
      });
      rejected.send({ type: "REQUEST_REVIEW" });
      rejected.send({ type: "VOICE_CONFIRMATION", phrase });
      expect(rejected.getSnapshot().matches("exactReview")).toBe(true);
      rejected.stop();
    }

    for (const phrase of confirmationCases.accepted) {
      const accepted = startAssignment();
      accepted.send({
        type: "CANDIDATE_CHANGED",
        value: "Plants need sunlight to make food.",
      });
      accepted.send({ type: "REQUEST_REVIEW" });
      accepted.send({ type: "VOICE_CONFIRMATION", phrase });
      expect(accepted.getSnapshot().matches("exactReview")).toBe(true);
      accepted.send({ type: "CONFIRM" });
      expect(accepted.getSnapshot().matches("confirming")).toBe(true);
      accepted.stop();
    }
  });

  it("keeps an audible Live response speaking through transcript and commit", () => {
    const actor = startAssignment();
    actor.send({ type: "VOICE_START" });
    actor.send({ type: "VOICE_STATE_CHANGED", state: "speaking" });
    actor.send({
      type: "GUIDED_STUDENT_TURN",
      input: "voice",
      text: "Hello",
      alreadySpeaking: true,
    });
    expect(actor.getSnapshot().context.voiceState).toBe("speaking");
    actor.send({ type: "GUIDED_REPLY", text: "Hi!" });
    expect(actor.getSnapshot().context.voiceState).toBe("speaking");
    actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
    expect(actor.getSnapshot().context.voiceState).toBe("ready");
    expect(actor.getSnapshot().context.captureState).toBe("active");
  });

  it("exposes speaking, interruption, and a deterministic return to ready", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_GUIDED" });
    const preservedTurns = actor.getSnapshot().context.guidedTurns;

    actor.send({ type: "VOICE_SPEAKING" });
    expect(actor.getSnapshot().matches({ guided: "speaking" })).toBe(true);
    expect(actor.getSnapshot().context.voiceState).toBe("speaking");
    actor.send({ type: "INTERRUPT" });
    expect(actor.getSnapshot().matches({ guided: "ready" })).toBe(true);
    expect(actor.getSnapshot().context.voiceState).toBe("interrupted");
    expect(actor.getSnapshot().context.guidedTurns).toEqual(preservedTurns);

    actor.send({ type: "VOICE_START" });
    expect(actor.getSnapshot().matches({ guided: "listening" })).toBe(true);
    actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
    expect(actor.getSnapshot().matches({ guided: "ready" })).toBe(true);

    actor.send({ type: "VOICE_START" });
    expect(actor.getSnapshot().matches({ guided: "listening" })).toBe(true);
    actor.send({
      type: "GUIDED_STUDENT_TURN",
      text: "Light gives the plant energy.",
    });
    actor.send({
      type: "GUIDED_REPLY",
      text: "Now say the complete answer in your words.",
    });
    actor.send({ type: "VOICE_SPEAKING" });
    actor.send({ type: "GUIDED_REPLY", text: "A complete spoken reply." });
    expect(actor.getSnapshot().context.guidedTurns.at(-1)?.text).toBe(
      "A complete spoken reply.",
    );
    actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
    expect(actor.getSnapshot().matches({ guided: "ready" })).toBe(true);
    expect(actor.getSnapshot().context.voiceState).toBe("ready");
    actor.send({ type: "GUIDED_REPLY", text: "A late final transcript." });
    expect(actor.getSnapshot().context.guidedTurns.at(-1)?.text).toBe(
      "A late final transcript.",
    );
    actor.stop();
  });

  it("returns direct listening to ready when capture is stopped", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_DIRECT" });
    actor.send({ type: "VOICE_START" });
    expect(actor.getSnapshot().matches({ direct: "listening" })).toBe(true);
    expect(actor.getSnapshot().context.captureState).toBe("active");

    actor.send({ type: "VOICE_STOP" });
    actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });

    expect(actor.getSnapshot().matches({ direct: "ready" })).toBe(true);
    expect(actor.getSnapshot().context.voiceState).toBe("ready");
    expect(actor.getSnapshot().context.captureState).toBe("paused");
    actor.stop();
  });

  it("keeps capture intent independent from assistant activity and review", () => {
    const actor = startAssignment();
    actor.send({ type: "VOICE_START" });
    actor.send({ type: "VOICE_STATE_CHANGED", state: "thinking" });
    expect(actor.getSnapshot().context.captureState).toBe("active");
    actor.send({ type: "VOICE_STATE_CHANGED", state: "speaking" });
    expect(actor.getSnapshot().context.captureState).toBe("active");
    actor.send({ type: "VOICE_CAPTURED", text: "A complete answer." });
    actor.send({ type: "REQUEST_REVIEW" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    expect(actor.getSnapshot().context.captureState).toBe("active");

    actor.send({ type: "VOICE_STOP" });
    expect(actor.getSnapshot().context.captureState).toBe("paused");
    actor.send({ type: "CHANGE_ANSWER" });
    expect(actor.getSnapshot().context.captureState).toBe("paused");
    actor.stop();
  });

  it("preserves exact question-scoped drafts and treats same-question navigation as a no-op", () => {
    const actor = startAssignment();
    actor.send({ type: "CANDIDATE_CHANGED", value: "Draft for question one." });
    const originalCandidate = actor.getSnapshot().context.candidate;

    actor.send({ type: "GO_TO_QUESTION", questionId: "q_01" });
    expect(actor.getSnapshot().context.candidate).toEqual(originalCandidate);

    actor.send({ type: "GO_TO_QUESTION", questionId: "q_02" });
    expect(actor.getSnapshot().context.candidate).toBeNull();
    actor.send({ type: "CANDIDATE_CHANGED", value: "Draft for question two." });
    actor.send({ type: "GO_TO_QUESTION", questionId: "q_01" });
    expect(actor.getSnapshot().context.candidate?.text).toBe(
      "Draft for question one.",
    );
    actor.send({ type: "GO_TO_QUESTION", questionId: "q_02" });
    expect(actor.getSnapshot().context.candidate?.text).toBe(
      "Draft for question two.",
    );
    actor.stop();
  });

  it("accepts validated question navigation from the answer acknowledgement", () => {
    const actor = createActor(workspaceMachine).start();
    actor.send({ type: "LOAD_FIXTURE_SCENARIO", scenario: "answer-added" });
    actor.send({ type: "GO_TO_QUESTION", questionId: "q_02" });

    expect(actor.getSnapshot().matches("conversation")).toBe(true);
    expect(actor.getSnapshot().context.activeQuestionIndex).toBe(1);
    expect(actor.getSnapshot().context.confirmedAnswers.q_01).toBeDefined();
    actor.stop();
  });

  it("captures a guided voice answer only after the student enters finalizing", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_GUIDED" });
    actor.send({
      type: "GUIDED_STUDENT_TURN",
      text: "Sunlight supplies energy.",
    });
    actor.send({
      type: "GUIDED_REPLY",
      text: "Use that idea in your final answer.",
    });
    actor.send({ type: "GUIDED_READY_TO_ANSWER" });
    actor.send({ type: "VOICE_STATE_CHANGED", state: "listening" });
    actor.send({
      type: "VOICE_CAPTURED",
      text: "Plants use sunlight as energy to make their own food.",
    });

    expect(actor.getSnapshot().matches({ guided: "finalizing" })).toBe(true);
    expect(actor.getSnapshot().context.candidate).toMatchObject({
      origin: "student_after_guidance",
      text: "Plants use sunlight as energy to make their own food.",
    });
    expect(actor.getSnapshot().context.voiceState).toBe("captured");
    actor.stop();
  });

  it("cannot double-confirm when a canonical voice event is replayed", () => {
    const actor = startAssignment();
    actor.send({ type: "TYPE_INSTEAD" });
    actor.send({
      type: "CANDIDATE_CHANGED",
      value: "Plants use light energy to make food.",
    });
    actor.send({ type: "REQUEST_REVIEW" });
    actor.send({ type: "VOICE_CONFIRMATION", phrase: "Use this exact answer" });
    actor.send({ type: "VOICE_CONFIRMATION", phrase: "Use this exact answer" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    actor.send({ type: "CONFIRM" });
    actor.send({ type: "CONFIRM" });
    expect(actor.getSnapshot().matches("confirming")).toBe(true);
    expect(actor.getSnapshot().context.confirmedAnswers).toEqual({});
    actor.send({ type: "CONFIRM_SUCCEEDED" });
    expect(actor.getSnapshot().context.confirmedAnswers.q_01.revision).toBe(1);
    actor.send({ type: "CONFIRM_SUCCEEDED" });
    expect(actor.getSnapshot().context.confirmedAnswers.q_01.revision).toBe(1);
    actor.stop();
  });

  it("keeps both wording versions and requires explicit selection", () => {
    const actor = startAssignment();
    actor.send({ type: "TYPE_INSTEAD" });
    actor.send({
      type: "CANDIDATE_CHANGED",
      value: "Plants need sunlight because it helps them make their food.",
    });
    actor.send({ type: "REQUEST_REPHRASE" });
    expect(actor.getSnapshot().matches("rephrasing")).toBe(true);
    actor.send({ type: "REPHRASE_READY", text: fixtureRephraseText });

    const comparison = actor.getSnapshot();
    expect(comparison.matches("comparison")).toBe(true);
    expect(comparison.context.originalCandidate?.text).toContain("their food");
    expect(comparison.context.suggestion?.origin).toBe("claros_rephrase");
    expect(comparison.context.confirmedAnswers).toEqual({});

    actor.send({ type: "USE_SUGGESTION" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    expect(actor.getSnapshot().context.candidate?.origin).toBe(
      "claros_rephrase",
    );
    expect(actor.getSnapshot().context.confirmedAnswers).toEqual({});
    actor.send({ type: "CHANGE_ANSWER" });
    actor.send({
      type: "CANDIDATE_CHANGED",
      value: `${fixtureRephraseText} Exactly.`,
    });
    expect(actor.getSnapshot().context.candidate?.origin).toBe(
      "student_edited",
    );
    expect(actor.getSnapshot().context.review).toBeNull();
    actor.stop();
  });

  it("keeps guided turns through voice failure and requires a final candidate", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_GUIDED" });
    actor.send({ type: "VOICE_START" });
    expect(actor.getSnapshot().context.captureState).toBe("active");
    actor.send({
      type: "GUIDED_STUDENT_TURN",
      text: "I know sunlight gives the plant energy.",
    });
    const turnsBeforeDisconnect = actor.getSnapshot().context.guidedTurns;
    actor.send({ type: "VOICE_DISCONNECTED" });

    expect(actor.getSnapshot().context.guidedTurns).toEqual(
      turnsBeforeDisconnect,
    );
    expect(actor.getSnapshot().context.candidate).toBeNull();
    expect(actor.getSnapshot().context.captureState).toBe("paused");
    actor.send({ type: "REQUEST_REVIEW" });
    expect(actor.getSnapshot().matches({ guided: "voiceUnavailable" })).toBe(
      true,
    );

    actor.send({ type: "CONTINUE_BY_TYPING" });
    expect(actor.getSnapshot().context.captureState).toBe("paused");
    actor.send({
      type: "CANDIDATE_CHANGED",
      value: "Sunlight gives a plant energy to make food.",
    });
    expect(actor.getSnapshot().context.candidate?.origin).toBe(
      "student_after_guidance",
    );
    actor.send({ type: "REQUEST_REVIEW" });
    expect(actor.getSnapshot().matches("exactReview")).toBe(true);
    actor.stop();
  });

  it("recovers from guided microphone denial without losing conversation", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_GUIDED" });
    const turnsBeforeDenial = actor.getSnapshot().context.guidedTurns;
    actor.send({ type: "VOICE_START" });
    actor.send({ type: "MICROPHONE_UNAVAILABLE" });

    expect(actor.getSnapshot().matches({ guided: "voiceUnavailable" })).toBe(
      true,
    );
    expect(actor.getSnapshot().context.voiceState).toBe(
      "microphone_unavailable",
    );
    expect(actor.getSnapshot().context.guidedTurns).toEqual(turnsBeforeDenial);
    actor.send({ type: "RETRY_VOICE" });
    expect(actor.getSnapshot().matches({ guided: "ready" })).toBe(true);
    expect(actor.getSnapshot().context.voiceState).toBe("ready");
    actor.stop();
  });

  it("does not invent a guided final answer when the student is ready", () => {
    const actor = startAssignment();
    actor.send({ type: "CHOOSE_GUIDED" });
    actor.send({
      type: "GUIDED_STUDENT_TURN",
      text: "I know sunlight gives the plant energy.",
    });
    actor.send({
      type: "GUIDED_REPLY",
      text: "How does the plant use that energy?",
    });
    actor.send({ type: "GUIDED_READY_TO_ANSWER" });

    expect(actor.getSnapshot().matches({ guided: "finalizing" })).toBe(true);
    expect(actor.getSnapshot().context.candidate).toBeNull();
    actor.send({ type: "REQUEST_REVIEW" });
    expect(actor.getSnapshot().matches({ guided: "finalizing" })).toBe(true);
    actor.stop();
  });

  it("preserves the original candidate when rephrasing fails", () => {
    const actor = startAssignment();
    const original = "Plants use light energy to make their own food.";
    actor.send({ type: "TYPE_INSTEAD" });
    actor.send({ type: "CANDIDATE_CHANGED", value: original });
    actor.send({ type: "REQUEST_REPHRASE" });
    actor.send({
      type: "REPHRASE_FAILED",
      error: {
        code: "rephrase_unavailable",
        message: "Suggested wording is unavailable right now.",
        recoverable: true,
      },
    });

    expect(actor.getSnapshot().matches("rephrasing")).toBe(true);
    expect(actor.getSnapshot().context.candidate?.text).toBe(original);
    expect(actor.getSnapshot().context.error?.code).toBe(
      "rephrase_unavailable",
    );
    actor.send({ type: "REQUEST_REPHRASE" });
    expect(actor.getSnapshot().context.error).toBeNull();
    actor.stop();
  });

  it("permits partial export but not export with zero confirmed answers", () => {
    const empty = startAssignment();
    empty.send({ type: "OPEN_WORKSHEET_REVIEW" });
    empty.send({ type: "CREATE_EXPORT" });
    expect(empty.getSnapshot().matches("worksheetReview")).toBe(true);
    empty.stop();

    const partial = startAssignment();
    partial.send({ type: "TYPE_INSTEAD" });
    partial.send({
      type: "CANDIDATE_CHANGED",
      value: "Plants need sunlight to make food.",
    });
    partial.send({ type: "REQUEST_REVIEW" });
    partial.send({ type: "CONFIRM" });
    partial.send({ type: "CONFIRM_SUCCEEDED" });
    partial.send({ type: "OPEN_WORKSHEET_REVIEW" });
    partial.send({ type: "CREATE_EXPORT" });
    expect(partial.getSnapshot().matches("exporting")).toBe(true);
    expect(Object.keys(partial.getSnapshot().context.confirmedAnswers)).toEqual(
      ["q_01"],
    );
    partial.send({ type: "EXPORT_SUCCEEDED", result: fixtureExport });
    expect(partial.getSnapshot().matches("exportComplete")).toBe(true);
    partial.stop();
  });

  it("retains the last confirmed answer while a revision is edited", () => {
    const actor = createActor(workspaceMachine).start();
    actor.send({ type: "LOAD_FIXTURE_SCENARIO", scenario: "answer-added" });
    actor.send({ type: "OPEN_WORKSHEET_REVIEW" });
    actor.send({ type: "EDIT_ANSWER", questionId: "q_01" });

    expect(actor.getSnapshot().matches("conversation")).toBe(true);
    expect(actor.getSnapshot().context.confirmedAnswers.q_01.revision).toBe(1);
    actor.send({
      type: "CANDIDATE_CHANGED",
      value: "Revised exact answer.",
    });
    expect(actor.getSnapshot().context.confirmedAnswers.q_01.text).not.toBe(
      "Revised exact answer.",
    );
    actor.send({ type: "REQUEST_REVIEW" });
    actor.send({ type: "CONFIRM" });
    actor.send({ type: "CONFIRM_SUCCEEDED" });
    expect(actor.getSnapshot().context.confirmedAnswers.q_01).toMatchObject({
      revision: 2,
      text: "Revised exact answer.",
    });
    actor.stop();
  });

  it("hydrates every deterministic visual scenario", () => {
    const expectations = {
      upload: "upload",
      checking: "checking",
      ready: "ready",
      unsupported: "rejected",
      "question-choice": "questionChoice",
      "direct-listening": { direct: "listening" },
      "direct-captured": { direct: "captured" },
      "guided-conversation": { guided: "ready" },
      "wording-comparison": "comparison",
      "exact-review-inline": "exactReview",
      "exact-review-appendix": "exactReview",
      "answer-added": "answerAdded",
      "worksheet-review": "worksheetReview",
      exporting: "exporting",
      "export-failed": "exportFailed",
      "export-complete": "exportComplete",
      "voice-unavailable": { direct: "voiceUnavailable" },
    } as const;

    for (const [scenario, expected] of Object.entries(expectations)) {
      const actor = createActor(workspaceMachine).start();
      actor.send({
        type: "LOAD_FIXTURE_SCENARIO",
        scenario: scenario as keyof typeof expectations,
      });
      expect(actor.getSnapshot().matches(expected)).toBe(true);
      actor.stop();
    }
  });
});
