"""Receiva miner neuron.

Serves the two commit-reveal phases of an underwriting round over HTTP. Every
request must carry a valid btauth/1 signature from a registered validator
hotkey, bound to this miner's hotkey, so quotes cannot be harvested by peers.

  POST /v1/commit  validator sends packets; miner prices them, stores the quotes
                   privately and returns only H(round | quote | nonce) per packet.
  POST /v1/reveal  accepted only after the validator closes the commit window;
                   miner returns the quotes and nonces, which the validator
                   checks against the stored commitments.
  GET  /v1/health  model name and model commitment hash.

Run:
  python -m neurons.miner --strategy gbm --hotkey miner1 --port 9101
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import threading
import time
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, Request, Response

from receiva.dataset import generate, split
from receiva.models import MODEL_REGISTRY, BaseModel
from receiva.protocol import (
    COMMIT_PATH,
    HEALTH_PATH,
    REVEAL_PATH,
    ReceivablePacket,
    UnderwritingQuote,
    canonical_json,
    new_nonce,
    quote_commitment,)

log = logging.getLogger("receiva.miner")
ROOT = Path(__file__).resolve().parents[1]


def load_training_frame() -> pd.DataFrame:
    return split(generate())["train"]


class CopycatStrategy:
    """Adversarial miner used only to test the incentive mechanism.

    It does not model anything: it relays quotes it obtained from a source
    miner (for example through a leaked response or a colluding operator) and
    adds tiny noise to look slightly different.
    """

    name = "copycat_relay"

    def __init__(self, relay):
        self.relay = relay  # callable(round_id, packets) -> list[UnderwritingQuote]

    def commitment(self) -> str:
        return "copycat:" + self.relay.source_commitment()


class MinerService:
    def __init__(self, strategy: str, wallet, allowed_validators: dict[str, int], model: BaseModel | None = None,
                 copy_noise: float = 0.003, seed: int = 5):
        import numpy as np

        self.strategy = strategy
        self.wallet = wallet
        self.hotkey = wallet.hotkey.ss58_address
        self.allowed_validators = allowed_validators
        self.rounds: dict[str, dict] = {}
        self.lock = threading.Lock()
        self.rng = np.random.default_rng(seed)
        self.copy_noise = copy_noise
        self.source_quotes: dict[str, list[UnderwritingQuote]] = {}
        if strategy == "copycat":
            self.model = None
            self.model_hash = "copycat-relay"
        else:
            self.model = model or MODEL_REGISTRY[strategy]().fit(load_training_frame())
            self.model_hash = self.model.commitment()

    # ------------------------------------------------------------ pricing
    def price(self, round_id: str, packets: list[ReceivablePacket]) -> list[UnderwritingQuote]:
        if self.strategy == "copycat":
            src = self.source_quotes.get(round_id)
            if src is None:
                raise RuntimeError("copycat has no source quotes for this round")
            out = []
            for q in src:
                p = float(min(max(q.default_probability + self.rng.normal(0, self.copy_noise), 1e-4), 1 - 1e-4))
                out.append(
                    UnderwritingQuote(
                        packet_id=q.packet_id,
                        default_probability=round(p, 6),
                        expected_days_to_pay=round(q.expected_days_to_pay * (1 + float(self.rng.normal(0, 0.002))), 3),
                        fair_discount_bps=q.fair_discount_bps,
                        ci_low=round(min(q.ci_low, p), 6),
                        ci_high=round(max(q.ci_high, p), 6),
                        model_commitment_hash=self.model_hash,
                    )
                )
            return out
        df = pd.DataFrame([p.model_dump() for p in packets])
        return self.model.quote(df)

    # ------------------------------------------------------------ auth
    def authenticate(self, request: Request, body: bytes, path: str):
        import bittensor as bt

        sender = request.headers.get("x-bittensor-hotkey", "")
        scheme = self.allowed_validators.get(sender)
        if scheme is None:
            raise PermissionError("sender is not an allowed validator")
        return bt.http_auth.verify(
            dict(request.headers),
            body,
            method=request.method,
            path=path,
            self_hotkey_ss58=self.hotkey,
            expected_crypto_type=scheme,
        )

    # ------------------------------------------------------------ handlers
    def commit(self, round_id: str, packets: list[ReceivablePacket]) -> dict:
        quotes = self.price(round_id, packets)
        nonces = {q.packet_id: new_nonce() for q in quotes}
        commitments = {q.packet_id: quote_commitment(round_id, q, nonces[q.packet_id]) for q in quotes}
        with self.lock:
            self.rounds[round_id] = {"quotes": quotes, "nonces": nonces, "committed_at": time.time()}
            if len(self.rounds) > 200:
                for k in list(self.rounds)[:-100]:
                    self.rounds.pop(k, None)
        return {
            "round_id": round_id,
            "phase": "commit",
            "miner_hotkey": self.hotkey,
            "model_commitment_hash": self.model_hash,
            "commitments": commitments,
        }

    def reveal(self, round_id: str) -> dict:
        with self.lock:
            state = self.rounds.get(round_id)
        if state is None:
            raise KeyError("unknown round")
        return {
            "round_id": round_id,
            "phase": "reveal",
            "miner_hotkey": self.hotkey,
            "model_commitment_hash": self.model_hash,
            "quotes": [q.model_dump() for q in state["quotes"]],
            "nonces": state["nonces"],
        }


def create_app(service: MinerService) -> FastAPI:
    app = FastAPI(title="Receiva miner", version="1.0.0")

    async def _auth(request: Request, path: str) -> bytes | Response:
        body = await request.body()
        try:
            service.authenticate(request, body, path)
        except PermissionError as e:
            return Response(canonical_json({"error": str(e)}), status_code=403, media_type="application/json")
        except Exception as e:  # btauth errors
            return Response(canonical_json({"error": f"unauthorized: {type(e).__name__}"}), status_code=401,
                            media_type="application/json")
        return body

    @app.get(HEALTH_PATH)
    async def health():
        return {"status": "ok", "strategy": service.strategy, "miner_hotkey": service.hotkey,
                "model_commitment_hash": service.model_hash}

    @app.post(COMMIT_PATH)
    async def commit(request: Request):
        body = await _auth(request, COMMIT_PATH)
        if isinstance(body, Response):
            return body
        payload = json.loads(body)
        if payload.get("phase") != "commit":
            return Response(canonical_json({"error": "phase must be commit"}), status_code=400,
                            media_type="application/json")
        try:
            packets = [ReceivablePacket(**p) for p in payload["packets"]]
            out = service.commit(payload["round_id"], packets)
        except Exception as e:
            return Response(canonical_json({"error": str(e)}), status_code=422, media_type="application/json")
        return Response(canonical_json(out), media_type="application/json")

    @app.post(REVEAL_PATH)
    async def reveal(request: Request):
        body = await _auth(request, REVEAL_PATH)
        if isinstance(body, Response):
            return body
        payload = json.loads(body)
        try:
            out = service.reveal(payload["round_id"])
        except KeyError as e:
            return Response(canonical_json({"error": str(e)}), status_code=404, media_type="application/json")
        return Response(canonical_json(out), media_type="application/json")

    return app


def load_wallet(name: str, hotkey: str, path: str):
    import bittensor as bt

    return bt.Wallet(name=name, hotkey=hotkey, path=path)


def main() -> None:
    import uvicorn

    ap = argparse.ArgumentParser(description="Receiva miner")
    ap.add_argument("--strategy", default="gbm", choices=list(MODEL_REGISTRY) + ["copycat"])
    ap.add_argument("--wallet", default="receiva_owner")
    ap.add_argument("--hotkey", default="miner1")
    ap.add_argument("--wallet-path", default=str(ROOT / ".wallets"))
    ap.add_argument("--validators", required=True, help="comma separated validator hotkey SS58 addresses")
    ap.add_argument("--port", type=int, default=9101)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    wallet = load_wallet(a.wallet, a.hotkey, a.wallet_path)
    allowed = {v.strip(): 1 for v in a.validators.split(",") if v.strip()}
    service = MinerService(a.strategy, wallet, allowed)
    uvicorn.run(create_app(service), host=a.host, port=a.port, log_level="info")


if __name__ == "__main__":
    main()
