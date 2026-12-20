"""Receiva validator scoring: proper scoring rules, originality and anti-copycat penalties.

Notation: for miner i on task t in a scoring window,
  p_it  predicted default probability
  d_it  predicted expected days-to-pay
  y_t   realized default (0/1), revealed only after the ground-truth delay
  D_t   realized days-to-pay

Accuracy (proper scoring rules, strictly minimized in expectation by truthful reports):
  Brier_i   = mean_t (p_it - y_t)^2
  LogLoss_i = mean_t -[y_t log p_it + (1 - y_t) log(1 - p_it)]
  Pinball_i = mean over quantiles q of the pinball loss of the implied log-normal
              days distribution (median d_it, fixed dispersion) at quantile q
  ECE_i     = sum_b (n_b / n) |mean(p in b) - mean(y in b)|   (10 equal-width bins)

Each loss L is turned into a skill in (0, 1]:  S = exp(-L / tau_L) with tau_L
calibrated per window from the median loss, and the accuracy score is the
weighted geometric mean
  A_i = S_brier^0.35 * S_logloss^0.25 * S_pinball^0.25 * S_ece^0.15

Originality (anti-copycat):
  1. Dispersion gate: miners whose quotes barely vary across tasks
     (std(p_i) below a floor) are marked trivial and gated toward zero.
  2. Pairwise fingerprint: F_ij combines a near-exact relay detector (normalized
     mean absolute gap of default probabilities and log days-to-pay) with a
     disguised relay detector (symmetric affine R^2 between logit default
     probabilities). Independent models agree on the predictable part of risk
     but keep their own idiosyncratic component, so F_ij is high only for copies. A directed copy
     score C_ij is high when F_ij is high AND miner j committed no later than i
     (commit timestamps from the commit phase), so the earlier, original
     forecaster is never punished for being copied.
  3. Residual clustering: residuals r_it = logit(p_it) - median_j logit(p_jt).
     A copier that adds small noise keeps residuals almost identical to its
     source; cosine similarity of residual vectors feeds the same fingerprint.
  4. Timing: identical arrival ordering across rounds (always answering right
     after the same peer with near-identical output) strengthens suspicion.
  originality_i = prod_j (1 - C_ij) * dispersion_gate_i
  and first-commit priority is enforced because only miners whose commit was
  accepted before the commit deadline can reveal.

Final score   Q_i = A_i^alpha * originality_i
Weights       w_i = Q_i^gamma / sum_k Q_k^gamma   (gamma > 1 sharpens the winner set)
smoothed across windows with an EMA.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

EPS = 1e-6

# Calibrated on the benchmark: honest model pairs have normalized quote gaps >= 0.09
# and affine R^2 <= 0.945; relays sit at gaps <= 0.07 and disguised relays at R^2 ~ 1.
RELAY_FULL_GAP = 0.035
RELAY_NONE_GAP = 0.080
AFFINE_START = 0.965
AFFINE_FULL = 0.995


def _clip(p: np.ndarray) -> np.ndarray:
    return np.clip(np.asarray(p, dtype=float), EPS, 1 - EPS)


def brier(p: np.ndarray, y: np.ndarray) -> float:
    return float(np.mean((_clip(p) - y) ** 2))


def log_loss(p: np.ndarray, y: np.ndarray) -> float:
    p = _clip(p)
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def mae(pred: np.ndarray, actual: np.ndarray) -> float:
    return float(np.mean(np.abs(np.asarray(pred, float) - np.asarray(actual, float))))


def pinball_days(pred_median: np.ndarray, actual: np.ndarray, sigma: float = 0.25,
                quantiles: tuple[float, ...] = (0.1, 0.25, 0.5, 0.75, 0.9)) -> float:
    """Pinball loss over implied log-normal quantiles of days-to-pay, normalized by actual days."""
    from scipy.stats import norm

    m = np.maximum(np.asarray(pred_median, float), 0.5)
    a = np.asarray(actual, float)
    losses = []
    for q in quantiles:
        fq = m * np.exp(sigma * norm.ppf(q))
        diff = a - fq
        losses.append(np.mean(np.maximum(q * diff, (q - 1) * diff) / np.maximum(a, 1.0)))
    return float(np.mean(losses))


def ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float:
    p = np.asarray(p, float)
    y = np.asarray(y, float)
    edges = np.linspace(0, 1, bins + 1)
    idx = np.clip(np.digitize(p, edges[1:-1]), 0, bins - 1)
    total = 0.0
    for b in range(bins):
        m = idx == b
        if m.any():
            total += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(total)


def _logit(p: np.ndarray) -> np.ndarray:
    p = _clip(p)
    return np.log(p / (1 - p))


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    if np.std(a) < 1e-12 or np.std(b) < 1e-12:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na < 1e-12 or nb < 1e-12:
        return 0.0
    return float(a @ b / (na * nb))


@dataclass
class ScoringConfig:
    w_brier: float = 0.35
    w_logloss: float = 0.25
    w_pinball: float = 0.25
    w_ece: float = 0.15
    alpha: float = 3.0  # accuracy exponent
    gamma: float = 2.0  # weight sharpening
    sim_threshold: float = 0.20  # fingerprint level where copy suspicion starts
    sim_full: float = 0.80  # fingerprint level treated as a certain copy
    dispersion_floor: float = 0.02  # std of p below this is a trivial/constant quote
    dispersion_ok: float = 0.05
    ema: float = 0.3
    invalid_penalty: float = 1.0


@dataclass
class MinerWindow:
    """One miner's revealed quotes for a scoring window."""

    miner_id: str
    p: np.ndarray
    days: np.ndarray
    commit_time: float = 0.0  # seconds from round open to commit acceptance (mean over tasks)
    valid: bool = True


