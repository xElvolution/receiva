# Receiva — Technical Proposal & Bittensor Subnet Architecture

**2026 Bittensor Global Hackathon · Track 1: Build a Subnet**
**Live Workspace:** https://receiva.ovlelab.com · **Investor & Technical Deck:** [docs/Receiva-Overview.pdf](docs/Receiva-Overview.pdf) · **Repository:** https://github.com/xElvolution/receiva

---

## 1. Executive Summary & Proposed Solution

Invoice factors, trade-finance platforms, and SME credit funds underwrite trillions of dollars in B2B receivables annually. Today, underwriting is trapped inside slow, siloed single-model risk desks that suffer from:

- **Single-model concentration risk:** A factor relying on one internal logistic regression or rules engine misses sector regime shifts and payment-horizon drift.
- **Slow manual credit committees:** Small and mid-market suppliers routinely wait days for an advance quote on a 60-day invoice.
- **Gamed AI marketplaces:** Naive decentralized ML networks fail when relay copycats scrape and echo the top miner's outputs for free emissions.

**Receiva** turns B2B credit and receivables underwriting into an open, verifiable Bittensor subnet scored against realized cash outcomes. Independent quantitative risk models compete over signed commit-reveal rounds to price anonymized receivable packets, and validators aggregate honest models into a sub-second B2B consensus quote served via `POST /api/quote`.

### What Every Consensus Quote Delivers (`POST /api/quote`)

| Output Field | Definition | Value to Credit Desk / Factor |
| --- | --- | --- |
| **Calibrated Default Probability** | Probability that the obligor fails to settle the receivable | Scored via Brier score, log loss, and Expected Calibration Error (ECE) |
| **Expected Days to Pay** | Forecast settlement horizon with 80% confidence bounds | Scored via pinball loss; drives working-capital duration pricing |
| **Fair Discount Rate (bps)** | Risk-adjusted advance discount rate across honest models | Directly actionable pricing quote for invoice factoring desks |
| **Per-Miner Spread & Weights** | Disagreement band across honest miners (excluding zeroed bots) | Flags high-uncertainty receivables for secondary review |

---

## 2. Technical Architecture

Receiva is built on **Python 3.12**, **Bittensor SDK v11 (`bittensor 11.3.15`)**, **FastAPI**, **LightGBM**, and **lifelines**.

```text
[1. Validator Tasking]     -->  [2. Signed Commit & Reveal]   -->  [3. Delayed Proper Scoring]  -->  [4. On-Chain + B2B API]
Held-out receivable packets     H(round | quote | nonce)           Realized defaults & days          bt.SetWeights (EMA)
Signed HTTP (btauth/1)          uid0: LightGBM Hazard              Brier + LogLoss + Pinball + ECE   FastAPI POST /api/quote
                                uid1: Weibull AFT Survival         Anti-Copycat Gate:                Interactive Web Desk
                                uid2: Bayesian Sector Risk         Dispersion + Gap + Affine R²
                                uid3: Noisy GBM / uid4-5: Bots     w ~ (acc^3 * orig)^2
```

### Core Modules

| Module | Responsibility | Security & Verification |
| --- | --- | --- |
| `receiva/protocol.py` | `UnderwritingSynapse`, schema validation, canonical JSON, commit-reveal hashing | Rejects reveals not matching stored `H(round \| quote \| nonce)` |
| `receiva/scoring.py` | Brier, log loss, pinball loss, ECE, dispersion gate, quote gap, symmetric affine $R^2$ | Steep weight concentration $w_i \propto (\text{acc}_i^3 \cdot \text{orig}_i)^2$ with EMA smoothing |
| `neurons/miner.py` & `validator.py` | Signed `btauth/1` HTTP commit/reveal rounds, delayed scoring, `bt.SetWeights` | Rejects unsigned/foreign requests (`403`) and replayed nonces (`401`) |
| `api/server.py` | 8 FastAPI endpoints (`/api/quote`, `/leaderboard`, `/weights`, `/matrix`, `/telemetry`) | Synced live telemetry against `wss://test.finney.opentensor.ai:443` |

---

## 3. Incentive Mechanism & Anti-Copycat Defense

