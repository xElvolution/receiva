"""Competing quantitative underwriting models run by Receiva miners.

Three genuine, distinct model families:
  1. GradientBoostedHazard  LightGBM classifier (default) + LightGBM regressor (log days)
  2. WeibullSurvival        lifelines Weibull AFT for days-to-pay; default risk from a
                            discrete-time hazard view P(pay later than tenor + grace)
                            blended with a penalized logistic default model
  3. BayesianSectorRisk     hierarchical sector model: per-sector empirical-Bayes
                            intercepts and slopes shrunk to a global logistic fit,
                            with posterior-predictive credible intervals

Adversarial reference strategies used only to test the incentive mechanism:
  CopycatMiner   relays another miner's revealed quotes with tiny noise
  ConstantMiner  returns the training base rate and median days for everything
  NoisyMiner     a decent model degraded by noise
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pandas as pd

from .dataset import SECTORS, featurize
from .protocol import UnderwritingQuote, model_hash

FUNDING_BPS_PER_YEAR = 650.0  # benchmark cost of funds used to price tenor
RISK_PREMIUM_LOADING = 1.15  # loading on expected loss
EPS = 1e-6


def fair_discount_bps(pd_: np.ndarray, lgd: np.ndarray, days: np.ndarray, tenor: np.ndarray) -> np.ndarray:
    """Discount a buyer should demand: funding over the expected holding period plus loaded expected loss."""
    holding = np.maximum(days, tenor * 0.5)
    funding = FUNDING_BPS_PER_YEAR * holding / 365.0
    credit = 10000.0 * RISK_PREMIUM_LOADING * pd_ * lgd
    return np.round(funding + credit, 2)


def _lgd_estimate(df: pd.DataFrame) -> np.ndarray:
    return np.clip(0.62 - 0.30 * np.minimum(df["collateral_coverage"].to_numpy(float), 1.5), 0.05, 0.95)


class BaseModel:
    name = "base"

    def fit(self, train: pd.DataFrame) -> "BaseModel":
        raise NotImplementedError

    def predict(self, df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Return (pd, expected_days, ci_low, ci_high)."""
        raise NotImplementedError

    def commitment(self) -> str:
        return model_hash(self.name, self.params_summary())

    def params_summary(self) -> dict:
        return {"name": self.name}

    def quote(self, df: pd.DataFrame) -> list[UnderwritingQuote]:
        pd_, days, lo, hi = self.predict(df)
        pd_ = np.clip(pd_, EPS, 1 - EPS)
        bps = fair_discount_bps(pd_, _lgd_estimate(df), days, df["tenor_days"].to_numpy(float))
        mh = self.commitment()
        out = []
        for i, pid in enumerate(df["packet_id"].tolist()):
            p = float(pd_[i])
            out.append(
                UnderwritingQuote(
                    packet_id=pid,
                    default_probability=round(p, 6),
                    expected_days_to_pay=round(float(max(days[i], 0.0)), 3),
                    fair_discount_bps=float(np.clip(bps[i], 0, 10000)),
                    ci_low=round(float(np.clip(min(lo[i], p), 0, 1)), 6),
                    ci_high=round(float(np.clip(max(hi[i], p), 0, 1)), 6),
                    model_commitment_hash=mh,
                )
            )
        return out


class GradientBoostedHazard(BaseModel):
    name = "gradient_boosted_hazard"

    def __init__(self, seed: int = 7):
        self.seed = seed

    def fit(self, train: pd.DataFrame) -> "GradientBoostedHazard":
        import lightgbm as lgb

        x = featurize(train)
        self.cols = list(x.columns)
        common = dict(n_estimators=350, learning_rate=0.04, num_leaves=15, min_child_samples=40,
                      subsample=0.85, subsample_freq=1, colsample_bytree=0.85, random_state=self.seed, verbose=-1)
        self.clf = lgb.LGBMClassifier(**common).fit(x, train["defaulted"].to_numpy(int))
        self.reg = lgb.LGBMRegressor(**common).fit(x, np.log(train["days_to_pay"].to_numpy(float)))
        p = np.clip(self.clf.predict_proba(x)[:, 1], EPS, 1 - EPS)
        self.spread = float(np.std(np.log(p / (1 - p))) * 0.35)
        return self

    def predict(self, df):
        x = featurize(df)[self.cols]
        p = np.clip(self.clf.predict_proba(x)[:, 1], EPS, 1 - EPS)
        days = np.exp(self.reg.predict(x))
        logit = np.log(p / (1 - p))
        lo = 1 / (1 + np.exp(-(logit - 1.28 * self.spread)))
        hi = 1 / (1 + np.exp(-(logit + 1.28 * self.spread)))
        return p, days, lo, hi

    def params_summary(self):
        return {"name": self.name, "seed": self.seed, "trees": int(self.clf.n_estimators_)}


