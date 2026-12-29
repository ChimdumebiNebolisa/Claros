import { describe, expect, it, vi } from "vitest";
import {
  clearDraft,
  confirmAnswer,
  mapAssignment,
  mapExportState,
  type ApiAssignment,
  type ApiExport,
} from "../src/v2/api/client";

import { TutorSession, UnreconciledTurn } from "../src/v2/api/tutor-session";
const createdAt = "2026-09-04T12:00:00Z";

function assignmentPayload(): ApiAssignment {
  return {
    assignment_id: "asgn_test",
    version: 7,
    status: "ready",
    title: "Dynamic worksheet",
    source: {
      filename: "dynamic.pdf",
      size_bytes: 2048,
      sha256: "a".repeat(64),
      page_count: 2,
    },
    question_count: 2,
    placement_summary: { inline_possible: 1, appendix_only: 1 },
    warnings: [
      {
        code: "appendix_conservative",
        message: "One answer will use an attached answer page.",
      },
    ],
    questions: [
      {
        question_id: "q_01",
        index: 1,
        prompt: "First question?",
        instruction: null,
        page_number: 1,
        revision_pending: false,
        placement_capability: "inline_possible",
        candidate: null,
        wording_comparison: null,
        confirmed_answer: {
          question_id: "q_01",
          revision: 1,
          candidate_id: "cand_01",
          candidate_version: 1,
          exact_text: "Confirmed exact text.",
          origin: "student_verbatim",
          attribution: "Your words",
          provenance: "learner_provided",
          placement: "inline",
          confirmed_at: createdAt,
        },
      },
      {
        question_id: "q_02",
        index: 2,
        prompt: "Second question?",
        instruction: "Use one sentence.",
        page_number: 2,
        revision_pending: false,
        placement_capability: "appendix_only",
        candidate: {
          candidate_id: "cand_02",
          candidate_version: 3,
          question_id: "q_02",
          text: "  Café \u2014 植物  ",
          origin: "student_edited",
          attribution: "Your words",
          provenance: "learner_provided",
          created_at: createdAt,
        },
        wording_comparison: null,
        confirmed_answer: null,
      },
    ],
  };
}

