# Engine

Seven CLI stages. Each reads the files the previous one wrote and writes its own folder; nothing is
shared through memory. The app runs them in this order with `cwd` at the repo root; you can run any
of them by hand the same way. Paid stages take `node --env-file=.env …` and `--model=<provider:model>`. Every stage prints
`progress <done>/<total>` lines, and `count` mode prints `input tokens <n>, input $<x>` and exits
without spending. File formats are in [`engine/CONTRACT.md`](../../engine/CONTRACT.md); each stage has its own README.

| # | Stage | Paid | One line |
| --- | --- | --- | --- |
| 1 | [survey](survey.md) | yes, once | What is this folder: subjects, reference date, file groups with a fate, free notes, policy. A person starts it and approves it; nothing else paid runs before approval |
| 2 | [ocr](ocr.md) | no | Words with boxes per page for every scan file, plus a page PNG |
| 3 | [locate](locate.md) | yes | Every identifying value with its exact address (file, line, column, or page and word boxes) |
| 4 | [resolve](resolve.md) | yes, cents | Each date text's day and format, by a model and checked by code |
| 5 | [map](map.md) | no | Code only: one fake per value, a function of the value and the secret; dates shift by a secret offset |
| 6 | [write](write.md) | no | Splice the fakes in at their addresses; repaint scans on their own pixels; zip the result with a summary sheet |
| 7 | [verify](verify.md) | yes, on demand | Prove it: replay, leak search, collisions, an adversary read, a judge of every replacement. Not part of a deployment's chain |

## Running by hand

```bash
F=data/repos/<id>; IN=$F/in/<root>; D=$F/deployments/<n>
node --env-file=.env engine/survey/survey.ts   count|run $IN $F/survey
node engine/survey/approve.ts $F/survey/survey.json --by=<name> "note"
node engine/ocr/ocr.ts                          $IN $F/survey/survey.json $F/ocr
node --env-file=.env engine/locate/locate.ts   count|run $IN $D/survey.json $D/locate --ocr=$F/ocr
node --env-file=.env engine/resolve/resolve.ts count|run $D/survey.json $D/locate $D/resolve
OBLIVIATE_SECRET=$(cat $F/secret.key) node engine/map/map.ts count|run $D/survey.json $D/resolve $D/map --world=<id>
node engine/write/write.ts                      $IN $D/survey.json $D/map $F/ocr $D/write [--label="<name> · deployment <n>"]
node --env-file=.env engine/verify/verify.ts   count|run $IN $D/survey.json $D/map $D/write $D/verify --seed=<n>
```

`engine/survey/show.ts <survey.json>` prints a survey's typed facts without the notes. Every word in a path is masked unless it is a common one such as `notes` or `json`. Read the output before you paste it anywhere.

## Shared pieces (`lib/`)

| File | What |
| --- | --- |
| `inventory.ts` | Walks a folder into groups by folder pattern and extension (sibling folders with the same file signature collapse to `*`, digit runs to `<n>`); `container()` classifies a file by extension as text, table, tree, code, scan or binary, and `inventory().container(f)` reads the first 8 KB of an unknown extension: clean UTF-8 with no NUL byte is text (FHIR `.ndjson`, HL7 `.ql7`), anything else binary. Stages use the inventory's answer, never the extension alone |
| `ocr.ts` | The OCR contract: `pages.json` index, per-file OCR JSON, page PNG names; `readPages`, `loadPage` |
| `chunks.ts` | Labeled lines `d:l`, long lines in `d:l@col` pieces of ≤2000 chars, chunks of ≤8000 chars named `c000…`; `resolveItems` turns a call's items into line and column (longest first, an item moves off a copy that sits inside a longer item), `resolveLabel` does one item. Used by locate and verify |
| `dates.ts` | Day + format tokens → text (`render`; tokens include `MMM4` / `ddd5` for long abbreviations and `Do` for ordinals), `shiftDay`, `shiftMonths`, `roundtrips`, `isDay`, `frozenNameIn` (a format that copies a month or weekday name literally) |
| `fake.ts` | The fake function: names, ids, places, orgs and dates from the value and the secret |
| `policy.ts` | The policy rules as a schema: keys, defaults, the text each rule contributes to the prompts; the app renders its forms from it |

## Models

Every model call goes through `lib/ask.ts`. A model id is `provider:model`, like
`anthropic:claude-haiku-5-5` or `openai:gpt-6-luna`.

- `engine/prices.json` has the price per million tokens of every model you can pick: `in`, `out`,
  `read` (cache hits) and `write` (cache writes). A model with no row is refused before any call.
- `lib/providers/<name>.ts` is the code for one provider: `key` (its env var), `model` (the AI SDK
  model), `options` (how a call's effort and thinking map to the provider's options),
  `systemOptions` (prompt caching, if the provider needs a marker) and `imageTokens` (what a page
  image costs). `ask.ts` loads the file named by the model id's prefix.
- `ask.ts` does the rest the same way for every provider. It retries 408, 409, 429 and 5xx up to 12
  times, waiting `retry-after` when the provider sends it. It tries a stream cut mid-answer 4 times.
  It raises on a hit output limit, a refusal, or an answer that does not fit the schema, and it
  prices the answer.
- `count` mode prices from characters: a token per 4 characters of text, plus `imageTokens` per page.
  No count endpoint is called, so the estimate is rough.

To add a provider, install its AI SDK package, write `lib/providers/<name>.ts` with the same five
exports as `openai.ts`, and add its models to `prices.json`. `node --env-file=.env engine/models.ts`
lists what the app will offer.

OpenAI calls send `store: false`, so OpenAI doesn't store the responses. Its abuse-monitoring logs can still keep requests for up to 30 days, unless OpenAI has approved zero data retention for your organization. Page image prices for
OpenAI are 32-pixel patches times 1.2, the multiplier OpenAI documents for `gpt-6-astra`.

## Cost and time

A test sample of 269 files, of them 100 text files and 169 scans with 552 pages. Haiku reads text
and pages; Opus writes the survey.

| Stage | Cost | Time |
| --- | --- | --- |
| survey | $0.42 | a few minutes |
| ocr | 0 | about 2.6 s a page on an M4 Pro |
| locate | $1.75 to $1.90 | 4 to 7 min |
| resolve | $0.10 | 1 to 2 min |
| map | 0 | seconds |
| write | 0 | 1.5 to 3 min, the painting |
| verify | not run on this set | |

A batch of 1,084 files (1,342 pages, 4 MB of text) is about $7 of model calls.