class WeibullSurvival(BaseModel):
    name = "weibull_survival_days"
    GRACE_DAYS = 30.0

    def fit(self, train: pd.DataFrame) -> "WeibullSurvival":
        from lifelines import WeibullAFTFitter
        from sklearn.linear_model import LogisticRegression
        from sklearn.preprocessing import StandardScaler

        x = featurize(train)
        self.cols = list(x.columns)
        self.scaler = StandardScaler().fit(x)
        xs = pd.DataFrame(self.scaler.transform(x), columns=self.cols, index=x.index)
        aft_df = xs.copy()
        aft_df["T"] = train["days_to_pay"].to_numpy(float)
        aft_df["E"] = 1
        self.aft = WeibullAFTFitter(penalizer=0.01).fit(aft_df, duration_col="T", event_col="E")
        self.logit = LogisticRegression(C=1.0, max_iter=2000).fit(xs, train["defaulted"].to_numpy(int))
        # Calibrate the survival-implied late probability to observed default rates (Platt on train).
        late = self._late_prob(xs, train["tenor_days"].to_numpy(float))
        z = np.log(np.clip(late, EPS, 1 - EPS) / np.clip(1 - late, EPS, 1)).reshape(-1, 1)
        self.platt = LogisticRegression(C=1e3, max_iter=1000).fit(z, train["defaulted"].to_numpy(int))
        return self

    def _late_prob(self, xs: pd.DataFrame, tenor: np.ndarray) -> np.ndarray:
        horizon = pd.Series(tenor + self.GRACE_DAYS, index=xs.index)
        surv = self.aft.predict_survival_function(xs, times=None)
        # Evaluate S(tenor + grace) per row by interpolation on the fitted time grid.
        grid = surv.index.to_numpy(float)
        vals = surv.to_numpy()
        out = np.empty(xs.shape[0])
        for j, t in enumerate(horizon.to_numpy(float)):
            k = np.searchsorted(grid, t)
            k = min(max(k, 0), len(grid) - 1)
            out[j] = vals[k, j]
        return 1.0 - out

    def predict(self, df):
        x = featurize(df)[self.cols]
        xs = pd.DataFrame(self.scaler.transform(x), columns=self.cols, index=x.index)
        days = self.aft.predict_expectation(xs).to_numpy(float)
        late = self._late_prob(xs, df["tenor_days"].to_numpy(float))
        z = np.log(np.clip(late, EPS, 1 - EPS) / np.clip(1 - late, EPS, 1)).reshape(-1, 1)
        p_surv = self.platt.predict_proba(z)[:, 1]
        p_log = self.logit.predict_proba(xs)[:, 1]
        p = np.clip(0.5 * p_surv + 0.5 * p_log, EPS, 1 - EPS)
        se = np.sqrt(p * (1 - p) / 400.0) + 0.02
        return p, days, np.clip(p - 1.28 * se, 0, 1), np.clip(p + 1.28 * se, 0, 1)

    def params_summary(self):
        return {"name": self.name, "params": [round(float(x), 6) for x in self.aft.params_.to_numpy().ravel()]}


