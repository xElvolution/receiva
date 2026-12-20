# Receiva: Bittensor Global Hackathon 2026

Track 1: Build a Subnet. Author: Elvolution.

## 1. Problem

Pricing trade receivables, SME credit lines and collateralized debt is still done inside private factoring desks and credit funds. Buyers of risk cannot see how a discount was set, cannot compare independent views, and cannot check whether a pricing model stays accurate over time. Smaller lenders and platforms pay for opaque scores or build models alone.

## 2. Solution

Receiva creates a new digital commodity on Bittensor: the **priced risk quote**. For any anonymized receivable packet, the subnet returns:

- `default_probability` (0 to 1)
- `expected_days_to_pay`
- `fair_discount_bps`
- a confidence interval
- the `model_commitment_hash` of the model that produced it

Competing miners produce quotes. Validators score them later against realized outcomes, reward accuracy, calibration and originality, and publish a weight averaged consensus quote. The B2B API is the intended paid channel for buyers, which would give the subnet revenue beyond emissions; billing is not implemented yet.

## 3. Architecture

```
 Buyer / dashboard
        |
        v
  B2B API (FastAPI)  ---- consensus quote, leaderboard, weights, telemetry
        |
        v
  Validator neuron  -- signed commit -->  Miner neurons (gbm, weibull, bayes, ...)
        |           <-- commitments ---        |
        |           -- signed reveal -->       |
        |           <-- quotes + nonces --     |
        v
  Delayed ground truth -> scoring -> weights -> bt.SetWeights -> Bittensor
```

- **Transport.** Bittensor SDK v11 replaced Axon, Dendrite and Synapse with hotkey signed HTTP (btauth/1). `UnderwritingSynapse` keeps the request and response shape of a Synapse and travels as canonical JSON signed by the sender hotkey, bound to the receiver hotkey, the body bytes and a fresh nonce.
- **Commit-reveal.** Miners return only `H(round_id | canonical quote | nonce)` during commit. Reveals that do not match are rejected.
- **Delayed ground truth.** A round is scored only after the configured delay, so miners cannot see outcomes while quoting.
- **Chain.** `neurons/validator.py` submits weights with `bt.SetWeights`, which selects plaintext or commit-reveal automatically. `scripts/testnet_deploy.py` registers the subnet and neurons on testnet.

## 4. Incentive mechanism math

For miner `i` on task `t`: `p_it` predicted default probability, `d_it` predicted days to pay, `y_t` realized default, `D_t` realized days to pay.

**Losses**

- `Brier_i = mean_t (p_it - y_t)^2`
- `LogLoss_i = mean_t -[y_t log p_it + (1 - y_t) log(1 - p_it)]`
- `Pinball_i = mean over q in {0.10, 0.25, 0.50, 0.75, 0.90} of pinball loss of the implied log-normal days distribution`
- `ECE_i = sum_b (n_b / n) |mean p in b - mean y in b|` over 10 bins

Brier score and log loss are strictly proper: the expected loss is minimized by reporting the true probability.

**Accuracy**

Each loss becomes a skill `S = exp(-L / tau)` with `tau` set to the median loss of the window, and

```
A_i = S_brier^0.35 * S_logloss^0.25 * S_pinball^0.25 * S_ece^0.15
```

**Originality (anti-copycat)**

1. Dispersion gate: a linear ramp on `std(p_i)` from 0.005 (zero originality) to 0.05 (full originality).
2. Near exact relay detector: normalized mean absolute gap of default probabilities (60%) and log days to pay (40%). Full signal at gap 0.035, no signal at gap 0.080.
3. Disguised relay detector: symmetric affine R squared between logit default probabilities. Suspicion starts at 0.965 and is certain at 0.995.
4. Residual clustering: `r_it = logit(p_it) - median_j logit(p_jt)`, reported as a cosine similarity matrix in the proof panel for inspection. It does not change the weights.
5. Direction from commit timing: miner `i` is penalized for matching miner `j` only if `j` committed no later than `i`.

```
O_i = product_j (1 - C_ij) * dispersion_gate_i
Q_i = A_i^3 * O_i
w_i = Q_i^2 / sum_k Q_k^2
```

The published weights are smoothed across rounds with an EMA of 0.3.

A combined fingerprint of 0.20 or less raises no suspicion, and 0.80 or more counts as a certain copy.

## 5. Local subnet verification

Command: `PYTHONPATH=. .venv/bin/python scripts/run_local_network.py --rounds 8`. Six miner neurons and the validator communicated over real signed HTTP with commit-reveal. Log: `artifacts/local_run.log`. Results: `artifacts/local_run.json`.

| Miner | Strategy | Brier | Log loss | Pinball days | ECE | Originality | Copy score | Final EMA weight |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| uid 0 | gradient boosted hazard | 0.0806 | 0.2745 | 0.0871 | 0.0605 | 1.000 | 0.000 | 0.3630 |
| uid 1 | Weibull survival days | 0.0839 | 0.2860 | 0.1180 | 0.0648 | 1.000 | 0.000 | 0.1778 |
| uid 2 | Bayesian hierarchical sector | 0.0790 | 0.2692 | 0.1150 | 0.0608 | 1.000 | 0.000 | 0.2820 |
| uid 3 | noisy gradient boosted | 0.0889 | 0.3022 | 0.0940 | 0.0605 | 1.000 | 0.000 | 0.1773 |
| uid 4 | constant base rate | 0.1607 | 0.5020 | 0.2404 | 0.0317 | 0.000 | 0.000 | 0.0000 |
| uid 5 | relay copycat of uid 0 | 0.0807 | 0.2742 | 0.0872 | 0.0594 | 0.000 | 1.000 | 0.0000 |

