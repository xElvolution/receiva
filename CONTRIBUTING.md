# Contributing to Receiva

Thanks for helping improve Receiva.

## Setup

```bash
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt
```

## Checks before opening a pull request

```bash
.venv/bin/python -m pytest -v tests
PYTHONPATH=. .venv/bin/python scripts/run_local_network.py --rounds 8
```

## Guidelines

- Keep the scoring rules in `receiva/scoring.py` and add a test for any change to them.
- Label synthetic data as synthetic wherever it appears.
- Never commit wallet keys. `.wallets/` is gitignored.
- Keep the marketing landing (`/`) and the workspace (`/app`) separate, and keep both light and dark themes working.
- Use plain, direct language in the interface.

## Reporting issues

Use the issue templates in `.github/ISSUE_TEMPLATE/`.
