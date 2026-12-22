# Receiva

**Decentralized credit and receivables underwriting on Bittensor.**

Receiva is a Bittensor subnet where independent quantitative models compete to price invoices, SME credit lines and collateralized debt. Each miner returns a calibrated quote: default probability, expected days to pay, fair discount in basis points and a confidence interval. Validators score miners on held-out realized outcomes with proper scoring rules, remove copied or trivial answers, and set weights on chain. Lenders, factors and credit funds buy the resulting consensus quote through a B2B API.

Built for the 2026 Bittensor Global Hackathon, Track 1: Build a Subnet.

## What is in this repository

| Path | Purpose |
| --- | --- |
| `receiva/protocol.py` | `UnderwritingSynapse`, receivable packets, quotes, canonical JSON and commit-reveal hashing |
| `receiva/dataset.py` | Reproducible synthetic benchmark of receivables with realized outcomes (clearly labeled synthetic) |
| `receiva/models.py` | Three competing model families plus adversarial reference strategies |
| `receiva/scoring.py` | Proper scoring rules, originality, anti-copycat fingerprinting, weight computation |
| `receiva/chain.py` | Live Bittensor testnet telemetry |
| `neurons/miner.py` | Miner neuron serving signed commit and reveal requests over HTTP (btauth/1) |
| `neurons/validator.py` | Validator neuron: rounds, verification, delayed scoring, `set_weights` |
| `scripts/run_local_network.py` | Full local subnet run with six miners over real signed HTTP |
| `scripts/testnet_deploy.py` | Testnet subnet and neuron registration (idempotent) |
| `scripts/testnet_status.py` | Live testnet telemetry snapshot |
| `api/server.py` | FastAPI B2B API and web host |
| `web/` | Marketing landing (`/`) and product workspace (`/app`) |
| `tests/` | Protocol, scoring, anti-copycat, network and API tests |
| `artifacts/` | Local run results, test output, testnet deployment status |

## Quick start

```bash
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt

# run the subnet locally: 6 miners + validator over signed HTTP
PYTHONPATH=. .venv/bin/python scripts/run_local_network.py --rounds 8

# run the tests
.venv/bin/python -m pytest -v tests

# start the API and web app
PYTHONPATH=. .venv/bin/python -m uvicorn api.server:app --port 8780
# landing:   http://127.0.0.1:8780/
# workspace: http://127.0.0.1:8780/app
```

## How a round works

1. **Task.** The validator samples anonymized receivable packets from the held-out vault. Outcomes stay private.
2. **Commit.** The validator sends packets to every miner with a btauth/1 signed `POST /v1/commit`. Each miner prices the packets privately and returns only `H(round | quote | nonce)` per packet, plus its model commitment hash.
3. **Reveal.** After the commit window closes, the validator requests `POST /v1/reveal` and rejects any reveal whose quote and nonce do not reproduce the stored commitment.
4. **Delayed scoring.** After the ground truth delay, realized defaults and days to pay are joined and the window is scored.
5. **Weights.** Scores become a normalized weight vector, smoothed with an EMA, and are submitted with `bt.SetWeights`.

Requests without a valid signature from an allowed validator hotkey are rejected, and replays of a signed request are rejected.

## Miner models

| Miner | Strategy |
| --- | --- |
| uid 0 | Gradient boosted hazard: LightGBM classifier for default and LightGBM regressor for log days to pay |
| uid 1 | Weibull survival: lifelines Weibull AFT for days to pay, late payment probability calibrated to default |
| uid 2 | Bayesian hierarchical sector risk: global logistic fit with empirical Bayes sector intercepts and shrunk sector slopes |
| uid 3 | Noisy gradient boosted model (weaker honest competitor) |
| uid 4 | Constant base rate adversary |
| uid 5 | Relay copycat of uid 0 with tiny noise |

## Scoring summary

- Accuracy uses Brier score, log loss, pinball loss on days to pay and expected calibration error.
- Originality combines a dispersion gate for trivial quotes with two copy detectors: a normalized quote gap for near exact relays and symmetric affine R squared for disguised relays.
- Commit arrival time fixes direction, so only the later committer is penalized.
- Final weight is proportional to `(accuracy^3 * originality)^2`, smoothed across rounds.

See [PROPOSAL.md](PROPOSAL.md) and the [Investor & Technical Overview (PDF)](docs/Receiva-Overview.pdf) for the full technical architecture, incentive mechanism, Bittensor integration plan, and roadmap.

## B2B API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Service status |
| `POST /api/quote` | Consensus underwriting quote and per miner spread for one packet |
| `GET /api/leaderboard` | Miner leaderboard with scoring metrics, originality and weights |
| `GET /api/weights` | Validator weight vector per scored round |
| `GET /api/matrix` | Anti-copycat fingerprint and residual matrices |
| `GET /api/rounds` | Scored round history |
| `GET /api/samples` | Held-out benchmark packets |
| `GET /api/telemetry` | Live Bittensor testnet telemetry and deployment status |

## Bittensor testnet status

The SDK (bittensor 11.3.15) connects to `wss://test.finney.opentensor.ai:443`. The live subnet registration cost on testnet is 1.0 test TAO. The Receiva owner coldkey is:

```
5Cm4ywH2azxJ8gWPFgpsdw76PbNsgMKmCVzomTgCZSvk2M9M
```

The coldkey currently holds 0 test TAO, so the subnet is not registered yet and no NetUID exists. To fund it, claim test TAO at https://taoswap.org/testnet-faucet for the coldkey above (about 2.2 test TAO covers subnet registration and neuron registration), then run:

```bash
.venv/bin/python scripts/testnet_deploy.py
PYTHONPATH=. .venv/bin/python neurons/validator.py --miners miners.json --network test --netuid <NetUID>
```

Keys live in `.wallets/`, which is gitignored. Until funding arrives, the full miner, validator, scoring, anti-copycat, API and dashboard flow is verified locally over signed HTTP.

## Data

All receivables in this repository come from the **Receiva synthetic benchmark v1**. No real company, obligor or invoice is represented. The generator is documented in `receiva/dataset.py` and a licensed real outcome dataset with the same schema can replace it.

## License

MIT. See `LICENSE`.