The copycat matches uid 0 on accuracy (Brier 0.0807 versus 0.0806) but receives zero weight. The constant miner also receives zero weight. Unsigned requests to miners were rejected with HTTP 403.

## 6. Tests

`pytest -v tests`: 15 passed. Log: `artifacts/pytest_results.txt`.

- Properness: the true probability beats overconfident, underconfident, shifted and constant reports on Brier and log loss.
- Anti-copycat: the relay copycat and a disguised affine relay both fall below 1% weight while honest diverse models keep originality above 0.95; the copied source is not penalized.
- Trivial quotes are gated to zero.
- Synapse serialization round trip and commit-reveal binding.
- Signed HTTP: unsigned and foreign validator requests rejected (403), replay rejected (401), tampered reveal fails commitment verification.
- API endpoints and web routes.

## 7. Bittensor testnet verification

| Item | Value |
| --- | --- |
| Endpoint | `wss://test.finney.opentensor.ai:443` (reachable, synced) |
| SDK | bittensor 11.3.15, Python 3.12 |
| Subnet registration cost | 1.0 test TAO (live read) |
| Owner coldkey | `5Cm4ywH2azxJ8gWPFgpsdw76PbNsgMKmCVzomTgCZSvk2M9M` |
| Owner balance | 0 test TAO |
| NetUID | Not registered yet: awaiting testnet funding |
| Status file | `artifacts/testnet_deployment.json` |

Hotkeys created locally (public SS58 addresses):

| Role | SS58 |
| --- | --- |
| validator | `5DLM8Su4Y8kYjrfYch4gg4JUTWRFGzGFCzivahCqGnxsqbTx` |
| miner1 | `5HQrsSwxnUPxTA2iYZZhoM2PNnYGb1x1N3TtqpwbErP7yEZK` |
| miner2 | `5DnZpamow8XMBahjTSAsVP2Md7APMXCKahQRt2c6qAyqTuPX` |
| miner3 | `5CaLi4r3Jzx6u7ia2t7fBpjySP8PRKTswPexppP4G2ZhVRjh` |
| miner4 | `5DSXvuCK27VDCocdjw87gZQma5D3VEtfmDv162utEzgtcqzK` |
| miner5 | `5HYzGL9miX3KYU9bJ5Q9aF5LT86gmoHwJdnvotATkjJJDsJ6` |
| miner6 | `5CVWzr2k6Cmjhb7NqZnbxmLFNeVUrBo4bKWnx9gPuSMmkUSo` |

**Funding steps for Elvolution**

1. Open https://taoswap.org/testnet-faucet in a browser, connect a wallet and claim test TAO to `5Cm4ywH2azxJ8gWPFgpsdw76PbNsgMKmCVzomTgCZSvk2M9M`. About 2.2 test TAO covers subnet registration plus neuron registration. The faucet page asks people not to claim with scripts, so this step needs a person.
2. Run `.venv/bin/python scripts/testnet_deploy.py`. It registers the subnet, registers the seven hotkeys and writes the NetUID and extrinsic ids to `artifacts/testnet_deployment.json`.
3. Run the validator with `--network test --netuid <NetUID>` to submit weights, and record the extrinsic id.

## 8. Product surface

- `/` marketing landing with Mechanism, Scoring, Markets and Developers links, a theme toggle and an Open App button.
- `/app` workspace with its own sidebar: Dashboard, Price an invoice, Models, Model Weights, Network.
- First visit opens a 4 page walkthrough with visuals, progress dots, Skip, Back and Next, and the persona choice on the last page. Replay onboarding is in the sidebar.
- The Dashboard opens with a one click **Price a sample invoice** action above the fold. Raw NetUID, weights, Brier, ECE and fingerprint details sit in the collapsible Technical proof panel.
- Light and dark themes persist across `/` and `/app`.

## 9. Checkpoint 2 checklist

Checkpoint 2 closes Tue Dec 22, 2026, 7:59 AM PST / 4:59 PM WAT. Form: https://xsxo494365r.typeform.com/to/tUCKuQgw

| Item | Status |
| --- | --- |
| Working prototype repository | Ready locally, not yet published to GitHub |
| Miner, validator, scoring, anti-copycat | Done and tested |
| Local signed HTTP subnet run | Done, logs saved |
| B2B API and dashboard | Done, screenshots in `docs/screenshots/` |
| Testnet NetUID | Pending testnet funding of the owner coldkey |
| Draft walkthrough video | Not produced yet |
| Typeform submission | Not submitted; needs Elvolution's approval |

## 10. Honest limits

- The benchmark dataset is synthetic and labeled as such.
- Testnet registration and on chain weights are pending funding.
- The copycat in the local run receives source quotes through a simulated colluding channel after the honest miners commit, which is the relay attack the scoring is designed to catch.
