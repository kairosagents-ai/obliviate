# Security

Obliviate handles medical records, so treat a security problem as urgent and keep it private.

## Report a problem

Report it through GitHub's private vulnerability reporting: open the repo's **Security** tab and click **Report a vulnerability**. Don't open a public issue. Don't attach real patient data. Show the problem on synthetic data instead, such as `examples/synthetic-5-patients.zip`.

## What counts

These are security problems:

- Patient data leaves the machine in a way the docs don't describe.
- Someone reaches the app, an upload, or an output without the login, when `OBLIVIATE_PASSWORD` is set.
- A secret key, an API key, or a real value shows up somewhere the docs call safe, such as a log line or a printed summary.
- An upload can make the app read or write files outside its own folder.

A value that the model misses is a known limit, not a security problem. [how-it-works.md](docs/how-it-works.md#limits-today) lists what gets through. Report a miss as a normal issue, shown on synthetic data.
