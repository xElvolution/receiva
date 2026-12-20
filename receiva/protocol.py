"""Receiva wire protocol.

Bittensor SDK v11 replaced the Axon/Dendrite/Synapse stack with hotkey-signed
HTTP (btauth/1). ``UnderwritingSynapse`` keeps the familiar Synapse shape
(request fields set by the validator, response fields filled by the miner) on
top of signed JSON over HTTP, so every request is bound to the sender hotkey,
the receiver hotkey, the exact body bytes and a fresh nonce.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

PROTOCOL_VERSION = "receiva/1"
COMMIT_PATH = "/v1/commit"
REVEAL_PATH = "/v1/reveal"
HEALTH_PATH = "/v1/health"

ProductType = Literal["invoice", "sme_credit", "collateralized_debt"]

SECTORS = [
    "agriculture",
    "construction",
    "energy",
    "healthcare_supply",
    "logistics",
    "manufacturing",
    "retail",
    "technology",
    "wholesale",
]
CURRENCIES = ["EUR", "GBP", "NGN", "USD"]


def canonical_json(payload: Any) -> bytes:
    """Deterministic JSON encoding used for every hash and signature."""
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


class ReceivablePacket(BaseModel):
    """An anonymized receivable, SME credit line or collateralized debt file."""

    packet_id: str
    product: ProductType
    face_value: float = Field(gt=0)
    currency: str
    tenor_days: int = Field(ge=1, le=720)
    sector: str
    obligor_revenue_kusd: float = Field(ge=0, description="Anonymized annual revenue, thousands USD")
    obligor_leverage: float = Field(ge=0, description="Total debt / EBITDA")
    obligor_current_ratio: float = Field(ge=0)
    obligor_dso_days: float = Field(ge=0, description="Obligor days sales outstanding")
    aging_current: float = Field(ge=0, le=1)
    aging_1_30: float = Field(ge=0, le=1)
    aging_31_60: float = Field(ge=0, le=1)
    aging_61_90: float = Field(ge=0, le=1)
    aging_90_plus: float = Field(ge=0, le=1)
    historical_on_time_ratio: float = Field(ge=0, le=1)
    prior_defaults: int = Field(ge=0)
    relationship_months: int = Field(ge=0)
    collateral_coverage: float = Field(ge=0, description="Collateral value / exposure")

    @field_validator("sector")
    @classmethod
    def _sector(cls, v: str) -> str:
        if v not in SECTORS:
            raise ValueError(f"unknown sector {v!r}")
        return v

    @field_validator("currency")
    @classmethod
    def _ccy(cls, v: str) -> str:
        if v not in CURRENCIES:
            raise ValueError(f"unknown currency {v!r}")
        return v

    @model_validator(mode="after")
    def _aging_sums(self) -> "ReceivablePacket":
        total = self.aging_current + self.aging_1_30 + self.aging_31_60 + self.aging_61_90 + self.aging_90_plus
        if abs(total - 1.0) > 0.02:
            raise ValueError("aging buckets must sum to 1")
        return self


class UnderwritingQuote(BaseModel):
    """A miner's calibrated quote for one packet."""

    packet_id: str
    default_probability: float = Field(ge=0.0, le=1.0)
    expected_days_to_pay: float = Field(ge=0.0, le=2000.0)
    fair_discount_bps: float = Field(ge=0.0, le=10000.0)
    ci_low: float = Field(ge=0.0, le=1.0)
    ci_high: float = Field(ge=0.0, le=1.0)
    model_commitment_hash: str

    @model_validator(mode="after")
    def _ci(self) -> "UnderwritingQuote":
        if not (self.ci_low <= self.default_probability + 1e-9 and self.default_probability <= self.ci_high + 1e-9):
            raise ValueError("confidence interval must contain default_probability")
        return self


class UnderwritingSynapse(BaseModel):
    """Request/response envelope for one commit-reveal underwriting round."""

    protocol: str = PROTOCOL_VERSION
    round_id: str
    phase: Literal["commit", "reveal"] = "commit"
    packets: list[ReceivablePacket] = Field(default_factory=list)
    miner_hotkey: Optional[str] = None
    model_commitment_hash: Optional[str] = None
    commitments: Optional[dict[str, str]] = None
    quotes: Optional[list[UnderwritingQuote]] = None
    nonces: Optional[dict[str, str]] = None

    def request_body(self) -> bytes:
        """Bytes the validator signs and sends (request fields only)."""
        return canonical_json(
            {
                "protocol": self.protocol,
                "round_id": self.round_id,
                "phase": self.phase,
                "packets": [p.model_dump() for p in self.packets],
            }
        )

    @classmethod
    def from_request_body(cls, body: bytes) -> "UnderwritingSynapse":
        return cls.model_validate(json.loads(body))


def quote_commitment(round_id: str, quote: UnderwritingQuote, nonce: str) -> str:
    """Commit-reveal binding: H(round | canonical quote | nonce)."""
    h = hashlib.sha256()
    h.update(round_id.encode())
    h.update(b"|")
    h.update(canonical_json(quote.model_dump()))
    h.update(b"|")
    h.update(nonce.encode())
    return h.hexdigest()


def new_nonce() -> str:
    return secrets.token_hex(16)


def model_hash(model_name: str, params: Any) -> str:
    """Stable fingerprint of a trained model, published with every quote."""
    return hashlib.sha256(model_name.encode() + b"|" + canonical_json(params)).hexdigest()