class BayesianSectorRisk(BaseModel):
    """Hierarchical logistic model with sector random intercepts and partial pooling."""

    name = "bayesian_hierarchical_sector"

    def fit(self, train: pd.DataFrame) -> "BayesianSectorRisk":
        from sklearn.linear_model import LogisticRegression, Ridge
        from sklearn.preprocessing import StandardScaler

        x = featurize(train)
        self.cols = [c for c in x.columns if not c.startswith("sector_")]
        self.scaler = StandardScaler().fit(x[self.cols])
        xs = self.scaler.transform(x[self.cols])
        y = train["defaulted"].to_numpy(int)
        self.global_lr = LogisticRegression(C=0.5, max_iter=3000).fit(xs, y)
        g_logit = self.global_lr.decision_function(xs)

        sectors = train["sector"].to_numpy()
        self.sector_shift: dict[str, float] = {}
        self.sector_n: dict[str, int] = {}
        # Empirical-Bayes sector intercept: shrink sector residual log-odds toward 0.
        prior_strength = 60.0
        for s in SECTORS:
            m = sectors == s
            self.sector_n[s] = int(m.sum())
            if m.sum() == 0:
                self.sector_shift[s] = 0.0
                continue
            obs = y[m].mean()
            exp = (1 / (1 + np.exp(-g_logit[m]))).mean()
            raw = math.log((obs + 1e-3) / (1 - obs + 1e-3)) - math.log((exp + 1e-3) / (1 - exp + 1e-3))
            w = m.sum() / (m.sum() + prior_strength)
            self.sector_shift[s] = float(w * raw)
        # Sector-specific slope adjustments on the key risk drivers, ridge-shrunk.
        self.sector_slopes: dict[str, np.ndarray] = {}
        key = [self.cols.index(c) for c in ["leverage", "on_time", "late_share", "collateral"]]
        self.key_idx = key
        resid = y - 1 / (1 + np.exp(-(g_logit + np.array([self.sector_shift[s] for s in sectors]))))
        for s in SECTORS:
            m = sectors == s
            if m.sum() < 30:
                self.sector_slopes[s] = np.zeros(len(key))
                continue
            r = Ridge(alpha=25.0).fit(xs[m][:, key], resid[m])
            self.sector_slopes[s] = r.coef_ * 4.0  # map probability residual to logit scale

        ld = np.log(train["days_to_pay"].to_numpy(float))
        self.days_ridge = Ridge(alpha=2.0).fit(xs, ld)
        self.sector_days: dict[str, float] = {}
        dres = ld - self.days_ridge.predict(xs)
        for s in SECTORS:
            m = sectors == s
            w = m.sum() / (m.sum() + 40.0) if m.sum() else 0.0
            self.sector_days[s] = float(w * dres[m].mean()) if m.sum() else 0.0
        self.days_sigma = float(np.std(dres))
        return self

    def predict(self, df):
        x = featurize(df)[self.cols]
        xs = self.scaler.transform(x)
        sectors = df["sector"].to_numpy()
        logit = self.global_lr.decision_function(xs)
        logit = logit + np.array([self.sector_shift.get(s, 0.0) for s in sectors])
        logit = logit + np.array([xs[i, self.key_idx] @ self.sector_slopes.get(s, 0) for i, s in enumerate(sectors)])
        p = np.clip(1 / (1 + np.exp(-logit)), EPS, 1 - EPS)
        ld = self.days_ridge.predict(xs) + np.array([self.sector_days.get(s, 0.0) for s in sectors])
        days = np.exp(ld + 0.5 * self.days_sigma ** 2)
        # Posterior uncertainty shrinks with sector sample size.
        n_s = np.array([self.sector_n.get(s, 0) for s in sectors], float)
        sd = np.sqrt(1.0 / (n_s + 60.0)) + 0.08
        lo = 1 / (1 + np.exp(-(logit - 1.28 * sd)))
        hi = 1 / (1 + np.exp(-(logit + 1.28 * sd)))
        return p, days, lo, hi

    def params_summary(self):
        return {"name": self.name, "shifts": {k: round(v, 4) for k, v in self.sector_shift.items()}}


# ---------------------------------------------------------------- adversaries


class NoisyModel(BaseModel):
    name = "noisy_gradient_boosted"

    def __init__(self, noise: float = 0.9, seed: int = 11):
        self.inner = GradientBoostedHazard(seed=seed)
        self.noise = noise
        self.rng = np.random.default_rng(seed)

    def fit(self, train):
        self.inner.fit(train)
        return self

    def predict(self, df):
        p, d, lo, hi = self.inner.predict(df)
        logit = np.log(p / (1 - p)) + self.rng.normal(0, self.noise, len(p))
        p2 = 1 / (1 + np.exp(-logit))
        return p2, d * np.exp(self.rng.normal(0, 0.12, len(d))), np.clip(lo - 0.05, 0, 1), np.clip(hi + 0.05, 0, 1)

    def commitment(self):
        return model_hash(self.name, {"noise": self.noise})


class ConstantModel(BaseModel):
    name = "constant_base_rate"

    def fit(self, train):
        self.rate = float(train["defaulted"].mean())
        self.days = float(train["days_to_pay"].median())
        return self

    def predict(self, df):
        n = len(df)
        p = np.full(n, self.rate)
        return p, np.full(n, self.days), np.clip(p - 0.1, 0, 1), np.clip(p + 0.1, 0, 1)


MODEL_REGISTRY = {
    "gbm": GradientBoostedHazard,
    "weibull": WeibullSurvival,
    "bayes": BayesianSectorRisk,
    "noisy": NoisyModel,
    "constant": ConstantModel,
}
