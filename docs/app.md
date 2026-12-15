# App

`app/` is the site. It runs the engine's CLIs and shows their files; it never imports engine code
and never decides anything about de-identification. The model is GitHub's:

- A **repo** is one uploaded zip with its **survey** (the approve gate) and its **OCR**. Both are
  facts about the data, run once, reused by every deployment, versioned by content hash.
- **Three clicks per repo.** Nothing is sent to a model until you press **Run survey**. **Estimate (free)**
  prices it first. Approving the survey queues
  OCR (when the folder has scans) and then the token count; the deployments tab shows that as one
  "preparing" line and then the Deploy button with its price. Nothing beyond the survey's cents runs
  before approval, nothing beyond the free count before Deploy. A failed step shows red with a retry
  button; nothing retries on its own.
- A **deployment** runs locate → resolve → map → write on a repo. One click, the whole chain, the
  estimate shown first. Immutable: it pins the survey, OCR, policy and code it ran on
  (`deployment.json`) and reads its own copy of the survey. Each pin is a short hash of the
  content. The code pin covers `app/`, `engine/` and `package-lock.json`, so it is the same in
  Docker and outside it and changes with uncommitted edits; it says whether two deployments ran
  the same code, not which commit that was. Comparing two deployments is comparing
  two verdicts; if the survey was edited after one ran, the table says so.
- **Verify** is on demand: a button on a finished deployment queues it like any stage
  (`verify.requested` marks the wait), because it is the slowest stage (mostly re-reading the
  repainted pages) and only needed when the output ships or a run is being judged. Stop while it is
  queued or running leaves the deployment done and the button back. Retry from verify re-verifies
  in a new deployment.
- **Policy** is per deployment: the Deploy dialog starts from the repo's base policy, can pick a saved template or edit a copy, and the deployment carries it (`deployments/<n>/policy.json`, pinned by sha). Templates are files under `DATA_DIR/policies/`, saved from either form. The form is rendered from the engine's rule schema (`survey.ts policy`), so a new rule in `engine/lib/policy.ts` shows up without app changes.
- **Rerun from <stage>** (the ↻ on a finished stage card) is a new deployment that copies the finished stages from an old one, policy included, plus that stage's finished call cache (`*.items.json`, `*.usage.json`, `dates-<tag>-NNN.json`) from the old attempt. The cache names carry a hash of the model and prompt, so a rerun pays only for calls that never completed or whose prompt changed. The old deployment stays untouched, which is how two versions of the engine are compared on the same answers.
- **Download output** on a finished deployment is `write/out.zip`: the input's tree, de-identified, file and folder names included, with `OBLIVIATE-SUMMARY.md` at its root for whoever receives it. The app's own views show the input's names.
- **Stop** ends a running or queued deployment; it cannot be resumed.

## Run

