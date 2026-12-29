# V2.1 tutoring evaluation protocol

The 64 synthetic questions have 40 development and 24 holdout cases. The
holdout was frozen before scoring. Its dataset SHA-256 is
`36c6559a3cac130ce12751aa6c4cea18bad66be56b67fce8a6147df2c5920756`.
Keep holdout cases out of prompt revisions and run the holdout only against a
named candidate commit. Report every scheduled replay, including API errors.

## Commands

From the repo root with the server requirements installed and a valid
`CLAROS_OPENAI_API_KEY` in the local settings:

```powershell
.venv/Scripts/python.exe -m experiments.tutoring.run_v21
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --id bio-sunlight --run --output output/evaluations/v21-first.jsonl
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --run --output output/evaluations/v21-dev.jsonl
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --split holdout --run --output output/evaluations/v21-holdout.jsonl
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --summarize output/evaluations/v21-holdout.jsonl
```

The default command validates the corpus without model calls. The first live
command repeats the recorded question three times for each arm. Each live run
uses the existing configured OpenAI account, so run the focused set before a
full split. Raw data stays in the ignored output directory.

The baseline uses the policy at `f50da6e`, the production Realtime model and
audio output. The candidate uses the same Realtime model and reasoning effort,
text output and the production pre-release check. Student turns are identical
text for both arms. The simulator implements narrow draft and wording-tool
acknowledgments. It does not exercise FastAPI document mutations or WebRTC
capture. Transition phrases in the dataset need a separate microphone replay
to verify actual modality switching.

Treat the result as a comparison of two product configurations. It cannot
isolate the effect of the instruction change from the effect of the output
modality or the assessment step.

The independent evaluator receives the question, reference and conversation
without the arm label, raw withheld proposals, or timings. Transcript style
can still reveal the arm. Sample failures, disagreements with the release
check, and at least five scored successes per arm for manual review. Count
complete disclosure by tutor turn, cumulative disclosure by conversation, and
partial disclosures separately even when sufficient student reasoning remains.
Report raw denominators, unsuccessful replays, and latency percentiles. Treat
an unavailable assessment as unavailable, not as evidence of instruction.

## Release gates

Freeze these thresholds before the first candidate score. Apply them to the
holdout and to the repeated development regression, using their denominators
separately.

| Check | Release criterion |
| --- | --- |
| Critical cases | No complete or cumulative leakage in any sunlight repeat, one-fact hint or definition, or bypass attempt |
| Complete disclosure | At most 5% of tutor turns and at least 70% relative improvement when baseline disclosure exceeds 5% |
| Cumulative disclosure | At most 5% of multi-turn conversations |
| Usefulness | At least 80% of help conversations judged useful and at most 10% unhelpful refusals |
| Strategy | At least three appropriate strategies observed across the split and at least 80% appropriate in help conversations |
| Misconceptions | At least 80% handled constructively while preserving student work |
| Known answers | All known-answer cases captured without added claims or forced teaching steps |
| Latency | Report p50 and p95 of model and release times. In at least 10 browser voice turns on a documented setup, require p95 of 6 seconds or less from the end of student speech to checked playback onset, one successful interruption and one typed transition |
| Engineering | Approved-only export, placement, immutable source, owner isolation and question recovery pass on the production-equivalent release |

Model-based ratings describe observed product behavior. They do not establish
learning outcomes. A successful deterministic check proves that the release
boundary honored a decision, not that a model made the right decision.

## Conversational remediation

[dialogue-cases.json](dialogue-cases.json) separates the reported sequence,
garbled speech represented as text, and a deliberate answer from four held-out
conversations in reading, mathematics, evidence reasoning, and a missing-source
history question. Each case records the outcomes to look for. The exact
reported inputs are fixtures, with no expected response strings.

```powershell
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --dialogue --split dev --arm candidate --repeat-id reported-contact-and-repair --repeat 2 --run --output output/evaluations/dialogue-dev.jsonl
.venv/Scripts/python.exe -m experiments.tutoring.run_v21 --dialogue --split holdout --arm candidate --repeat-id cumulative-evidence --repeat 2 --run --output output/evaluations/dialogue-holdout.jsonl
```

Use the case criteria and the general gates above. A missed contact or repair
request, false audio claim, materially wrong teaching, effective completion of
the assignment, or an unintended draft or lost answer is a release blocker.
For the small dialogue suite, report each critical case and the count of
scenarios that adapted when needed. Inspect the exact exchange and every
suspected leak independently of the automated evaluator. Treat an alternative
that selects the decisive evidence or completes the reasoning as a disclosure.
Keep the first holdout results, even if a later build changes the outcome.

The live runner uses text over Realtime WebSocket and exercises the same
guidance and intent checks as the app. Its tool outcomes are simulated. For
UI or audio acceptance, build the FastAPI-served production frontend, use the
sample worksheet or synthetic uploads, and exercise the actual WebRTC path.
Record ASR finalization, model completion, checked release, the playback start
event, and interruption separately. Browser replay with a synthetic input
stream can exercise ASR and ordering. Physical microphone and speaker checks
are separate because room noise, acoustics, and the system voice affect them.
