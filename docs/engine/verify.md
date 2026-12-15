# verify

Stage 7, paid. Proves the output and attacks it. Code checks what code can prove, a model
reads the output as an attacker, a judge model reviews every replacement, and every finding is an
address the app can show in the after view. Pass means no findings; findings are for a human.

It is on demand, a button on a finished deployment, not a step of the chain. Quality on a labeled
test set is better measured by a scorer that compares against an independent truth than by asking a
model to find doubts. The code checks (roundtrip, leak search, collisions, copies) cost nothing.

```bash
node --env-file=.env engine/verify/verify.ts count|run <folder> <survey.json> <map dir> <write dir> <out dir> \
  [--model=anthropic:claude-sonnet-5-5] [--judge-model=anthropic:claude-opus-5-5] [--effort=high] [--sample=1] [--seed=1] [--concurrency=16] [--python=]
```

## Checks

| Check | By | What |
| --- | --- | --- |
| roundtrip | code | Replays `log.jsonl` backwards on every output text file; each must equal the input byte for byte. Proves nothing outside the logged spans changed |
| leak | code | Every real value from `map.json` (4+ characters, 5+ for bare numbers; names as whole words, case-sensitive for words, insensitive for codes) searched in every output text file and in the repainted pages read back by OCR |
| collision | code | No fake equals a real value; no two reals share a fake, except the ones map already flagged (`shared-fake`) and values of 2 characters or fewer |
| copy | code | Every `keep-working` / `copy` file is present and identical |
| write | code | write's flags (values left in place, files left out) become findings |
| adversary | `--model`, high effort | Reads the output as labeled chunks (and each repainted page as image + OCR) with the task of re-identifying the person or practice. It sees the deployment's policy, so what the policy keeps is not a finding, and it is told every date was shifted. Identifiers only: clinical content and rare-fact combinations are out of scope. Items that are a known fake are dropped |
| diff | `--judge-model`, medium | Every logged replacement shown before and after with the span marked, in batches of 60; the judge lists the ones that were not identifiers (a drug, a code, an amount, a header) or that broke structure or meaning |
| sample | `--judge-model`, medium | `--sample`% of text files (at least one), picked by hashing file names with `--seed`, compared whole: original versus output, reporting leaks and damage |

The app passes the deployment number as the seed, so each deployment samples different files, and its verify model as both `--model` and `--judge-model`.

## Output

- `checks.json`: `{verdict: "pass" | "findings", checks[{name, by, detail, findings}], sample[], seed, usage}`
- `findings.jsonl`: `{check, by, file, line?, at?, page?, boxes?, text?, kind?, why}`
- per call `*.json` + `*.usage.json` (a finished call is not repeated), `ocr/` with the re-OCR of the repainted pages

## Cost and timing

Cost grows with the number of replacements: the diff batches, 60 replacements each, are most of it.

## Known gaps

- Findings are shown, not acted on: no accept or fix, and no second locate pass seeded by them.
- The adversary and the sample judge resolve their addresses the same way locate does; an answer
  whose text is not found verbatim is kept with "address did not resolve" rather than dropped.
- Re-OCR of repainted pages uses the same engine as the input OCR, so a value both engines misread
  the same way would pass the leak search; the adversary's look at the image is the backstop.
- Verify reads `out/`, which keeps the input's file and folder names. The renamed names in
  `out.zip` are not checked.