Docker is the way to run it. Copy `.env.example` to `.env`, fill in `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, then open
http://127.0.0.1:5200:

```bash
cp .env.example .env
docker compose up --build
```

Compose loads `.env` and pins the three values that differ in a container: `DATA_DIR=/data`,
`HOST=0.0.0.0`, `PORT=5200`. Everything the app keeps (uploads, outputs, `state.db`) is in `./data`,
so the container can be thrown away. The folder comes with the clone, empty; its own `.gitignore`
keeps everything in it out of git, and `git clean -fdx` deletes it. The container runs as uid 1000,
so on Linux the folder must be writable by that user.

### Without Docker, for working on the code

You need Node 24, `zip`, `unzip`, and Python 3.12 with RapidOCR; on Linux the painter uses DejaVu
Sans (`fonts-dejavu-core`). The app reads the same `.env`, and nothing checks these are installed:
a missing `zip` fails at the write stage.

```bash
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r engine/ocr-py/requirements.txt
npm ci
npm run app
```

## Pages

| Path | What |
| --- | --- |
| `/` | Repos: survey and OCR state, deployments, last verdict, cost; upload button; this month by person |
| `/repos/<id>` | Deployments of one repo with Deploy… and its estimate; until the repo is ready, the one "preparing" line (survey, OCR, count) or the button for the step that needs a person |
| `/repos/<id>/survey` | The repo's base policy (picked from a template or edited; the survey is written against it), then the gate: edit fates and notes, approve (Approve lands on the deployments tab); estimate and re-run for a second pass |
| `/repos/<id>/ocr` | OCR state and per-file page and line counts; Re-run on a finished OCR clears the folder and reads every page again, a retry after a failure resumes |
| `/repos/<id>/files[/<path>]` | The upload as it came in, in the file explorer |
| `/repos/<id>/deployments/<n>` | The strip of five stages (click one to select it, ↻ to rerun from it) and, under the Log tab, the selected stage's panel with its live log |
| `/repos/<id>/deployments/<n>/files[/<path>]` | The Files tab: the file explorer with a before / after / both viewer and findings marked |
| `/queue` | What runs on this machine and what waits |

One `page.html`, path routing, dark mode (`darkUi` in localStorage). The page
polls every 3 s and only re-renders when something changed; logs stream over SSE while a stage runs.

The file explorer is one component on both Files views: a tree that opens down to the file in view,
a name filter, prev and next, and on a deployment two numbers per file (values located → changes
written), a red dot for findings, an amber one for flags, and chips to narrow to changed, flagged
or findings. The stage panels do not list files; they link into the explorer.

Progress and time left come from the `progress <done>/<total>` lines a stage prints. The time left
uses the rate of the last 90 seconds, and before the first unit lands, the duration of the last run
of that stage on the same repo. The Deploy estimate is the counted locate input scaled like the
last deployment (2.5× without one, since output tokens are most of the bill).

## Storage

`DATA_DIR` holds everything; the tree is the state and the server derives status from it on every
request (pid file alive → running, the stage's DONE file exists → done, `[exit n≠0]` in the log →
failed, else pending).

```
DATA_DIR/
  state.db                    SQLite: events (who did what, cost per stage); rebuild with node app/db.ts rebuild <DATA_DIR>
  session.key                 HMAC key for login cookies
  policies/<slug>.json        policy templates {name, values, by, at}
  repos/<id>/
    upload.zip name.txt by.txt root.txt
    secret.key                the upload's own key; every fake and date shift derives from it
    in/                       the unpacked upload
    policy.json               the repo's base policy {values, source, edited}
    survey/survey.json        + survey.<n>.log per attempt
    ocr/pages.json …          + ocr.<n>.log
    estimate/                 locate count output for the Deploy dialog, + estimate.<n>.log
    <job>.queued              a waiting survey / ocr / estimate job
    deployments/<n>/
      deployment.json         pins and provenance
      survey.json             the copy this deployment ran on
      policy.json                the policy this deployment ran under {values, source}
      locate/ resolve/ map/ write/ verify/
      <stage>.log
      verify.requested        only while verify is queued {by, at}
      stopped.json            only if stopped
```

The database is an index, never the truth: anything in it can be rebuilt from the tree.

Each upload gets its own random `secret.key` when it lands, and map gets it as `OBLIVIATE_SECRET`. A
leaked key exposes one upload, and there's no secret to set. Every deployment of a repo uses its
key, so reruns give the same fakes. Two uploads of the same patient get different fakes, so files
that belong together go up in one zip. Lose the key and the repo's next map gives new fakes.

## Queue

`MAX_RUNNING` stages run at once on this machine (2). Candidates are the `<job>.queued` markers and every
deployment whose next stage has not started, oldest first; a deployment re-enters the queue between
stages so one long chain does not hog the machine. A queued token count waits while OCR is queued or
running on its repo, since it counts the OCR words too. Survey and OCR are frozen while a deployment of that
repo is running or queued. Each stage runs as its own process group with a pid file. When the app
stops it stops its stages, and on boot every pid file left behind is ended as `[exit unknown: the app
restarted while this ran]`, so the stage shows failed and can be retried. Pids aren't checked on boot:
in a new container they start over and could match an unrelated process.

## Login

One user, set in `.env`:

```
OBLIVIATE_PASSWORD unset  →  no login, you are OBLIVIATE_USER (admin), and only this machine gets in:
                             a Host other than localhost, 127.0.0.1 or [::1] gets a 403
