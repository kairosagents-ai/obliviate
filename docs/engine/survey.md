# survey

Stage 1, paid once per repo. Answers "what is this folder?" so the stages after it know what to
transform, what must keep working and what to leave alone. A person starts it, and nothing else paid
runs on the folder until a person has read the survey and approved it.

```bash
node --env-file=.env engine/survey/survey.ts count|run <folder> <out dir> [--model=anthropic:claude-opus-5-5] [--policy=policy.json]
node engine/survey/approve.ts <out dir>/survey.json [--by=<name>] [note…]
node engine/survey/show.ts <out dir>/survey.json      # typed facts, masked paths, no notes text
```

## What it decides

Four typed facts that code branches on, plus free notes for people and for later prompts:

| Field | Values | Used by |
| --- | --- | --- |
| `subjects` | `one` / `many` / `unknown` | the operator and the notes; no stage branches on it today |
| `reference_date` | `{value, where}` | the notes; dates still shift by the secret offset |
| `groups[]` | one per inventory group: `glob` (exactly as the inventory wrote it), `fate` = `transform` / `keep-working` / `copy` / `unknown`, `phi_expected` | ocr, locate, write: only `transform` groups are read and rewritten; `unknown` blocks write |
| `notes` | markdown, 300–800 words, `## ` headings | every later prompt quotes it; the approver reads it |
| `approved`, `approval {by, at, note}`, `edits[]` | set by `approve.ts` and the app | locate refuses to run unapproved |

`policy` is recorded in the file: the default (every person, organisations tied to a subject
except health insurers and government payer programs, which keep only their name; places below
state, every date, every identifier) or an operator file passed with `--policy=`. The model only writes observations against
it; it never changes it.

## How it works

Code builds the input: the complete inventory (groups by folder pattern and type, with sizes and an
example), the root-level and explanatory files in full (readme, instructions, notes; root text
files only when there are at most ten of them), one or two text samples per group (2,500 chars;
CSVs as header plus three rows), and the first page of up to three scan groups as images. Caps:
12k chars per key file, 40 samples, 160k chars in all. One call to the survey model (medium effort, JSON schema
with the globs as an enum so a group can neither be invented nor skipped).

The notes are the deliverable, and models tend to leave them empty on large inputs, so the stage
asks once more with the first answer in context and fails if the notes are still under 200
characters.

## Output

`<out>/survey.json` with `folder`, `approved: false`, `policy`, `inventory[]`, the four fields,
`usage {input, output, cost}`. `<out>/pages/` holds the sampled page images.

## Cost and timing

$0.05 to $0.45 per folder (task packets, a practice export, a fax set, a bare 192-file folder,
a 269-file labeled test sample at $0.42); seconds to a few minutes. In the app it runs when you press **Run survey**. `count` prices the call for free.

## Known gaps

- Page images for the samples come from `worker.py render`. A scan that will not render stops the
  survey with the error, instead of the survey going on without its pages.
- Policy proposals differ between folders (a claims task called clinicians non-PHI, clinical
  folders called them PHI), which is why policy is an input, not something the survey decides.
- The survey is one call; a folder whose samples do not show something gets `unknown` for it and a
  human fixes the fate in the app.
