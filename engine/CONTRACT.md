# Engine contract

What `app/` (the site) is allowed to know about `engine/` (the engine). The site runs the stage CLIs below and reads the files listed; nothing else. Keep both sides to this list so either can move to its own repo with a `mv`.

## Running a stage

- `cwd` is the engine root (the directory holding `engine/` and `scripts/`). The CLIs use relative paths for their own tools.
- Paid stages take `--model=<provider:model>` and read that provider's key from the environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`); by hand, `node --env-file=.env …`. Without `--model` each stage has its own Claude default. `ocr`, `map` and `write` need no key.
- Every CLI prints `progress <done>/<total>` lines while it works and `input tokens <n>…, input $<x>` once in `count` mode. Exit 0 on success, non-zero with the reason on stderr otherwise.
- `<mode>` is `count` (free, prices the call) or `run`.

| Stage | Command | Writes |
|---|---|---|
| models | `engine/models.ts` | prints `[{id, key, ready, price {in, out, read, write}}]`: every model in `engine/prices.json`, the env var its provider needs, and whether that var is set. The site offers these and never hard-codes a model |
| survey | `engine/survey/survey.ts <mode> <input dir> <out dir> [--model=<id>] [--policy=<file>]` | `<out>/survey.json` with `policy {source, values}` |
| policy schema | `engine/survey/survey.ts policy` | prints `{rules[{key, group, label, control: fixed\|list\|select, options, default, stages}], defaults}` from `engine/lib/policy.ts`; the site renders its policy forms from this and never hard-codes a rule |
| approve | `engine/survey/approve.ts <survey.json> [--by=<name>] [note…]` | flips `approved`, sets `approval {by, at, note}`; refuses notes under 200 chars |
| ocr | `engine/ocr/ocr.ts <input dir> <survey.json> <out dir>`; block size and concurrency come from `OCR_BLOCK_PAGES`, `OCR_CONCURRENCY` in the environment (or the matching `--` flags) | `<out>/pages.json`, `<out>/pages/<safe>-p<N>.png`, per-file OCR JSON |
| locate | `engine/locate/locate.ts <mode> <input dir> <survey.json> <out dir> --ocr=<ocr dir> [--model=<id>] [--policy=<file>]` | `<out>/occurrences.jsonl`, `unresolved.jsonl`, `flags.jsonl`, `usage.json`, per-call `*.<tag>.items.json` and `*.<tag>.usage.json` |
| resolve | `engine/resolve/resolve.ts <mode> <survey.json> <locate dir> <out dir> [--model=<id>]` | `<out>/dates.json`, `flags.jsonl`, `occurrences.jsonl` (written last, the done marker), `usage.json` |
| map | `engine/map/map.ts <mode> <survey.json> <resolve dir> <out dir> --world=<repo id> [--policy=<file>]` with `OBLIVIATE_SECRET` in the environment (the app passes each repo's own key); runs no model | `<out>/map.json`, `replacements.jsonl`, `flags.jsonl`, `usage.json` |
| write | `engine/write/write.ts <input dir> <survey.json> <map dir> <ocr dir> <out dir> --label=<repo name · deployment n>` | `<out>/out/` (with `OBLIVIATE-SUMMARY.md` at its root), `out.zip` (file and folder names rewritten; `out/` keeps the input's), `log.jsonl`, `flags.jsonl`, `summary.json`, `pages/<safe>-p<N>.png` |
| verify | `engine/verify/verify.ts <mode> <input dir> <survey.json> <map dir> <write dir> <out dir> --seed=<n> [--model=<id>] [--judge-model=<id>] [--policy=<file>]` | `<out>/checks.json`, `findings.jsonl`, `usage.json` |

`<safe>` is the file's relative path with `/` replaced by `__`. OCR, the painter and verify's re-read all run RapidOCR's Python worker; the site passes `OCR_PY` through the environment.

## Files the site reads

- `survey.json`: `approved`, `approval`, `edits[]`, `subjects`, `groups[{glob, fate, phi_expected}]`, `inventory[{glob, container, files}]`, `notes`, `policy.source`, `usage.cost`. The site edits `notes`, `subjects`, `groups[].fate`, `groups[].phi_expected` and `policy`, sets `approved=false` and appends to `edits` when it does.
- Policy files: `{values: {<rule key>: value}, source, …}`; unknown keys are ignored, missing keys take the default. A survey run gets the repo's `policy.json`; locate and map get the deployment's `policy.json` through `--policy=` and fall back to `survey.policy` without it. Rules that stages honour today: `people.exempt_roles`, `organisations.exempt_kinds`, `organisations.exempt_details`, `dates.machine_stamps` (survey, locate, verify), `places.zip`, `dates.precision`, `dates.unit`, `people.first_letter` (map).
- `ocr/pages.json`: `engine`, `runner`, `created`, `pages[{file, page, width, height, lines, png}]`.
- `locate/occurrences.jsonl`: `file`, `kind` (`text`\|`page`), `line`, `at`, `text`, `type`, `part` (`first`\|`middle`\|`last`\|null), `page`, `boxes[[x,y,w,h]]` in OCR page space. Every occurrence comes from the model. `locate/unresolved.jsonl`: `file`, `line`, `page`, `text`, `type`. `locate/flags.jsonl`: `kind` (`unplaced-page`), `page` (file and page), `why`.
- `resolve/occurrences.jsonl`: locate's records, dates with `day` and `format` added. `resolve/dates.json`: `texts{<text>: {day, format, reads_as?, n}}`, `sentinels[{text, day, n}]` (open-ended or placeholder dates, kept as is), `unparsed[{text, n, kind, ...}]` (`kind`: `day`, `none` or `unanswered`). `resolve/flags.jsonl`: `kind` plus kind-specific fields.
- `map/map.json`: `offset_unit` (`weeks`\|`months`), `offset_days` (null under months), `offset_months` (null under weeks), `world`, `policy`, `values[{type, part, text, fake, n, by: code}]` (one row per written form: type, part and exact text, with the fake rendered for that form), `dates[{text, reads_as, day, new_day, new, n}]` (`day` and `new_day` as ISO days; `reads_as` is the model's reading when the text could not be rendered as written, else null). `map/replacements.jsonl`: one per occurrence: locate's record plus `new`, `action` (`replace`\|`box`\|`blank`\|`none`), `by` (`code`\|`sentinel`\|`unparsed`). `map/flags.jsonl`: `kind` (`collision`, `shared-fake`, `unmapped`).
- `write/log.jsonl`: `kind` (`text`\|`page`), `file`, `line`, `at`, `old`, `new`, `type`. `write/summary.json`: `counts{changes, textChanges, pageChanges, boxes, rewritten, painted, copied, binary}`, `files[{file, how, changes}]`. `write/flags.jsonl`: `kind`, `file`, `line`, `page`, `type`, `text`, `why`.
- `verify/checks.json`: `verdict` (`pass`\|`findings`), `seed`, `sample`, `checks[{name, by, detail, findings}]`, `usage.cost`. `verify/findings.jsonl`: `check`, `by`, `file`, `line`, `at`, `page`, `boxes`, `text`, `kind`, `why`.
- Model: `survey.json.usage.model`, `locate|resolve/usage.json` `.model`, `verify/usage.json` `.models {adversary, judge}`.
- Cost: `survey.json.usage.cost`; `locate|resolve|map|verify/usage.json` `.cost`, which is what that run spent. `locate` and `resolve` also carry `.replayed`, the cost of calls copied from an earlier deployment's cache, never added to the spend.

## Not part of the contract

Anything under `engine/lib/`, prompts, `data/`. The site never imports engine code.
