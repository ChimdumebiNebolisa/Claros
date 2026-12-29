import type { components } from "./generated";
import type {
  Assignment,
  Candidate,
  ConfirmedAnswer,
  ExportResult,
  RecoverableError,
  ReviewSnapshot,
  QuestionSetup,
} from "../domain/contracts";

type ApiSchemas = components["schemas"];
export type ApiAssignment = ApiSchemas["AssignmentResponse"];
export type ApiCandidate = ApiSchemas["Candidate"];
export type ApiCandidateRequest = ApiSchemas["CandidateRequest"];
export type ApiReview = ApiSchemas["ReviewResponse"];
export type ApiConfirmation = ApiSchemas["ConfirmResponse"];
export type ApiRevision = ApiSchemas["BeginRevisionResponse"];
export type ApiExport = ApiSchemas["ExportResponse"];
export type ApiRephrase = ApiSchemas["RephraseResponse"];
export type ApiRealtimeCredential = ApiSchemas["RealtimeCredentialResponse"];
export type TutorState = ApiSchemas["TutorState"];
export type TutorTurn = ApiSchemas["TutorTurn"];
export type TutorTurnResult = ApiSchemas["TutorTurnResult"];
export type ApiQuestionSetup = ApiSchemas["QuestionSetupResponse"];
export type ApiQuestionBlocks = ApiSchemas["QuestionBlocksResponse"];
export type ApiQuestionSelectionPreview =
  ApiSchemas["QuestionSelectionPreviewResponse"];
export type ApiQuestionSetupOperation =
  ApiSchemas["QuestionSetupMutationRequest"]["operation"];

export class ClarosApiError extends Error {
  readonly detail: RecoverableError;
  readonly version?: number;
  readonly status: number;

  constructor(
    detail: RecoverableError,
    status: number,
    version?: number | null,
  ) {
    super(detail.message);
    this.name = "ClarosApiError";
    this.detail = detail;
    this.status = status;
    this.version = version ?? undefined;
  }
}

const fallbackError: RecoverableError = {
  code: "request_failed",
  message: "Claros could not complete that action. Try again.",
  recoverable: true,
};

const assignmentPath = (id: string) =>
  `/api/v2/assignments/${encodeURIComponent(id)}`;
const questionPath = (id: string, question: string) =>
  `${assignmentPath(id)}/questions/${encodeURIComponent(question)}`;
export const tutorState = (id: string) =>
  requestJson<TutorState>(`${assignmentPath(id)}/tutor-state`);
export const activateTutor = (
  id: string,
  q: string,
  body: ApiSchemas["TutorActivation"],
) =>
  requestJson<TutorState>(`${questionPath(id, q)}/tutor-context`, {
    method: "POST",
    body: JSON.stringify(body),
  });
export const cancelTutor = (
  id: string,
  q: string,
  body: ApiSchemas["TutorCancel"],
) =>
  requestJson<TutorState>(`${questionPath(id, q)}/tutor-context/cancel`, {
    method: "POST",
    body: JSON.stringify(body),
    keepalive: true,
  });
export const endTutorSession = (id: string, body: ApiSchemas["EndSession"]) =>
  requestJson<TutorState>(`${assignmentPath(id)}/tutor-session/end`, {
    method: "POST",
    body: JSON.stringify(body),
  });
export const submitTutorTurn = (
  id: string,
  q: string,
  body: TutorTurn,
  signal: AbortSignal,
) =>
  requestJson<TutorTurnResult>(`${questionPath(id, q)}/tutor-turns`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });

async function requestJson<T>(
  input: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers:
        init.body instanceof FormData
          ? init.headers
          : { "content-type": "application/json", ...init.headers },
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "AbortError"
    ) {
      throw error;
    }
    throw new ClarosApiError(fallbackError, 0);
  }

  const payload = (await response.json().catch(() => null)) as
    T | ApiSchemas["ErrorEnvelope"] | null;
  if (!response.ok) {
    if (
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      payload.error
    ) {
      throw new ClarosApiError(payload.error, response.status, payload.version);
    }
    throw new ClarosApiError(fallbackError, response.status);
  }
  // A truncated successful response is ambiguous, like losing the connection.
  // Only idempotent, receipt-bound commands opt into exact-payload recovery.
  if (payload === null) throw new ClarosApiError(fallbackError, 0);
  return payload as T;
}

export const toRecoverableError = (error: unknown): RecoverableError =>
  error instanceof ClarosApiError ? error.detail : fallbackError;