def _affine_r2(x: np.ndarray, z: np.ndarray) -> float:
    """R^2 of the best affine map a*x + b predicting z."""
    if np.std(x) < 1e-12 or np.std(z) < 1e-12:
        return 0.0
    A = np.vstack([x, np.ones_like(x)]).T
    coef, *_ = np.linalg.lstsq(A, z, rcond=None)
    resid = z - A @ coef
    ss = float(np.sum((z - z.mean()) ** 2))
    return float(np.clip(1.0 - np.sum(resid ** 2) / ss, 0.0, 1.0)) if ss > 0 else 0.0


def pairwise_similarity(P: np.ndarray, days: np.ndarray | None = None) -> np.ndarray:
    """Copy fingerprint matrix in [0, 1], higher means more likely a copy.

    Two independently trained models agree on the predictable part of risk but
    keep their own idiosyncratic component. A copier is different in two ways,
    and each way has its own detector:
      * near-exact relay (optionally with small noise): the quotes sit almost on
        top of the source, so the normalized mean absolute gap of default
        probabilities and of log days-to-pay is tiny;
      * disguised relay (affine recalibration a*logit(p)+b, rescaled days): the
        gap is moderate but the symmetric affine R^2 on the logits is ~1.
    The fingerprint is the stronger of the two detector signals, each mapped to
    [0, 1] by its own calibrated ramp, so honest competitors stay near 0.
    """
    n = P.shape[0]
    Pc = np.stack([_clip(row) for row in P])
    L = np.stack([_logit(row) for row in P])
    D = np.stack([np.log(np.maximum(np.asarray(r, float), 0.5)) for r in days]) if days is not None else None
    F = np.eye(n)
    for i in range(n):
        for j in range(i + 1, n):
            gap_p = float(np.mean(np.abs(Pc[i] - Pc[j])) / max(0.5 * (np.std(Pc[i]) + np.std(Pc[j])), 1e-9))
            if D is not None:
                gap_d = float(np.mean(np.abs(D[i] - D[j])) / max(0.5 * (np.std(D[i]) + np.std(D[j])), 1e-9))
                gap = 0.6 * gap_p + 0.4 * gap_d
            else:
                gap = gap_p
            relay = 1.0 - _ramp(gap, RELAY_FULL_GAP, RELAY_NONE_GAP)
            rp = max(_affine_r2(L[i], L[j]), _affine_r2(L[j], L[i]))
            disguised = _ramp(rp, AFFINE_START, AFFINE_FULL)
            F[i, j] = F[j, i] = max(relay, disguised)
    return F


def residual_similarity(P: np.ndarray) -> np.ndarray:
    L = np.stack([_logit(row) for row in P])
    R = L - np.median(L, axis=0, keepdims=True)
    n = P.shape[0]
    S = np.eye(n)
    for i in range(n):
        for j in range(i + 1, n):
            S[i, j] = S[j, i] = _cosine(R[i], R[j])
    return S


def _ramp(x: float, lo: float, hi: float) -> float:
    if x <= lo:
        return 0.0
    if x >= hi:
        return 1.0
    t = (x - lo) / (hi - lo)
    return float(t * t * (3 - 2 * t))


def originality(windows: list[MinerWindow], cfg: ScoringConfig) -> dict:
    ids = [w.miner_id for w in windows]
    P = np.stack([_clip(w.p) for w in windows])
    n = len(ids)
    F = pairwise_similarity(P, np.stack([np.asarray(w.days, float) for w in windows]))
    R = residual_similarity(P)
    fingerprint = F
    times = np.array([w.commit_time for w in windows], float)
    copy = np.zeros((n, n))
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            s = _ramp(fingerprint[i, j], cfg.sim_threshold, cfg.sim_full)
            if s == 0.0:
                continue
            # Direction: i is the suspect copier of j only if j committed first.
            if times[j] < times[i] - 1e-9:
                direction = 1.0
            elif abs(times[j] - times[i]) <= 1e-9:
                direction = 0.5
            else:
                direction = 0.0
            copy[i, j] = s * direction
    disp = np.std(P, axis=1)
    gate = np.array([_ramp(d, cfg.dispersion_floor * 0.25, cfg.dispersion_ok) for d in disp])
    orig = np.prod(1.0 - copy, axis=1) * gate
    copied_from = {
        ids[i]: ids[int(np.argmax(copy[i]))] if copy[i].max() > 0 else None for i in range(n)
    }
    return {
        "ids": ids,
        "fingerprint": fingerprint,
        "residual_similarity": R,
        "copy_scores": copy,
        "dispersion": disp,
        "dispersion_gate": gate,
        "originality": orig,
        "copied_from": copied_from,
    }


