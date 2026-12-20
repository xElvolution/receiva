"""Receiva benchmark receivables dataset.

IMPORTANT: this is a SYNTHETIC BENCHMARK. No real company, obligor or invoice
is represented. It is generated from a documented structural model with
sector-level frailty, so that held-out outcomes exist for objective scoring
while the data stays fully open and reproducible. Swap in a licensed
real-outcome dataset (same schema) without changing miners or validators.

Generative story (all parameters are in ``GeneratorParams``):
- Each obligor has latent credit quality z, driven by observed financials
  (leverage, current ratio, payment history, prior defaults, size) plus noise.
- Sector frailty shifts baseline risk and payment speed per sector.
- Default within the horizon is a logistic function of z, aging, tenor,
  product type and collateral.
- Days-to-pay follows a log-normal (Weibull-like) hazard around the tenor,
  slowed by late aging and weak payment history; defaulted files resolve late.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .protocol import CURRENCIES, SECTORS

DATASET_LABEL = "Receiva synthetic benchmark v1 (no real obligors)"

FEATURE_COLUMNS = [
    "face_value",
    "tenor_days",
    "obligor_revenue_kusd",
    "obligor_leverage",
    "obligor_current_ratio",
    "obligor_dso_days",
    "aging_current",
    "aging_1_30",
    "aging_31_60",
    "aging_61_90",
    "aging_90_plus",
    "historical_on_time_ratio",
    "prior_defaults",
    "relationship_months",
    "collateral_coverage",
]

SECTOR_FRAILTY = {
    "agriculture": 0.35,
    "construction": 0.55,
    "energy": -0.10,
    "healthcare_supply": -0.25,
    "logistics": 0.10,
    "manufacturing": 0.00,
    "retail": 0.30,
    "technology": -0.30,
    "wholesale": 0.05,
}
SECTOR_SPEED = {  # multiplicative effect on days-to-pay
    "agriculture": 1.12,
    "construction": 1.25,
    "energy": 0.95,
    "healthcare_supply": 1.05,
    "logistics": 0.98,
    "manufacturing": 1.00,
    "retail": 0.90,
    "technology": 0.93,
    "wholesale": 1.02,
}
PRODUCTS = ["invoice", "sme_credit", "collateralized_debt"]
PRODUCT_RISK = {"invoice": 0.0, "sme_credit": 0.35, "collateralized_debt": -0.15}


@dataclass
class GeneratorParams:
    n: int = 12000
    seed: int = 20261220
    intercept: float = -3.05
    sector_frailty: dict = field(default_factory=lambda: dict(SECTOR_FRAILTY))


def _aging(rng: np.random.Generator, late_bias: np.ndarray) -> np.ndarray:
    # Dirichlet draws whose mass shifts toward late buckets as late_bias grows.
    base = np.array([6.0, 2.2, 1.0, 0.5, 0.3])
    out = np.empty((len(late_bias), 5))
    for i, b in enumerate(late_bias):
        alpha = base * np.array([np.exp(-1.2 * b), np.exp(-0.4 * b), 1.0, np.exp(0.6 * b), np.exp(1.0 * b)])
        out[i] = rng.dirichlet(alpha)
    return np.round(out, 4)


def generate(params: GeneratorParams | None = None) -> pd.DataFrame:
    p = params or GeneratorParams()
    rng = np.random.default_rng(p.seed)
    n = p.n

    sector = rng.choice(SECTORS, size=n, p=np.array([8, 12, 7, 8, 12, 16, 15, 10, 12]) / 100)
    product = rng.choice(PRODUCTS, size=n, p=[0.62, 0.23, 0.15])
    currency = rng.choice(CURRENCIES, size=n, p=[0.18, 0.10, 0.22, 0.50])
    tenor = rng.choice([15, 30, 45, 60, 90, 120, 180], size=n, p=[0.05, 0.30, 0.18, 0.25, 0.15, 0.05, 0.02])
    revenue = np.round(np.exp(rng.normal(7.2, 1.3, n)), 1)
    leverage = np.round(np.clip(rng.gamma(2.2, 1.1, n), 0.05, 9.0), 3)
    current_ratio = np.round(np.clip(rng.lognormal(0.35, 0.45, n), 0.2, 6.0), 3)
    on_time = np.round(np.clip(rng.beta(6.0, 1.8, n), 0.05, 1.0), 4)
    prior_defaults = rng.poisson(0.25 + 0.9 * (1 - on_time), n)
    relationship = rng.integers(1, 145, n)
    dso = np.round(np.clip(tenor * rng.lognormal(0.05, 0.25, n) + 20 * (1 - on_time), 5, 240), 1)
    collateral = np.where(
        product == "collateralized_debt",
        np.round(rng.uniform(0.6, 2.2, n), 3),
        np.where(product == "sme_credit", np.round(rng.uniform(0.0, 1.2, n), 3), np.round(rng.uniform(0.0, 0.3, n), 3)),
    )
    face = np.round(np.exp(rng.normal(9.6, 1.1, n)) * np.where(product == "invoice", 1.0, 2.5), 2)

    frailty = np.array([p.sector_frailty[s] for s in sector])
    prod_risk = np.array([PRODUCT_RISK[x] for x in product])

    # Latent weakness of the obligor.
    weakness = (
        0.38 * (leverage - 2.4)
        - 0.55 * (current_ratio - 1.4)
        - 3.2 * (on_time - 0.77)
        + 0.45 * prior_defaults
        - 0.18 * (np.log(revenue) - 7.2)
        - 0.004 * (relationship - 60)
        + rng.normal(0, 0.55, n)
    )
    aging = _aging(rng, np.clip(weakness + 0.3 * (dso / tenor - 1.0), -2, 3))
    late_share = aging[:, 3] + 1.8 * aging[:, 4]

    logit = (
        p.intercept
        + frailty
        + prod_risk
        + 0.95 * weakness
        + 3.4 * late_share
        + 0.0045 * (tenor - 45)
        - 0.55 * collateral
        + 0.25 * (currency == "NGN")
    )
    pd_true = 1.0 / (1.0 + np.exp(-logit))
    defaulted = (rng.uniform(size=n) < pd_true).astype(int)

    speed = np.array([SECTOR_SPEED[s] for s in sector])
    mu = np.log(tenor * speed) + 0.22 * late_share + 0.18 * (1 - on_time) + 0.05 * weakness
    sigma = 0.16 + 0.10 * late_share
    days = np.exp(rng.normal(mu, sigma))
    days = np.where(defaulted == 1, days * rng.uniform(1.6, 3.2, n), days)
    days = np.round(np.clip(days, 1, 1500), 1)

    # Recovery given default: collateral absorbs part of the loss.
    lgd = np.clip(0.62 - 0.30 * np.minimum(collateral, 1.5) + rng.normal(0, 0.05, n), 0.05, 0.95)

    df = pd.DataFrame(
        {
            "packet_id": [f"rcv_{i:06d}" for i in range(n)],
            "product": product,
            "face_value": face,
            "currency": currency,
            "tenor_days": tenor.astype(int),
            "sector": sector,
            "obligor_revenue_kusd": revenue,
            "obligor_leverage": leverage,
            "obligor_current_ratio": current_ratio,
            "obligor_dso_days": dso,
            "aging_current": aging[:, 0],
            "aging_1_30": aging[:, 1],
            "aging_31_60": aging[:, 2],
            "aging_61_90": aging[:, 3],
            "aging_90_plus": aging[:, 4],
            "historical_on_time_ratio": on_time,
            "prior_defaults": prior_defaults.astype(int),
            "relationship_months": relationship.astype(int),
            "collateral_coverage": collateral,
            "defaulted": defaulted,
            "days_to_pay": days,
            "loss_given_default": np.round(lgd, 4),
            "true_default_probability": np.round(pd_true, 6),
        }
    )
    # Renormalize aging after rounding so packet validation passes.
    cols = ["aging_current", "aging_1_30", "aging_31_60", "aging_61_90", "aging_90_plus"]
    df[cols] = df[cols].div(df[cols].sum(axis=1), axis=0).round(6)
    k = df[cols].to_numpy().argmax(axis=1)
    arr = df[cols].to_numpy()
    arr[np.arange(len(df)), k] += 1 - arr.sum(axis=1)
    df[cols] = np.clip(arr, 0, 1)
    return df


def split(df: pd.DataFrame, train_frac: float = 0.6, public_frac: float = 0.15) -> dict[str, pd.DataFrame]:
    """Train (miners), public sample (B2B examples) and held-out vault (validators only)."""
    n = len(df)
    a = int(n * train_frac)
    b = a + int(n * public_frac)
    return {
        "train": df.iloc[:a].reset_index(drop=True),
        "public": df.iloc[a:b].reset_index(drop=True),
        "vault": df.iloc[b:].reset_index(drop=True),
    }


def featurize(df: pd.DataFrame) -> pd.DataFrame:
    """Numeric design matrix shared by all miner models."""
    x = pd.DataFrame(index=df.index)
    x["log_face"] = np.log1p(df["face_value"].astype(float))
    x["tenor_days"] = df["tenor_days"].astype(float)
    x["log_revenue"] = np.log1p(df["obligor_revenue_kusd"].astype(float))
    x["leverage"] = df["obligor_leverage"].astype(float)
    x["current_ratio"] = df["obligor_current_ratio"].astype(float)
    x["dso_ratio"] = df["obligor_dso_days"].astype(float) / df["tenor_days"].astype(float)
    for c in ["aging_current", "aging_1_30", "aging_31_60", "aging_61_90", "aging_90_plus"]:
        x[c] = df[c].astype(float)
    x["late_share"] = df["aging_61_90"].astype(float) + df["aging_90_plus"].astype(float)
    x["on_time"] = df["historical_on_time_ratio"].astype(float)
    x["prior_defaults"] = df["prior_defaults"].astype(float)
    x["relationship_months"] = df["relationship_months"].astype(float)
    x["collateral"] = df["collateral_coverage"].astype(float)
    for s in SECTORS:
        x[f"sector_{s}"] = (df["sector"] == s).astype(float)
    for pr in PRODUCTS:
        x[f"product_{pr}"] = (df["product"] == pr).astype(float)
    for c in CURRENCIES:
        x[f"ccy_{c}"] = (df["currency"] == c).astype(float)
    return x


def packets_from_frame(df: pd.DataFrame) -> list[dict]:
    cols = [
        "packet_id", "product", "face_value", "currency", "tenor_days", "sector",
        "obligor_revenue_kusd", "obligor_leverage", "obligor_current_ratio", "obligor_dso_days",
        "aging_current", "aging_1_30", "aging_31_60", "aging_61_90", "aging_90_plus",
        "historical_on_time_ratio", "prior_defaults", "relationship_months", "collateral_coverage",
    ]
    return df[cols].to_dict(orient="records")
