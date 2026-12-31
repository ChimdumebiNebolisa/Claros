import "./answering.css";
import { ChevronRight, Eye, FileText, Volume2 } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Button } from "@/v2/ui/Button";
import { Brand } from "./Brand";
import {
  beginRevision,
  ClarosApiError,
  clearDraft,
  confirmAnswer as confirmAnswerRequest,
  createAssignment,
  createCandidate as createCandidateRequest,
  createExport as createExportRequest,
  createReview as createReviewRequest,
  getAssignment,
  getExport,
  getQuestionSetup,
  mapAssignment,
  mapCandidate,
  mapExportState,
  mapQuestionSetup,
  mutateQuestionSetup,
  type TutorTurnResult,
  toRecoverableError,
  type ApiAssignment,
  type ApiCandidate,
  type ApiCandidateRequest,
  type ApiQuestionSetupOperation,
} from "./api/client";
import { useWorkspaceActor, useWorkspaceSnapshot } from "./domain/useWorkspace";
import { directSuggestionText, fixtureExportResult } from "./domain/fixtures";
import {
  fixtureScenarios,
  type FixtureScenario,
  type WorkspaceContext,
} from "./domain/workspaceMachine";
import type { Candidate } from "./domain/contracts";
import { type HandleTranscript, useTutor } from "./useTutor";
import { ReadbackOptions } from "./features/answer-paths/ReadbackOptions";
import {
  ConversationWorkspace,
  DirectAnswerPanel,
  EntryPathChoice,
  GuidedReasoningPanel,
} from "./features/answer-paths";
import {
  AnswerAddedState,
  ConfirmingAnswerState,
  ExactAnswerReview,
  ExportCompleteState,
  ExportFailureState,
  ExportProgressState,
  RephrasingState,
  WordingComparison,
  WorksheetReview,
} from "./features/completion";
import { IntakeFlow } from "./features/intake";
import {
  readPreview,
  type WorksheetPreview,
} from "./features/question-setup/readPreview";
import { StatusNotice } from "./components/StatusNotice";
const DocumentCrop = lazy(() => import("./document/DocumentCrop"));
const WorksheetDialog = lazy(() => import("./document/WorksheetDialog"));
const QuestionSetupWorkspace = lazy(() =>
  import("./features/question-setup/QuestionSetupWorkspace").then((module) => ({
    default: module.QuestionSetupWorkspace,
  })),
);

type WorkspaceShellProps = {
  mode?: "upload" | "question" | "review" | "export";
};

type ApplicationActionResult = {
  status: "failed" | "accepted" | "superseded";
  message: string;
};
const isFixtureScenario = (value: string | null): value is FixtureScenario =>
  fixtureScenarios.some((scenario) => scenario === value);

const isAbortError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "AbortError";

const canRetrySetup = (error: unknown): error is ClarosApiError =>
  error instanceof ClarosApiError &&
  error.detail.recoverable &&
  ([0, 408, 429].includes(error.status) || error.status >= 500);

async function loadWorksheetSnapshot(
  payload: ApiAssignment,
  signal: AbortSignal,
) {
  const setup =
    payload.initial_setup?.version === payload.version
      ? payload.initial_setup
      : await getQuestionSetup(payload.assignment_id, signal);
  signal.throwIfAborted();
  // A different tab may have edited an answer between the two reads.
  if (payload.version !== setup.version) {
    const refreshed = await getAssignment(payload.assignment_id, signal);
    if (
      refreshed.version !== setup.version ||
      refreshed.assignment_id !== payload.assignment_id ||
      refreshed.source.sha256 !== payload.source.sha256
    ) {
      throw new ClarosApiError(
        {
          code: "assignment_version_conflict",
          message:
            "This worksheet changed in another tab. Reload to review the latest answers.",
          recoverable: true,
        },
        409,
      );
    }
    payload = refreshed;
  }
  const restored = mapAssignment(payload);
  const questionSetup = mapQuestionSetup(setup);
  return {
    restored,
    questionSetup,
    canonicalAssignment: {
      ...restored.assignment,
      questions: questionSetup.questions,
    },
  };
}

const waitForPoll = (signal: AbortSignal, delay = 750) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    signal.addEventListener("abort", onAbort, { once: true });
  });