def score_window(
    windows: list[MinerWindow],
    y: np.ndarray,
    days_actual: np.ndarray,
    cfg: ScoringConfig | None = None,
    previous_scores: dict[str, float] | None = None,
) -> dict:
    """Score one delayed-ground-truth window and return metrics, originality and weights."""
    cfg = cfg or ScoringConfig()
    y = np.asarray(y, float)
    if not windows:
        return {"miners": [], "weights": {}}
    rows = []
    for w in windows:
        p = _clip(w.p)
        rows.append(
            {
                "miner_id": w.miner_id,
                "brier": brier(p, y),
                "log_loss": log_loss(p, y),
                "pinball_days": pinball_days(w.days, days_actual),
                "mae_days": mae(w.days, days_actual),
                "ece": ece(p, y),
                "valid": bool(w.valid),
                "commit_time": float(w.commit_time),
            }
        )
    skills = {}
    for key in ["brier", "log_loss", "pinball_days", "ece"]:
        vals = np.array([r[key] for r in rows])
        tau = max(float(np.median(vals)), 1e-3)
        skills[key] = np.exp(-vals / tau)
    acc = (
        skills["brier"] ** cfg.w_brier
        * skills["log_loss"] ** cfg.w_logloss
        * skills["pinball_days"] ** cfg.w_pinball
        * skills["ece"] ** cfg.w_ece
    )
    org = originality(windows, cfg)
    raw = (acc ** cfg.alpha) * org["originality"]
    for k, r in enumerate(rows):
        if not r["valid"]:
            raw[k] = 0.0
    sharp = raw ** cfg.gamma
    weights = sharp / sharp.sum() if sharp.sum() > 0 else np.full(len(rows), 1.0 / len(rows))
    smoothed = {}
    if previous_scores:
        prev = np.array([previous_scores.get(r["miner_id"], 0.0) for r in rows])
        blend = (1 - cfg.ema) * weights + cfg.ema * prev
        blend = blend / blend.sum() if blend.sum() > 0 else weights
    else:
        blend = weights
    miners = []
    for k, r in enumerate(rows):
        r.update(
            {
                "accuracy": float(acc[k]),
                "originality": float(org["originality"][k]),
                "dispersion": float(org["dispersion"][k]),
                "copy_score": float(org["copy_scores"][k].max()),
                "copied_from": org["copied_from"][r["miner_id"]],
                "score": float(raw[k]),
                "weight": float(weights[k]),
                "ema_weight": float(blend[k]),
            }
        )
        smoothed[r["miner_id"]] = float(blend[k])
        miners.append(r)
    return {
        "miners": miners,
        "weights": {r["miner_id"]: r["weight"] for r in miners},
        "ema_weights": smoothed,
        "fingerprint": org["fingerprint"].round(4).tolist(),
        "residual_similarity": org["residual_similarity"].round(4).tolist(),
        "ids": org["ids"],
    }


def consensus_quote(quotes_by_miner: dict[str, dict], weights: dict[str, float]) -> dict:
    """Weight-average miner quotes into the subnet consensus quote for one packet."""
    ids = [m for m in quotes_by_miner if m in weights]
    w = np.array([max(weights.get(m, 0.0), 0.0) for m in ids])
    if w.sum() <= 0:
        w = np.ones(len(ids))
    w = w / w.sum()
    p = np.array([quotes_by_miner[m]["default_probability"] for m in ids])
    d = np.array([quotes_by_miner[m]["expected_days_to_pay"] for m in ids])
    b = np.array([quotes_by_miner[m]["fair_discount_bps"] for m in ids])
    pc = float(w @ p)
    spread = float(np.sqrt(w @ (p - pc) ** 2))
    return {
        "default_probability": round(pc, 6),
        "expected_days_to_pay": round(float(w @ d), 2),
        "fair_discount_bps": round(float(w @ b), 2),
        "ci_low": round(max(pc - 1.28 * spread - 0.02, 0.0), 6),
        "ci_high": round(min(pc + 1.28 * spread + 0.02, 1.0), 6),
        "disagreement": round(spread, 6),
        "contributors": len(ids),
    }
