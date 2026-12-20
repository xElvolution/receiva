import numpy as np
import pytest

from receiva.dataset import generate, split
from receiva.models import BayesianSectorRisk, ConstantModel, GradientBoostedHazard, NoisyModel, WeibullSurvival
from receiva.scoring import (
    MinerWindow,
    brier,
    consensus_quote,
    ece,
    log_loss,
    pairwise_similarity,
    pinball_days,
    score_window,
)


def test_proper_scoring_rules_reward_truth():
    """Brier and log loss are strictly proper: the true probability beats any distorted report."""
    rng = np.random.default_rng(0)
    p_true = rng.uniform(0.02, 0.8, 20000)
    y = (rng.uniform(size=p_true.size) < p_true).astype(float)
    distorted = {
        "overconfident": np.clip(0.5 + 1.6 * (p_true - 0.5), 1e-4, 1 - 1e-4),
        "underconfident": 0.5 + 0.5 * (p_true - 0.5),
        "shifted": np.clip(p_true + 0.1, 1e-4, 1 - 1e-4),
        "constant": np.full_like(p_true, y.mean()),
    }
    for name, p in distorted.items():
        assert brier(p_true, y) < brier(p, y), name
        assert log_loss(p_true, y) < log_loss(p, y), name


def test_pinball_and_ece_reward_accuracy():
    rng = np.random.default_rng(1)
    actual = rng.lognormal(3.8, 0.25, 5000)
    assert pinball_days(actual, actual) < pinball_days(actual * 1.3, actual)
    y = (rng.uniform(size=5000) < 0.3).astype(float)
    calibrated = np.full(5000, 0.3)
    assert ece(calibrated, y) < ece(np.full(5000, 0.6), y)


def _scenario(seed=3, n=240):
    df = generate()
    s = split(df)
    tr, va = s["train"], s["vault"]
    va = va.sample(n, random_state=seed).reset_index(drop=True)
    preds = {}
    for k, M in [("gbm", GradientBoostedHazard), ("weibull", WeibullSurvival), ("bayes", BayesianSectorRisk),
                 ("noisy", NoisyModel), ("constant", ConstantModel)]:
        p, d, _, _ = M().fit(tr).predict(va)
        preds[k] = (p, d)
    rng = np.random.default_rng(seed)
    pc, dc = preds["gbm"]
    preds["copycat"] = (np.clip(pc + rng.normal(0, 0.003, n), 1e-4, 1 - 1e-4), dc * (1 + rng.normal(0, 0.002, n)))
    lb = np.log(preds["bayes"][0] / (1 - preds["bayes"][0]))
    preds["disguised"] = (1 / (1 + np.exp(-(0.85 * lb + 0.3))), preds["bayes"][1] ** 0.9 * 1.3)
    times = {"gbm": 1.2, "weibull": 1.5, "bayes": 1.1, "noisy": 1.4, "constant": 0.9, "copycat": 3.8, "disguised": 3.9}
    windows = [MinerWindow(k, preds[k][0], preds[k][1], times[k]) for k in preds]
    return score_window(windows, va.defaulted.to_numpy(), va.days_to_pay.to_numpy())


def test_copycat_weight_collapses_while_honest_miners_gain():
    res = _scenario()
    w = res["weights"]
    rows = {r["miner_id"]: r for r in res["miners"]}
    assert w["copycat"] < 0.01
    assert rows["copycat"]["copied_from"] == "gbm"
    assert rows["copycat"]["originality"] < 0.1
    assert w["disguised"] < 0.01
    assert rows["disguised"]["copied_from"] == "bayes"
    for honest in ["gbm", "weibull", "bayes", "noisy"]:
        assert rows[honest]["originality"] > 0.95, honest
    assert w["gbm"] > w["copycat"] * 20
    assert abs(sum(w.values()) - 1) < 1e-9


def test_constant_quotes_are_gated():
    res = _scenario()
    rows = {r["miner_id"]: r for r in res["miners"]}
    assert rows["constant"]["originality"] == 0.0
    assert res["weights"]["constant"] == 0.0


def test_source_is_not_punished_for_being_copied():
    res = _scenario()
    rows = {r["miner_id"]: r for r in res["miners"]}
    assert rows["gbm"]["originality"] == 1.0
    assert rows["bayes"]["originality"] == 1.0


def test_accurate_miner_outranks_noisy_miner():
    res = _scenario()
    rows = {r["miner_id"]: r for r in res["miners"]}
    assert rows["gbm"]["brier"] < rows["noisy"]["brier"]
    assert res["weights"]["gbm"] > res["weights"]["noisy"]


def test_fingerprint_matrix_symmetry():
    rng = np.random.default_rng(2)
    P = rng.uniform(0.05, 0.6, (4, 100))
    F = pairwise_similarity(P)
    assert np.allclose(F, F.T)
    assert np.allclose(np.diag(F), 1.0)


def test_consensus_is_weight_average():
    q = {
        "a": {"default_probability": 0.1, "expected_days_to_pay": 40, "fair_discount_bps": 100},
        "b": {"default_probability": 0.3, "expected_days_to_pay": 60, "fair_discount_bps": 300},
    }
    c = consensus_quote(q, {"a": 0.75, "b": 0.25})
    assert c["default_probability"] == pytest.approx(0.15)
    assert c["fair_discount_bps"] == pytest.approx(150)
