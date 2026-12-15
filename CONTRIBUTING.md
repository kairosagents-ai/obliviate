# Contributing

## Use synthetic data only

Never put real patient data in an issue, a pull request, a test, a fixture, or a screenshot. That includes file and folder names, which often carry a patient's name. If you hit a bug on real records, show it again on synthetic data, such as `examples/synthetic-5-patients.zip`, before you report it.

## Set up

You need Node 24, and `zip` and `unzip` for the tests. Run `npm ci`. To run the app, follow the [README's quick start](README.md#quick-start). To run one stage by hand, see [docs/engine/README.md](docs/engine/README.md).

## Test

```bash
node --test test/*.test.ts
```

The tests need no API key and make no model calls. CI runs the same command on every push and pull request.

## Pull requests

- Make one change per pull request, and say how you tested it.
- Update the stage's doc under `docs/engine/` in the same pull request. The docs say what the code does now.

## Security

Report a security problem privately, as [SECURITY.md](SECURITY.md) says.
