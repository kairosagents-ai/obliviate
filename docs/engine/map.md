# map

Stage 5, code only, free, under a second. Decides what each located value becomes and produces one
replacement per occurrence, ready to splice. Every fake is a function of the secret, the kind and the
value (`engine/lib/fake.ts`), so the same value gets the same fake in
every file, run and batch, and nothing is remembered between runs.

```bash
node --env-file=.env engine/map/map.ts count|run <survey.json> <resolve dir> <out dir> [--policy=<policy.json>] [--world=<name>]
```

Needs `OBLIVIATE_SECRET` in the environment; the app passes each repo's own key. `--world` (the app passes the repo id) only seeds the date
offset, so one known date pair never unlocks another dataset's dates; names and ids depend on the
secret alone and stay consistent across worlds.

## Rules

| Kind | Fake |
| --- | --- |
| name, first or middle | a real first name of the same gender class; the first letter kept unless the policy says `free`; a nickname becomes a nickname of the same fake head; a spelling that is not a real name becomes a one-letter near miss of its sound-alike's fake |
| name, last | a real surname by phonetic key, near miss likewise; hyphenated and apostrophe parts one by one |
| initial | unchanged; a random letter when the policy says `free` |
| id | prefix-preserving per run of one character class; same digits with or without a letter prefix; person codes (`-01`, a glued `01` when the base id is in the run) literal; an id within two edits of another in the run gets the base fake with the same edit; separators, case, UUID and ULID alphabets kept; phones keep area code and 555 |
| date | the day shifted by the world's offset, rendered in the source format (in the reading's form when resolve gave one, so an OCR-garbled month comes out spelled right): whole weeks back (4 to 104) by default, or whole months back (1 to 24, day of the month kept, a 31st clamped to the month's last day) when the policy's `dates.unit` is `months`, which keeps month words and dated entries in the same month at the cost of weekdays; policy may reduce to month or year |
| place | per run of letters, keyed on the lowercase letters: words by catalog, street words and state codes kept; a token with a digit is one id, ZIP per policy (`fake`, `zip3`, `hide`); a fake ZIP is in the same state, never a real value of the run nor another ZIP's fake, and a ZIP typed as an id gets the same fake when the same five digits appear in a place; separators and case pattern put back |
| org | same per-run rule with kind words (Clinic, Imaging, Associates…) kept; a slug, a URL, caps and prose of one org share a fake; no acronym rule, so a short code becomes a word-length fake |
| other | like an id when it holds digits and no space, like an org otherwise |
| signature | `action: box` |

Casing follows the real value (CAPS stays CAPS), rendered per written form; the first form seen
for a value decides which type's rule it takes, so one string tagged as a name in one place and an
org in another still gets one fake. Sentinel dates and dates resolve could not parse get
`action: none` (`by: sentinel` or `unparsed`), except that on a scan an unparsed date of kind `day` or
`unanswered` gets `action: blank`: it is a date nobody could shift, so the page is
patched without a fake. In a text file it still stays, flagged; a year alone or a time of day
(kind `none`) stays everywhere.

## Flags

- `collision`: a fake equals a real value located in this folder (a namesake the output did not have; verify shows it)
- `shared-fake`: two different real values got the same fake
- `unmapped`: a date text resolve could not parse, left in place or, on a scan, blanked (the `why` says which)

## Output

- `map.json`: `{offset_unit, offset_days, offset_months, world, policy, values[{type, part, text, fake, n, by: code}], dates[{text, reads_as, day, new_day, new, n}]}`
- `replacements.jsonl`: resolve's occurrences plus `new`, `action` (`replace` / `box` / `blank` / `none`), `by`
- `flags.jsonl`, `usage.json` (always zero)