- **Strictly proper scoring rules:** Brier score and log loss ensure miners maximize expected emissions only by reporting true calibrated probabilities.
- **Held-out delayed outcomes:** Ground truth is joined strictly after the commit window closes, preventing label leakage.
- **Four-layer anti-copycat filter:**
  1. **Dispersion gate** rejects constant base-rate bots outputting flat predictions across diverse invoices.
  2. **Normalized quote gap** catches near-exact relays copying another miner's vector.
  3. **Symmetric affine $R^2$** catches disguised relays applying linear scaling or small noise to an honest miner's quotes.
  4. **Arrival-time directionality** uses commit timestamps so only the later committer is penalized, protecting the original modeler.

### Verified 8-Round Signed-HTTP Weight Results

| UID | Model / Strategy | Final Weight |
| --- | --- | ---: |
| `uid 0` | LightGBM Gradient Boosted Hazard | **0.3630** |
| `uid 2` | Bayesian Hierarchical Sector Risk | **0.2820** |
| `uid 1` | Lifelines Weibull AFT Survival | **0.1778** |
| `uid 3` | Noisy GBM (Weaker Honest) | **0.1773** |
| `uid 4` | Constant Base-Rate Adversary | **0.0000** |
| `uid 5` | Relay Copycat of `uid 0` + Noise | **0.0000** |

---

## 4. Bittensor Integration Plan

- **Native v11 Transport (`btauth/1`):** All miner-validator traffic uses Bittensor SDK v11 hotkey-signed HTTP binding sender hotkey, receiver hotkey, canonical body bytes, and nonces.
- **On-Chain Weight Setting (`bt.SetWeights`):** Validators compute EMA-smoothed consensus weights across each evaluation epoch and submit them on-chain via `bt.SetWeights` (supporting both plaintext and commit-reveal weights).
- **Rolling-Window Tempo Alignment:** Validators continuously score on the rolling cohort of receivables whose maturity windows have just settled, bridging 30–90 day B2B invoice tenors with Bittensor's ~360-block tempo.
- **Testnet Deployment Pipeline:** Live chain telemetry connects to `wss://test.finney.opentensor.ai:443`. Owner coldkey `5Cm4ywH2azxJ8gWPFgpsdw76PbNsgMKmCVzomTgCZSvk2M9M` and `scripts/testnet_deploy.py` automate `RegisterSubnet`, `BurnedRegister` for validator + 6 miner hotkeys, and live on-chain `SetWeights` verification.

> **Data Transparency:** Current benchmark receivables come from the **Receiva synthetic benchmark v1** (`receiva/dataset.py`); no real company, obligor, or invoice is represented. The schema is engineered for drop-in replacement by public historical credit benchmarks (Phase 2) and licensed factoring/bureau outcome feeds (Phase 3).

---

## 5. Business Model

1. **Per-Quote API Billing:** Usage-based pricing on `POST /api/quote` for invoice factors, B2B BNPL platforms, and embedded trade-credit lenders.
2. **Enterprise Calibration Tier:** Monthly SaaS subscription providing custom obligor-sector weighting, confidence intervals, and full per-miner spread diagnostics.
3. **Subnet Owner Emissions:** Bittensor subnet owner emissions aligned with sustained forecasting accuracy and external B2B underwriting demand.

---

## 6. Execution Roadmap

- **Phase 1 — Core Subnet & Verification (Complete · Dec 2026)**
  - Cryptographic commit-reveal protocol (`btauth/1`), strictly proper scoring rules, and 4-layer anti-copycat defense.
  - 8-round signed-HTTP verification proving `0.0000` weight to constant and relay adversaries.
  - Automated pytest suite, FastAPI B2B quote API, and interactive monochrome underwriting workspace.
- **Phase 2 — Live Testnet NetUID & Real Historical Benchmark (Dec 2026 – Jan 2027)**
  - Register live Bittensor Testnet NetUID + 7 neurons via `scripts/testnet_deploy.py` and publish verifiable on-chain `SetWeights` extrinsics.
  - Add a public historical SME credit/invoice default benchmark alongside synthetic v1.
  - Harden adversarial test coverage (blended/averaging and monotone-warped copycats) for Final Submission (Jan 19, 2027).
- **Phase 3 — Mainnet & B2B Pilots (Q2 2027)**
  - Onboard licensed real-world B2B receivable and factoring outcome feeds.
  - Bittensor Mainnet subnet launch and pilot API contracts with factoring desks and on-chain RWA credit protocols.