describe("Gate 3 generated API mapping", () => {
  it.each([
    { question_id: "q_other", version: 8 },
    { question_id: "q_01", version: 9 },
  ])("rejects a mismatched draft deletion receipt %o", async (receipt) => {
    vi.stubGlobal("fetch", async () => Response.json(receipt));
    try {
      await expect(
        clearDraft("asgn_test", "q_01", {
          assignment_version: 7,
          candidate_id: "saved",
          candidate_version: 1,
        }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["current", "stale", "muted", "offline", "canceled"])(
    "checks a live voice delivery once before display (%s)",
    async (mode) => {
      const state = {
        assignment_version: 2,
        context_epoch: "context",
        question_id: "q_1",
        tutor_revision: 1,
        pending_turn_id: null,
        latest_turn_id: "",
        policy: "active",
      };
      const operations: string[] = [];
      const session = new TutorSession("asgn_1", vi.fn());
      const delivery = {
        controller: new AbortController(),
        ready: () => mode !== "muted",
        response: undefined as Response | null | undefined,
      };
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
        operations.push(path.split("/").at(-1)!);
        if (path.endsWith("/tutor-turns")) {
          state.latest_turn_id = JSON.parse(String(init.body)).turn_id;
          state.tutor_revision += 2;
          return Response.json({
            ...state,
            status: "released",
            action: "respond",
            turn_id: state.latest_turn_id,
            released_text: "Try a comparison.",
            speech_receipt: "proof",
          });
        }
        if (path.endsWith("/tutor-speech")) {
          expect(JSON.parse(String(init.body))).toEqual({
            context_epoch: "context",
            assignment_version: 2,
            tutor_revision: 3,
            turn_id: state.latest_turn_id,
            released_text: "Try a comparison.",
            speech_receipt: "proof",
          });
          if (mode === "stale") return new Response(null, { status: 409 });
          if (mode === "offline") throw Error("Disconnected");
          if (mode === "canceled") delivery.controller.abort();
          return new Response("true\n", {
            headers: { "Content-Type": "application/x-ndjson" },
          });
        }
        return Response.json(state);
      });
      try {
        await session.activate(2, "q_1");
        operations.length = 0;
        const send = session.send(
          2,
          "q_1",
          "Help",
          "voice_final",
          "none",
          false,
          delivery,
        );
        if (mode === "stale") await expect(send).rejects.toThrow();
        else expect((await send).released_text).toBe("Try a comparison.");
        expect(operations).toEqual([
          "tutor-turns",
          ...(mode === "muted" ? [] : ["tutor-speech"]),
          ...(["muted", "offline", "canceled"].includes(mode)
            ? ["tutor-state"]
            : []),
        ]);
        expect(Boolean(delivery.response)).toBe(mode === "current");
        if (mode === "offline") expect(delivery.response).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("checks every released voice turn without a redundant preflight on the same draft", async () => {
    const state = {
      assignment_version: 2,
      context_epoch: "context",
      question_id: "q_1",
      tutor_revision: 1,
      pending_turn_id: null,
      latest_turn_id: "",
      policy: "active",
    };
    const operations: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      operations.push(path.split("/").at(-1)!);
      if (!path.endsWith("/tutor-turns")) return Response.json(state);
      const turn = JSON.parse(String(init.body));
      expect(turn.assignment_version).toBe(state.assignment_version);
      expect(turn.context_epoch).toBe(state.context_epoch);
      expect(turn.expected_tutor_revision).toBe(state.tutor_revision);
      state.latest_turn_id = turn.turn_id;
      state.tutor_revision += 2;
      return Response.json({
        ...state,
        status: "released",
        action: "respond",
        turn_id: turn.turn_id,
        released_text: "I can hear you.",
      });
    });
    try {
      const session = new TutorSession("asgn_1", vi.fn());
      await session.activate(2, "q_1");
      operations.length = 0;
      for (let i = 0; i < 7; i++)
        await session.send(2, "q_1", "Hello", "voice_final", "none");
      expect(operations).toEqual(
        Array(7).fill(["tutor-turns", "tutor-state"]).flat(),
      );
      operations.length = 0;
      state.assignment_version++;
      await session.send(3, "q_1", "A new draft", "voice_final", "none");
      expect(operations).toEqual(["tutor-state", "tutor-turns", "tutor-state"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores the first in-progress question without rewriting exact text", () => {
    const restored = mapAssignment(assignmentPayload());

    expect(restored.activeQuestionIndex).toBe(1);
    expect(restored.candidate?.text).toBe("  Café \u2014 植物  ");
    expect(
      restored.assignment.questions.map((question) => question.placement),
    ).toEqual(["inline", "appendix"]);
    expect(restored.confirmedAnswers.q_01.text).toBe("Confirmed exact text.");
    expect(restored.assignment.warnings).toEqual([
      "One answer will use an attached answer page.",
    ]);
  });

  it("C05 C06 preserves approved v1 when a later candidate needs review", () => {
    const payload = assignmentPayload();
    const first = payload.questions![0];
    first.revision_pending = true;
    first.confirmed_answer!.confirmation_id = "approval-1";
    first.candidate = {
      ...payload.questions![1].candidate!,
      question_id: "q_01",
      candidate_id: "draft-2",
      provenance: "mixed",
    };
    const restored = mapAssignment(payload);
    expect(restored.confirmedAnswers.q_01).toMatchObject({
      confirmationId: "approval-1",
      text: "Confirmed exact text.",
      pending: true,
    });
    expect(restored.candidate).toMatchObject({
      id: "draft-2",
      provenance: "mixed",
    });
  });

  it("reconciles an ambiguous confirmation using the identical token and payload", async () => {
    const body = {
      assignment_version: 6,
      context_epoch: "e1",
      review_token: "tok1",
      candidate_id: "cand_01",
      candidate_version: 1,
    };
    const answer = assignmentPayload().questions![0].confirmed_answer!;
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("disconnected"))
      .mockResolvedValueOnce(
        Response.json({
          version: 7,
          confirmed_answer: answer,
          replayed: true,
        }),
      );
    vi.stubGlobal("fetch", request);
    try {
      const result = await confirmAnswer("asgn_test", "q_01", body);
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
      expect(result.answer.text).toBe(answer.exact_text);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    "committed",
    "in transit",
    "other tab",
    "changed worksheet",
    "other turn",
  ])(
    "handles a voice interruption racing the server response (%s)",
    async (outcome) => {
      const state = {
        assignment_version: 3,
        question_id: "q_1",
        context_epoch: "ctx",
        tutor_revision: 1,
        policy: "active",
        pending_turn_id: null,
        latest_turn_id: "",
      };
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string, init: RequestInit) => {
          if (path.endsWith("/cancel")) {
            if (
              outcome === "in transit" &&
              JSON.parse(String(init.body)).turn_id === null
            ) {
              state.tutor_revision++;
              return Response.json(state);
            }
            if (outcome === "other tab") state.context_epoch = "new";
            if (outcome === "changed worksheet") state.assignment_version++;
            if (outcome === "other turn") state.latest_turn_id = "other";
            return Response.json(
              { error: { code: "tutor_context_conflict" } },
              { status: 409 },
            );
          }
          if (!path.endsWith("tutor-turns")) return Response.json(state);
          requests.push(String(init.body));
          state.latest_turn_id = JSON.parse(String(init.body)).turn_id;
          if (requests.length === 1) {
            if (outcome === "in transit") state.latest_turn_id = "";
            else state.tutor_revision += 2;
            return new Promise<Response>((_, reject) => {
              init.signal!.addEventListener("abort", () =>
                reject(new DOMException("Canceled", "AbortError")),
              );
            });
          }
          const duplicate = outcome === "committed" && requests.length === 2;
          if (!duplicate) state.tutor_revision += 2;
          return Response.json({
            ...state,
            turn_id: state.latest_turn_id,
            status: duplicate ? "duplicate" : "released",
            reconciliation: "committed",
            event_id: "e1",
            receipt: "b".repeat(64),
            action: "respond",
            released_text: duplicate ? "Interrupted" : "Next reply",
          });
        }),
      );
      try {
        const session = new TutorSession("asgn_1", vi.fn());
        const first = expect(
          session.send(3, "q_1", "Wait", "voice_final", "none"),
        ).rejects.toMatchObject({ name: "AbortError" });
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        const cancel = session.cancel(3);
        if (outcome === "in transit") {
          await cancel;
          await session.send(3, "q_1", "I mean", "voice_final", "none");
          expect(JSON.parse(requests[1])).toMatchObject({
            expected_tutor_revision: 2,
            verified_student_history: [],
          });
        } else if (outcome === "committed") {
          await cancel;
          expect(requests[1]).toBe(requests[0]);
          const next = await session.send(
            3,
            "q_1",
            "I mean",
            "voice_final",
            "none",
          );
          expect(next.released_text).toBe("Next reply");
          expect(JSON.parse(requests[2]).verified_student_history).toEqual([
            { event_id: "e1", receipt: "b".repeat(64), text: "Wait" },
          ]);
        } else {
          await expect(cancel).rejects.toBeDefined();
          expect(requests).toHaveLength(1);
        }
        await first;
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["voice_final", "current"],
    ["typed", "current"],
    ["voice_final", "different question"],
    ["voice_final", "newer version"],
    ["voice_final", "missing receipt"],
    ["voice_final", "stale editor"],
  ] as const)(
    "reconciles an interrupted %s edit after it committed (%s)",
    async (modality, outcome) => {
      const state = {
        assignment_version: 3,
        question_id: "q_1",
        context_epoch: "ctx",
        tutor_revision: 1,
        policy: "active",
        pending_turn_id: null,
        latest_turn_id: "",
      };
      const candidate = {
        candidate_id: "candidate_1",
        candidate_version: 1,
        question_id: outcome === "different question" ? "q_2" : "q_1",
        text: "My saved answer.",
      };
      const requests: string[] = [];
      const recover = vi.fn(() => outcome !== "stale editor");
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
        if (path.endsWith("/cancel"))
          return Response.json(
            { error: { code: "tutor_context_conflict" } },
            { status: 409 },
          );
        if (!path.endsWith("/tutor-turns")) return Response.json(state);
        requests.push(String(init.body));
        const turn = JSON.parse(String(init.body));
        if (requests.length === 1) {
          state.assignment_version = 4;
          state.tutor_revision += 2;
          state.latest_turn_id = turn.turn_id;
          // The edit is durable but its HTTP response is still in transit.
          return new Promise<Response>((_, reject) => {
            init.signal!.addEventListener("abort", () =>
              reject(new DOMException("Canceled", "AbortError")),
            );
          });
        }
        if (requests.length === 2)
          return Response.json({
            ...state,
            assignment_version: outcome === "newer version" ? 5 : 4,
            status: "duplicate",
            reconciliation: "unrecoverable",
            turn_id: turn.turn_id,
            event_id: "e1",
            receipt: outcome === "missing receipt" ? null : "b".repeat(64),
            candidate,
          });
        state.tutor_revision += 2;
        state.latest_turn_id = turn.turn_id;
        return Response.json({
          ...state,
          status: "released",
          turn_id: turn.turn_id,
          action: "respond",
          released_text: "Next reply",
        });
      });
      try {
        const session = new TutorSession("asgn_1", vi.fn());
        const interrupted = expect(
          session.send(
            3,
            "q_1",
            "My answer is My saved answer.",
            modality,
            "none",
            false,
            undefined,
            recover,
          ),
        ).rejects.toMatchObject({ name: "AbortError" });
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        const cancel = session.cancel(3);
        if (outcome === "current") {
          await cancel;
          expect(recover).toHaveBeenCalledExactlyOnceWith(candidate, 4);
          const next = await session.send(
            4,
            "q_1",
            "Go on",
            "voice_final",
            "none",
          );
          expect(next.released_text).toBe("Next reply");
          expect(JSON.parse(requests[2])).toMatchObject({
            assignment_version: 4,
            verified_student_history: [{ event_id: "e1" }],
          });
        } else {
          await expect(cancel).rejects.toBeDefined();
          if (outcome !== "stale editor")
            expect(recover).not.toHaveBeenCalled();
        }
        expect(requests[1]).toEqual(requests[0]);
        await interrupted;
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("RT01 RT08 reconciles a truncated success with exactly one identical ID and no repeated release", async () => {
    const requests: string[] = [];
    const state = {
      assignment_version: 3,
      question_id: "q_1",
      context_epoch: "ctx",
      tutor_revision: 1,
      policy: "active",
      pending_turn_id: null,
      latest_turn_id: "",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        if (!path.endsWith("tutor-turns")) return Response.json(state);
        requests.push(String(init.body));
        if (requests.length === 1)
          return new Response('{"status":', { status: 200 });
        state.latest_turn_id = JSON.parse(requests[0]).turn_id;
        state.tutor_revision = 3;
        return Response.json({
          ...state,
          turn_id: state.latest_turn_id,
          status: "duplicate",
          reconciliation: "unrecoverable",
          event_id: "e1",
          receipt: "b".repeat(64),
          action: "respond",
          released_text: null,
        });
      }),
    );
    try {
      const session = new TutorSession("asgn_1", vi.fn());
      await expect(
        session.send(3, "q_1", "Please discuss this", "typed", "none"),
      ).rejects.toBeInstanceOf(UnreconciledTurn);
      expect(requests).toHaveLength(2);
      expect(requests[0]).toEqual(requests[1]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([
    ["creating", "creating"],
    ["failed", "failed"],
    ["complete", "complete"],
  ] as const)("keeps the %s export status explicit", (status, expected) => {
    const payload: ApiExport = {
      version: 9,
      export_id: "exp_test",
      assignment_version: 8,
      status,
      filename: "dynamic-completed.pdf",
      size_bytes: status === "complete" ? 4096 : null,
      download_url:
        status === "complete"
          ? "/api/v2/assignments/asgn_test/exports/exp_test/download"
          : null,
      failure:
        status === "failed"
          ? {
              code: "publish_failed",
              message: "The PDF could not be published.",
              recoverable: true,
            }
          : null,
    };

    expect(mapExportState(payload, "asgn_test").kind).toBe(expected);
  });

  it("uses the authenticated assignment download route", () => {
    const payload: ApiExport = {
      version: 9,
      export_id: "exp_test",
      assignment_version: 8,
      status: "complete",
      filename: "dynamic-completed.pdf",
      size_bytes: 4096,
      download_url: "https://untrusted.example/completed.pdf",
      failure: null,
    };

    const mapped = mapExportState(payload, "asgn_test");

    expect(mapped.kind).toBe("complete");
    if (mapped.kind === "complete") {
      expect(mapped.result.downloadUrl).toBe(
        "/api/v2/assignments/asgn_test/exports/exp_test/download",
      );
    }
  });
});
