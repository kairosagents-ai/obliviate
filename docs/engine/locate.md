# locate

Stage 3, paid. Finds every identifying value and records where it stands: file, line and column
for text; page and word boxes for scans. Nothing is replaced here; the output is a list of
addresses with a type.

```bash
node --env-file=.env engine/locate/locate.ts count|run <folder> <survey.json> <out dir> \
  [--ocr=<ocr dir>] [--policy=<policy.json>] [--effort=high] [--model=anthropic:claude-haiku-5-5] [--concurrency=120] [--chunk=8000]
```

Refuses an unapproved survey, a survey that does not cover every inventory group (the folder
changed), and OCR output that does not cover every scan file.

## Text

Every `transform` text file (txt, md, rtf, csv, json, xml, yaml, code) becomes labeled lines
`d:l|…` (document, line). Lines over 2000 characters are cut into pieces labeled `d:l@col`, so a
44k-character XML line cannot swallow a whole chunk; the column is added back when the answer is
resolved. Chunks of up to 8000 characters go to the finding model at high effort (`--model`, Haiku when run by hand; on the synthetic 100-patient set: Haiku 98.3% recall, $0.41, 47 s; Opus 99.6%, $10.09, 218 s; the gap is dates of birth and phones in structured files), 120 in flight, with the system
prompt cached. The prompt carries the policy in force and the survey notes, and asks for one item
per occurrence: label, exact text, which occurrence on that line, type (`name` `id` `date` `place`
`org` `other`), and name part (`first` `middle` `last`). It does not ask which person or organisation an item belongs
to. Two sentences settle what the model
otherwise weighs on every page: codes a system printed and every web or email address are
identifiers, and every organisation named counts unless the policy keeps its kind.

The prompts live in `engine/locate/prompts.ts`, and text and page share a common part. Beyond the policy
text, the common part says what is never an identifier (drug names, codes, amounts, form labels,
weekday names alone, citations and reference lists with their authors and publication details), and
how far an exemption reaches: a kept kind of organisation keeps only its name and what the policy
keeps, everything else printed with it is an item (street address, PO box, city, ZIP, and any other
organisation's details next to it or under its header), and a well-known organisation tied to the
subject is an item like any other. That scope was written after exempting labs and agencies made
the model keep whole contact blocks beside an exempt name.

Code turns each answer into an address by finding the nth occurrence of the exact text on the
labeled line, counted over every copy as the model counts them. Items on one line are placed
longest first; if the copy an item names sits inside a longer item's span, or is already taken by
another item, the item moves to the nearest copy that is free, and only when no free copy is left
does it stay where it was (the longer replacement covers it). The rule can only add coverage, never remove it. An item
that does not land (wrong label, normalised text) is sent back once with the
list of failures; what still fails goes to `unresolved.jsonl` and is not replaced.

Names are tagged as first, middle and last parts (a middle initial is a one-letter middle part); a
date range is two dates; phones, faxes, emails and web addresses are identifiers.

## No sweep

Code adds no occurrences of its own: no search for every located value across the files, and no
regex for phones, emails or dates. A sweep like that decides an occurrence with no context, on floors
that are input assumptions, so a patient named Max turns every "max dose" into a fake. The model is
the only source of occurrences. What that costs: on the synthetic 100-patient set
Haiku finds 98.3% of the values; on a 5-patient labeled set, 16 of 18 real misses were repeats
of values the model had marked on another page. Getting those back has to happen on the model's side
(asking it about the repeats it skipped, or a second read), not in code.

## Pages

Each scan page goes to the same model at high effort with no thinking, as the image plus its OCR words (`L12 0:word
1:"two words"…`, quotes only around a word with a space or a quote). The answer is word references (`L12.3`) and, when the OCR has no usable word (ink,
handwriting), a region in page fractions. Code unions the referenced words per line into boxes and
scales regions to pixels; `signature` items get a region and a black bar later. Handwriting counts
as much as print; the model is told to trust the image over the OCR. After a first pass it looks for each tagged value or a partial form of
it elsewhere on the page (headers, footers, stickers, a second copy of a form), and every detail
printed with an organisation tied to a subject is an item (phones, faxes, addresses, websites, tax
and provider ids, a directory of its locations). The answer schema only admits refs spelled
`L<line>.<word>`; the parser also takes a colon (`L12:3`), which the model sometimes writes. A page where items were located and none could be placed is
flagged `unplaced-page` and shown in red on the stage card; the stage does not stop.

## Output

- `occurrences.jsonl`: `{kind: "text", file, line, at, text, nth, type, part}` or
  `{kind: "page", file, page, boxes[[x,y,w,h]], refs, text, type, part}`
- `unresolved.jsonl`: the same records with the raw model item, for the operator
- `flags.jsonl`: `{kind: "unplaced-page", page, why}`, `page` naming the file and page
- `usage.json`: `{input, cached, output, cost, replayed}`; `cost` is what this run spent, `replayed` what the calls copied from an earlier deployment had cost there
- per call: `c000.<tag>.items.json` and `c000.<tag>.usage.json` (`input, cache_read, cache_write, output, seconds, cost`), `pages/<safe>-p<N>.<tag>.*`, where `<tag>` is the first 8 hex of a hash over the model, system prompt (policy and survey notes included), thinking and output settings. A call whose items file exists is not repeated, so a crashed run resumes and a retry from locate recomputes exactly the calls whose prompt or model changed.
- the pool slows down as a whole when the API pushes back (rate limit, overload, no connection): calls in flight drop to three quarters, at most once every 2 seconds and never under 8, new calls wait as long as the API asked, and every 10 answers add one call back up to `--concurrency`. The stage log says each time it slows down and gives the total on the last line. Why: each refused call also retries on its own up to 12 times, and with the rest of the pool at full pressure those retries came in waves until one ran out; a stand-in API serving 40 at once fails a fixed pool of 120 in 7 seconds, and this one finishes all 2,136 calls with no call past its 4th try. Measured on the 10,000-page synthetic set at 120 in flight: 1.76 million output tokens a minute steady against the key's 2 million (limits read from the API's rate-limit headers), about 14,650 a minute per call in flight, so about 135 in flight is the ceiling until the limit is raised; the first minutes of text chunks ran at 2.2 million without a refusal
- text chunks and pages go through that one pool together, text first in the queue, so pages fill the free slots while slow text chunks finish; `occurrences.jsonl` still lists text before pages

## Cost and timing

A test sample of 100 text files and 552 pages: $1.75 to $1.90, 4 to 7 minutes; the pages are about
two thirds of the cost. A batch of 4 MB of text and 1,342 pages: about $6. A
rerun from locate pays only for calls whose prompt or model changed, since the cache files carry a
hash of both.

## Known gaps

- Pieces of long lines do not overlap: a value straddling a 2000-character boundary is invisible.
  None seen yet; verify's leak search would catch it.
- On the private synthetic test set, labeled by hand, 98.4% of identifying values are gone from the output. What locate still misses on
  pages: organisation names in cut-off or OCR-garbled forms, ids on forms, values in fax headers.
  Repeats of a value the model tagged elsewhere on a page and bare numbers did not move with prompt
  wording.
- About 130 over-tags on that set are the random four-character suffixes of attachment file names
  inside urls and titles; the folder assigns those itself, so they are not identifiers.
- Binary files in a `transform` group (DOCX, XLSX) are skipped and flagged; they need a reader first.
- Locate reads only file content, never file or folder names. Write renames them in the zip with
  the values found in the content; see [write.md](write.md#names-in-the-zip).