export const mapCandidate = (candidate: ApiCandidate): Candidate => ({
  id: candidate.candidate_id,
  version: candidate.candidate_version,
  questionId: candidate.question_id,
  text: candidate.text,
  origin: candidate.origin,
  provenance: candidate.provenance,
});

const mapConfirmedAnswer = (
  answer: ApiSchemas["ConfirmedAnswer"],
): ConfirmedAnswer => ({
  questionId: answer.question_id,
  revision: answer.revision,
  text: answer.exact_text,
  origin: answer.origin,
  provenance: answer.provenance,
  confirmationId: answer.confirmation_id ?? undefined,
  candidateId: answer.candidate_id,
  candidateVersion: answer.candidate_version,
  placement: answer.placement,
});

export type HydratedAssignment = {
  assignment: Assignment;
  confirmedAnswers: Readonly<Record<string, ConfirmedAnswer>>;
  activeQuestionIndex: number;
  candidate: Candidate | null;
  drafts: readonly Candidate[];
  status: ApiAssignment["status"];
};

export function mapAssignment(payload: ApiAssignment): HydratedAssignment {
  if (payload.status !== "ready" || payload.source.page_count == null) {
    throw new ClarosApiError(
      {
        code: "invalid_assignment_state",
        message: "This worksheet is not ready to answer yet.",
        recoverable: true,
      },
      409,
      payload.version,
    );
  }
  const confirmedAnswers: Record<string, ConfirmedAnswer> = {};
  const drafts: Candidate[] = [];
  const questionPayloads = payload.questions ?? [];
  const questions = questionPayloads.map((question) => {
    if (question.confirmed_answer) {
      confirmedAnswers[question.question_id] = mapConfirmedAnswer(
        question.confirmed_answer,
      );
      if (
        question.revision_pending ||
        (question.candidate &&
          question.candidate.candidate_id !==
            question.confirmed_answer.candidate_id)
      )
        confirmedAnswers[question.question_id].pending = true;
    }
    if (
      question.candidate?.question_id === question.question_id &&
      (!question.confirmed_answer ||
        confirmedAnswers[question.question_id]?.pending)
    ) {
      drafts.push(mapCandidate(question.candidate));
    }
    return {
      id: question.question_id,
      index: question.index,
      prompt: question.prompt,
      instruction: question.instruction ?? "",
      pageNumber: question.page_number,
      placement:
        question.placement_capability === "inline_possible"
          ? ("inline" as const)
          : ("appendix" as const),
    };
  });
  let activeQuestionIndex = questionPayloads.findIndex((question) =>
    drafts.some((d) => d.questionId === question.question_id),
  );
  if (activeQuestionIndex < 0) {
    activeQuestionIndex = questionPayloads.findIndex(
      (question) => !question.confirmed_answer,
    );
  }
  if (activeQuestionIndex < 0) activeQuestionIndex = 0;
  const activeQuestionPayload = questionPayloads[activeQuestionIndex];

  return {
    assignment: {
      id: payload.assignment_id,
      version: payload.version,
      title: payload.title,
      filename: payload.source.filename,
      pageCount: payload.source.page_count,
      questions,
      warnings: payload.warnings?.map((warning) => warning.message) ?? [],
    },
    confirmedAnswers,
    activeQuestionIndex,
    candidate:
      drafts.find(
        (draft) => draft.questionId === activeQuestionPayload?.question_id,
      ) ?? null,
    drafts,
    status: payload.status,
  };
}

export async function createAssignment(input: {
  file?: File;
  sampleId?: string;
}): Promise<ApiAssignment> {
  const form = new FormData();
  if (input.file) form.set("file", input.file, input.file.name);
  if (input.sampleId) form.set("sample_id", input.sampleId);
  return requestJson<ApiAssignment>("/api/v2/assignments", {
    method: "POST",
    body: form,
  });
}

export const getAssignment = (assignmentId: string, signal?: AbortSignal) =>
  requestJson<ApiAssignment>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}`,
    { signal },
  );

export const getQuestionSetup = (assignmentId: string, signal?: AbortSignal) =>
  requestJson<ApiQuestionSetup>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/question-setup`,
    { signal },
  );

export function mapQuestionSetup(payload: ApiQuestionSetup): QuestionSetup {
  return {
    version: payload.version,
    verified: payload.verified,
    provenance: payload.provenance,
    sourceUrl: payload.source_url,
    pages: payload.pages.map((page) => ({
      pageNumber: page.page_number,
      widthMpt: page.width_mpt,
      heightMpt: page.height_mpt,
    })),
    questions: payload.questions.map((question) => ({
      id: question.question_id,
      index: question.index,
      prompt: question.prompt,
      instruction: question.instruction ?? "",
      pageNumber: question.page_number,
      placement:
        question.placement_capability === "inline_possible"
          ? ("inline" as const)
          : ("appendix" as const),
      regions: question.prompt_regions.map((region) => ({
        xMpt: region.x_mpt,
        yMpt: region.y_mpt,
        widthMpt: region.width_mpt,
        heightMpt: region.height_mpt,
      })),
    })),
  };
}

