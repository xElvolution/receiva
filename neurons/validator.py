"""Receiva validator neuron.

Runs commit-reveal underwriting rounds against registered miners, verifies
commitments, scores miners on delayed ground truth with proper scoring rules
and the anti-copycat originality penalty, and sets weights on Bittensor.

Round timeline
  1. Open:   sample a task batch from the held-out vault (outcomes withheld).
  2. Commit: query every miner with signed POST /v1/commit; record the
             commitment hash per packet and the commit arrival time.
  3. Reveal: after the commit window closes, signed POST /v1/reveal; verify
             H(round | quote | nonce) equals the stored commitment.
  4. Score:  once the ground-truth delay has passed, join realized outcomes and
             score the window (receiva.scoring.score_window).
  5. Weigh:  map scores to a normalized weight vector and submit set_weights.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import numpy as np
import pandas as pd

from receiva.dataset import packets_from_frame
from receiva.protocol import COMMIT_PATH, REVEAL_PATH, UnderwritingQuote, UnderwritingSynapse, quote_commitment
from receiva.scoring import MinerWindow, ScoringConfig, score_window

log = logging.getLogger("receiva.validator")
ROOT = Path(__file__).resolve().parents[1]


@dataclass
class MinerEndpoint:
    miner_id: str
    url: str
    hotkey: str
    uid: int | None = None
    strategy: str = ""


@dataclass
class RoundRecord:
    round_id: str
    packet_ids: list[str]
    outcomes: dict = field(default_factory=dict)  # held privately until scoring
    commits: dict = field(default_factory=dict)  # miner_id -> {commitments, commit_time, model_hash}
    reveals: dict = field(default_factory=dict)  # miner_id -> {packet_id: quote}
    invalid: dict = field(default_factory=dict)  # miner_id -> reason
    opened_at: float = 0.0
    scored: bool = False


class Validator:
    def __init__(self, wallet, miners: list[MinerEndpoint], vault: pd.DataFrame, batch_size: int = 96,
                 ground_truth_delay_rounds: int = 1, timeout: float = 20.0, seed: int = 11):
        self.wallet = wallet
        self.hotkey = wallet.hotkey.ss58_address
        self.miners = miners
        self.vault = vault.reset_index(drop=True)
        self.batch_size = batch_size
        self.delay = ground_truth_delay_rounds
        self.timeout = timeout
        self.rng = np.random.default_rng(seed)
        self.rounds: list[RoundRecord] = []
        self.history: list[dict] = []
        self.prev_ema: dict[str, float] | None = None
        self.latest_weights: dict[str, float] = {}
        self.cfg = ScoringConfig()

    # ------------------------------------------------------------ transport
    def _signed_headers(self, body: bytes, path: str, receiver: str) -> dict:
        import bittensor as bt

        h = bt.http_auth.sign(self.wallet, method="POST", path=path, body=body, receiver_ss58=receiver)
        h["content-type"] = "application/json"
        return h

    async def _post(self, client: httpx.AsyncClient, m: MinerEndpoint, path: str, body: bytes) -> tuple[dict | None, float]:
        t0 = time.perf_counter()
        try:
            r = await client.post(m.url + path, content=body, headers=self._signed_headers(body, path, m.hotkey))
            dt = time.perf_counter() - t0
            if r.status_code != 200:
                return {"error": f"http {r.status_code}"}, dt
            return r.json(), dt
        except Exception as e:
            return {"error": f"{type(e).__name__}: {e}"}, time.perf_counter() - t0

    # ------------------------------------------------------------ rounds
    def sample_batch(self) -> pd.DataFrame:
        idx = self.rng.choice(len(self.vault), size=min(self.batch_size, len(self.vault)), replace=False)
        return self.vault.iloc[idx].reset_index(drop=True)

    async def run_round(self, client: httpx.AsyncClient | None = None, batch: pd.DataFrame | None = None,
                        deferred: dict | None = None) -> RoundRecord:
        """Run one round. ``deferred`` maps miner_id -> async callback(rec) for adversarial
        miners that only commit after seeing the honest miners' commits (relay attack);
        their commit arrival time is therefore later, which fixes copy direction."""
        own = client is None
        client = client or httpx.AsyncClient(timeout=self.timeout)
        try:
            batch = self.sample_batch() if batch is None else batch
            rid = f"rnd_{uuid.uuid4().hex[:12]}"
            packets = packets_from_frame(batch)
            rec = RoundRecord(round_id=rid, packet_ids=[p["packet_id"] for p in packets], opened_at=time.time())
            rec.outcomes = {
                "defaulted": batch["defaulted"].astype(int).tolist(),
                "days_to_pay": batch["days_to_pay"].astype(float).tolist(),
            }

            # ---- commit phase (parallel fan-out)
            syn = UnderwritingSynapse(round_id=rid, phase="commit", packets=packets)
            body = syn.request_body()
            t_open = time.perf_counter()
            deferred = deferred or {}
            first = [m for m in self.miners if m.miner_id not in deferred]
            later = [m for m in self.miners if m.miner_id in deferred]

            def _record(m, res):
                arrived = time.perf_counter() - t_open
                if not res or "error" in res or not isinstance(res.get("commitments"), dict):
                    rec.invalid[m.miner_id] = (res or {}).get("error", "no commitments")
                    return
                rec.commits[m.miner_id] = {
                    "commitments": res["commitments"],
                    "commit_time": arrived,
                    "model_hash": res.get("model_commitment_hash"),
                }

            results = await asyncio.gather(*[self._post(client, m, COMMIT_PATH, body) for m in first])
            for m, (res, _) in zip(first, results):
                _record(m, res)
            for m in later:
                await deferred[m.miner_id](rec)
                res, _ = await self._post(client, m, COMMIT_PATH, body)
                _record(m, res)

            # ---- reveal phase (commit window is closed)
            rsyn = UnderwritingSynapse(round_id=rid, phase="reveal", packets=[])
            rbody = rsyn.request_body()
            reveals = await asyncio.gather(*[self._post(client, m, REVEAL_PATH, rbody) for m in self.miners])
            for m, (res, _) in zip(self.miners, reveals):
                if m.miner_id not in rec.commits:
                    continue
                if not res or "error" in res:
                    rec.invalid[m.miner_id] = (res or {}).get("error", "no reveal")
                    continue
                stored = rec.commits[m.miner_id]["commitments"]
                quotes = {}
                ok = True
                try:
                    for q in res.get("quotes", []):
                        quote = UnderwritingQuote(**q)
                        nonce = res["nonces"][quote.packet_id]
                        if stored.get(quote.packet_id) != quote_commitment(rid, quote, nonce):
                            ok = False
                            break
                        quotes[quote.packet_id] = quote.model_dump()
                except Exception:
                    ok = False
                if not ok or set(quotes) != set(rec.packet_ids):
                    rec.invalid[m.miner_id] = "commitment mismatch or incomplete reveal"
                    continue
                rec.reveals[m.miner_id] = quotes
            self.rounds.append(rec)
            return rec
        finally:
            if own:
                await client.aclose()

    # ------------------------------------------------------------ scoring
    def score_due_rounds(self) -> list[dict]:
        """Score rounds whose delayed ground truth is now available."""
        out = []
        n = len(self.rounds)
        for i, rec in enumerate(self.rounds):
            if rec.scored or i > n - 1 - self.delay:
                continue
            out.append(self.score_round(rec))
        return out

    def score_round(self, rec: RoundRecord) -> dict:
        windows = []
        for m in self.miners:
            quotes = rec.reveals.get(m.miner_id)
            if quotes is None:
                windows.append(MinerWindow(m.miner_id, np.full(len(rec.packet_ids), 0.5),
                                           np.full(len(rec.packet_ids), 60.0), 1e9, valid=False))
                continue
            p = np.array([quotes[pid]["default_probability"] for pid in rec.packet_ids])
            d = np.array([quotes[pid]["expected_days_to_pay"] for pid in rec.packet_ids])
            windows.append(MinerWindow(m.miner_id, p, d, rec.commits[m.miner_id]["commit_time"]))
        res = score_window(windows, np.array(rec.outcomes["defaulted"]), np.array(rec.outcomes["days_to_pay"]),
                           self.cfg, self.prev_ema)
        self.prev_ema = res["ema_weights"]
        self.latest_weights = res["ema_weights"]
        rec.scored = True
        strategies = {m.miner_id: m.strategy for m in self.miners}
        uids = {m.miner_id: m.uid for m in self.miners}
        for row in res["miners"]:
            row["strategy"] = strategies.get(row["miner_id"], "")
            row["uid"] = uids.get(row["miner_id"])
        entry = {
            "round_id": rec.round_id,
            "tasks": len(rec.packet_ids),
            "default_rate": float(np.mean(rec.outcomes["defaulted"])),
            "invalid": rec.invalid,
            "miners": res["miners"],
            "weights": res["weights"],
            "ema_weights": res["ema_weights"],
            "fingerprint": res["fingerprint"],
            "residual_similarity": res["residual_similarity"],
            "ids": res["ids"],
            "commit_times": {k: v["commit_time"] for k, v in rec.commits.items()},
            "model_hashes": {k: v["model_hash"] for k, v in rec.commits.items()},
            "scored_at": time.time(),
        }
        self.history.append(entry)
        return entry


# ------------------------------------------------------------ chain weights


async def set_weights_onchain(network: str, netuid: int, wallet, uid_weights: dict[int, float],
                             version_key: int = 1) -> dict:
    """Submit the validator weight vector with bt.SetWeights (plaintext or commit-reveal, auto)."""
    import bittensor as bt
    from bittensor.client import Client

    uids = sorted(uid_weights)
    weights = [float(uid_weights[u]) for u in uids]
    async with Client(network) as c:
        res = await c.execute(bt.SetWeights(netuid=netuid, uids=uids, weights=weights, version_key=version_key), wallet)
    return {
        "success": bool(res.success),
        "message": res.message,
        "extrinsic_id": res.extrinsic_id,
        "block_hash": res.block_hash,
        "uids": uids,
        "weights": weights,
    }


def main() -> None:
    from receiva.dataset import generate, split

    ap = argparse.ArgumentParser(description="Receiva validator")
    ap.add_argument("--wallet", default="receiva_owner")
    ap.add_argument("--hotkey", default="validator")
    ap.add_argument("--wallet-path", default=str(ROOT / ".wallets"))
    ap.add_argument("--miners", required=True, help="JSON list of {miner_id,url,hotkey,strategy,uid}")
    ap.add_argument("--rounds", type=int, default=6)
    ap.add_argument("--batch-size", type=int, default=96)
    ap.add_argument("--network", default=None, help="set weights on this network, e.g. test")
    ap.add_argument("--netuid", type=int, default=None)
    ap.add_argument("--out", default=str(ROOT / "artifacts" / "validator_history.json"))
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO)

    import bittensor as bt

    wallet = bt.Wallet(name=a.wallet, hotkey=a.hotkey, path=a.wallet_path)
    miners = [MinerEndpoint(**m) for m in json.loads(Path(a.miners).read_text())]
    vault = split(generate())["vault"]
    v = Validator(wallet, miners, vault, batch_size=a.batch_size)

    async def run():
        async with httpx.AsyncClient(timeout=30) as client:
            for i in range(a.rounds):
                rec = await v.run_round(client)
                log.info("round %s commits=%d reveals=%d invalid=%s", rec.round_id, len(rec.commits),
                         len(rec.reveals), rec.invalid)
                for entry in v.score_due_rounds():
                    log.info("scored %s weights=%s", entry["round_id"],
                             {k: round(x, 4) for k, x in entry["ema_weights"].items()})
        Path(a.out).write_text(json.dumps(v.history, indent=2))
        if a.network and a.netuid is not None and v.latest_weights:
            uid_w = {m.uid: v.latest_weights.get(m.miner_id, 0.0) for m in miners if m.uid is not None}
            print(json.dumps(await set_weights_onchain(a.network, a.netuid, wallet, uid_w), indent=2))

    asyncio.run(run())


if __name__ == "__main__":
    main()
