# resolve

Stage 4. Gives every date text a calendar day and a format. The finding model parses the dates (every
text, render-back checked by code). Everything that is not a date passes through as locate wrote it.

```bash
node --env-file=.env engine/resolve/resolve.ts count|run <survey.json> <locate dir> <out dir> [--model=anthropic:claude-haiku-5-5] [--effort=medium] [--date-batch=120] [--concurrency=32]
```

## Dates

Every date text goes to the model, in numbered batches of 120, in parallel, each batch cached as
`dates-<tag>-NNN.json`, where `<tag>` is the first 8 hex of a hash over the model, prompt and output
settings, so a retry from resolve recomputes when any of those changed. Answers are matched to their text by
number (the echoed text is only a check), and every text still unanswered after the first round is
asked again in batches of 20 (`dates-retry-<tag>-NNN.json`);
what is still missing is flagged `unparsed-date` with "no answer from the model". A day whose reading fails the check below is asked about once more
(`dates-fix-<tag>-NNN.json`), each text with its first answer and what that answer
wrote (`day 1941-12-11 in format MM/DD/YYYY writes "12/11/1941", not "11/12/1941"`); the second
answer replaces the first only if it passes the same check. For each text the model gives a kind (`day`, `placeholder`, `none`), the calendar day,
a format made of the tokens in `engine/lib/dates.ts`, and whether it had to assume the year (texts
like `1/15` or `Jan 15`, decided from the folder's reference date; flag `assumed-year`). Code only checks
that the day and format render back to the text character for character; an answer that does not is
`unparsed`, a placeholder (`9999-12-31`, `01/01/1900`) is kept as is.

Two token forms keep the written style: a month or weekday abbreviation longer
than three letters is the three-letter token with its letter count (`MMM4` writes Sept, `ddd5` writes
Thurs), and `Do` writes the day as an ordinal (3rd, 21st). So "Sept 3, 2024" comes out as "Nove 5,
2023" and "July 3rd" as "Sep 21st". A text the tokens still cannot write gets a `reads_as`: the
nearest text the tokens can write, an OCR typo corrected (Januoy → January) or a non-prefix form
shortened (Weds → Wed). The render-back check runs against the reading and the fake is written in the
reading's form. Code rejects a reading whose digits differ from the text's, so a reading can never
add a year, and a format that copies a month or weekday name in brackets, which would freeze the real
month in the fake; both land in `unparsed` with the reason.

## Output

- `dates.json`: `{texts: {<text>: {day, format, reads_as?, n}}, sentinels[], unparsed[{text, n, kind, day, format, reads_as?, why}]}`; `kind` is `day` (the model named a day but no reading passed the check, asked twice), `none` (not a day: a year alone, a time of day) or `unanswered`
- `flags.jsonl`: `assumed-year`, `unparsed-date`, `sentinel-date`
- `occurrences.jsonl`: locate's records, and for dates `day`, `format`. Written last; the site reads it as the done marker
- `usage.json`

