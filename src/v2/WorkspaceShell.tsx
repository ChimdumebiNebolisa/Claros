import { Eye } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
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
  requestRephrase as requestRephraseMutation,
  toRecoverableError,
  type ApiCandidateRequest,
  type ApiQuestionSetupOperation,
} from "./api/client";
import { useWorkspaceActor, useWorkspaceSnapshot } from "./domain/useWorkspace";
import {
  appendixCandidateText,
  directCandidateText,
  directSuggestionText,
  fixtureExportResult,
  guidedCandidateText,
} from "./domain/fixtures";
import {
  fixtureScenarios,
  type FixtureScenario,
  type WorkspaceContext,
} from "./domain/workspaceMachine";
import {
  CANONICAL_CONFIRMATION_PHRASE,
  isCanonicalVoiceConfirmation,
  type Candidate,
} from "./domain/contracts";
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
import { StatusNotice } from "./components/StatusNotice";
import { loadOpenAIRealtimeAdapter } from "./realtime/loadOpenAIRealtime";
import { loadRealtimeAdapter } from "./realtime/loadRealtime";
import type {
  FakeRealtimeAdapter,
  FakeRealtimeInteraction,
  FakeRealtimeScenario,
  RealtimeAdapter,
  RealtimeActionContext,
  RealtimeApplicationActionOutcome,
  RealtimeApplicationState,
  RealtimeCandidateEvidence,
  RealtimeEvent,
  RealtimeNavigationDestination,
} from "./realtime/realtime-adapter";
import answerPathStyles from "./features/answer-paths/answer-paths.module.css";

const DocumentCrop = lazy(() => import("./document/DocumentCrop"));
const WorksheetDialog = lazy(() => import("./document/WorksheetDialog"));
const CheckingWorksheetPreview = lazy(() =>
  import("./features/question-setup/CheckingWorksheetPreview").then(
    (module) => ({ default: module.CheckingWorksheetPreview }),
  ),
);
const QuestionSetupWorkspace = lazy(() =>
  import("./features/question-setup/QuestionSetupWorkspace").then((module) => ({
    default: module.QuestionSetupWorkspace,
  })),
);

type WorkspaceShellProps = {
  mode?: "upload" | "question" | "review" | "export";
};

type ApplicationActionResult = Pick<
  RealtimeApplicationActionOutcome,
  "status" | "message"
>;

const isFixtureScenario = (value: string | null): value is FixtureScenario =>
  fixtureScenarios.some((scenario) => scenario === value);

const realtimeFixtureScenarios = [
  "disconnect",
  "mic-denied",
  "casual",
  "confirm",
  "duplicate",
] as const satisfies readonly FakeRealtimeScenario[];

const isRealtimeFixtureScenario = (
  value: string | null,
): value is (typeof realtimeFixtureScenarios)[number] =>
  realtimeFixtureScenarios.some((scenario) => scenario === value);

