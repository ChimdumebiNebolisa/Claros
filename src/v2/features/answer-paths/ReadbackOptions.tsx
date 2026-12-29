import { useState } from "react";
import { Button } from "../../ui/Button";
import { getQuestionBlocks } from "../../api/client";
import type { Assignment, Question } from "../../domain/contracts";
import type { useTutor } from "../../useTutor";

export function ReadbackOptions({
  tutor,
  assignment,
  question,
  answer,
  label,
  conversation = false,
}: {
  tutor: ReturnType<typeof useTutor>;
  assignment: Assignment;
  question: Question;
  answer?: string;
  label: string;
  conversation?: boolean;
}) {
  const [page, setPage] = useState(question.pageNumber);
  const [blocks, setBlocks] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function loadPage() {
    setLoading(true);
    setError("");
    setBlocks([]);
    try {
      const result = await getQuestionBlocks(assignment.id, page);
      if (
        result.version !== assignment.version ||
        result.page_number !== page ||
        !result.blocks?.length
      )
        throw new Error();
      setBlocks(
        result.blocks
          .sort((a, b) => a.reading_order - b.reading_order)
          .map((b) => b.exact_text),
      );
    } catch {
      setError(
        "I couldn’t reliably read this page. Check the original worksheet.",
      );
    } finally {
      setLoading(false);
    }
  }
  return (
    <details className="text-sm leading-6 open:[&>*+*]:mt-3">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold text-[var(--claros-blue-dark)]">
        Read aloud and speaking speed
      </summary>
      <p>
        Your device reads answers and worksheet text. Check symbols, numbers and
        formulas against the exact text.
      </p>
      {conversation ? (
        <>
          <p>
            At normal speed, Claros can send the displayed reply to OpenAI for
            AI-generated speech. Spoken words may vary. Choose Device only to
            keep playback local.
          </p>
          {tutor.replay && (
            <Button color="secondary" onPress={tutor.replay}>
              Replay reply
            </Button>
          )}
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={tutor.readReplies}
              onChange={(e) => tutor.setReadReplies(e.target.checked)}
            />
            Read replies to typed messages aloud. Typing stops playback.
          </label>
        </>
      ) : null}
      <label className="flex min-h-11 flex-wrap items-center gap-2">
        Voice
        <select
          className="max-w-full"
          value={tutor.voice}
          onChange={(e) => tutor.setVoice(e.target.value)}
        >
          <option value="">
            {conversation ? "Claros and device" : "Device default"}
          </option>
          {(conversation || tutor.voice === "local") && (
            <option value="local">Device only</option>
          )}
          {tutor.voices.map((v) => (
            <option key={v.voiceURI} value={v.voiceURI}>
              {v.name} ({v.lang})
            </option>
          ))}
        </select>
      </label>
      {!conversation && tutor.preparing ? (
        <Button color="secondary" onPress={tutor.stop}>
          Cancel playback
        </Button>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <label>
          Speed{" "}
          <select
            value={tutor.rate}
            onChange={(e) => tutor.setRate(Number(e.target.value))}
          >
            {[0.65, 0.85, 1, 1.2].map((rate) => (
              <option key={rate} value={rate}>
                {rate}×
              </option>
            ))}
          </select>
        </label>
        <Button
          color="secondary"
          onPress={() =>
            void tutor.speak(
              "From the worksheet. " +
                question.prompt +
                " " +
                question.instruction,
            )
          }
        >
          Read question
        </Button>
        <Button color="tertiary" onPress={tutor.micControls.onToggleMute}>
          {tutor.muted ? "Unmute spoken output" : "Mute spoken output"}
        </Button>
        {answer ? (
          <>
            <Button
              color="secondary"
              onPress={() => void tutor.speak(label + ". " + answer)}
            >
              Read {label.toLowerCase()}
            </Button>
            <Button
              color="tertiary"
              onPress={() =>
                void tutor.speak(
                  label +
                    ". " +
                    Array.from(answer, (c) =>
                      c === "."
                        ? "point"
                        : c === "-"
                          ? "minus"
                          : c === " "
                            ? "space"
                            : c,
                    ).join(", "),
                )
              }
            >
              Spell it
            </Button>
          </>
        ) : null}
      </div>
      {answer && answer.split("\n").length > 1
        ? answer.split("\n").map((line, i) =>
            line.trim() ? (
              <Button
                key={i}
                color="tertiary"
                onPress={() => void tutor.speak(label + ". " + line)}
              >
                Read line {i + 1}
              </Button>
            ) : null,
          )
        : null}
      <div className="flex flex-wrap items-center gap-2">
        <label>
          Worksheet page{" "}
          <select
            disabled={loading}
            value={page}
            onChange={(e) => {
              tutor.stop();
              setPage(Number(e.target.value));
              setBlocks([]);
            }}
          >
            {Array.from({ length: assignment.pageCount }, (_, i) => (
              <option key={i}>{i + 1}</option>
            ))}
          </select>
        </label>
        <Button
          color="tertiary"
          isLoading={loading}
          onPress={() => void loadPage()}
        >
          Choose a passage
        </Button>
      </div>
      {error ? <p role="status">{error}</p> : null}
      {blocks.length ? (
        <section
          aria-label="Text from the worksheet"
          className="max-h-64 overflow-auto"
        >
          {blocks.map((text, i) => (
            <div key={i} className="border-t py-2">
              <p className="whitespace-pre-wrap break-words">{text}</p>
              <Button
                color="tertiary"
                onPress={() => void tutor.speak("From the worksheet. " + text)}
              >
                Read passage {i + 1}
              </Button>
            </div>
          ))}
        </section>
      ) : null}
    </details>
  );
}
