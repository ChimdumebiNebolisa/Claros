import {
  activateTutor,
  cancelTutor,
  ClarosApiError,
  endTutorSession,
  openTutorSpeech,
  submitTutorTurn,
  tutorState,
  type ApiCandidate,
  type TutorState,
  type TutorTurn,
  type TutorTurnResult,
} from "./client";
import { reviewedLine } from "../realtime/reviewed-voice";

export class StaleContext extends Error {}

type RecoverDraft = (candidate: ApiCandidate, version: number) => boolean;

export type LiveDelivery = {
  controller: AbortController;
  ready: () => boolean;
  // Undefined means no dispatch. Null means a failed dispatch, never retry it.
  response?: Response | null;
};
export class UnreconciledTurn extends StaleContext {
  constructor(reason: TutorTurnResult["reconciliation"]) {
    const problem =
      reason === "reserved"
        ? "That message was still being processed."
        : reason === "committed"
          ? "The server handled that message, but its reply can’t be replayed."
          : reason === "canceled"
            ? "That message was canceled."
            : reason === "expired"
              ? "That message expired."
              : "Claros couldn’t verify what happened to that message.";
    super(
      problem +
        " Copy any unsaved words and reload to check your draft. Nothing will be sent again automatically.",
    );
  }
}

// One volatile receipt chain per mounted assignment. Never serialize this
// object: learner text may only accompany a later authenticated turn.
export class TutorSession {
  private state?: TutorState;
  private pending?: {
    turn: TutorTurn;
    controller: AbortController;
    recoverDraft?: RecoverDraft;
  };
  private reconciliation?: Promise<void>;
  private receipts: NonNullable<TutorTurn["verified_student_history"]> = [];
  private switching: Promise<void> = Promise.resolve();
  private serial = 0;
  private stale = false;
  private missingHistory = false;
  constructor(
    readonly id: string,
    private notify: (state: TutorState) => void,
  ) {}
  get epoch() {
    return this.state?.context_epoch;
  }
  get busy() {
    return Boolean(this.pending || this.reconciliation);
  }
  get reconciling() {
    return this.reconciliation;
  }
  private adopt(state: TutorState) {
    this.state = state;
    this.notify(
      this.missingHistory ? { ...state, history_incomplete: true } : state,
    );
    return state;
  }
  private reject(): never {
    this.stale = true;
    throw new StaleContext();
  }
  private enqueue<T>(task: () => Promise<T>) {
    const result = this.switching.then(task);
    this.switching = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async check(version: number, q: string) {
    await this.switching;
    const epoch = this.epoch;
    const state = await tutorState(this.id);
    if (
      epoch !== this.epoch ||
      state.tutor_revision < (this.state?.tutor_revision ?? 0)
    ) {
      throw new DOMException("Superseded", "AbortError");
    }
    if (
      this.stale ||
      state.assignment_version !== version ||
      state.context_epoch !== this.epoch ||
      state.question_id !== q
    )
      return this.reject();
    return this.adopt(state);
  }
  activate(version: number, q: string, reclaim = false) {
    return this.enqueue(async () => {
      if (this.stale && !reclaim) return this.reject();
      if (this.state?.question_id === q && !reclaim) return this.state;
      const current = await tutorState(this.id);
      if (
        current.assignment_version !== version ||
        (!reclaim && this.state && this.epoch !== current.context_epoch)
      )
        return this.reject();
      const next = await activateTutor(this.id, q, {
        assignment_version: version,
        expected_tutor_revision: current.tutor_revision,
      });
      if (
        next.question_id !== q ||
        next.assignment_version !== version ||
        !next.context_epoch
      )
        return this.reject();
      this.stale = false;
      return this.adopt(next);
    });
  }
  cancel(version: number, reviewToken?: string) {
    this.serial++;
    const pending = this.pending;
    this.pending = undefined;
    pending?.controller.abort();
    const active = this.state;
    if (!active?.question_id || !(pending || reviewToken))
      return this.switching;
    const task = this.enqueue(async () => {
      const q = active.question_id!;
      const cancel = (turn_id: string | null) =>
        cancelTutor(this.id, q, {
          assignment_version: version,
          context_epoch: active.context_epoch,
          turn_id,
          review_token: reviewToken,
        });
      let next: TutorState;
      try {
        next = await cancel(pending?.turn.turn_id ?? null);
      } catch (error) {
        const turn = pending?.turn;
        if (
          !(error instanceof ClarosApiError) ||
          error.status !== 409 ||
          error.detail.code !== "tutor_context_conflict" ||
          reviewToken ||
          !turn ||
          turn.assignment_version !== version ||
          turn.context_epoch !== active.context_epoch
        )
          throw error;

        next = await tutorState(this.id);
        const advanced = next.assignment_version !== version;
        if (
          (advanced &&
            (!pending.recoverDraft ||
              next.assignment_version !== version + 1 ||
              next.pending_turn_id ||
              next.latest_turn_id !== turn.turn_id)) ||
          next.question_id !== q ||
          next.context_epoch !== active.context_epoch ||
          next.policy !== active.policy ||
          next.tutor_revision < active.tutor_revision
        )
          return this.reject();
        if (next.pending_turn_id === turn.turn_id) {
          // The request arrived between the cancel and the state check.
          next = await cancel(turn.turn_id);
        } else if (
          !next.pending_turn_id &&
          next.tutor_revision === turn.expected_tutor_revision &&
          next.latest_turn_id === active.latest_turn_id
        ) {
          // Cancel arrived first. Advance the unchanged context revision so
          // a delayed request cannot reserve the turn after we move on.
          next = await cancel(null);
        } else {
          if (next.pending_turn_id || next.latest_turn_id !== turn.turn_id)
            return this.reject();
          // The exact request can recover its receipt and saved draft, never audio.
          const replay = await submitTutorTurn(
            this.id,
            q,
            turn,
            new AbortController().signal,
          );
          if (
            replay.status !== "duplicate" ||
            !["committed", "unrecoverable"].includes(
              replay.reconciliation ?? "",
            ) ||
            replay.turn_id !== turn.turn_id ||
            replay.latest_turn_id !== turn.turn_id ||
            replay.context_epoch !== next.context_epoch ||
            replay.question_id !== q ||
            replay.assignment_version !== next.assignment_version ||
            replay.policy !== next.policy ||
            replay.tutor_revision !== next.tutor_revision ||
            replay.pending_turn_id ||
            !replay.event_id ||
            !replay.receipt
          )
            return this.reject();
          if (advanced) {
            if (
              replay.candidate?.question_id !== q ||
              !pending.recoverDraft?.(replay.candidate, next.assignment_version)
            )
              return this.reject();
            version = next.assignment_version;
          }
          this.remember(replay, turn.final_text);
        }
      }
      if (
        next.context_epoch !== active.context_epoch ||
        next.question_id !== q ||
        next.assignment_version !== version
      )
        return this.reject();
      this.adopt(next);
    });
    this.reconciliation = task;
    return task.finally(() => {
      if (this.reconciliation === task) this.reconciliation = undefined;
    });
  }
  async end(version: number, q: string) {
    const active = await this.activate(version, q);
    await endTutorSession(this.id, {
      assignment_version: version,
      context_epoch: active.context_epoch,
      confirm: true,
    });
    this.receipts = [];
    this.state = undefined;
    this.stale = true;
  }
  private remember(result: TutorTurnResult, text: string) {
    if (this.receipts.some((entry) => entry.event_id === result.event_id))
      return;
    if (result.receipt && result.event_id) {
      this.receipts = [
        ...this.receipts.slice(-510),
        { event_id: result.event_id, receipt: result.receipt, text },
      ];
      let bytes = 0;
      const encoder = new TextEncoder();
      for (let i = this.receipts.length - 1; i >= 0; i--) {
        bytes += encoder.encode(this.receipts[i].text).length;
        if (bytes > 65536) {
          this.receipts = this.receipts.slice(i + 1);
          break;
        }
      }
    }
  }
  async send(
    version: number,
    q: string,
    text: string,
    modality: TutorTurn["modality"],
    intent: TutorTurn["explicit_intent"],
    uncertain = false,
    delivery?: LiveDelivery,
    recoverDraft?: RecoverDraft,
    liveAck = false,
  ) {
    if (delivery?.response !== undefined)
      throw new Error("Speech already dispatched");
    const serial = ++this.serial;
    const context = await this.activate(version, q);
    // The turn endpoint checks this epoch, revision, document and question
    // atomically before reserving work. A new draft still needs a refresh.
    const active =
      modality === "voice_final" &&
      context.assignment_version === version &&
      !context.pending_turn_id
        ? context
        : await this.check(version, q);
    if (this.serial !== serial || this.pending)
      throw new DOMException("Canceled", "AbortError");
    if (active.pending_turn_id) {
      this.stale = true;
      throw new UnreconciledTurn("reserved");
    }
    const controller = new AbortController();
    const turn: TutorTurn = {
      assignment_version: version,
      context_epoch: active.context_epoch,
      expected_tutor_revision: active.tutor_revision,
      turn_id: crypto.randomUUID(),
      final_text: text,
      modality,
      uncertain,
      explicit_intent: intent,
      ...(liveAck ? { live_ack: true as const } : {}),
      verified_student_history: this.receipts,
    };
    this.pending = { controller, turn, recoverDraft };
    try {
      let result: TutorTurnResult;
      try {
        result = await submitTutorTurn(this.id, q, turn, controller.signal);
      } catch (e) {
        if (
          !(e instanceof ClarosApiError) ||
          (e.status !== 0 && e.status < 500) ||
          controller.signal.aborted
        )
          throw e;
        // A lost response may have committed. Reconcile this exact ID once.
        result = await submitTutorTurn(this.id, q, turn, controller.signal);
      }
      if (serial !== this.serial)
        throw new DOMException("Canceled", "AbortError");
      if (
        result.turn_id !== turn.turn_id ||
        result.context_epoch !== active.context_epoch ||
        result.question_id !== q
      )
        return this.reject();
      if (result.status === "stale" || result.status === "duplicate") {
        if (
          result.status === "duplicate" &&
          (result.reconciliation === "committed" ||
            result.reconciliation === "unrecoverable") &&
          result.latest_turn_id === turn.turn_id
        ) {
          // Preserve the verified learner event for future turns. The old
          // reply and action are never dispatched, even if text is present.
          const current = await this.check(result.assignment_version, q);
          if (this.serial !== serial)
            throw new DOMException("Canceled", "AbortError");
          if (
            current.latest_turn_id === turn.turn_id &&
            current.tutor_revision === result.tutor_revision &&
            current.policy === result.policy
          )
            this.remember(result, text);
        }
        this.stale = true;
        throw new UnreconciledTurn(result.reconciliation);
      }
      if (
        !["released", "clarify", "recovery", "blocked"].includes(
          result.status,
        ) ||
        typeof result.released_text !== "string" ||
        ![
          "respond",
          "compose",
          "edit",
          "suggest",
          "rephrase",
          "navigate",
          "stop",
          "focus_answer",
          "focus_message",
          "readback",
          "review",
        ].includes(result.action) ||
        (result.status !== "released" && result.action !== "respond") ||
        ["compose", "edit"].includes(result.action) !==
          Boolean(result.candidate) ||
        (result.action === "rephrase" && !result.rephrase) ||
        (result.action === "suggest" && !result.candidate_text?.trim()) ||
        (result.action === "navigate" && !result.target_question_id) ||
        (result.candidate &&
          (result.candidate.question_id !== q ||
            result.candidate_text !== result.candidate.text ||
            !["compose", "edit"].includes(result.action))) ||
        (result.rephrase &&
          (result.action !== "rephrase" ||
            result.rephrase.suggestion.question_id !== q ||
            result.rephrase.version !== result.assignment_version))
      )
        return this.reject();
      let current: TutorState | undefined;
      // The speech endpoint re-reads owner, version, revision, policy, latest
      // event and the signed release before sending its 200 headers. Use that
      // live check for display too, without waiting for the first audio chunk.
      if (
        delivery &&
        modality === "voice_final" &&
        result.action === "respond" &&
        result.status === "released" &&
        result.speech_receipt &&
        result.released_text &&
        !reviewedLine(result) &&
        result.assignment_version === version &&
        result.policy === "active" &&
        result.latest_turn_id === turn.turn_id &&
        !result.pending_turn_id &&
        !this.stale &&
        !delivery.controller.signal.aborted &&
        delivery.ready()
      ) {
        const abort = () => delivery.controller.abort();
        controller.signal.addEventListener("abort", abort, { once: true });
        const timer = setTimeout(abort, 6500);
        delivery.response = null;
        try {
          const response = await openTutorSpeech(
            this.id,
            q,
            result,
            delivery.controller.signal,
          ).catch(() => undefined);
          if (serial !== this.serial)
            throw new DOMException("Canceled", "AbortError");
          if (response?.status === 409 || response?.status === 404)
            return this.reject();
          if (
            response?.status === 200 &&
            response.body &&
            response.headers.get("content-type")?.split(";")[0] ===
              "application/x-ndjson" &&
            !delivery.controller.signal.aborted
          ) {
            if (
              this.stale ||
              this.epoch !== active.context_epoch ||
              result.tutor_revision < (this.state?.tutor_revision ?? 0)
            )
              return this.reject();
            delivery.response = response;
            current = this.adopt({
              ...active,
              tutor_revision: result.tutor_revision,
              latest_turn_id: result.turn_id,
              generation_available: result.generation_available,
              voice_available: result.voice_available,
              history_incomplete: result.history_incomplete,
            });
          }
        } finally {
          clearTimeout(timer);
          controller.signal.removeEventListener("abort", abort);
          if (!delivery.response) abort();
        }
      }
      current ??= await this.check(result.assignment_version, q);
      if (serial !== this.serial)
        throw new DOMException("Canceled", "AbortError");
      if (
        current.tutor_revision !== result.tutor_revision ||
        (current.latest_turn_id !== turn.turn_id &&
          result.reconciliation !== "exhausted") ||
        current.policy !== result.policy
      )
        return this.reject();
      if (result.history_incomplete) {
        this.missingHistory = true;
        this.adopt(current);
      }
      this.remember(result, text);
      return result;
    } finally {
      if (this.pending?.controller === controller) this.pending = undefined;
    }
  }
}