const isAbortError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "AbortError";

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
  const visibleReview = useRef<WorkspaceContext["review"]>(null);
  const reviewSpeechTurn = useRef<string | null>(null);
  const editorFocusRequested = useRef(false);
  const realtimeAdapterRef = useRef<RealtimeAdapter | null>(null);
  const realtimeAdapterKindRef = useRef<"fake" | "real" | null>(null);
  const realtimeMicrophoneRef = useRef(false);
  const realtimeCandidateEvidenceRef = useRef<
    (RealtimeCandidateEvidence & { questionId: string; text: string }) | null
  >(null);
  const realtimeActionHandlersRef = useRef<{
    requestRephrase: () => Promise<ApplicationActionResult>;
    requestReview: () => Promise<ApplicationActionResult>;
    navigateQuestion: (
      destination: RealtimeNavigationDestination,
    ) => ApplicationActionResult;
  } | null>(null);
  const realtimeConnectionKeyRef = useRef<string | null>(null);
  const realtimeConnectRef = useRef<Promise<unknown> | null>(null);
  const realtimeConnectionGenerationRef = useRef(0);
  const realtimeUnsubscribeRef = useRef<(() => void) | null>(null);
  const realtimeAdvanceTimerRef = useRef<number | null>(null);
  const realtimeRunSequenceRef = useRef(0);
  const exactReviewFixtureRef = useRef<string | null>(null);
  const routeLoadSequenceRef = useRef(0);
  const mutationPendingRef = useRef(false);
  const typedTurnPendingRef = useRef(false);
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
  const revisionSourceRef = useRef<{
    questionId: string;
    candidateId: string;
    candidateVersion: number;
  } | null>(null);
  const [isWorksheetOpen, setWorksheetOpen] = useState(false);
  const [validationMessage, setValidationMessage] = useState<string>();
  const [guidedDraft, setGuidedDraft] = useState("");
  const [isHearing, setHearing] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [captionsVisible, setCaptionsVisible] = useState(true);
  const [captions, setCaptions] = useState<{
    questionId?: string;
    student: string;
    claros: string;
  }>({ student: "", claros: "" });
  const [exportPollAttempt, setExportPollAttempt] = useState(0);
  const [analysisPreview, setAnalysisPreview] = useState<{
    url: string;
    filename: string;
  }>();

  const fixtureScenario = useMemo(() => {
    if (!import.meta.env.DEV) return null;
    const value = new URLSearchParams(location.search).get("fixture");
    return isFixtureScenario(value) ? value : null;
  }, [location.search]);
  const realtimeFixtureScenario = useMemo(() => {
    if (!import.meta.env.DEV) return null;
    const value = new URLSearchParams(location.search).get("realtime");
    return isRealtimeFixtureScenario(value) ? value : null;
  }, [location.search]);
  const usesRealApi = !fixtureScenario;
  const runtimeSearch = "";
  const routeKey = `${usesRealApi ? "api" : "fixture"}:${mode}:${assignmentId ?? ""}:${exportId ?? ""}:${fixtureScenario ?? ""}:${exportPollAttempt}`;

  useEffect(
    () => () => {
      if (analysisPreview) URL.revokeObjectURL(analysisPreview.url);
    },
    [analysisPreview],
  );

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
      const rememberExportVersion = (version: number) => {
        const attempt = exportIdempotencyRef.current;
        if (attempt?.assignmentId === assignmentId) {
          exportIdempotencyRef.current = {
            ...attempt,
            currentVersion: version,
          };
        }
      };
      actor.send({ type: "EXPORT_PENDING" });
      let payload = await getExport(assignmentId, exportId, controller.signal);
      exportPollRetryRef.current = false;
      let mapped = mapExportState(payload, assignmentId);
      rememberExportVersion(mapped.version);
      while (mapped.kind === "creating" && isCurrentRequest()) {
        actor.send({ type: "EXPORT_PENDING", version: mapped.version });
        await waitForPoll(controller.signal);
        payload = await getExport(assignmentId, exportId, controller.signal);
        mapped = mapExportState(payload, assignmentId);
        rememberExportVersion(mapped.version);
      }
      if (!isCurrentRequest()) return;
      if (mapped.kind === "complete") {
        exportIdempotencyRef.current = null;
        actor.send({
          type: "EXPORT_RESTORED",
          result: mapped.result,
          version: mapped.version,
        });
      } else if (mapped.kind === "failed") {
        exportIdempotencyRef.current = null;
        actor.send({
          type: "EXPORT_FAILED",
          error: mapped.error,
          version: mapped.version,
        });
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
          const restored = mapAssignment(payload);
          const questionSetup = mapQuestionSetup(
            await getQuestionSetup(assignmentId, controller.signal),
          );
          const canonicalAssignment = {
            ...restored.assignment,
            version: questionSetup.version,
            questions: questionSetup.questions,
          };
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
  const reviewOnScreen =
    snapshot.matches("exactReview") && !isWorksheetOpen ? context.review : null;
  useLayoutEffect(() => {
    visibleReview.current = reviewOnScreen;
    reviewSpeechTurn.current = null;
  }, [reviewOnScreen]);
  const answeringQuestionId = snapshot.matches("conversation")
    ? context.assignment?.questions[context.activeQuestionIndex]?.id
    : undefined;
  useLayoutEffect(() => {
    if (editorFocusRequested.current) {
      editorFocusRequested.current = false;
      const editor = taskRef.current?.querySelector("textarea");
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
  const usesWideTask = isQuestionSetup || Boolean(analysisPreview);
  const showsSourcePane = hasWorksheet && !isQuestionSetup;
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

  const getRealtimeApplicationState =
    useCallback((): RealtimeApplicationState | null => {
      const current = actor.getSnapshot();
      const currentContext = current.context;
      const currentAssignment = currentContext.assignment;
      const currentQuestion =
        currentAssignment?.questions[currentContext.activeQuestionIndex];
      if (!currentAssignment || !currentQuestion) return null;
      const candidate = currentContext.candidate;
      const draft = currentContext.drafts[currentQuestion.id];
      const persisted = Boolean(
        candidate &&
        draft?.acknowledgedCandidate?.id === candidate.id &&
        draft.acknowledgedCandidate.version === candidate.version &&
        draft.acknowledgedCandidate.text === candidate.text &&
        !draft.dirty,
      );
      const approved = currentContext.confirmedAnswers[currentQuestion.id];
      const readyReview = currentContext.review;
      const exportStatus = current.matches("exportComplete")
        ? "complete"
        : current.matches("exporting")
          ? "pending"
          : current.matches("exportFailed")
            ? "failed"
            : "not_started";
      return {
        assignmentId: currentAssignment.id,
        assignmentVersion: currentAssignment.version,
        questionId: currentQuestion.id,
        contextEpoch: currentContext.contextEpoch,
        activeQuestionIndex: currentQuestion.index,
        activeQuestionText: currentQuestion.prompt,
        draft: candidate
          ? {
              status: persisted ? "persisted" : "local",
              exactText: candidate.text,
              candidateId: candidate.id,
              candidateVersion: candidate.version,
            }
          : { status: "none" },
        reviewStatus:
          current.matches("exactReview") &&
          readyReview?.candidateId === candidate?.id &&
          readyReview?.candidateVersion === candidate?.version
            ? "ready"
            : "not_ready",
        approvalStatus: approved ? "approved" : "not_approved",
        approvedExactText: approved?.text,
        exportStatus,
        failureCode: currentContext.error?.code,
      };
    }, [actor]);

  const completeRealtimeAction = useCallback(
    (
      event: Extract<
        RealtimeEvent,
        {
          type:
            | "candidate"
            | "request_rephrase"
            | "enter_exact_review"
            | "navigate_question";
        }
      >,
      result: ApplicationActionResult,
    ) => {
      const state = getRealtimeApplicationState();
      const origin =
        event.actionContext ??
        (state && {
          assignmentId: state.assignmentId,
          assignmentVersion: state.assignmentVersion,
          questionId: state.questionId,
          contextEpoch: state.contextEpoch,
        });
      if (!origin) return;
      realtimeAdapterRef.current?.completeApplicationAction?.({
        actionId: event.id,
        origin,
        ...result,
        ...(state ? { state } : {}),
      });
    },
    [getRealtimeApplicationState],
  );

  const actionOriginIsCurrent = useCallback(
    (event: { actionContext?: RealtimeActionContext }) => {
      if (!event.actionContext) return true;
      const state = getRealtimeApplicationState();
      return Boolean(
        state &&
        state.assignmentId === event.actionContext.assignmentId &&
        state.assignmentVersion === event.actionContext.assignmentVersion &&
        state.questionId === event.actionContext.questionId &&
        state.contextEpoch === event.actionContext.contextEpoch,
      );
    },
    [getRealtimeApplicationState],
  );

  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      const current = actor.getSnapshot();

      if (event.type === "voice_state") {
        if (event.state === "listening" && event.sourceTurnId) {
          if (current.context.captureState !== "active") return;
          setCaptions((previous) => ({ ...previous, student: "" }));
          reviewSpeechTurn.current =
            current.matches("exactReview") &&
            current.context.review === visibleReview.current
              ? event.sourceTurnId
              : null;
        }
        if (event.state === "thinking") {
          setCaptions((previous) => ({ ...previous, claros: "" }));
        }
        if (
          event.state === "speaking" &&
          (current.matches("guided") || current.matches("conversation"))
        ) {
          actor.send({ type: "VOICE_SPEAKING" });
        } else {
          actor.send({ type: "VOICE_STATE_CHANGED", state: event.state });
        }
        return;
      }

      if (event.type === "transcript") {
        const activeQuestionId =
          current.context.assignment?.questions[
            current.context.activeQuestionIndex
          ]?.id;
        setCaptions((previous) => {
          const scoped =
            previous.questionId === activeQuestionId
              ? previous
              : { questionId: activeQuestionId, student: "", claros: "" };
          return {
            ...scoped,
            [event.speaker]: event.final
              ? event.text
              : `${scoped[event.speaker]}${event.text}`,
          };
        });
        if (!event.final) return;

        if (event.speaker === "student" && current.matches("exactReview")) {
          if (
            event.input === "voice" &&
            event.sourceTurnId === reviewSpeechTurn.current &&
            current.context.captureState === "active" &&
            current.context.review &&
            current.context.review === visibleReview.current
          ) {
            reviewSpeechTurn.current = null;
            if (isCanonicalVoiceConfirmation(event.text)) {
              actor.send({
                type: "VOICE_CONFIRMATION",
                phrase: CANONICAL_CONFIRMATION_PHRASE,
              });
            }
          }
          return;
        }

        if (
          event.speaker === "student" &&
          (current.matches("guided") || current.matches("conversation"))
        ) {
          actor.send({
            type: "GUIDED_STUDENT_TURN",
            text: event.text,
            sourceTurnId: event.sourceTurnId,
            sessionId: event.sessionId,
            input: event.input,
          });
        }
        if (
          event.speaker === "claros" &&
          (current.matches("conversation") ||
            current.matches({ guided: "thinking" }) ||
            current.matches({ guided: "speaking" }) ||
            current.matches({ guided: "ready" }))
        ) {
          actor.send({
            type: "GUIDED_REPLY",
            text: event.text,
            sourceTurnId: event.sourceTurnId,
            sessionId: event.sessionId,
          });
        }
        return;
      }

      if (event.type === "candidate") {
        if (!actionOriginIsCurrent(event)) {
          completeRealtimeAction(event, {
            status: "superseded",
            message:
              "The active worksheet context changed before the draft was accepted.",
          });
          return;
        }
        const activeQuestion =
          current.context.assignment?.questions[
            current.context.activeQuestionIndex
          ];
        if (
          activeQuestion &&
          event.sessionId &&
          event.sourceTurnIds?.length &&
          event.normalization
        ) {
          realtimeCandidateEvidenceRef.current = {
            questionId: activeQuestion.id,
            text: event.text,
            sessionId: event.sessionId,
            sourceTurnIds: event.sourceTurnIds,
            input: event.input,
            normalization: event.normalization,
          };
        }
        actor.send({ type: "VOICE_CAPTURED", text: event.text });
        const updated = actor.getSnapshot().context;
        completeRealtimeAction(event, {
          status:
            updated.candidate?.text === event.text ? "accepted" : "failed",
          message:
            updated.candidate?.text === event.text
              ? `A local draft is ready for Question ${activeQuestion?.index}. It is not persisted, in exact review, or approved.`
              : "The application did not accept the proposed draft.",
        });
        return;
      }

      if (event.type === "request_rephrase") {
        if (!actionOriginIsCurrent(event)) {
          completeRealtimeAction(event, {
            status: "superseded",
            message:
              "The active worksheet context changed before rephrasing began.",
          });
        } else if (current.context.candidate) {
          void realtimeActionHandlersRef.current
            ?.requestRephrase()
            .then((result) => completeRealtimeAction(event, result));
        } else {
          completeRealtimeAction(event, {
            status: "rejected",
            message: "There is no current draft to rephrase.",
          });
        }
        return;
      }

      if (event.type === "enter_exact_review") {
        if (!actionOriginIsCurrent(event)) {
          completeRealtimeAction(event, {
            status: "superseded",
            message:
              "The active worksheet context changed before review began.",
          });
        } else if (current.context.candidate) {
          void realtimeActionHandlersRef.current
            ?.requestReview()
            .then((result) => completeRealtimeAction(event, result));
        } else {
          completeRealtimeAction(event, {
            status: "rejected",
            message: "There is no current draft to review.",
          });
        }
        return;
      }

      if (event.type === "navigate_question") {
        if (!actionOriginIsCurrent(event)) {
          completeRealtimeAction(event, {
            status: "superseded",
            message:
              "The active worksheet context changed before navigation was resolved.",
          });
          return;
        }
        const result = realtimeActionHandlersRef.current?.navigateQuestion(
          event.destination,
        ) ?? {
          status: "failed" as const,
          message: "Navigation is unavailable.",
        };
        completeRealtimeAction(event, result);
        return;
      }

      if (event.type === "confirmation_phrase") {
        if (import.meta.env.DEV && realtimeAdapterKindRef.current === "fake") {
          actor.send({ type: "VOICE_CONFIRMATION", phrase: event.phrase });
        }
        return;
      }

      if (event.type === "error") {
        reviewSpeechTurn.current = null;
        actor.send({
          type:
            event.code === "microphone_unavailable"
              ? "MICROPHONE_UNAVAILABLE"
              : "VOICE_DISCONNECTED",
        });
        return;
      }

      setHearing(false);
    },
    [actionOriginIsCurrent, actor, completeRealtimeAction],
  );

  const clearRealtimeAdvanceTimer = useCallback(() => {
    if (realtimeAdvanceTimerRef.current === null) return;
    window.clearTimeout(realtimeAdvanceTimerRef.current);
    realtimeAdvanceTimerRef.current = null;
  }, []);

  const releaseRealtimeAdapter = useCallback(() => {
    reviewSpeechTurn.current = null;
    realtimeConnectionGenerationRef.current += 1;
    clearRealtimeAdvanceTimer();
    realtimeUnsubscribeRef.current?.();
    realtimeUnsubscribeRef.current = null;
    realtimeAdapterRef.current?.destroy();
    realtimeAdapterRef.current = null;
    realtimeAdapterKindRef.current = null;
    realtimeMicrophoneRef.current = false;
    realtimeCandidateEvidenceRef.current = null;
    realtimeConnectionKeyRef.current = null;
    realtimeConnectRef.current = null;
  }, [clearRealtimeAdvanceTimer]);

  const ensureRealtimeAdapter = useCallback(
    async (
      answerPath: "conversation" | "direct" | "guided",
      microphone = true,
    ) => {
      const current = actor.getSnapshot().context;
      const currentAssignment = current.assignment;
      const currentQuestion =
        currentAssignment?.questions[current.activeQuestionIndex];
      if (!currentAssignment || !currentQuestion) return null;

      const connectionKey = `${currentAssignment.id}:${currentQuestion.id}:${currentAssignment.version}:${answerPath}:${microphone ? "audio" : "text"}`;
      if (
        realtimeAdapterRef.current &&
        realtimeConnectionKeyRef.current === connectionKey
      ) {
        if (realtimeAdapterKindRef.current === "real") {
          const adapter = realtimeAdapterRef.current;
          try {
            await realtimeConnectRef.current;
          } catch {
            return null;
          }
          return realtimeAdapterRef.current === adapter
            ? { kind: "real" as const, adapter }
            : null;
        }
        if (!import.meta.env.DEV) return null;
        const existingAdapter = realtimeAdapterRef.current;
        const existingGeneration = realtimeConnectionGenerationRef.current;
        const realtime = await loadRealtimeAdapter();
        if (
          existingGeneration !== realtimeConnectionGenerationRef.current ||
          existingAdapter !== realtimeAdapterRef.current
        ) {
          return null;
        }
        return {
          kind: "fake" as const,
          adapter: existingAdapter as FakeRealtimeAdapter,
          realtime,
        };
      }

      releaseRealtimeAdapter();
      const connectionGeneration = realtimeConnectionGenerationRef.current;
      const latestBoundContext = () => {
        const latest = actor.getSnapshot().context;
        const latestQuestion =
          latest.assignment?.questions[latest.activeQuestionIndex];
        return connectionGeneration ===
          realtimeConnectionGenerationRef.current &&
          latest.assignment?.id === currentAssignment.id &&
          latest.assignment.version === currentAssignment.version &&
          latestQuestion?.id === currentQuestion.id
          ? latest
          : null;
      };
      const handleBoundRealtimeEvent = (event: RealtimeEvent) => {
        if (event.type === "playback_complete" || latestBoundContext()) {
          handleRealtimeEvent(event);
        }
      };
      if (usesRealApi) {
        let adapter: RealtimeAdapter;
        try {
          const realtime = await loadOpenAIRealtimeAdapter();
          if (!latestBoundContext()) return null;
          adapter = realtime.createOpenAIRealtimeAdapter();
        } catch {
          if (
            connectionGeneration === realtimeConnectionGenerationRef.current
          ) {
            actor.send({ type: "VOICE_DISCONNECTED" });
          }
          return null;
        }
        const connectContext = latestBoundContext();
        if (!connectContext) return null;
        realtimeUnsubscribeRef.current = adapter.subscribe(
          handleBoundRealtimeEvent,
        );
        realtimeAdapterRef.current = adapter;
        realtimeAdapterKindRef.current = "real";
        realtimeMicrophoneRef.current = microphone;
        realtimeConnectionKeyRef.current = connectionKey;
        setCaptions({
          questionId: currentQuestion.id,
          student: "",
          claros: "",
        });
        try {
          const connection = adapter.connect({
            assignmentId: currentAssignment.id,
            questionId: currentQuestion.id,
            assignmentVersion: currentAssignment.version,
            mode: answerPath,
            exactQuestion: currentQuestion.prompt,
            relevantContext: [currentQuestion.instruction],
            conversationHistory: connectContext.guidedTurns,
            availableQuestions: currentAssignment.questions.map((item) => ({
              id: item.id,
              index: item.index,
              prompt: item.prompt,
            })),
            currentCandidate: connectContext.candidate
              ? {
                  id: connectContext.candidate.id,
                  version: connectContext.candidate.version,
                  exactText: connectContext.candidate.text,
                }
              : undefined,
            applicationState: getRealtimeApplicationState() ?? undefined,
            microphone,
            captureActive: connectContext.captureState === "active",
          });
          realtimeConnectRef.current = Promise.resolve(connection);
          await connection;
          const latestAfterConnect = latestBoundContext();
          if (!latestAfterConnect) {
            if (realtimeAdapterRef.current === adapter) {
              releaseRealtimeAdapter();
            } else {
              adapter.destroy();
            }
            return null;
          }
          realtimeConnectRef.current = null;
          if (latestAfterConnect.muted) adapter.setMuted(true);
          return { kind: "real" as const, adapter };
        } catch {
          if (realtimeAdapterRef.current === adapter) {
            releaseRealtimeAdapter();
          } else {
            adapter.destroy();
          }
          return null;
        }
      }

      if (!import.meta.env.DEV) return null;
      const realtime = await loadRealtimeAdapter();
      const connectContext = latestBoundContext();
      if (!connectContext) return null;
      const adapter = realtime.createFakeRealtimeAdapter();
      realtimeUnsubscribeRef.current = adapter.subscribe(
        handleBoundRealtimeEvent,
      );
      adapter.connect({
        assignmentId: currentAssignment.id,
        questionId: currentQuestion.id,
        assignmentVersion: currentAssignment.version,
        mode: answerPath,
        exactQuestion: currentQuestion.prompt,
        relevantContext: [currentQuestion.instruction],
        conversationHistory: connectContext.guidedTurns,
        availableQuestions: currentAssignment.questions.map((item) => ({
          id: item.id,
          index: item.index,
          prompt: item.prompt,
        })),
        applicationState: getRealtimeApplicationState() ?? undefined,
        microphone,
        captureActive: connectContext.captureState === "active",
      });
      if (connectContext.muted) adapter.setMuted(true);
      realtimeAdapterRef.current = adapter;
      realtimeAdapterKindRef.current = "fake";
      realtimeMicrophoneRef.current = microphone;
      realtimeConnectionKeyRef.current = connectionKey;
      setCaptions({
        questionId: currentQuestion.id,
        student: "",
        claros: "",
      });
      return { kind: "fake" as const, adapter, realtime };
    },
    [
      actor,
      getRealtimeApplicationState,
      handleRealtimeEvent,
      releaseRealtimeAdapter,
      usesRealApi,
    ],
  );

  const nextRealtimeRunId = useCallback(() => {
    realtimeRunSequenceRef.current += 1;
    return String(realtimeRunSequenceRef.current);
  }, []);

  const advanceRealtimeNow = useCallback(
    (adapter: FakeRealtimeAdapter) => {
      clearRealtimeAdvanceTimer();
      while (adapter.getPendingCount() > 0) adapter.advance();
    },
    [clearRealtimeAdvanceTimer],
  );

  const advanceRealtimeSequence = useCallback(
    (adapter: FakeRealtimeAdapter) => {
      clearRealtimeAdvanceTimer();
      const advance = () => {
        if (realtimeAdapterRef.current !== adapter) return;
        const event = adapter.advance();
        if (adapter.getPendingCount() === 0) {
          realtimeAdvanceTimerRef.current = null;
          return;
        }
        const delay =
          event?.type === "voice_state" && event.state === "speaking"
            ? 1_000
            : 180;
        realtimeAdvanceTimerRef.current = window.setTimeout(advance, delay);
      };
      advance();
    },
    [clearRealtimeAdvanceTimer],
  );

  useEffect(() => {
    return () => releaseRealtimeAdapter();
  }, [assignment?.id, question?.id, releaseRealtimeAdapter]);

  const hasVoiceControls =
    snapshot.matches("conversation") ||
    snapshot.matches("direct") ||
    snapshot.matches("guided") ||
    snapshot.matches("confirming") ||
    snapshot.matches("answerAdded") ||
    snapshot.matches("exactReview");
  const shouldMaintainCapture =
    context.captureState === "active" &&
    Boolean(assignment && question) &&
    hasVoiceControls;

  // Conversation controls disappear during worksheet review and export.
  // Invalidate pending connections as well as already-open microphones.
  const pauseVoice = isWorksheetOpen || !hasVoiceControls;
  useLayoutEffect(() => {
    if (!pauseVoice) return;
    releaseRealtimeAdapter();
    if (actor.getSnapshot().context.captureState === "active") {
      actor.send({ type: "VOICE_STOP" });
    }
  }, [actor, pauseVoice, releaseRealtimeAdapter]);

  useEffect(() => {
    if (!shouldMaintainCapture) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void ensureRealtimeAdapter("conversation", true).then((session) => {
        if (
          !cancelled &&
          session &&
          actor.getSnapshot().context.captureState === "active"
        ) {
          session.adapter.startListening();
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    actor,
    assignment?.id,
    assignment?.version,
    ensureRealtimeAdapter,
    question?.id,
    shouldMaintainCapture,
  ]);

  const realtimeApplicationStateKey = JSON.stringify(
    getRealtimeApplicationState(),
  );
  useEffect(() => {
    if (realtimeAdapterKindRef.current !== "real") return;
    const state = getRealtimeApplicationState();
    if (!state) return;
    void Promise.resolve(
      realtimeAdapterRef.current?.updateApplicationState?.(state),
    ).catch(() => {
      actor.send({ type: "VOICE_DISCONNECTED" });
    });
  }, [actor, getRealtimeApplicationState, realtimeApplicationStateKey]);

  useEffect(
    () => () => {
      analysisPollControllerRef.current?.abort();
    },
    [],
  );

  const startAnalysis = async (input: { file?: File; sampleId?: string }) => {
    setValidationMessage(undefined);
    persistedCandidateRef.current = null;
    actor.send({ type: "START_ANALYSIS" });
    setAnalysisPreview(
      input.file
        ? { url: URL.createObjectURL(input.file), filename: input.file.name }
        : undefined,
    );
    if (!usesRealApi) {
      setAutoAdvance(true);
      return;
    }
    analysisPollControllerRef.current?.abort();
    const analysisController = new AbortController();
    analysisPollControllerRef.current = analysisController;
    try {
      let payload = await createAssignment(input);
      if (analysisController.signal.aborted) return;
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
        await waitForPoll(analysisController.signal);
        payload = await getAssignment(
          payload.assignment_id,
          analysisController.signal,
        );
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
      const restored = mapAssignment(payload);
      const questionSetup = mapQuestionSetup(
        await getQuestionSetup(
          payload.assignment_id,
          analysisController.signal,
        ),
      );
      const canonicalAssignment = {
        ...restored.assignment,
        version: questionSetup.version,
        questions: questionSetup.questions,
      };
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
      setAnalysisPreview(undefined);
    } catch (error) {
      if (isAbortError(error)) return;
      actor.send({
        type: "ANALYSIS_FAILED",
        error: toRecoverableError(error),
      });
      setAnalysisPreview(undefined);
    } finally {
      if (analysisPollControllerRef.current === analysisController) {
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

    const revision = revisionSourceRef.current;
    if (revision?.questionId === currentQuestion.id) {
      return {
        assignment_version: currentAssignment.version,
        text: candidate.text,
        origin: "student_edited",
        interaction: {
          kind: "student_edit",
          prior_candidate_id: revision.candidateId,
          prior_candidate_version: revision.candidateVersion,
        },
      };
    }

    const evidence = realtimeCandidateEvidenceRef.current;
    if (
      evidence?.questionId === currentQuestion.id &&
      evidence.text === candidate.text
    ) {
      if (evidence.input === "voice") {
        return {
          assignment_version: currentAssignment.version,
          text: candidate.text,
          origin:
            evidence.normalization === "none"
              ? "student_verbatim"
              : "student_normalized",
          interaction: {
            kind: "direct_voice",
            realtime_session_id: evidence.sessionId,
            source_turn_ids: [...evidence.sourceTurnIds],
            normalization: evidence.normalization,
          },
        };
      }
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
      request,
    );
    if (
      actor.getSnapshot().context.assignment?.id !== currentAssignment.id ||
      persisted.candidate.questionId !== currentQuestion.id ||
      persisted.candidate.text !== candidate.text
    ) {
      throw new DOMException("Candidate changed", "AbortError");
    }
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
    if (revisionSourceRef.current?.questionId === currentQuestion.id) {
      revisionSourceRef.current = {
        questionId: currentQuestion.id,
        candidateId: persisted.candidate.id,
        candidateVersion: persisted.candidate.version,
      };
    }
    return persisted;
  };

  const beginVoice = async () => {
    const current = actor.getSnapshot();
    const answerPath =
      current.matches("conversation") ||
      current.matches("exactReview") ||
      current.matches("answerAdded")
        ? "conversation"
        : current.matches("guided")
          ? "guided"
          : "direct";
    const interaction: FakeRealtimeInteraction = current.matches({
      guided: "finalizing",
    })
      ? "guided-final-answer"
      : answerPath === "guided"
        ? "guided-turn"
        : "direct-answer";
    const session = await ensureRealtimeAdapter(answerPath, true);
    if (!session) return;

    if (session.kind === "fake") {
      session.adapter.enqueue(
        ...session.realtime.createFakeRealtimeScript({
          interaction,
          runId: nextRealtimeRunId(),
          scenario: realtimeFixtureScenario ?? "normal",
          ...(interaction === "direct-answer"
            ? {
                studentText:
                  question?.id === "q_03"
                    ? appendixCandidateText
                    : question?.id === "q_02"
                      ? directSuggestionText
                      : directCandidateText,
              }
            : interaction === "guided-final-answer"
              ? { studentText: guidedCandidateText }
              : {}),
        }),
      );
    }
    session.adapter.startListening();
    if (session.kind === "fake") session.adapter.advance();
  };

  const stopVoice = () => {
    reviewSpeechTurn.current = null;
    actor.send({ type: "VOICE_STOP" });
    const adapter = realtimeAdapterRef.current;
    if (!adapter) return;
    adapter.stopListening();
    if (realtimeAdapterKindRef.current === "fake") {
      advanceRealtimeSequence(adapter as FakeRealtimeAdapter);
    }
  };

  const requestRephrase = async (): Promise<ApplicationActionResult> => {
    if (usesRealApi && mutationPendingRef.current) {
      return {
        status: "failed",
        message: "Another worksheet change is still in progress.",
      };
    }
    actor.send({ type: "REQUEST_REPHRASE" });
    if (!usesRealApi) {
      setAutoAdvance(true);
      return {
        status: "accepted",
        message: "The wording comparison is ready.",
      };
    }
    mutationPendingRef.current = true;
    try {
      const current = actor.getSnapshot().context;
      const assignment = current.assignment;
      const question = assignment?.questions[current.activeQuestionIndex];
      if (!assignment || !question) throw new Error("Assignment unavailable");
      const persisted = await persistCurrentCandidate();
      const requestState = actor.getSnapshot().context;
      const requestDraft = requestState.drafts[question.id];
      const requestContextEpoch = requestState.contextEpoch;
      const comparison = await requestRephraseMutation(
        assignment.id,
        question.id,
        {
          assignment_version: persisted.version,
          candidate_id: persisted.candidate.id,
          candidate_version: persisted.candidate.version,
        },
      );
      const latest = actor.getSnapshot().context;
      const latestQuestion =
        latest.assignment?.questions[latest.activeQuestionIndex];
      const latestDraft = latest.drafts[question.id];
      if (
        latest.assignment?.id !== assignment.id ||
        latestQuestion?.id !== question.id ||
        latestDraft?.localRevision !== requestDraft?.localRevision ||
        latestDraft?.text !== requestDraft?.text ||
        latest.contextEpoch !== requestContextEpoch
      ) {
        throw new DOMException("Draft changed", "AbortError");
      }
      persistedCandidateRef.current = {
        assignmentId: assignment.id,
        assignmentVersion: comparison.version,
        candidate: persisted.candidate,
      };
      actor.send({
        type: "REPHRASE_READY",
        text: comparison.suggestion.text,
        original: mapCandidate(comparison.original),
        suggestion: mapCandidate(comparison.suggestion),
        rephraseId: comparison.rephrase_id,
        version: comparison.version,
      });
      return {
        status: "accepted",
        message: `The wording comparison is ready for Question ${question.index}. No suggestion has been selected or approved.`,
      };
    } catch (error) {
      if (isAbortError(error)) {
        return {
          status: "superseded",
          message:
            "The draft or active question changed before rephrasing completed.",
        };
      }
      actor.send({
        type: "REPHRASE_FAILED",
        error: toRecoverableError(error),
      });
      return {
        status: "failed",
        message: "The application could not prepare a wording comparison.",
      };
    } finally {
      mutationPendingRef.current = false;
    }
  };

  const requestReview = async (): Promise<ApplicationActionResult> => {
    if (!usesRealApi) {
      actor.send({ type: "REQUEST_REVIEW" });
      return {
        status: "accepted",
        message: "Exact review is ready. The answer is not approved yet.",
      };
    }
    if (mutationPendingRef.current) {
      return {
        status: "failed",
        message: "Another worksheet change is still in progress.",
      };
    }
    mutationPendingRef.current = true;
    try {
      const current = actor.getSnapshot().context;
      const assignment = current.assignment;
      const question = assignment?.questions[current.activeQuestionIndex];
      if (!assignment || !question) throw new Error("Assignment unavailable");
      const persisted = await persistCurrentCandidate();
      const requestState = actor.getSnapshot().context;
      const requestDraft = requestState.drafts[question.id];
      const requestContextEpoch = requestState.contextEpoch;
      const reviewed = await createReviewRequest(assignment.id, question.id, {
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

  const navigateConversationQuestion = (
    destination: RealtimeNavigationDestination,
  ): ApplicationActionResult => {
    const current = actor.getSnapshot().context;
    const questions = current.assignment?.questions ?? [];
    const target =
      destination.kind === "index"
        ? questions.find((item) => item.index === destination.questionIndex)
        : questions[
            current.activeQuestionIndex +
              (destination.direction === "next" ? 1 : -1)
          ];
    if (!target) {
      return {
        status: "rejected",
        message: "That worksheet question is not available.",
      };
    }
    if (
      current.assignment?.questions[current.activeQuestionIndex]?.id ===
      target.id
    ) {
      return {
        status: "accepted",
        message: `Already on Question ${target.index}: ${target.prompt}`,
      };
    }
    setGuidedDraft("");
    realtimeCandidateEvidenceRef.current = null;
    persistedCandidateRef.current = null;
    actor.send({ type: "GO_TO_QUESTION", questionId: target.id });
    const updated = actor.getSnapshot().context;
    const active = updated.assignment?.questions[updated.activeQuestionIndex];
    if (active?.id !== target.id) {
      return {
        status: "superseded",
        message:
          "The active worksheet context changed before navigation completed.",
      };
    }
    const message = `Now on Question ${target.index}: ${target.prompt}`;
    actor.send({ type: "GUIDED_REPLY", text: message });
    return { status: "accepted", message };
  };

  useEffect(() => {
    realtimeActionHandlersRef.current = {
      requestRephrase,
      requestReview,
      navigateQuestion: navigateConversationQuestion,
    };
    return () => {
      realtimeActionHandlersRef.current = null;
    };
  });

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
          if (revisionSourceRef.current?.questionId === question.id) {
            revisionSourceRef.current = {
              questionId: question.id,
              candidateId: persisted.candidate.id,
              candidateVersion: persisted.candidate.version,
            };
          }
          if (!selectionActive) return;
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
        assignment_version: version,
        candidate_id: selected.id,
        candidate_version: selected.version,
      });
      if (
        !stillSelecting() ||
        reviewed.candidate.id !== selected.id ||
        reviewed.candidate.version !== selected.version ||
        reviewed.candidate.text !== selected.text
      )
        return;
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
        revisionSourceRef.current = null;
        persistedCandidateRef.current = null;
        exportIdempotencyRef.current = null;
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
  }, [actor, snapshot, usesRealApi]);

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
      const revision = await beginRevision(
        assignment.id,
        questionId,
        assignment.version,
      );
      revisionSourceRef.current = {
        questionId,
        candidateId: revision.prior_confirmed_answer.candidate_id,
        candidateVersion: revision.prior_confirmed_answer.candidate_version,
      };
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
    if (!assignment || mutationPendingRef.current) return;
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

  const hearExact = async () => {
    if (!context.candidate) return;
    if (usesRealApi) {
      let adapter = realtimeAdapterRef.current;
      if (!adapter) {
        try {
          const realtime = await loadOpenAIRealtimeAdapter();
          adapter = realtime.createOpenAIRealtimeAdapter();
        } catch {
          setHearing(false);
          return;
        }
        realtimeUnsubscribeRef.current = adapter.subscribe(handleRealtimeEvent);
        realtimeAdapterRef.current = adapter;
        realtimeAdapterKindRef.current = "real";
      }
      setHearing(true);
      adapter.hearExact(context.candidate.text);
      return;
    }
    const answerPath = context.path ?? "direct";
    const session = await ensureRealtimeAdapter(answerPath);
    if (!session || session.kind !== "fake") return;

    setHearing(true);
    session.adapter.hearExact(context.candidate.text);
    session.adapter.enqueue(
      ...session.realtime.createFakeRealtimeScript({
        interaction: "playback",
        runId: nextRealtimeRunId(),
        studentText: context.candidate.text,
      }),
    );
    clearRealtimeAdvanceTimer();
    realtimeAdvanceTimerRef.current = window.setTimeout(() => {
      advanceRealtimeNow(session.adapter);
    }, 300);
  };

  const sendGuidedTurn = async () => {
    if (!/\S/u.test(guidedDraft) || typedTurnPendingRef.current) return;
    const text = guidedDraft;
    const origin = actor.getSnapshot().context;
    const preserveAudioSession = Boolean(
      realtimeAdapterRef.current && realtimeMicrophoneRef.current,
    );
    typedTurnPendingRef.current = true;
    try {
      const session = await ensureRealtimeAdapter(
        "conversation",
        preserveAudioSession || !usesRealApi,
      );
      const latest = actor.getSnapshot().context;
      if (
        !session ||
        session.adapter !== realtimeAdapterRef.current ||
        latest.contextEpoch !== origin.contextEpoch ||
        latest.assignment?.id !== origin.assignment?.id ||
        latest.assignment?.version !== origin.assignment?.version ||
        latest.activeQuestionIndex !== origin.activeQuestionIndex
      ) {
        return;
      }
      try {
        session.adapter.sendTypedTurn(text);
      } catch {
        actor.send({ type: "VOICE_DISCONNECTED" });
        return;
      }
      actor.send({ type: "GUIDED_STUDENT_TURN", text });
      setGuidedDraft((draft) => (draft === text ? "" : draft));
      if (session.kind === "fake") {
        session.adapter.enqueue(
          ...session.realtime.createFakeRealtimeScript({
            interaction: "guided-typed-turn",
            runId: nextRealtimeRunId(),
            scenario: realtimeFixtureScenario ?? "normal",
            clarosText:
              "What does sunlight provide that helps the plant make food?",
          }),
        );
        advanceRealtimeSequence(session.adapter);
      }
    } finally {
      typedTurnPendingRef.current = false;
    }
  };

  const retryVoice = async () => {
    actor.send({ type: "RETRY_VOICE" });
    const current = actor.getSnapshot();
    const answerPath =
      current.matches("conversation") ||
      current.matches("exactReview") ||
      current.matches("answerAdded")
        ? "conversation"
        : current.matches("guided")
          ? "guided"
          : "direct";
    if (usesRealApi) {
      const adapter = realtimeAdapterRef.current;
      if (adapter && realtimeAdapterKindRef.current === "real") {
        try {
          await adapter.retry();
        } catch {
          // The adapter already emitted the stable recoverable error.
        }
      } else {
        await ensureRealtimeAdapter(answerPath, true);
      }
      return;
    }
    const session = await ensureRealtimeAdapter(answerPath);
    if (!session || session.kind !== "fake") return;
    session.adapter.retry();
    session.adapter.enqueue({
      event: {
        id: `fixture-${nextRealtimeRunId()}-retry-ready`,
        type: "voice_state",
        state: "ready",
      },
    });
    advanceRealtimeNow(session.adapter);
  };

  const toggleMute = () => {
    const nextMuted = !actor.getSnapshot().context.muted;
    realtimeAdapterRef.current?.setMuted(nextMuted);
    actor.send({ type: "TOGGLE_MUTE" });
  };

  const interruptVoice = () => {
    clearRealtimeAdvanceTimer();
    realtimeAdapterRef.current?.interrupt();
    actor.send({ type: "INTERRUPT" });
  };

  useEffect(() => {
    if (
      !realtimeFixtureScenario ||
      !["casual", "confirm", "duplicate"].includes(realtimeFixtureScenario) ||
      !snapshot.matches("exactReview") ||
      !context.candidate
    ) {
      return;
    }

    const fixtureKey = `${context.candidate.id}:${context.candidate.version}:${realtimeFixtureScenario}`;
    if (exactReviewFixtureRef.current === fixtureKey) return;
    exactReviewFixtureRef.current = fixtureKey;
    let cancelled = false;
    let dispatched = false;

    void (async () => {
      const session = await ensureRealtimeAdapter(context.path ?? "direct");
      if (!session || session.kind !== "fake" || cancelled) return;
      session.adapter.enqueue(
        ...session.realtime.createFakeRealtimeScript({
          interaction: "exact-review",
          runId: nextRealtimeRunId(),
          scenario: realtimeFixtureScenario,
        }),
      );
      if (
        realtimeFixtureScenario === "confirm" ||
        realtimeFixtureScenario === "duplicate"
      ) {
        setAutoAdvance(true);
      }
      advanceRealtimeNow(session.adapter);
      dispatched = true;
    })();

    return () => {
      cancelled = true;
      if (!dispatched && exactReviewFixtureRef.current === fixtureKey) {
        exactReviewFixtureRef.current = null;
      }
    };
  }, [
    advanceRealtimeNow,
    context.candidate,
    context.path,
    ensureRealtimeAdapter,
    nextRealtimeRunId,
    realtimeFixtureScenario,
    snapshot,
  ]);

  const displayedCaptions =
    captions.questionId === question?.id
      ? captions
      : { student: "", claros: "" };
  const liveCaptions = (
    <section
      className={answerPathStyles.liveCaptions}
      aria-label="Live captions"
    >
      <div className={answerPathStyles.liveCaptionsHeader}>
        <strong>Live captions</strong>
        <Button
          color="link-gray"
          size="sm"
          onPress={() => setCaptionsVisible((visible) => !visible)}
          aria-expanded={captionsVisible}
          aria-controls="v2-live-captions"
          className={answerPathStyles.minimumTarget}
        >
          {captionsVisible ? "Hide live captions" : "View live captions"}
        </Button>
      </div>
      {captionsVisible ? (
        <div
          id="v2-live-captions"
          className={answerPathStyles.captionList}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {displayedCaptions.student ? (
            <p className={answerPathStyles.captionLine}>
              <strong>You</strong>
              <span>{displayedCaptions.student}</span>
            </p>
          ) : null}
          {displayedCaptions.claros ? (
            <p className={answerPathStyles.captionLine}>
              <strong>Claros</strong>
              <span>{displayedCaptions.claros}</span>
            </p>
          ) : null}
          {!displayedCaptions.student && !displayedCaptions.claros ? (
            <p className={answerPathStyles.captionPlaceholder}>
              Spoken words will appear here without changing your answer.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );

  const openReview = () => {
    actor.send({ type: "OPEN_WORKSHEET_REVIEW" });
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
    if (snapshot.matches("upload")) {
      return (
        <IntakeFlow
          state={{ kind: "upload" }}
          validationMessage={validationMessage}
          onFileSelected={(file) => void startAnalysis({ file })}
          onValidationError={(error) =>
            setValidationMessage(
              error === "file_too_large"
                ? "Choose a PDF smaller than 10 MiB."
                : "Choose a PDF file.",
            )
          }
          onTrySample={() =>
            void startAnalysis({ sampleId: "biology-short-answer" })
          }
          onShowLimitations={() => navigate("/#accessibility")}
        />
      );
    }
    if (snapshot.matches("checking")) {
      return (
        <div className={analysisPreview ? "v2-checking-layout" : undefined}>
          <IntakeFlow
            state={{ kind: "checking", message: "Checking your worksheet…" }}
            onFileSelected={(file) => void startAnalysis({ file })}
            onValidationError={() => undefined}
            onTrySample={() =>
              void startAnalysis({ sampleId: "biology-short-answer" })
            }
          />
          {analysisPreview ? (
            <Suspense
              fallback={
                <div className="v2-document-loading" role="status">
                  Opening worksheet preview…
                </div>
              }
            >
              <CheckingWorksheetPreview
                sourceUrl={analysisPreview.url}
                filename={analysisPreview.filename}
              />
            </Suspense>
          ) : null}
        </div>
      );
    }
    if (snapshot.matches("rejected")) {
      return (
        <IntakeFlow
          state={{
            kind: "unsupported",
            message:
              context.error?.message ??
              "This PDF needs selectable text before Claros can find its questions.",
            recoverable: context.error?.recoverable ?? true,
          }}
          onFileSelected={(file) => void startAnalysis({ file })}
          onValidationError={() => undefined}
          onTrySample={() =>
            void startAnalysis({ sampleId: "biology-short-answer" })
          }
          onShowLimitations={() => navigate("/#accessibility")}
        />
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

    if (snapshot.matches("conversation")) {
      return (
        <>
          <ConversationWorkspace
            question={question}
            totalQuestions={assignment.questions.length}
            turns={context.guidedTurns.filter(
              (turn) => !turn.questionId || turn.questionId === question.id,
            )}
            message={guidedDraft}
            candidateText={context.candidate?.text ?? ""}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={setGuidedDraft}
            onSendMessage={sendGuidedTurn}
            onCandidateChange={(value) =>
              actor.send({ type: "CANDIDATE_CHANGED", value })
            }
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
            onCandidateChange={(value) =>
              actor.send({ type: "CANDIDATE_CHANGED", value })
            }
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
            turns={context.guidedTurns}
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
          onChangeAnswer={() => actor.send({ type: "CHANGE_ANSWER" })}
        />
      );
    }
    if (snapshot.matches("exactReview") && context.candidate) {
      return (
        <>
          <ConversationWorkspace
            question={question}
            totalQuestions={assignment.questions.length}
            turns={context.guidedTurns}
            message={guidedDraft}
            candidateText={context.candidate.text}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={setGuidedDraft}
            onSendMessage={sendGuidedTurn}
            onCandidateChange={(value) =>
              actor.send({ type: "CANDIDATE_CHANGED", value })
            }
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
                isHearing={isHearing}
                error={isVoiceInlineError ? null : context.error}
                onHear={hearExact}
                onChangeAnswer={() => actor.send({ type: "CHANGE_ANSWER" })}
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
            turns={context.guidedTurns}
            message={guidedDraft}
            candidateText={context.candidate?.text ?? answer.text}
            voiceState={context.voiceState}
            captureState={context.captureState}
            muted={context.muted}
            onMessageChange={setGuidedDraft}
            onSendMessage={sendGuidedTurn}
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
          confirmedAnswers={context.confirmedAnswers}
          onEdit={(questionId) => {
            void editAnswer(questionId, true);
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
          onReviewAnswers={() => actor.send({ type: "REVIEW_ANSWERS" })}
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
      : "Start"
    : snapshot.matches("worksheetReview")
      ? `${answeredCount} of ${assignment.questions.length} answered`
      : isQuestionSetup
        ? "Check questions"
        : snapshot.matches("exporting") ||
            snapshot.matches("exportFailed") ||
            snapshot.matches("exportComplete")
          ? "Completed PDF"
          : `Question ${question?.index ?? 1} of ${assignment.questions.length}`;

  return (
    <main className="v2-app-shell">
      <header className="v2-topbar">
        <Brand />
        <span className="v2-topbar-title">
          {assignment?.title ?? "New worksheet"}
        </span>
        <span className="v2-topbar-progress" role="status">
          {progress}
        </span>
        {assignment &&
        !snapshot.matches("worksheetReview") &&
        !snapshot.matches("confirming") &&
        !isQuestionSetup ? (
          <Link
            className="v2-topbar-action"
            to={`/app/${assignment.id}/review${runtimeSearch}`}
            onClick={() => actor.send({ type: "OPEN_WORKSHEET_REVIEW" })}
          >
            Review answers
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
            {taskContent}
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
                  {activeAnswer?.placement === "appendix"
                    ? "Answer on an attached page"
                    : activeAnswer && !showsCompletedPreview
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
                  usesRealApi && assignment && question
                    ? `/api/v2/assignments/${encodeURIComponent(assignment.id)}/pages/${question.pageNumber}/context?question_id=${encodeURIComponent(question.id)}${showsCompletedPreview ? "&preview=confirmed" : ""}`
                    : `/api/v2/fixtures/biology/page-context?question_id=${encodeURIComponent(question?.id ?? "q_01")}${showsCompletedPreview ? "&preview=confirmed" : ""}`
                }
              />
            </Suspense>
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
