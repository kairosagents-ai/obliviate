# Obliviate

Obliviate de-identifies a whole folder of medical records: notes, EHR exports, CSV, JSON, XML, and scanned pages. It looks for names, ids, addresses, phone numbers, clinics, and dates, and replaces each one it finds with a fake. The same real value gets the same fake in every file and on every page. Then a second model reads the output and hunts for anything that got through. It doesn't catch every value. [Limits today](docs/how-it-works.md#limits-today) lists what gets through.

![A visit note, a patient CSV and a lab report go into Obliviate. Anna Cole becomes Amy Reed and the birth date becomes the same new date in every file that has them](docs/images/obliviate.gif)

| Before | After |
| --- | --- |
| ![A synthetic MRI report before de-identification](docs/images/before.jpg) | ![The same report after Obliviate](docs/images/after.jpg) |

The page is a synthetic report from the hard tier of [Paint It, Black](https://huggingface.co/datasets/disi-unibo-nlp/paint-it-black), a public de-identification benchmark. Obliviate replaced 28 values on it, and the run cost $0.10 with verify. Verify flagged one thing: the report number `REP-2026-99201-CV` shared `99201` with the patient id, and its fake no longer does.

## What it does

You upload a zip of a folder, and Obliviate works through it in this order:

1. When you press **Run survey**, a model surveys the folder and proposes a plan for each group of files: de-identify it, or copy it unchanged when it holds no patient data. You approve the plan before anything else runs.
2. OCR reads the scans on your machine, with RapidOCR.
3. A model points at each identifying value where it stands: this file and line, or this box on this page.
4. Code picks one fake per value. Fakes keep their shape. A ZIP code stays in its state, a first name keeps its first letter, and every date moves by the same secret amount.
5. In the output, a text file changes only where a fake went in. On scans, the real values are painted over and the fakes are written in. In the zip, file and folder names get the same fakes where the content had the same text.
6. When you ask for it, verify runs. One model hunts the output for leaks, and a judge model reviews every replacement. Every finding links to its place in the file.

In a group marked for de-identification, files it can't read, such as Word and Excel files, are left out of the output and listed in its summary. Groups marked `copy` or `keep-working` go out unchanged, whatever they hold, so check those marks before you approve the survey. [how-it-works.md](docs/how-it-works.md) follows one synthetic example through every step.

## Quick start

You need Docker and an Anthropic or OpenAI API key.

1. Clone the repo and create your `.env`:

   ```bash
   git clone https://github.com/kairosagents-ai/obliviate
   cd obliviate
   cp .env.example .env
   ```

2. Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in `.env`. One key is enough when the three models you pick on the home page, **Survey**, **Finding**, and **Verify**, all use its provider. The defaults are Claude, so with only an OpenAI key, pick OpenAI for all three before you start.
3. Start the app:

   ```bash
   docker compose up --build
   ```

4. Open http://127.0.0.1:5200 and upload a zip. To try it first, upload `examples/synthetic-5-patients.zip`: 29 files for 5 made-up patients, with notes, exports, and 3 scans.
5. On the **Survey** tab, press **Run survey**. Nothing is sent to a model before that. Read the plan, check each group's fate, and press **Approve**.
6. On the **Deployments** tab, press **Deploy…**, check the price, and start it.
7. When it finishes, press **Run verify** for a second check, if you want one. Then press **Download output** and review it as [Check the output](#check-the-output) says.

On the sample, expect about 560 replacements across 26 text files and 3 scans, for about $0.16 from upload to output without verify. The numbers move a little from run to run.

With no `OBLIVIATE_PASSWORD` in `.env`, there is no login and only your machine can reach the app. Set `OBLIVIATE_PASSWORD` to get a login page. [app.md](docs/app.md) lists every setting.

## Models

You pick three models on the home page. These are the ones we recommend:

| Setting | Claude | OpenAI | Effort |
| --- | --- | --- | --- |
| Survey | `claude-opus-5-5` | `gpt-6.3-astra` | medium |
| Finding (locate and resolve) | `claude-haiku-5-5` | `gpt-6-luna` | high for locate, with no thinking on pages; medium for resolve |
| Verify | `claude-opus-5-5` | `gpt-6.3-astra` | high for the adversary, medium for the judge |

Survey writes the plan you approve, and verify checks the output. Each runs once per upload, so they get the strongest model. Locate sends every chunk of text and every page to the model, so it runs on the small one. A strong model costs far more there for little gain: on a synthetic set of 100 patients, Haiku found 98.3% of the values for $0.41, and Opus found 99.6% for $10.09. The OpenAI picks are the matching price tiers. We have not measured how much they find.

Each stage sets its own effort. Locate's text calls, resolve and verify's adversary take `--effort` when you run the stage by hand, as [engine/README.md](docs/engine/README.md) shows.

## Where your data goes

- Each paid step sends real data to the provider of the models you pick, Anthropic or OpenAI, under your API key. The survey sends the file list, text samples, some files in full, and the first page of up to three scans. Locate sends every text file and every scanned page with its OCR words. Resolve sends every date it found. Verify sends the output, each original value next to its fake, and a sample of the original files in full. Have a BAA with that provider before you send real patient data. OpenAI calls are sent with `store: false`, but that alone doesn't stop OpenAI from keeping requests in its abuse-monitoring logs for up to 30 days. Only zero data retention, which OpenAI has to approve for your organization, stops that. See [OpenAI's data controls](https://developers.openai.com/api/docs/guides/your-data).
- OCR, the fakes, and the painting run on your machine.
- `./data` holds your uploads, the outputs, and a secret key for each upload. Anyone with an upload's key can test a guess against its fakes, so treat `./data` like the records themselves.

## Check the output

Have a person review the output before you share it. Run verify first and go through each finding. Obliviate does not make a data set HIPAA compliant on its own. That depends on what you de-identify and how you share it.

## Docs

- [how-it-works.md](docs/how-it-works.md) explains the method with one synthetic example.
- [engine/README.md](docs/engine/README.md) covers the seven stages, how to run each by hand, and what each costs.
- [app.md](docs/app.md) covers the app, its storage, its settings, and its API.

## License

Apache 2.0, in [LICENSE](LICENSE). [NOTICE](NOTICE) lists where the name lists come from.