export const getQuestionBlocks = (
  assignmentId: string,
  pageNumber: number,
  signal?: AbortSignal,
) =>
  requestJson<ApiQuestionBlocks>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/pages/${pageNumber}/question-blocks`,
    { signal },
  );

export const previewQuestionSelection = (
  assignmentId: string,
  body: ApiSchemas["QuestionSelectionPreviewRequest"],
  signal?: AbortSignal,
) =>
  requestJson<ApiQuestionSelectionPreview>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/question-setup/selection-preview`,
    { method: "POST", body: JSON.stringify(body), signal },
  );

export const mutateQuestionSetup = (
  assignmentId: string,
  body: ApiSchemas["QuestionSetupMutationRequest"],
) =>
  requestJson<ApiQuestionSetup>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/question-setup`,
    { method: "PATCH", body: JSON.stringify(body) },
  );

export async function clearDraft(
  assignmentId: string,
  questionId: string,
  body: ApiSchemas["ClearDraftRequest"],
) {
  const result = await requestJson<ApiSchemas["ClearDraftResponse"]>(
    `${questionPath(assignmentId, questionId)}/clear-draft`,
    { method: "POST", body: JSON.stringify(body) },
  );
  if (
    result.question_id !== questionId ||
    result.version !== body.assignment_version + 1
  )
    throw new ClarosApiError(fallbackError, 409);
  return result.version;
}

export async function createCandidate(
  assignmentId: string,
  questionId: string,
  body: ApiCandidateRequest,
): Promise<{ version: number; candidate: Candidate }> {
  const payload = await requestJson<ApiSchemas["CandidateResponse"]>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/questions/${encodeURIComponent(questionId)}/candidates`,
    { method: "POST", body: JSON.stringify(body) },
  );
  return {
    version: payload.version,
    candidate: mapCandidate(payload.candidate),
  };
}

export const issueRealtimeCredential = (
  body: ApiSchemas["RealtimeCredentialRequest"],
  signal: AbortSignal,
) =>
  requestJson<ApiRealtimeCredential>("/api/v2/realtime/client-secret", {
    signal,
    method: "POST",
    body: JSON.stringify(body),
  });

export async function createReview(
  assignmentId: string,
  questionId: string,
  body: ApiSchemas["ReviewRequest"],
): Promise<{ version: number; candidate: Candidate; review: ReviewSnapshot }> {
  const payload = await requestJson<ApiReview>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/questions/${encodeURIComponent(questionId)}/review`,
    { method: "POST", body: JSON.stringify(body) },
  );
  const candidate = mapCandidate(payload.candidate);
  return {
    version: payload.version,
    candidate,
    review: {
      token: payload.review_token,
      expiresAt: payload.expires_at,
      questionId: payload.question_id,
      candidateId: candidate.id,
      candidateVersion: candidate.version,
      exactText: candidate.text,
      placement: payload.placement,
      assignmentVersion: payload.version,
    },
  };
}

export async function confirmAnswer(
  assignmentId: string,
  questionId: string,
  body: ApiSchemas["ConfirmRequest"],
): Promise<{ version: number; answer: ConfirmedAnswer }> {
  const submit = () =>
    requestJson<ApiConfirmation>(
      `/api/v2/assignments/${encodeURIComponent(assignmentId)}/questions/${encodeURIComponent(questionId)}/confirm`,
      { method: "POST", body: JSON.stringify(body) },
    );
  // A lost response may hide a successful approval. Reuse the very same
  // review token and version so the server can return its original receipt.
  const payload = await submit().catch(async (error: unknown) => {
    if (
      !(error instanceof ClarosApiError) ||
      (error.status !== 0 && error.status < 500)
    )
      throw error;
    try {
      return await submit();
    } catch {
      throw new ClarosApiError(
        {
          code: "confirmation_uncertain",
          message:
            "Claros couldn’t check whether this answer was added. Reload to check the saved answer before editing or exporting.",
          recoverable: true,
        },
        0,
      );
    }
  });
  if (
    payload.confirmed_answer.question_id !== questionId ||
    payload.confirmed_answer.candidate_id !== body.candidate_id ||
    payload.confirmed_answer.candidate_version !== body.candidate_version ||
    payload.version <= body.assignment_version
  ) {
    throw new ClarosApiError(
      {
        code: "confirmation_mismatch",
        message:
          "Reload to check the saved answer. The confirmation didn’t match this review.",
        recoverable: true,
      },
      409,
    );
  }
  return {
    version: payload.version,
    answer: mapConfirmedAnswer(payload.confirmed_answer),
  };
}

export const beginRevision = (
  assignmentId: string,
  questionId: string,
  assignmentVersion: number,
  context_epoch?: string,
) =>
  requestJson<ApiRevision>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/questions/${encodeURIComponent(questionId)}/answer`,
    {
      method: "PATCH",
      body: JSON.stringify({
        assignment_version: assignmentVersion,
        context_epoch,
      }),
    },
  );