OBLIVIATE_PASSWORD set    →  /login asks for OBLIVIATE_USER and OBLIVIATE_PASSWORD
any change (POST)         →  a 403 when its Origin is another site
```

The Host rule keeps other machines and DNS-rebinding pages out when there's no password. The Origin
rule stops another site open in your browser from uploading, deploying or deleting.

The session is a cookie `obliviate_s=<exp>.<hmac>`, HttpOnly, SameSite=Lax, 30 days, signed with
`DATA_DIR/session.key` plus the password, so changing the password signs everyone out. A wrong
password waits a second before answering. The password crosses the wire as typed, so use it over
127.0.0.1 or behind HTTPS.

The app listens on 127.0.0.1 by default; `HOST=0.0.0.0` opens it to your network, so set a password
first. The Docker image listens on 0.0.0.0 inside the container, and the compose file publishes the
port on 127.0.0.1 only.

## Models

The home page sets three models for the whole app: **survey**, **finding** (locate and resolve) and
**verify** (the adversary and the judge both). They are stored in `DATA_DIR/models.json`; without
that file they are `anthropic:claude-opus-5-5`, `anthropic:claude-haiku-5-5` and
`anthropic:claude-opus-5-5`. Each stage reads the setting when it starts and writes the model it
used into its usage, so a change applies to the next stage that starts. The list comes from
`engine/models.ts`: every model in `engine/prices.json` whose provider key is set. A survey, deploy
or verify whose model has no key is refused with the key's name.

## Environment

| Var | Required | What |
| --- | --- | --- |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | at least one | the provider keys; the home page offers only models whose key is set |
| `DATA_DIR` | yes | the storage tree above; compose pins `/data` |
| `HOST`, `PORT` | no | 127.0.0.1, 5200; compose pins `0.0.0.0`, 5200 |
| `MAX_RUNNING` | no | 2 |
| `OBLIVIATE_USER` | no | the one user's name, `admin`; on every history line |
| `OBLIVIATE_PASSWORD` | no | turns the login on |
| `OCR_PY` | no | python with RapidOCR, `.venv/bin/python`; the painter and verify's re-read use it |
| `OCR_BLOCK_PAGES`, `OCR_CONCURRENCY` | no | pages per OCR block (10) and OCR workers at once (one per 4 vCPUs) |
| `X_ACCEL` | no | `1` when nginx sits in front: file responses become `X-Accel-Redirect: /_data/<path>` instead of streams |
| `ENGINE_DIR` | no | repo root; only for running the app from elsewhere |

## API

`GET /api/state` (who, totals, disk, running, queued), `GET|POST /api/models` (`{models, current}`; post `{survey?, finding?, verify?}`), `GET /api/repos`, `POST /api/upload`,
`GET /api/repos/:id` (+ `/tree`, `/file?path=&dep=`, `/page?path=&n=&dep=&side=out`, `/ocr/summary`,
`/log/<job>/<n>`, `/stream/<job>`, `/artifact?path=`), `POST /api/repos/:id/<survey|ocr|estimate>/<count|run>`,
`/approve` (also queues OCR and the count), `/edit`, `/policy`, `/deploy` (`{from?: {deployment, stage}, policy?: {values} | {template}}`), `/delete`,
`GET|POST /api/policies` (the rule schema and the saved templates),
`GET /api/repos/:id/deployments/:n` (+ `/<stage>/summary`, `/log/<stage>`, `/stream/<stage>`, `/artifact?path=`),
`POST /api/repos/:id/deployments/:n/stop`, `/verify`. Every POST needs a session; errors are `{error}` with 400/401/404/409.