export default function WorkspaceShell({
  mode = "upload",
}: WorkspaceShellProps) {
  const { assignmentId, exportId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const actor = useWorkspaceActor();
  const snapshot = useWorkspaceSnapshot();
  const { context } = snapshot;
  const taskRef = useRef<HTMLElement>(null);
  const editorFocusRequested = useRef(false);
  const routeLoadSequenceRef = useRef(0);
  const mutationPendingRef = useRef(false);
  const exportPollRetryRef = useRef(false);
  const analysisPollControllerRef = useRef<AbortController | null>(null);
  const exportIdempotencyRef = useRef<{
    assignmentId: string;
    requestVersion: number;
    currentVersion: number;
    key: string;
  } | null>(null);
  const persistedCandidateRef = useRef<{
    assignmentId: string;
    assignmentVersion: number;
    candidate: Candidate;
  } | null>(null);
  const [isWorksheetOpen, setWorksheetOpen] = useState(false);
  const [validationMessage, setValidationMessage] = useState<string>();
  const [questionMessages, setQuestionMessages] = useState<
    Record<string, string>
  >({});
  const messageKey = `${context.assignment?.id ?? ""}:${context.assignment?.questions[context.activeQuestionIndex]?.id ?? ""}`;
  const [inputFocus, setInputFocus] = useState<{
    key: string;
    field: "focus_answer" | "focus_message";
  }>();
  const guidedDraft = questionMessages[messageKey] ?? "";
  const [failedHelp, setFailedHelp] = useState<{ key: string; text: string }>();
  const retryHelp =
    failedHelp?.key === messageKey && failedHelp.text === guidedDraft;
  const [undo, setUndo] = useState<{
    key: string;
    before: string;
    after: string;
  }>();
  const retainPrevious = (before: string, after: string) => {
    if (before !== after) setUndo({ key: messageKey, before, after });
  };
  const setGuidedDraft = (change: string | ((previous: string) => string)) => {
    setQuestionMessages((messages) => ({
      ...messages,
      [messageKey]:
        typeof change === "string"
          ? change
          : change(messages[messageKey] ?? ""),
    }));
  };
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [endRequested, setEndRequested] = useState(false);
  const [exportPollAttempt, setExportPollAttempt] = useState(0);
  const [analysisPreview, setAnalysisPreview] = useState<{
    source: WorksheetPreview;
    assignmentId?: string;
  }>();
  const [failedSetup, setFailedSetup] = useState<ApiAssignment>();

  const fixtureScenario = useMemo(() => {
    if (!import.meta.env.DEV) return null;
    const value = new URLSearchParams(location.search).get("fixture");
    return isFixtureScenario(value) ? value : null;
  }, [location.search]);
  const usesRealApi = !fixtureScenario;
  const runtimeSearch = "";
  const routeKey = `${usesRealApi ? "api" : "fixture"}:${mode}:${assignmentId ?? ""}:${exportId ?? ""}:${fixtureScenario ?? ""}:${exportPollAttempt}`;

  useEffect(() => {
    const current = actor.getSnapshot();
    if (mode !== "export") exportPollRetryRef.current = false;
    if (!usesRealApi) {
      persistedCandidateRef.current = null;
      if (fixtureScenario) {
        actor.send({
          type: "LOAD_FIXTURE_SCENARIO",
          scenario: fixtureScenario,
        });
        return;
      }
      if (mode === "review") {
        actor.send(
          current.context.assignment
            ? { type: "OPEN_REVIEW_ROUTE" }
            : { type: "LOAD_FIXTURE_SCENARIO", scenario: "worksheet-review" },
        );
        return;
      }
      if (mode === "export") {
        actor.send(
          current.context.assignment && current.context.exportResult
            ? { type: "OPEN_EXPORT_ROUTE" }
            : { type: "LOAD_FIXTURE_SCENARIO", scenario: "export-complete" },
        );
        return;
      }
      if (mode === "question" && !current.context.assignment) {
        actor.send({ type: "OPEN_ASSIGNMENT_ROUTE" });
        return;
      }
      if (mode === "question") return;
    }

    if (mode === "upload" || !assignmentId) {
      persistedCandidateRef.current = null;
      if (
        !current.matches("upload") &&
        !current.matches("checking") &&
        !current.matches("ready") &&
        !current.matches("rejected")
      ) {
        actor.send({ type: "RESET" });
      }
      return;
    }

    const controller = new AbortController();
    const requestSequence = ++routeLoadSequenceRef.current;
    const isCurrentRequest = () =>
      !controller.signal.aborted &&
      routeLoadSequenceRef.current === requestSequence;

    const applyExportStatus = async () => {
      if (!exportId) return;
      actor.send({ type: "EXPORT_PENDING" });
      exportPollRetryRef.current = false;
      for (let attempt = 0; isCurrentRequest(); attempt++) {
        const payload = await getExport(
          assignmentId,
          exportId,
          controller.signal,
        );
        if (!isCurrentRequest()) return;
        const mapped = mapExportState(payload, assignmentId);
        // An export status can never advance the version of the displayed answers.
        if (mapped.kind === "complete") {
          exportIdempotencyRef.current = null;
          actor.send({ type: "EXPORT_RESTORED", result: mapped.result });
          return;
        }
        if (mapped.kind === "failed") {
          exportIdempotencyRef.current = null;
          const current = actor.getSnapshot().context;
          const needsReview =
            payload.assignment_version !== current.assignment?.version ||
            Object.values(current.confirmedAnswers).some((a) => a.pending);
          actor.send({
            type: "EXPORT_FAILED",
            error: needsReview
              ? {
                  code: "export_review_required",
                  message:
                    "Review your current answers before making a new copy.",
                  recoverable: true,
                }
              : mapped.error,
          });
          return;
        }
        // Back off while the server still owns the export. Its longest lease
        // is 285 seconds. A status retry never dispatches a second writer.
        if (attempt >= 28) {
          exportPollRetryRef.current = true;
          actor.send({
            type: "EXPORT_FAILED",
            error: {
              code: "export_status_timeout",
              message:
                "The PDF is taking longer than expected. Retry to check its progress.",
              recoverable: true,
            },
          });
          return;
        }
        await waitForPoll(
          controller.signal,
          Math.min(750 * 2 ** attempt, 12000),
        );
      }
    };

    const loadedAssignment = current.context.assignment;
    if (loadedAssignment?.id === assignmentId) {
      if (mode === "review" && !current.matches("worksheetReview")) {
        actor.send({ type: "OPEN_REVIEW_ROUTE" });
      } else if (
        mode === "question" &&
        (current.matches("worksheetReview") ||
          current.matches("exporting") ||
          current.matches("exportFailed") ||
          current.matches("exportComplete"))
      ) {
        actor.send({ type: "OPEN_ASSIGNMENT_ROUTE" });
      } else if (
        mode === "export" &&
        exportId &&
        !(
          current.matches("exportComplete") &&
          current.context.exportResult?.id === exportId
        )
      ) {
        void applyExportStatus().catch((error: unknown) => {
          if (!isAbortError(error) && isCurrentRequest()) {
            exportPollRetryRef.current = true;
            actor.send({
              type: "EXPORT_FAILED",
              error: toRecoverableError(error),
            });
          }
        });
      }
    } else {
      persistedCandidateRef.current = null;
      actor.send({ type: "RESET" });
      actor.send({ type: "START_ANALYSIS" });
      void (async () => {
        try {
          let payload = await getAssignment(assignmentId, controller.signal);
          while (payload.status === "analyzing" && isCurrentRequest()) {
            await waitForPoll(controller.signal);
            payload = await getAssignment(assignmentId, controller.signal);
          }
          if (!isCurrentRequest()) return;
          if (payload.status === "analysis_failed") {
            actor.send({
              type: "ANALYSIS_FAILED",
              error: {
                code: payload.warnings?.[0]?.code ?? "analysis_failed",
                message:
                  payload.warnings?.[0]?.message ??
                  "This worksheet could not be checked. Try another PDF.",
                recoverable: true,
              },
            });
            return;
          }
          const { restored, questionSetup, canonicalAssignment } =
            await loadWorksheetSnapshot(payload, controller.signal);
          if (!isCurrentRequest()) return;
          persistedCandidateRef.current = restored.candidate
            ? {
                assignmentId: canonicalAssignment.id,
                assignmentVersion: canonicalAssignment.version,
                candidate: restored.candidate,
              }
            : null;
          actor.send({
            type: "ANALYSIS_READY",
            assignment: canonicalAssignment,
            questionSetup,
            confirmedAnswers: restored.confirmedAnswers,
            activeQuestionIndex: restored.activeQuestionIndex,
            candidate: restored.candidate,
            drafts: restored.drafts,
          });
          if (!questionSetup.verified) {
            return;
          }
          if (mode === "question") {
            actor.send({
              type: "QUESTION_SETUP_ACCEPTED",
              questionSetup,
            });
          } else if (mode === "review") {
            actor.send({ type: "OPEN_REVIEW_ROUTE" });
          } else if (mode === "export") {
            await applyExportStatus();
          }
        } catch (error) {
          if (!isAbortError(error) && isCurrentRequest()) {
            const latest = actor.getSnapshot();
            if (latest.context.assignment?.id === assignmentId) {
              exportPollRetryRef.current = true;
            }
            actor.send(
              latest.context.assignment?.id === assignmentId
                ? {
                    type: "EXPORT_FAILED",
                    error: toRecoverableError(error),
                  }
                : {
                    type: "ANALYSIS_FAILED",
                    error: toRecoverableError(error),
                  },
            );
          }
        }
      })();
    }

    return () => controller.abort();
  }, [
    actor,
    assignmentId,
    exportId,
    fixtureScenario,
    mode,
    routeKey,
    usesRealApi,
  ]);

  useEffect(() => {
    if (usesRealApi || fixtureScenario || !autoAdvance) return;
    if (snapshot.matches("checking")) {
      const timer = window.setTimeout(
        () => actor.send({ type: "ANALYSIS_READY" }),
        450,
      );
      return () => window.clearTimeout(timer);
    }
    if (snapshot.matches("rephrasing") && !context.error) {
      const timer = window.setTimeout(
        () =>
          actor.send({
            type: "REPHRASE_READY",
            text: directSuggestionText,
          }),
        350,
      );
      return () => window.clearTimeout(timer);
    }
    if (snapshot.matches("confirming")) {
      const timer = window.setTimeout(
        () => actor.send({ type: "CONFIRM_SUCCEEDED" }),
        350,
      );
      return () => window.clearTimeout(timer);
    }
    if (snapshot.matches("exporting")) {
      const timer = window.setTimeout(() => {
        actor.send({ type: "EXPORT_SUCCEEDED", result: fixtureExportResult });
        navigate(
          `/app/${context.assignment?.id ?? assignmentId ?? "fixture-biology"}/export/${fixtureExportResult.id}${runtimeSearch}`,
        );
      }, 450);
      return () => window.clearTimeout(timer);
    }
  }, [
    actor,
    assignmentId,
    autoAdvance,
    context.assignment?.id,
    context.error,
    fixtureScenario,
    navigate,
    runtimeSearch,
    snapshot,
    usesRealApi,
  ]);

  const stateKey = JSON.stringify(snapshot.value);
  const answeringQuestionId = snapshot.matches("conversation")
    ? context.assignment?.questions[context.activeQuestionIndex]?.id
    : undefined;
  useLayoutEffect(() => {
    if (editorFocusRequested.current) {
      editorFocusRequested.current = false;
      const editor = taskRef.current?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Message Claros"]',
      );
      if (editor) {
        editor.focus();
        return;
      }
    }
    const heading =
      taskRef.current?.querySelector<HTMLElement>(
        "#review-title, #answer-added-title",
      ) ?? taskRef.current?.querySelector("h1");
    if (!heading) return;
    if (!heading.hasAttribute("tabindex"))
      heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: Boolean(answeringQuestionId) });
    if (answeringQuestionId && window.scrollY > 0) window.scrollTo(0, 0);
  }, [
    stateKey,
    context.review?.placement,
    context.activeQuestionIndex,
    answeringQuestionId,
  ]);

  const assignment = context.assignment;
  const question = assignment?.questions[context.activeQuestionIndex];
  const hasWorksheet = Boolean(assignment);
  const isQuestionSetup =
    snapshot.matches("questionCheck") || snapshot.matches("questionEditing");
  const usesWideTask =
    isQuestionSetup ||
    (snapshot.matches("checking") && Boolean(analysisPreview));
  const showsSourcePane =
    hasWorksheet &&
    (snapshot.matches("worksheetReview") ||
      snapshot.matches("exporting") ||
      snapshot.matches("exportFailed") ||
      snapshot.matches("exportComplete"));
  const answering = snapshot.matches("conversation");
  const conversationIsVisible =
    snapshot.matches("conversation") ||
    snapshot.matches("exactReview") ||
    snapshot.matches("answerAdded");
  const questionTurns = context.guidedTurns.filter(
    (turn) => !turn.questionId || turn.questionId === question?.id,
  );
  const viewOriginal = (
    <Button
      color="link-color"
      size="sm"
      className="min-h-11 px-0"
      iconLeading={FileText}
      aria-label="View original worksheet"
      onPress={() => setWorksheetOpen(true)}
    >
      <span>
        <span className="action-detail">View </span>original
        <span className="action-detail"> worksheet</span>
      </span>
    </Button>
  );
  const answeredCount = Object.keys(context.confirmedAnswers).length;
  const showsCompletedPreview = usesRealApi
    ? snapshot.matches("exportComplete") && Boolean(context.exportResult)
    : answeredCount > 0 &&
      (snapshot.matches("answerAdded") ||
        snapshot.matches("worksheetReview") ||
        snapshot.matches("exporting") ||
        snapshot.matches("exportFailed") ||
        snapshot.matches("exportComplete"));
  const activeAnswer = question && context.confirmedAnswers[question.id];
  const previewQuestion =
    showsCompletedPreview && !activeAnswer
      ? (assignment?.questions.find(
          (item) => context.confirmedAnswers[item.id],
        ) ?? question)
      : question;
  const previewAnswer =
    previewQuestion && context.confirmedAnswers[previewQuestion.id];
  const inlineCount =
    assignment?.questions.filter((item) => item.placement === "inline")
      .length ?? 0;
  const answerPageCount =
    assignment?.questions.filter((item) => item.placement === "appendix")
      .length ?? 0;
  const isVoiceInlineError =
    context.error?.code === "microphone_unavailable" ||
    context.error?.code === "realtime_disconnected";
  const showsStandaloneRequestError =
    Boolean(context.error) &&
    !isVoiceInlineError &&
    (snapshot.matches("direct") ||
      snapshot.matches("guided") ||
      snapshot.matches("conversation") ||
      snapshot.matches("answerAdded") ||
      snapshot.matches("worksheetReview"));

  const spokenTurn = useRef<HandleTranscript | undefined>(undefined);
  const tutor = useTutor(
    usesRealApi,
    isWorksheetOpen,
    (event, changed) => spokenTurn.current?.(event, changed) ?? "separate",
  );
  const pendingClear = useRef<Promise<void> | null>(null);
  const pendingSave = useRef<Promise<unknown> | null>(null);
  const [saveFailed, setSaveFailed] = useState<string>();
  const { session, failure, retainCaptureForDraft } = tutor;
  const clearSavedDraft = useCallback(() => {
    if (pendingClear.current) return pendingClear.current;
    const current = actor.getSnapshot().context;
    const worksheet = current.assignment;
    const item = worksheet?.questions[current.activeQuestionIndex];
    if (!worksheet || !item || !session) return;
    const draft = current.drafts[item.id];
    const saved = draft?.acknowledgedCandidate;
    if (!saved || !draft.dirty || draft.text.trim()) return;

    pendingClear.current = (async () => {
      // A save can commit while its editor is being emptied. Clear the newest
      // acknowledged version, never the one that preceded that save.
      if (pendingSave.current)
        await pendingSave.current.catch((error) => {
          if (!isAbortError(error)) throw error;
        });
      if (session.reconciling) await session.reconciling;
      const latest = actor.getSnapshot().context;
      const acknowledged = latest.drafts[item.id]?.acknowledgedCandidate;
      if (
        latest.assignment?.id !== worksheet.id ||
        latest.contextEpoch !== current.contextEpoch ||
        latest.drafts[item.id]?.text.trim() ||
        !acknowledged
      )
        return;
      const previous = latest.assignment.version;
      const active = await session.activate(previous, item.id);
      const version = await clearDraft(worksheet.id, item.id, {
        assignment_version: previous,
        context_epoch: active.context_epoch,
        candidate_id: acknowledged.id,
        candidate_version: acknowledged.version,
      });
      if (persistedCandidateRef.current?.candidate.id === acknowledged.id)
        persistedCandidateRef.current = null;
      retainCaptureForDraft(previous, version);
      actor.send({
        type: "DRAFT_CLEARED",
        assignmentId: worksheet.id,
        questionId: item.id,
        candidateId: acknowledged.id,
        version,
      });
    })().finally(() => {
      pendingClear.current = null;
    });
    return pendingClear.current;
  }, [actor, session, retainCaptureForDraft]);
  const activeDraft = question && context.drafts[question.id];
  useEffect(() => {
    // Include saves acknowledged after the student emptied the field.
    if (
      !answering ||
      !activeDraft?.dirty ||
      activeDraft.text.trim() ||
      saveFailed === messageKey ||
      tutor.stale
    )
      return;
    let current = true;
    void clearSavedDraft()?.catch((error) => {
      if (!current || isAbortError(error)) return;
      setSaveFailed(messageKey);
      failure(error);
    });
    return () => {
      current = false;
    };
  }, [
    answering,
    activeDraft,
    clearSavedDraft,
    failure,
    messageKey,
    saveFailed,
    tutor.stale,
  ]);

  const beginVoice = tutor.micControls.onStart;
  const retryVoice = tutor.micControls.onRetry;
  const stopVoice = tutor.micControls.onStop;
  const interruptVoice = tutor.micControls.onInterrupt;
  const toggleMute = tutor.micControls.onToggleMute;
  const liveCaptions = tutor.partial ? (
    <p
      aria-label="Live captions"
      className="whitespace-pre-wrap break-words text-sm"
    >
      {tutor.partial}
    </p>
  ) : null;
  const cancelReview = () => {
    tutor.cancel(context.review?.token);
    actor.send({ type: "CHANGE_ANSWER" });
  };
  const previousReview = useRef(context.review);
  useLayoutEffect(() => {
    if (previousReview.current && snapshot.matches("worksheetReview"))
      tutor.cancel(previousReview.current.token);
    previousReview.current = snapshot.matches("worksheetReview")
      ? null
      : context.review;
  }, [snapshot, context.review, tutor]);
  const endSession = async () => {
    if (!assignment || !question || !tutor.session) return;
    if (pendingSave.current) await pendingSave.current.catch(() => {});
    tutor.closeMic();
    tutor.cancel();
    try {
      await tutor.session.end(
        actor.getSnapshot().context.assignment!.version,
        question.id,
      );
      setQuestionMessages({});
      setFailedHelp(undefined);
      setComparison(undefined);
      setUndo(undefined);
      setEndRequested(false);
      persistedCandidateRef.current = null;
      actor.send({ type: "RESET" });
      navigate("/app", { replace: true });
    } catch (error) {
      tutor.failure(error);
    }
  };
  useEffect(
    () => () => {
      analysisPollControllerRef.current?.abort();
    },
    [],
  );

  const startAnalysis = async (
    input: { file?: File; sampleId?: string } | { retry: ApiAssignment },
  ) => {
    setValidationMessage(undefined);
    setFailedSetup(undefined);
    persistedCandidateRef.current = null;
    actor.send({ type: "START_ANALYSIS" });
    if (!("retry" in input)) setAnalysisPreview(undefined);
    if (!usesRealApi) {
      setAutoAdvance(true);
      return;
    }
    analysisPollControllerRef.current?.abort();
    const analysisController = new AbortController();
    analysisPollControllerRef.current = analysisController;
    const { signal } = analysisController;
    let ready: ApiAssignment | undefined;
    // Render in parallel with analysis. A late preview never delays question setup.
    if (!("retry" in input)) {
      void readPreview(input, signal).then((preview) => {
        if (
          preview &&
          !signal.aborted &&
          (!ready || preview.sha256 === ready.source.sha256)
        ) {
          setAnalysisPreview({
            source: preview,
            assignmentId: ready?.assignment_id,
          });
        }
      });
    }
    try {
      let payload =
        "retry" in input ? input.retry : await createAssignment(input);
      if (signal.aborted) return;
      for (
        let pollAttempt = 0;
        payload.status === "analyzing";
        pollAttempt += 1
      ) {
        if (pollAttempt >= 400) {
          actor.send({
            type: "ANALYSIS_FAILED",
            error: {
              code: "analysis_timeout",
              message: "Worksheet checking took too long. Try again.",
              recoverable: true,
            },
          });
          return;
        }
        await waitForPoll(signal);
        payload = await getAssignment(payload.assignment_id, signal);
        if (signal.aborted) return;
      }
      if (payload.status !== "ready") {
        actor.send({
          type: "ANALYSIS_FAILED",
          error: {
            code: payload.warnings?.[0]?.code ?? "analysis_failed",
            message:
              payload.warnings?.[0]?.message ??
              "This worksheet could not be checked. Try another PDF.",
            recoverable: true,
          },
        });
        return;
      }
      ready = payload;
      setAnalysisPreview((preview) =>
        preview && preview.source.sha256 === payload.source.sha256
          ? { ...preview, assignmentId: payload.assignment_id }
          : undefined,
      );
      // Only a failed read is safe to repeat. Never replay the upload.
      const { restored, questionSetup, canonicalAssignment } =
        await loadWorksheetSnapshot(payload, signal).catch((error: unknown) => {
          if (
            signal.aborted ||
            "retry" in input ||
            !canRetrySetup(error) ||
            error.status === 429
          )
            throw error;
          return loadWorksheetSnapshot(payload, signal);
        });
      if (signal.aborted) return;
      persistedCandidateRef.current = restored.candidate
        ? {
            assignmentId: canonicalAssignment.id,
            assignmentVersion: canonicalAssignment.version,
            candidate: restored.candidate,
          }
        : null;
      actor.send({
        type: "ANALYSIS_READY",
        assignment: canonicalAssignment,
        questionSetup,
        confirmedAnswers: restored.confirmedAnswers,
        activeQuestionIndex: restored.activeQuestionIndex,
        candidate: restored.candidate,
        drafts: restored.drafts,
      });
    } catch (error) {
      if (signal.aborted || isAbortError(error)) return;
      if (ready && canRetrySetup(error)) setFailedSetup(ready);
      else setAnalysisPreview(undefined);
      actor.send({
        type: "ANALYSIS_FAILED",
        error: toRecoverableError(error),
      });
    } finally {
      if (analysisPollControllerRef.current === analysisController) {
        if (!ready && actor.getSnapshot().matches("rejected"))
          setAnalysisPreview(undefined);
        analysisController.abort();
        analysisPollControllerRef.current = null;
      }
    }
  };

  const candidateRequestForCurrentState = (
    current: WorkspaceContext = actor.getSnapshot().context,
  ): ApiCandidateRequest | null => {
    const currentAssignment = current.assignment;
    const currentQuestion =
      currentAssignment?.questions[current.activeQuestionIndex];
    const candidate = current.candidate;
    if (!currentAssignment || !currentQuestion || !candidate) return null;

    const draft = current.drafts[currentQuestion.id]?.acknowledgedCandidate;
    const approved = current.confirmedAnswers[currentQuestion.id];
    const priorId = draft?.id ?? approved?.candidateId;
    const priorVersion = draft?.version ?? approved?.candidateVersion;
    if (priorId && priorVersion) {
      return {
        assignment_version: currentAssignment.version,
        text: candidate.text,
        origin: "student_edited",
        interaction: {
          kind: "student_edit",
          prior_candidate_id: priorId,
          prior_candidate_version: priorVersion,
        },
      };
    }

    return {
      assignment_version: currentAssignment.version,
      text: candidate.text,
      origin: "student_verbatim",
      interaction: { kind: "direct_typed" },
    };
  };

  const persistCurrentCandidate = async () => {
    const current = actor.getSnapshot().context;
    const currentAssignment = current.assignment;
    const currentQuestion =
      currentAssignment?.questions[current.activeQuestionIndex];
    const candidate = current.candidate;
    if (
      !currentAssignment ||
      !currentQuestion ||
      !candidate ||
      candidate.questionId !== currentQuestion.id
    ) {
      throw new Error("A complete candidate is required before review.");
    }
    const localRevision =
      current.drafts[currentQuestion.id]?.localRevision ?? 0;
    const contextEpoch = current.contextEpoch;
    const acknowledged =
      current.drafts[currentQuestion.id]?.acknowledgedCandidate;
    if (
      acknowledged &&
      !current.drafts[currentQuestion.id].dirty &&
      candidate.id === acknowledged.id &&
      candidate.text === acknowledged.text
    )
      return { version: currentAssignment.version, candidate };
    const remembered = persistedCandidateRef.current;
    if (
      remembered?.assignmentId === currentAssignment.id &&
      remembered.assignmentVersion === currentAssignment.version &&
      remembered.candidate.questionId === currentQuestion.id &&
      remembered.candidate.id === candidate.id &&
      remembered.candidate.version === candidate.version &&
      remembered.candidate.text === candidate.text
    ) {
      return { version: currentAssignment.version, candidate };
    }
    const request = candidateRequestForCurrentState(current);
    if (!request) {
      throw new Error("A complete candidate is required before review.");
    }
    const persisted = await createCandidateRequest(
      currentAssignment.id,
      currentQuestion.id,
      {
        ...request,
        context_epoch: (
          await tutor.session?.activate(
            currentAssignment.version,
            currentQuestion.id,
          )
        )?.context_epoch,
      },
    );
    if (
      actor.getSnapshot().context.assignment?.id !== currentAssignment.id ||
      persisted.candidate.questionId !== currentQuestion.id ||
      persisted.candidate.text !== candidate.text
    ) {
      throw new DOMException("Candidate changed", "AbortError");
    }
    tutor.retainCaptureForDraft(currentAssignment.version, persisted.version);
    actor.send({
      type: "CANDIDATE_PERSISTED",
      ...persisted,
      questionId: currentQuestion.id,
      localRevision,
      contextEpoch,
    });
    const latest = actor.getSnapshot().context;
    const latestQuestion =
      latest.assignment?.questions[latest.activeQuestionIndex];
    const latestDraft = latest.drafts[currentQuestion.id];
    if (
      latest.assignment?.id !== currentAssignment.id ||
      latestQuestion?.id !== currentQuestion.id ||
      latestDraft?.localRevision !== localRevision ||
      latestDraft.text !== candidate.text ||
      latest.contextEpoch !== contextEpoch
    ) {
      throw new DOMException("Assignment changed", "AbortError");
    }
    persistedCandidateRef.current = {
      assignmentId: currentAssignment.id,
      assignmentVersion: persisted.version,
      candidate: persisted.candidate,
    };
    return persisted;
  };

  // Save only a settled edit. The machine checks question, epoch and local
  // revision before an acknowledgement can replace what's in the editor.
  const [comparison, setComparison] = useState<{
    key: string;
    data: ReturnType<typeof mapAssignment>;
  }>();
  const incoming = comparison?.key === messageKey ? comparison.data : undefined;
  const savedWords =
    question &&
    incoming &&
    (incoming.drafts.find((d) => d.questionId === question.id)?.text ??
      incoming.confirmedAnswers[question.id]?.text);
  const compareDrafts = async () => {
    if (!question || !assignment || !tutor.stale) return;
    try {
      const data = mapAssignment(
        await getAssignment(assignment.id, new AbortController().signal),
      );
      const item = data.assignment.questions[context.activeQuestionIndex];
      if (
        data.assignment.id !== assignment.id ||
        item?.id !== question.id ||
        item.prompt !== question.prompt
      )
        throw Error();
      setComparison({ key: messageKey, data });
    } catch {
      tutor.setNotice(
        "I couldn’t load the saved version. Your words are still here. Try again.",
      );
    }
  };
  const resolveDraft = async (local: boolean) => {
    if (!incoming || !question || mutationPendingRef.current || !tutor.stale)
      return;
    if (
      Object.entries(context.drafts).some(
        ([id, d]) => id !== question.id && d.dirty && d.text.trim(),
      )
    ) {
      tutor.setNotice(
        "Another question has unsaved words. Keep a copy of those words first.",
      );
      return;
    }
    mutationPendingRef.current = true;
    try {
      const version = incoming.assignment.version;
      if (!(await tutor.reclaim(version))) {
        setComparison(undefined);
        return;
      }
      const now = actor.getSnapshot();
      if (
        !now.matches("conversation") ||
        now.context.assignment?.id !== assignment?.id ||
        now.context.contextEpoch !== context.contextEpoch
      )
        return;
      const words = now.context.candidate?.text ?? "";
      if (!local && words !== context.candidate?.text) {
        failure(
          new ClarosApiError(
            {
              code: "assignment_version_conflict",
              message: "Your draft changed.",
              recoverable: true,
            },
            409,
          ),
        );
        return;
      }
      persistedCandidateRef.current = null;
      setSaveFailed(undefined);
      setUndo(undefined);
      actor.send({
        type: "RELOAD_DRAFTS",
        assignment: incoming.assignment,
        confirmedAnswers: incoming.confirmedAnswers,
        questionSetup: context.questionSetup ?? undefined,
        activeQuestionIndex: context.activeQuestionIndex,
        candidate:
          incoming.drafts.find((d) => d.questionId === question.id) ?? null,
        drafts: incoming.drafts,
      });
      if (local) actor.send({ type: "CANDIDATE_CHANGED", value: words });
      setInputFocus({ key: messageKey, field: "focus_answer" });
      setComparison(undefined);
    } finally {
      mutationPendingRef.current = false;
    }
  };
  const [retrySave, setRetrySave] = useState(0);
  const saveSettledDraft = useEffectEvent(async () => {
    if (
      !answering ||
      !activeDraft?.dirty ||
      !activeDraft.text.trim() ||
      !session ||
      tutor.stale ||
      tutor.partial ||
      tutor.restricted ||
      endRequested
    )
      return;
    if (
      mutationPendingRef.current ||
      pendingSave.current ||
      pendingClear.current ||
      session.busy ||
      session.reconciling
    ) {
      setRetrySave((n) => n + 1);
      return;
    }
    const save = persistCurrentCandidate();
    pendingSave.current = save;
    try {
      await save;
      setSaveFailed(undefined);
    } catch (error) {
      if (!isAbortError(error)) {
        setSaveFailed(messageKey);
        failure(error);
      }
    } finally {
      if (pendingSave.current === save) pendingSave.current = null;
    }
  });
  useEffect(() => {
    if (
      !answering ||
      !session ||
      tutor.stale ||
      tutor.partial ||
      !activeDraft?.dirty ||
      !activeDraft.text.trim()
    )
      return;
    const timer = window.setTimeout(() => void saveSettledDraft(), 800);
    return () => window.clearTimeout(timer);
  }, [
    answering,
    session,
    tutor.stale,
    tutor.partial,
    activeDraft,
    retrySave,
    messageKey,
  ]);
  useEffect(() => {
    if (
      !session ||
      !Object.values(context.drafts).some(
        (d) => d.dirty && (d.text.trim() || d.acknowledgedCandidate),
      )
    )
      return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [context.drafts, session]);
  const requestRephrase = async () => {
    if (!usesRealApi) {
      actor.send({ type: "REQUEST_REPHRASE" });
      setAutoAdvance(true);
      return;
    }
    await sendGuidedTurn(true);
  };

  const requestReview = async (): Promise<ApplicationActionResult> => {
    if (!usesRealApi) {
      actor.send({ type: "REQUEST_REVIEW" });
      return {
        status: "accepted",
        message: "Exact review is ready. The answer is not approved yet.",
      };
    }
    if (tutor.stale)
      return {
        status: "failed",
        message: "Resolve the changes in this worksheet before review.",
      };
    if (pendingSave.current) {
      try {
        await pendingSave.current;
      } catch (error) {
        if (!isAbortError(error))
          return {
            status: "failed",
            message: "Check your draft before reviewing.",
          };
      }
      if (
        !actor.getSnapshot().matches("conversation") ||
        actor.getSnapshot().context.contextEpoch !== context.contextEpoch
      )
        return {
          status: "superseded",
          message: "The active question changed.",
        };
    }
    if (mutationPendingRef.current) {
      return {
        status: "failed",
        message: "Another worksheet change is still in progress.",
      };
    }
    tutor.closeMic();
    tutor.cancel();
    mutationPendingRef.current = true;
    try {
      if (pendingClear.current) await pendingClear.current;
      const current = actor.getSnapshot().context;
      const assignment = current.assignment;
      const question = assignment?.questions[current.activeQuestionIndex];
      if (!assignment || !question) throw new Error("Assignment unavailable");
      await tutor.session?.activate(assignment.version, question.id);
      const persisted = await persistCurrentCandidate();
      const requestState = actor.getSnapshot().context;
      const requestDraft = requestState.drafts[question.id];
      const requestContextEpoch = requestState.contextEpoch;
      const reviewed = await createReviewRequest(assignment.id, question.id, {
        context_epoch: tutor.session?.epoch,
        assignment_version: persisted.version,
        candidate_id: persisted.candidate.id,
        candidate_version: persisted.candidate.version,
      });
      const latest = actor.getSnapshot().context;
      const latestQuestion =
        latest.assignment?.questions[latest.activeQuestionIndex];
      const latestDraft = latest.drafts[question.id];
      if (
        !actor.getSnapshot().matches("conversation") ||
        latest.assignment?.id !== assignment.id ||
        latestQuestion?.id !== question.id ||
        latestDraft?.localRevision !== requestDraft?.localRevision ||
        latestDraft?.text !== requestDraft?.text ||
        latest.contextEpoch !== requestContextEpoch
      ) {
        if (
          latest.assignment?.id === assignment.id &&
          latestQuestion?.id === question.id
        ) {
          await tutor.session?.cancel(reviewed.version, reviewed.review.token);
        }
        throw new DOMException("Draft changed", "AbortError");
      }
      persistedCandidateRef.current = {
        assignmentId: assignment.id,
        assignmentVersion: reviewed.version,
        candidate: reviewed.candidate,
      };
      actor.send({ type: "REVIEW_READY", ...reviewed });
      if (actor.getSnapshot().context.review !== reviewed.review) {
        throw new DOMException("Review changed", "AbortError");
      }
      return {
        status: "accepted",
        message: `Exact review is ready for Question ${question.index}. The answer is not approved yet.`,
      };
    } catch (error) {
      if (isAbortError(error)) {
        return {
          status: "superseded",
          message:
            "The draft or active question changed before review completed.",
        };
      }
      if (error instanceof ClarosApiError && error.status === 409)
        tutor.failure(error);
      else
        actor.send({
          type: "REQUEST_FAILED",
          error: toRecoverableError(error),
        });
      return {
        status: "failed",
        message: "The application could not open exact review.",
      };
    } finally {
      mutationPendingRef.current = false;
    }
  };

  const reviewComparisonSelection = async (
    selection: "original" | "suggestion",
  ) => {
    if (!usesRealApi) {
      actor.send({
        type: selection === "suggestion" ? "USE_SUGGESTION" : "KEEP_MY_WORDING",
      });
      return;
    }
    if (mutationPendingRef.current) return;
    const { originalCandidate, candidate } = actor.getSnapshot().context;
    if (
      selection === "original" &&
      originalCandidate &&
      candidate?.origin === "claros_rephrase" &&
      candidate.id !== originalCandidate.id
    ) {
      // The suggestion was saved before its review failed. Restore the
      // learner's words as an edit against that saved candidate.
      actor.send({ type: "CHANGE_ANSWER" });
      actor.send({ type: "CANDIDATE_CHANGED", value: originalCandidate.text });
      await requestReview();
      return;
    }
    mutationPendingRef.current = true;
    try {
      const current = actor.getSnapshot().context;
      const assignment = current.assignment;
      const question = assignment?.questions[current.activeQuestionIndex];
      let selected =
        selection === "suggestion"
          ? current.suggestion
          : (current.originalCandidate ?? current.candidate);
      let version = assignment?.version;
      if (!assignment || !question || !selected || version === undefined) {
        throw new Error("Wording selection unavailable");
      }
      const stillSelecting = () => {
        const latest = actor.getSnapshot();
        return (
          (latest.matches("comparison") || latest.matches("rephrasing")) &&
          latest.context.assignment?.id === assignment.id &&
          latest.context.assignment.questions[
            latest.context.activeQuestionIndex
          ]?.id === question.id &&
          latest.context.contextEpoch === current.contextEpoch &&
          latest.context.rephraseId === current.rephraseId &&
          latest.context.drafts[question.id]?.localRevision ===
            current.drafts[question.id]?.localRevision
        );
      };

      if (selection === "suggestion") {
        if (!current.rephraseId) throw new Error("Rephrase unavailable");
        const remembered = persistedCandidateRef.current;
        if (
          remembered?.assignmentId === assignment.id &&
          remembered.assignmentVersion === version &&
          remembered.candidate.questionId === question.id &&
          remembered.candidate.origin === "claros_rephrase" &&
          remembered.candidate.text === selected.text
        ) {
          selected = remembered.candidate;
        } else {
          const persisted = await createCandidateRequest(
            assignment.id,
            question.id,
            {
              assignment_version: version,
              text: selected.text,
              origin: "claros_rephrase",
              context_epoch: tutor.session?.epoch,
              interaction: {
                kind: "selected_rephrase",
                rephrase_id: current.rephraseId,
                suggestion_candidate_id: selected.id,
              },
            },
          );
          if (
            actor.getSnapshot().context.assignment?.id !== assignment.id ||
            persisted.candidate.questionId !== question.id ||
            persisted.candidate.text !== selected.text
          )
            return;
          // A cancelled selection still advanced the server version.
          const selectionActive = stillSelecting();
          actor.send({
            type: "CANDIDATE_PERSISTED",
            ...persisted,
            questionId: question.id,
            localRevision: current.drafts[question.id]?.localRevision,
            contextEpoch: current.contextEpoch,
            preserveDraft: !selectionActive,
          });
          if (!selectionActive) return;
          retainPrevious(
            current.originalCandidate?.text ?? "",
            persisted.candidate.text,
          );
          persistedCandidateRef.current = {
            assignmentId: assignment.id,
            assignmentVersion: persisted.version,
            candidate: persisted.candidate,
          };
          selected = persisted.candidate;
          version = persisted.version;
        }
      }

      const reviewed = await createReviewRequest(assignment.id, question.id, {
        context_epoch: tutor.session?.epoch,
        assignment_version: version,
        candidate_id: selected.id,
        candidate_version: selected.version,
      });
      if (
        !stillSelecting() ||
        reviewed.candidate.id !== selected.id ||
        reviewed.candidate.version !== selected.version ||
        reviewed.candidate.text !== selected.text
      ) {
        const latest = actor.getSnapshot().context;
        if (
          latest.assignment?.id === assignment.id &&
          latest.assignment?.questions[latest.activeQuestionIndex]?.id ===
            question.id &&
          tutor.session?.epoch
        ) {
          await tutor.session.cancel(reviewed.version, reviewed.review.token);
        }
        return;
      }
      persistedCandidateRef.current = {
        assignmentId: assignment.id,
        assignmentVersion: reviewed.version,
        candidate: reviewed.candidate,
      };
      actor.send({ type: "REVIEW_READY", ...reviewed });
    } catch (error) {
      if (!isAbortError(error)) {
        actor.send({
          type: "REQUEST_FAILED",
          error: toRecoverableError(error),
        });
      }
    } finally {
      mutationPendingRef.current = false;
    }
  };

  const confirmAnswer = () => {
    if (tutor.stale) return;
    tutor.stop();
    actor.send({ type: "CONFIRM" });
    if (!usesRealApi) {
      setAutoAdvance(true);
    }
  };

  useEffect(() => {
    if (
      !usesRealApi ||
      !snapshot.matches("confirming") ||
      mutationPendingRef.current
    ) {
      return;
    }
    const current = actor.getSnapshot().context;
    const assignment = current.assignment;
    const review = current.review;
    const candidate = current.candidate;
    if (!assignment || !review || !candidate) return;
    mutationPendingRef.current = true;
    void confirmAnswerRequest(assignment.id, review.questionId, {
      context_epoch: tutor.session?.epoch,
      assignment_version: review.assignmentVersion,
      review_token: review.token,
      candidate_id: candidate.id,
      candidate_version: candidate.version,
    })
      .then((confirmed) => {
        if (actor.getSnapshot().context.assignment?.id !== assignment.id)
          return;
        if (
          confirmed.answer.questionId !== review.questionId ||
          confirmed.answer.text !== review.exactText ||
          confirmed.answer.placement !== review.placement
        ) {
          throw new Error("The confirmation did not match this review.");
        }
        persistedCandidateRef.current = null;
        exportIdempotencyRef.current = null;
        setUndo(undefined);
        actor.send({ type: "CONFIRM_SUCCEEDED", ...confirmed });
      })
      .catch((error: unknown) => {
        if (actor.getSnapshot().context.assignment?.id !== assignment.id)
          return;
        actor.send({
          type: "CONFIRM_FAILED",
          error: toRecoverableError(error),
        });
      })
      .finally(() => {
        mutationPendingRef.current = false;
      });
  }, [actor, snapshot, usesRealApi, tutor.session]);

  const editAnswer = async (questionId: string, navigateAfter = false) => {
    const current = actor.getSnapshot().context;
    const assignment = current.assignment;
    if (!usesRealApi || !assignment) {
      actor.send({ type: "EDIT_ANSWER", questionId });
      if (navigateAfter)
        navigate(`/app/${assignment?.id ?? assignmentId}${runtimeSearch}`);
      return;
    }
    if (mutationPendingRef.current) return;
    mutationPendingRef.current = true;
    try {
      const active = await tutor.session?.activate(
        assignment.version,
        questionId,
      );
      const revision = await beginRevision(
        assignment.id,
        questionId,
        assignment.version,
        active?.context_epoch,
      );
      persistedCandidateRef.current = null;
      actor.send({
        type: "REVISION_READY",
        questionId,
        editSeed: revision.edit_seed,
        version: revision.version,
      });
      if (navigateAfter) navigate(`/app/${assignment.id}${runtimeSearch}`);
    } catch (error) {
      actor.send({
        type: "REQUEST_FAILED",
        error: toRecoverableError(error),
      });
    } finally {
      mutationPendingRef.current = false;
    }
  };

  const exportAssignment = async () => {
    if (pendingSave.current) await pendingSave.current.catch(() => {});
    if (
      usesRealApi &&
      (mutationPendingRef.current ||
        !actor.getSnapshot().context.assignment ||
        tutor.stale)
    ) {
      if (!tutor.stale)
        tutor.setNotice(
          "Please wait for the current change to finish, then choose Download again.",
        );
      return;
    }
    tutor.setNotice("");
    if (
      usesRealApi &&
      mode === "export" &&
      exportId &&
      exportPollRetryRef.current
    ) {
      exportPollRetryRef.current = false;
      actor.send({ type: "EXPORT_PENDING" });
      setExportPollAttempt((attempt) => attempt + 1);
      return;
    }
    if (actor.getSnapshot().matches("exportFailed")) {
      actor.send({ type: "RETRY_EXPORT" });
    } else {
      actor.send({ type: "CREATE_EXPORT" });
    }
    if (!usesRealApi) {
      setAutoAdvance(true);
      return;
    }
    const current = actor.getSnapshot().context;
    const assignment = current.assignment;
    if (!assignment) return;
    mutationPendingRef.current = true;
    let exportAttempt = exportIdempotencyRef.current;
    if (
      exportAttempt?.assignmentId !== assignment.id ||
      exportAttempt.currentVersion !== assignment.version
    ) {
      exportAttempt = {
        assignmentId: assignment.id,
        requestVersion: assignment.version,
        currentVersion: assignment.version,
        key: crypto.randomUUID(),
      };
      exportIdempotencyRef.current = exportAttempt;
    }
    try {
      const exported = await createExportRequest(
        assignment.id,
        exportAttempt.requestVersion,
        exportAttempt.key,
        tutor.session?.epoch,
        Object.values(current.confirmedAnswers).flatMap((a) =>
          a.pending && !a.pendingLocalOnly && a.confirmationId
            ? [a.confirmationId]
            : [],
        ),
      );
      const mapped = mapExportState(exported, assignment.id);
      exportIdempotencyRef.current = {
        ...exportAttempt,
        currentVersion: mapped.version,
      };
      if (mapped.kind === "complete") {
        exportIdempotencyRef.current = null;
        actor.send({
          type: "EXPORT_SUCCEEDED",
          result: mapped.result,
          version: mapped.version,
        });
        navigate(
          `/app/${assignment.id}/export/${exported.export_id}${runtimeSearch}`,
        );
      } else if (mapped.kind === "failed") {
        exportIdempotencyRef.current = null;
        actor.send({
          type: "EXPORT_FAILED",
          error: mapped.error,
          version: mapped.version,
        });
      } else {
        actor.send({ type: "EXPORT_PENDING", version: mapped.version });
        if (mode === "export" && exported.export_id === exportId)
          setExportPollAttempt((attempt) => attempt + 1);
        else
          navigate(
            `/app/${assignment.id}/export/${exported.export_id}${runtimeSearch}`,
          );
      }
    } catch (error) {
      actor.send({
        type: "EXPORT_FAILED",
        error: toRecoverableError(error),
      });
    } finally {
      mutationPendingRef.current = false;
    }
  };

  const hearExact = () => {
    if (context.review)
      void tutor.speak("Answer under review. " + context.review.exactText);
  };
  function showComparison(result: TutorTurnResult) {
    if (!result.rephrase || !assignment || !question) return;
    const comparison = result.rephrase;
    const local = actor.getSnapshot().context.candidate;
    if (
      local?.id !== comparison.original.candidate_id ||
      local.text !== comparison.original.text ||
      comparison.suggestion.text !== result.candidate_text
    )
      throw new Error("Stale comparison");
    persistedCandidateRef.current = {
      assignmentId: assignment.id,
      assignmentVersion: comparison.version,
      candidate: local,
    };
    actor.send({
      type: "REPHRASE_READY",
      text: comparison.suggestion.text,
      original: mapCandidate(comparison.original),
      suggestion: mapCandidate(comparison.suggestion),
      rephraseId: comparison.rephrase_id,
      version: comparison.version,
    });
  }
  const sendGuidedTurn = async (
    rephrase = false,
    transcript?: string,
    helpOnly = false,
  ) => {
    const text = rephrase
      ? "Make my current draft clearer."
      : (transcript ?? guidedDraft);
    if (
      !assignment ||
      !question ||
      !tutor.session ||
      !text.trim() ||
      (mutationPendingRef.current && !pendingSave.current) ||
      tutor.stale ||
      tutor.restricted ||
      tutor.paused
    )
      return;
    tutor.cancel(undefined, transcript !== undefined);
    const attempt = tutor.generation();
    const playback = tutor.playbackGeneration();
    const capture = tutor.captureGeneration();
    tutor.setNotice("");
    const voice =
      transcript !== undefined || (!rephrase && text === tutor.heard);
    const startingEpoch = context.contextEpoch;
    const revision = context.drafts[question.id]?.localRevision ?? 0;
    const valid = () => {
      const snapshot = actor.getSnapshot();
      return (
        attempt === tutor.generation() &&
        snapshot.matches("conversation") &&
        snapshot.context.assignment?.id === assignment.id &&
        snapshot.context.contextEpoch === startingEpoch &&
        (snapshot.context.drafts[question.id]?.localRevision ?? 0) === revision
      );
    };
    const canSubmit = () => {
      if (!valid()) return false;
      if (transcript === undefined || capture === tutor.captureGeneration())
        return true;
      actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
      return false;
    };
    const delivery =
      transcript === undefined
        ? undefined
        : tutor.liveDelivery(
            () => valid() && playback === tutor.playbackGeneration(),
          );
    const liveAck = transcript !== undefined && tutor.nativeReply();
    let optimisticId: string | undefined;
    const appendTurn = () => {
      actor.send({
        type: "GUIDED_STUDENT_TURN",
        text,
        input: voice ? "voice" : "typed",
        alreadySpeaking: liveAck,
      });
      optimisticId = actor.getSnapshot().context.guidedTurns.at(-1)?.id;
    };
    let handedOff = false;
    try {
      // A completed utterance stays visible even when a correction interrupts
      // the pending save. Only the current turn enters the server history.
      if (transcript !== undefined) appendTurn();
      if (tutor.session.reconciling) {
        await tutor.session.reconciling;
        if (!canSubmit()) return;
      }
      if (pendingSave.current) {
        actor.send({ type: "VOICE_STATE_CHANGED", state: "thinking" });
        await pendingSave.current.catch((error) => {
          if (!isAbortError(error)) throw error;
        });
        if (!canSubmit()) return;
      }
      const clearing = clearSavedDraft();
      if (clearing) {
        await clearing;
        if (!canSubmit()) return;
      }
      const latest = actor.getSnapshot().context;
      let version = latest.assignment!.version;
      if (latest.candidate?.text.trim() && latest.drafts[question.id]?.dirty) {
        actor.send({ type: "VOICE_STATE_CHANGED", state: "thinking" });
        mutationPendingRef.current = true;
        const save = persistCurrentCandidate();
        pendingSave.current = save;
        try {
          const saved = await save;
          version = saved.version;
        } finally {
          pendingSave.current = null;
          mutationPendingRef.current = false;
        }
        if (!canSubmit()) return;
      }
      if (transcript === undefined) appendTurn();
      if (!rephrase && transcript === undefined) {
        setFailedHelp(undefined);
        setGuidedDraft((value) => (value === text ? "" : value));
        tutor.setHeard(undefined);
      }
      // A canceled turn can still have committed a draft on the server.
      // Incorporate that acknowledgment, never its superseded reply.
      const acceptDraft = (saved: ApiCandidate, next: number) => {
        const snapshot = actor.getSnapshot();
        const current = snapshot.context;
        if (
          !snapshot.matches("conversation") ||
          current.assignment?.id !== assignment.id ||
          current.assignment.version !== version ||
          next !== version + 1 ||
          current.contextEpoch !== startingEpoch ||
          current.assignment.questions[current.activeQuestionIndex]?.id !==
            question.id ||
          saved.question_id !== question.id
        )
          return false;
        const candidate = mapCandidate(saved);
        const edited =
          (current.drafts[question.id]?.localRevision ?? 0) !== revision;
        if (!edited)
          retainPrevious(current.candidate?.text ?? "", candidate.text);
        retainCaptureForDraft(version, next);
        actor.send({
          type: "CANDIDATE_PERSISTED",
          candidate,
          version: next,
          questionId: question.id,
          localRevision: revision,
          contextEpoch: startingEpoch,
          preserveDraft: edited,
        });
        persistedCandidateRef.current = edited
          ? null
          : {
              assignmentId: assignment.id,
              assignmentVersion: next,
              candidate,
            };
        return true;
      };
      const result = await tutor.session.send(
        version,
        question.id,
        text,
        voice ? "voice_final" : "typed",
        rephrase ? "rephrase" : helpOnly ? "help" : "none",
        voice && transcript === undefined && tutor.uncertain,
        delivery,
        acceptDraft,
        liveAck,
      );
      if (!valid()) return;
      if (result.status === "recovery" && !rephrase && !voice) {
        // A checked failure is a completed turn. Only a deliberate new request
        // may retry it. Never replace the next message or edit the answer.
        setGuidedDraft((value) => value || text);
        setFailedHelp({ key: messageKey, text });
      }
      if (
        result.action === "navigate" &&
        result.target_question_id &&
        assignment.questions.some(
          (item) => item.id === result.target_question_id,
        )
      ) {
        actor.send({
          type: "GO_TO_QUESTION",
          questionId: result.target_question_id,
        });
        actor.send({ type: "GUIDED_REPLY", text: result.released_text! });
        return;
      }
      const liveCaption =
        transcript !== undefined && tutor.nativeReply()
          ? tutor.liveCaption(result)
          : undefined;
      actor.send({
        type: "GUIDED_REPLY",
        text: liveCaption ?? result.released_text!,
        sourceTurnId: result.turn_id,
      });
      if (
        result.candidate &&
        (result.action === "compose" || result.action === "edit")
      ) {
        if (!acceptDraft(result.candidate, result.assignment_version))
          throw new Error("The draft changed before the save completed.");
      } else if (result.action === "suggest" && result.candidate_text)
        actor.send({ type: "DRAFT_ALTERNATIVE", text: result.candidate_text });
      else if (result.action === "review" && context.candidate) {
        await requestReview();
        return;
      } else if (result.action === "rephrase") {
        showComparison(result);
        return;
      } else if (
        result.action === "focus_message" ||
        result.action === "focus_answer"
      ) {
        setInputFocus({ key: messageKey, field: result.action });
      } else if (result.action === "stop") {
        tutor.closeMic();
        tutor.setPaused(true);
        return;
      }
      if (
        liveCaption === undefined &&
        playback === tutor.playbackGeneration() &&
        (voice ||
          result.action === "readback" ||
          (tutor.readReplies && result.action === "respond")) &&
        result.released_text &&
        !context.muted
      ) {
        handedOff = true;
        void tutor.speak(result, true, delivery);
      }
    } catch (error) {
      if (!valid()) return;
      if (optimisticId)
        actor.send({ type: "STUDENT_TURN_FAILED", id: optimisticId });
      if (!rephrase) setGuidedDraft((value) => value || text);
      if (!isAbortError(error)) {
        actor.send({ type: "VOICE_STATE_CHANGED", state: "ready" });
        tutor.failure(error);
      }
    } finally {
      if (!handedOff) delivery?.controller.abort();
    }
  };

  // A live microphone can span many turns. Submit with the current draft,
  // question and revision, never the render that first opened the device.
  useLayoutEffect(() => {
    spokenTurn.current = (event, changed) => {
      const { text } = event;
      if (!event.automatic || event.uncertain) {
        if (guidedDraft || changed) return "separate";
        setGuidedDraft(text);
        return "editable";
      }
      if (
        tutor.paused ||
        tutor.stale ||
        tutor.restricted ||
        (mutationPendingRef.current && !pendingSave.current) ||
        !snapshot.matches("conversation")
      )
        return "separate";
      // Silence a clear pause immediately, including during a local save.
      // The normal server turn still owns the worksheet pause decision.
      const stop =
        /^(?:(?:okay|ok|yes|now|then|actually|please)[,.\s]+)*(?:stop|starp|stahp|wait|pause|cancel|pause input)[.,!]?$/iu.test(
          text.trim(),
        );
      if (stop) tutor.closeMic();
      if (
        changed &&
        !stop &&
        !/^(?:what|why|how|where|when|who|which|explain|(?:can|could) you (?:explain|help|tell))\b/iu.test(
          text.trim(),
        )
      )
        return "separate";
      void sendGuidedTurn(false, text, changed && !stop);
      return "sent";
    };
  });

  const openReview = () => {
    actor.send({ type: "OPEN_REVIEW_ROUTE" });
    navigate(
      `/app/${assignment?.id ?? assignmentId ?? "fixture-biology"}/review${runtimeSearch}`,
    );
  };

  const updateQuestionSetup = async (operation: ApiQuestionSetupOperation) => {
    const current = actor.getSnapshot().context;
    if (!current.assignment || !current.questionSetup) {
      throw new Error("Question setup is unavailable");
    }
    const response = await mutateQuestionSetup(current.assignment.id, {
      assignment_version: current.questionSetup.version,
      operation,
    });
    const questionSetup = mapQuestionSetup(response);
    actor.send({ type: "QUESTION_SETUP_UPDATED", questionSetup });
  };

  const acceptQuestionSetup = async () => {
    const current = actor.getSnapshot().context;
    if (!current.assignment || !current.questionSetup) {
      throw new Error("Question setup is unavailable");
    }
    const response = await mutateQuestionSetup(current.assignment.id, {
      assignment_version: current.questionSetup.version,
      operation: { kind: "accept" },
    });
    const questionSetup = mapQuestionSetup(response);
    actor.send({ type: "QUESTION_SETUP_ACCEPTED", questionSetup });
    setAnalysisPreview(undefined);
    navigate(`/app/${current.assignment.id}${runtimeSearch}`);
  };

  const reportQuestionSetupError = useCallback(
    (error: unknown) =>
      actor.send({
        type: "REQUEST_FAILED",
        error: toRecoverableError(error),
      }),
    [actor],
  );

  const taskContent = (() => {
    if (snapshot.matches("upload") || snapshot.matches("rejected")) {
      const rejected = snapshot.matches("rejected");
      return (
        <IntakeFlow
          state={
            rejected
              ? {
                  kind: "unsupported",
                  message:
                    context.error?.message ??
                    "This PDF needs selectable text before Claros can find its questions.",
                  recoverable: context.error?.recoverable ?? true,
                }
              : { kind: "upload" }
          }
          onRetrySetup={
            rejected && failedSetup
              ? () => void startAnalysis({ retry: failedSetup })
              : undefined
          }
          validationMessage={validationMessage}
          onFileSelected={(file) => void startAnalysis({ file })}
          onValidationError={(error) =>
            setValidationMessage(
              error === "file_too_large"
                ? "Choose a PDF that is 10 MiB or smaller."
                : "This file isn’t a PDF. Choose a PDF with selectable text.",
            )
          }
          onTrySample={() =>
            void startAnalysis({ sampleId: "biology-short-answer" })
          }
          onShowLimitations={() => navigate("/#pdf-support")}
        />
      );
    }
    if (snapshot.matches("checking")) {
      const progress = (
        <IntakeFlow
          state={{ kind: "checking", message: "Checking your worksheet…" }}
          onFileSelected={(file) => void startAnalysis({ file })}
          onValidationError={() => undefined}
          onTrySample={() =>
            void startAnalysis({ sampleId: "biology-short-answer" })
          }
        />
      );
      if (!analysisPreview) return progress;
      return (
        <Suspense fallback={progress}>
          <QuestionSetupWorkspace
            checking={progress}
            preview={analysisPreview.source}
          />
        </Suspense>
      );
    }
    if (snapshot.matches("ready") && assignment) {
      return (
        <IntakeFlow
          state={{
            kind: "ready",
            assignment,
            inlineCount,
            answerPageCount,
            warnings:
              assignment.warnings ??
              (answerPageCount > 0
                ? [
                    `${answerPageCount} ${answerPageCount === 1 ? "answer" : "answers"} will use an attached answer page.`,
                  ]
                : []),
          }}
          onFileSelected={(file) => void startAnalysis({ file })}
          onValidationError={() => undefined}
          onTrySample={() =>
            void startAnalysis({ sampleId: "biology-short-answer" })
          }
          onStart={() => {
            actor.send({ type: "START_QUESTION" });
            navigate(`/app/${assignment.id}${runtimeSearch}`);
          }}
          onViewWorksheet={() => setWorksheetOpen(true)}
        />
      );
    }
    if (
      (snapshot.matches("questionCheck") ||
        snapshot.matches("questionEditing")) &&
      assignment &&
      context.questionSetup
    ) {
      return (
        <Suspense
          fallback={
            <div className="v2-document-loading" role="status">
              Preparing question check…
            </div>
          }
        >
          <QuestionSetupWorkspace
            assignment={assignment}
            setup={context.questionSetup}
            preview={
              analysisPreview?.assignmentId === assignment.id
                ? analysisPreview.source
                : undefined
            }
            editing={snapshot.matches("questionEditing")}
            errorMessage={context.error?.message}
            onEnterEdit={() => actor.send({ type: "EDIT_QUESTIONS" })}
            onCancelEdit={() => actor.send({ type: "CANCEL_QUESTION_EDIT" })}
            onMutate={updateQuestionSetup}
            onAccept={acceptQuestionSetup}
            onError={reportQuestionSetupError}
          />
        </Suspense>
      );
    }
    if (!assignment || !question) return null;

    const readQuestion = (
      <Button
        color="link-color"
        aria-label="Read question"
        iconLeading={Volume2}
        onPress={() =>
          void tutor.speak(
            "From the worksheet. " +
              question.prompt +
              " " +
              question.instruction,
          )
        }
      >
        <span>
          Read<span className="action-detail"> question</span>
        </span>
      </Button>
    );
    if (snapshot.matches("conversation")) {
      return (
        <>
          <ConversationWorkspace
            question={question}
            totalQuestions={assignment.questions.length}
            turns={questionTurns}
            sourceAction={readQuestion}
            readback={
              <ReadbackOptions
                key={question.id}
                conversation
                assignment={assignment}
                question={question}
                tutor={tutor}
                label={
                  snapshot.matches("answerAdded")
                    ? "Approved answer"
                    : snapshot.matches("exactReview")
                      ? "Answer under review"
                      : "Draft"
                }
                answer={context.candidate?.text}
              />
            }
            inputFocus={inputFocus?.key === messageKey ? inputFocus : undefined}
            canRewrite={
              usesRealApi ? tutor.status?.generation_available === true : true
            }
            draftState={
              session && activeDraft?.dirty
                ? saveFailed === messageKey || tutor.stale
                  ? "unsaved"
                  : "saving"
                : activeDraft?.acknowledgedCandidate
                  ? "saved"
                  : undefined
            }
            onRetrySave={
              !tutor.stale
                ? () => {
                    setSaveFailed(undefined);
                    tutor.setNotice("");
                    setRetrySave((n) => n + 1);
                  }
                : undefined
            }
            onReadDraft={() =>
              void tutor.speak("Draft. " + context.candidate?.text)
            }
            voiceAvailable={tutor.status?.voice_available}
            readVoiceLevel={tutor.readVoiceLevel}
            onPause={tutor.micControls.onPause}
            onCancelCapture={tutor.micControls.onCancelCapture}
            paused={tutor.paused}
            onResume={() => tutor.setPaused(false)}
            additionalControls={
              <>
                {activeAnswer ? (
                  <div className="my-3 border-l-2 border-[var(--claros-line)] pl-3">
                    <p className="text-sm font-semibold">
                      Previously approved answer
                    </p>
                    <p className="whitespace-pre-wrap break-words">
                      {activeAnswer.text}
                    </p>
                    <p className="text-sm">
                      Edits need a new approval to replace it.
                    </p>
                  </div>
                ) : null}
                {tutor.status?.policy === "scribe_only" ? (
                  <p>Only verbatim editing is available for this worksheet.</p>
                ) : null}
                {tutor.status?.history_incomplete ? (
                  <p>I don’t have the full earlier conversation.</p>
                ) : null}
                {context.suggestion?.origin === "student_verbatim" ? (
                  <section className="my-3" aria-label="Suggested draft">
                    <p className="whitespace-pre-wrap break-words">
                      {context.suggestion.text}
                    </p>
                    <Button
                      color="secondary"
                      onPress={() => {
                        tutor.cancel();
                        retainPrevious(
                          context.candidate?.text ?? "",
                          context.suggestion!.text,
                        );
                        actor.send({
                          type: "CANDIDATE_CHANGED",
                          value: context.suggestion!.text,
                        });
                      }}
                    >
                      Use these words in my draft
                    </Button>
                    <Button
                      color="tertiary"
                      onPress={() =>
                        actor.send({ type: "DISMISS_ALTERNATIVE" })
                      }
                    >
                      Dismiss suggestion
                    </Button>
                  </section>
                ) : null}
                {undo?.key === messageKey &&
                undo.after === context.candidate?.text ? (
                  <Button
                    color="secondary"
                    onPress={() => {
                      tutor.cancel();
                      actor.send({
                        type: "CANDIDATE_CHANGED",
                        value: undo.before,
                      });
                      setUndo(undefined);
                    }}
                  >
                    Undo draft change
                  </Button>
                ) : null}
              </>
            }
            message={guidedDraft}
            candidateText={context.candidate?.text ?? ""}
            voiceState={context.voiceState}
            onCancelPlayback={tutor.preparing ? tutor.stop : undefined}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={(value) => {
              tutor.typingMessage();
              setGuidedDraft(value);
            }}
            retryHelp={retryHelp}
            onSendMessage={() =>
              void sendGuidedTurn(false, undefined, retryHelp)
            }
            onCandidateChange={(value) => {
              setSaveFailed(undefined);
              setUndo(undefined);
              tutor.cancel();
              actor.send({ type: "CANDIDATE_CHANGED", value });
            }}
            onStart={beginVoice}
            onStop={stopVoice}
            onRetry={retryVoice}
            onContinueByTyping={() => {
              actor.send({ type: "CONTINUE_BY_TYPING" });
            }}
            onInterrupt={interruptVoice}
            onToggleMute={toggleMute}
            onMakeClearer={() => void requestRephrase()}
            onReview={() => void requestReview()}
            liveCaptions={
              context.captureState === "active" ||
              context.voiceState === "speaking"
                ? liveCaptions
                : undefined
            }
          />
        </>
      );
    }

    if (snapshot.matches("questionChoice")) {
      return (
        <EntryPathChoice
          question={question}
          totalQuestions={assignment.questions.length}
          onChooseDirect={() => actor.send({ type: "CHOOSE_DIRECT" })}
          onChooseGuided={() => actor.send({ type: "CHOOSE_GUIDED" })}
          onTypeInstead={() => {
            editorFocusRequested.current = true;
            actor.send({ type: "TYPE_INSTEAD" });
          }}
          onViewWorksheet={() => setWorksheetOpen(true)}
        />
      );
    }
    if (snapshot.matches("direct")) {
      return (
        <>
          <DirectAnswerPanel
            question={question}
            totalQuestions={assignment.questions.length}
            candidateText={context.candidate?.text ?? ""}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onCandidateChange={(value) => {
              tutor.cancel();
              actor.send({ type: "CANDIDATE_CHANGED", value });
            }}
            onStart={beginVoice}
            onStop={stopVoice}
            onRetry={retryVoice}
            onContinueByTyping={() => {
              editorFocusRequested.current = true;
              actor.send({ type: "CONTINUE_BY_TYPING" });
            }}
            onToggleMute={toggleMute}
            onMakeClearer={() => void requestRephrase()}
            onReview={() => void requestReview()}
          />
          {liveCaptions}
        </>
      );
    }
    if (snapshot.matches("guided")) {
      const isFinal = snapshot.matches({ guided: "finalizing" });
      return (
        <>
          <GuidedReasoningPanel
            question={question}
            totalQuestions={assignment.questions.length}
            turns={questionTurns}
            draft={isFinal ? (context.candidate?.text ?? "") : guidedDraft}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            mode={isFinal ? "final-answer" : "conversation"}
            onDraftChange={(value) => {
              if (isFinal) {
                actor.send({ type: "CANDIDATE_CHANGED", value });
              } else {
                setGuidedDraft(value);
              }
            }}
            onSendTypedTurn={sendGuidedTurn}
            onReadyToAnswer={() => {
              editorFocusRequested.current = true;
              actor.send({ type: "GUIDED_READY_TO_ANSWER" });
            }}
            onStart={beginVoice}
            onStop={stopVoice}
            onRetry={retryVoice}
            onContinueByTyping={() => {
              editorFocusRequested.current = true;
              actor.send({ type: "CONTINUE_BY_TYPING" });
            }}
            onInterrupt={interruptVoice}
            onToggleMute={toggleMute}
            onMakeClearer={() => void requestRephrase()}
            onReview={() => void requestReview()}
          />
          {liveCaptions}
        </>
      );
    }
    if (snapshot.matches("rephrasing") && context.candidate) {
      return (
        <RephrasingState
          candidate={context.candidate}
          error={context.error}
          onKeepOriginal={() => void reviewComparisonSelection("original")}
          onRetry={() => void requestRephrase()}
        />
      );
    }
    if (
      snapshot.matches("comparison") &&
      context.originalCandidate &&
      context.suggestion
    ) {
      return (
        <WordingComparison
          original={context.originalCandidate}
          suggestion={context.suggestion}
          error={context.error}
          onKeepOriginal={() => void reviewComparisonSelection("original")}
          onUseSuggestion={() => void reviewComparisonSelection("suggestion")}
          onChangeAnswer={cancelReview}
        />
      );
    }
    if (snapshot.matches("exactReview") && context.candidate) {
      return (
        <>
          <ConversationWorkspace
            question={question}
            totalQuestions={assignment.questions.length}
            turns={questionTurns}
            sourceAction={readQuestion}
            readback={
              <ReadbackOptions
                key={question.id}
                assignment={assignment}
                question={question}
                tutor={tutor}
                label={
                  snapshot.matches("answerAdded")
                    ? "Approved answer"
                    : "Answer under review"
                }
                answer={context.candidate?.text}
              />
            }
            message={guidedDraft}
            candidateText={context.candidate.text}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={(value) => {
              tutor.setHeard(undefined);
              setGuidedDraft(value);
            }}
            retryHelp={retryHelp}
            onSendMessage={() =>
              void sendGuidedTurn(false, undefined, retryHelp)
            }
            onCandidateChange={(value) => {
              tutor.cancel();
              actor.send({ type: "CANDIDATE_CHANGED", value });
            }}
            onStart={beginVoice}
            onStop={stopVoice}
            onRetry={retryVoice}
            onContinueByTyping={() => {
              editorFocusRequested.current = true;
              actor.send({ type: "CONTINUE_BY_TYPING" });
            }}
            onInterrupt={interruptVoice}
            onToggleMute={toggleMute}
            onMakeClearer={() => void requestRephrase()}
            onReview={() => void requestReview()}
            reviewContent={
              <ExactAnswerReview
                candidate={context.candidate}
                placement={context.review?.placement ?? question.placement}
                isHearing={tutor.hearing}
                error={isVoiceInlineError ? null : context.error}
                onHear={hearExact}
                onChangeAnswer={cancelReview}
                onConfirm={() => void confirmAnswer()}
              />
            }
          />
          {liveCaptions}
        </>
      );
    }
    if (snapshot.matches("confirming") && context.candidate) {
      return (
        <>
          <ConfirmingAnswerState
            candidate={context.candidate}
            placement={context.review?.placement ?? question.placement}
          />
          {context.captureState === "active" ? (
            <Button color="secondary" onPress={stopVoice}>
              Stop listening
            </Button>
          ) : null}
        </>
      );
    }
    if (snapshot.matches("answerAdded")) {
      const answer = context.confirmedAnswers[question.id];
      if (!answer) return null;
      const nextQuestionNumber =
        context.activeQuestionIndex < assignment.questions.length - 1
          ? question.index + 1
          : undefined;
      return (
        <>
          <ConversationWorkspace
            question={question}
            totalQuestions={assignment.questions.length}
            turns={questionTurns}
            sourceAction={readQuestion}
            readback={
              <ReadbackOptions
                key={question.id}
                assignment={assignment}
                question={question}
                tutor={tutor}
                label={
                  snapshot.matches("answerAdded")
                    ? "Approved answer"
                    : "Answer under review"
                }
                answer={context.candidate?.text}
              />
            }
            message={guidedDraft}
            candidateText={context.candidate?.text ?? answer.text}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={(value) => {
              tutor.setHeard(undefined);
              setGuidedDraft(value);
            }}
            retryHelp={retryHelp}
            onSendMessage={() =>
              void sendGuidedTurn(false, undefined, retryHelp)
            }
            onCandidateChange={() => undefined}
            onStart={beginVoice}
            onStop={stopVoice}
            onRetry={retryVoice}
            onContinueByTyping={() => {
              editorFocusRequested.current = true;
              actor.send({ type: "CONTINUE_BY_TYPING" });
            }}
            onInterrupt={interruptVoice}
            onToggleMute={toggleMute}
            onMakeClearer={() => undefined}
            onReview={() => undefined}
            reviewContent={
              <AnswerAddedState
                answer={answer}
                nextQuestionNumber={nextQuestionNumber}
                onEdit={() => {
                  if (usesRealApi) void editAnswer(question.id);
                  else actor.send({ type: "CHANGE_ANSWER" });
                }}
                onContinue={() => {
                  actor.send({ type: "CONTINUE_TO_NEXT" });
                  if (!nextQuestionNumber) {
                    navigate(`/app/${assignment.id}/review${runtimeSearch}`);
                  }
                }}
              />
            }
          />
          {liveCaptions}
        </>
      );
    }
    if (snapshot.matches("worksheetReview")) {
      return (
        <WorksheetReview
          assignment={assignment}
          drafts={context.drafts}
          confirmedAnswers={context.confirmedAnswers}
          onEdit={(questionId) => {
            if (
              context.confirmedAnswers[questionId]?.pending &&
              context.drafts[questionId]
            ) {
              actor.send({ type: "GO_TO_QUESTION", questionId });
              navigate(`/app/${assignment.id}`);
            } else void editAnswer(questionId, true);
          }}
          onGoToQuestion={(questionId) => {
            actor.send({ type: "GO_TO_QUESTION", questionId });
            navigate(`/app/${assignment.id}${runtimeSearch}`);
          }}
          onExport={() => void exportAssignment()}
        />
      );
    }
    if (snapshot.matches("exporting")) return <ExportProgressState />;
    if (snapshot.matches("exportFailed") && context.error) {
      return (
        <ExportFailureState
          error={context.error}
          onRetry={() => void exportAssignment()}
          onReviewAnswers={openReview}
        />
      );
    }
    if (snapshot.matches("exportComplete") && context.exportResult) {
      return (
        <ExportCompleteState
          result={context.exportResult}
          onReviewAnswers={openReview}
        />
      );
    }
    return null;
  })();

  const progress = !assignment
    ? snapshot.matches("checking")
      ? "Checking worksheet"
      : "New worksheet"
    : snapshot.matches("worksheetReview")
      ? `${answeredCount} of ${assignment.questions.length} answered`
      : isQuestionSetup
        ? "Check questions"
        : snapshot.matches("exporting")
          ? "Preparing PDF"
          : snapshot.matches("exportFailed")
            ? "Export incomplete"
            : snapshot.matches("exportComplete")
              ? "Completed PDF"
              : `Question ${question?.index ?? 1} of ${assignment.questions.length}`;

  return (
    <main
      className="v2-app-shell"
      data-answering={conversationIsVisible || undefined}
    >
      <header className="v2-topbar">
        <Brand />
        <span className="v2-topbar-progress" role="status">
          {progress}
          {question && conversationIsVisible && assignment ? (
            assignment.questions.length <= 10 ? (
              <span className="answer-progress" aria-hidden="true">
                {assignment.questions.map((item) => (
                  <span
                    key={item.id}
                    data-reached={item.index <= question.index}
                  />
                ))}
              </span>
            ) : (
              <progress
                aria-hidden="true"
                max={assignment.questions.length}
                value={question.index}
                className="v2-question-progress"
              />
            )
          ) : null}
        </span>
        {assignment &&
        !snapshot.matches("worksheetReview") &&
        !snapshot.matches("exportComplete") &&
        !snapshot.matches("confirming") &&
        !isQuestionSetup ? (
          <Link
            className="v2-topbar-action"
            to={`/app/${assignment.id}/review${runtimeSearch}`}
            onClick={() => actor.send({ type: "OPEN_WORKSHEET_REVIEW" })}
          >
            Review answers
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        ) : null}
      </header>

      <div
        className={`v2-workspace-grid${showsSourcePane ? "" : " v2-workspace-grid--task-only"}${usesWideTask ? " v2-workspace-grid--wide-task" : ""}`}
      >
        <section
          ref={taskRef}
          className={`v2-task${usesWideTask ? " v2-task--wide" : ""}`}
          aria-label={
            isQuestionSetup ? "Check worksheet questions" : "Answer task"
          }
        >
          <div
            className={`v2-task-inner${usesWideTask ? " v2-task-inner--wide" : ""}`}
          >
            {assignment && !isQuestionSetup && (
              <section
                className="worksheet-identity"
                aria-label="Worksheet details"
              >
                <div>
                  <span>Name of worksheet</span>
                  <strong title={assignment.title}>
                    {assignment.title.replace(/[_-]+/gu, " ")}
                  </strong>
                </div>
                {!showsSourcePane &&
                  !snapshot.matches("questionChoice") &&
                  viewOriginal}
              </section>
            )}
            {tutor.notice ? (
              <p role="status" className="mb-2 text-sm">
                {tutor.notice}
              </p>
            ) : null}
            {tutor.stale && answering && activeDraft?.dirty ? (
              <section
                className="draft-conflict"
                aria-label="Resolve draft conflict"
              >
                {incoming ? (
                  <>
                    <strong>Saved on the worksheet</strong>
                    <p>{savedWords ?? "No saved answer yet."}</p>
                    <strong>In this tab</strong>
                    <p>{activeDraft.text || "Empty draft"}</p>
                    <Button onPress={() => void resolveDraft(true)}>
                      Keep my draft
                    </Button>
                    <Button
                      color="secondary"
                      onPress={() => void resolveDraft(false)}
                    >
                      Use saved version
                    </Button>
                    <p>
                      Approved wording stays in place until you review and
                      approve a change.
                    </p>
                  </>
                ) : (
                  <Button onPress={() => void compareDrafts()}>
                    Compare drafts
                  </Button>
                )}
              </section>
            ) : tutor.stale ? (
              <Button color="secondary" onPress={() => void tutor.reclaim()}>
                Reclaim this tab
              </Button>
            ) : null}
            {tutor.restricted ? (
              <p role="alert">
                {tutor.status?.policy === "excluded"
                  ? "Please stop and ask a parent or trusted adult for help."
                  : "Ask your teacher about approved support for this assessment."}
              </p>
            ) : (
              taskContent
            )}
            {tutor.speechError ? (
              <p role="status">{tutor.speechError}</p>
            ) : null}
            {tutor.session && !snapshot.matches("confirming") ? (
              <div
                className={
                  answering
                    ? "answer-end"
                    : "mt-5 border-t border-[var(--claros-line)] pt-2 text-sm"
                }
              >
                {endRequested ? (
                  <>
                    <p>
                      End access to this worksheet and clear the conversation
                      from this tab? Saved worksheet records follow their
                      existing retention period.
                    </p>
                    <Button color="secondary" onPress={() => void endSession()}>
                      End worksheet session
                    </Button>
                    <Button
                      color="tertiary"
                      onPress={() => setEndRequested(false)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    color="link-gray"
                    onPress={() => {
                      tutor.closeMic();
                      tutor.cancel();
                      setEndRequested(true);
                    }}
                  >
                    End session
                  </Button>
                )}
              </div>
            ) : null}
            {showsStandaloneRequestError && context.error ? (
              <StatusNotice title="That action did not finish" tone="error">
                {context.error.message}
              </StatusNotice>
            ) : null}
            {showsSourcePane ? (
              <div className="v2-mobile-document-action">
                <Button
                  color="secondary"
                  size="lg"
                  iconLeading={Eye}
                  onPress={() => setWorksheetOpen(true)}
                >
                  View worksheet
                </Button>
              </div>
            ) : null}
          </div>
        </section>

        {showsSourcePane ? (
          <aside
            className="v2-source-pane"
            aria-label="Worksheet source context"
          >
            <div className="v2-source-heading">
              <div>
                <strong>
                  {showsCompletedPreview
                    ? "Completed copy preview"
                    : "Worksheet preview"}
                </strong>
                <span>
                  {previewAnswer?.placement === "appendix"
                    ? "Answer on an attached page"
                    : previewAnswer && !showsCompletedPreview
                      ? "Answer approved · original page shown"
                      : "Focused on the current question"}
                </span>
              </div>
              <Button
                color="secondary"
                size="sm"
                iconLeading={Eye}
                onPress={() => setWorksheetOpen(true)}
              >
                {showsCompletedPreview ? "View original" : "View worksheet"}
              </Button>
            </div>
            <Suspense
              fallback={
                <div className="v2-document-loading" role="status">
                  Rendering source page…
                </div>
              }
            >
              <DocumentCrop
                contextUrl={
                  usesRealApi && assignment && previewQuestion
                    ? `/api/v2/assignments/${encodeURIComponent(assignment.id)}/pages/${previewQuestion.pageNumber}/context?question_id=${encodeURIComponent(previewQuestion.id)}${showsCompletedPreview ? "&preview=confirmed" : ""}`
                    : `/api/v2/fixtures/biology/page-context?question_id=${encodeURIComponent(previewQuestion?.id ?? "q_01")}${showsCompletedPreview ? "&preview=confirmed" : ""}`
                }
              />
            </Suspense>
            {showsCompletedPreview &&
              previewAnswer?.placement === "appendix" && (
                <section className="mt-4 rounded-lg border border-[var(--claros-line)] bg-white p-4">
                  <h2 className="text-sm font-semibold">
                    Approved answer · Question {previewQuestion?.index}
                  </h2>
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    {previewAnswer.text}
                  </p>
                </section>
              )}
          </aside>
        ) : null}
      </div>

      {hasWorksheet && isWorksheetOpen ? (
        <Suspense
          fallback={
            <div className="v2-document-loading" role="status">
              Opening worksheet…
            </div>
          }
        >
          <WorksheetDialog
            isOpen
            onOpenChange={setWorksheetOpen}
            sourceUrl={
              usesRealApi && assignment
                ? `/api/v2/assignments/${encodeURIComponent(assignment.id)}/source`
                : undefined
            }
            filename={assignment?.filename}
          />
        </Suspense>
      ) : null}
    </main>
  );
}