const sizeLabel = (sizeBytes: number | null | undefined) =>
  sizeBytes
    ? new Intl.NumberFormat(undefined, {
        style: "unit",
        unit: sizeBytes >= 1024 * 1024 ? "megabyte" : "kilobyte",
        maximumFractionDigits: 1,
      }).format(sizeBytes / (sizeBytes >= 1024 * 1024 ? 1024 * 1024 : 1024))
    : "PDF";

export const mapExport = (
  payload: ApiExport,
  assignmentId: string,
): ExportResult => ({
  id: payload.export_id,
  earlierVersion:
    payload.assignment_version < payload.version
      ? payload.assignment_version
      : undefined,
  filename: payload.filename,
  sizeLabel: sizeLabel(payload.size_bytes),
  downloadUrl: `/api/v2/assignments/${encodeURIComponent(assignmentId)}/exports/${encodeURIComponent(payload.export_id)}/download`,
});

export type MappedExportState =
  | {
      kind: "creating";
      exportId: string;
      version: number;
    }
  | {
      kind: "failed";
      exportId: string;
      version: number;
      error: RecoverableError;
    }
  | {
      kind: "complete";
      version: number;
      result: ExportResult;
    };

export function mapExportState(
  payload: ApiExport,
  assignmentId: string,
): MappedExportState {
  if (payload.status === "complete") {
    return {
      kind: "complete",
      version: payload.version,
      result: mapExport(payload, assignmentId),
    };
  }
  if (payload.status === "failed") {
    return {
      kind: "failed",
      exportId: payload.export_id,
      version: payload.version,
      error: payload.failure ?? {
        code: "export_failed",
        message: "The completed PDF could not be prepared. Try again.",
        recoverable: true,
      },
    };
  }
  return {
    kind: "creating",
    exportId: payload.export_id,
    version: payload.version,
  };
}

export const createExport = (
  assignmentId: string,
  assignmentVersion: number,
  idempotencyKey: string,
  context_epoch?: string,
  retain_confirmation_ids?: string[],
) =>
  requestJson<ApiExport>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/exports`,
    {
      method: "POST",
      body: JSON.stringify({
        assignment_version: assignmentVersion,
        idempotency_key: idempotencyKey,
        context_epoch,
        retain_confirmation_ids,
      }),
    },
  );

export const getExport = (
  assignmentId: string,
  exportId: string,
  signal?: AbortSignal,
) =>
  requestJson<ApiExport>(
    `/api/v2/assignments/${encodeURIComponent(assignmentId)}/exports/${encodeURIComponent(exportId)}`,
    { signal },
  );

export function openTutorSpeech(
  id: string,
  q: string,
  reply: TutorTurnResult,
  signal: AbortSignal,
) {
  const body: ApiSchemas["TutorSpeech"] = {
    assignment_version: reply.assignment_version,
    context_epoch: reply.context_epoch,
    tutor_revision: reply.tutor_revision,
    turn_id: reply.turn_id,
    released_text: reply.released_text!,
    speech_receipt: reply.speech_receipt!,
  };
  return fetch(`${questionPath(id, q)}/tutor-speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    body: JSON.stringify(body),
    signal,
  });
}

export async function* streamTutorSpeech(response: Response) {
  if (!response.ok || !response.body) throw Error("Speech unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error("Incomplete speech");
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop()!;
      if (pending.length > 524288) throw Error("Invalid audio");
      for (const line of lines) {
        const item: unknown = JSON.parse(line);
        if (item === true) return;
        if (typeof item !== "string" || !item || item.length > 524288)
          throw Error("Invalid audio");
        const data = atob(item);
        if (data.length % 2) throw Error("Invalid samples");
        yield Uint8Array.from(data, (c) => c.charCodeAt(0));
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
