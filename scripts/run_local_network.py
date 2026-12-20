"""Run a full Receiva subnet locally over real signed HTTP.

Starts six miner neurons (three distinct quantitative models, one noisy model,
one constant-quote adversary and one relay copycat) plus the validator, runs
commit-reveal rounds on held-out benchmark receivables, scores them after the
ground-truth delay and writes artifacts consumed by the B2B API and dashboard.

  python scripts/run_local_network.py --rounds 8
"""

from __future__ import annotations

import argparse
import asyncio
import json
import socket
import sys
import threading
import time
from pathlib import Path

import httpx
import numpy as np
import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from neurons.miner import MinerService, create_app  # noqa: E402
from neurons.validator import MinerEndpoint, Validator  # noqa: E402
from receiva.dataset import DATASET_LABEL, generate, split  # noqa: E402

MINERS = [
    ("uid0", "miner1", "gbm", "Gradient boosted hazard"),
    ("uid1", "miner2", "weibull", "Weibull survival days"),
    ("uid2", "miner3", "bayes", "Bayesian hierarchical sector"),
    ("uid3", "miner4", "noisy", "Noisy gradient boosted"),
    ("uid4", "miner5", "constant", "Constant base rate"),
    ("uid5", "miner6", "copycat", "Relay copycat of uid0"),
]


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Server(threading.Thread):
    def __init__(self, app, port):
        super().__init__(daemon=True)
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))

    def run(self):
        self.server.run()

    def stop(self):
        self.server.should_exit = True


def wallet(hotkey: str):
    import bittensor as bt

    return bt.Wallet(name="receiva_owner", hotkey=hotkey, path=str(ROOT / ".wallets"))


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rounds", type=int, default=8)
    ap.add_argument("--batch-size", type=int, default=128)
    ap.add_argument("--out", default=str(ROOT / "artifacts"))
    a = ap.parse_args()

    vw = wallet("validator")
    allowed = {vw.hotkey.ss58_address: 1}
    services, servers, endpoints = {}, [], []
    for i, (uid, hk, strat, label) in enumerate(MINERS):
        w = wallet(hk)
        svc = MinerService(strat, w, allowed)
        port = free_port()
        srv = Server(create_app(svc), port)
        srv.start()
        servers.append(srv)
        services[uid] = svc
        endpoints.append(MinerEndpoint(miner_id=uid, url=f"http://127.0.0.1:{port}", hotkey=w.hotkey.ss58_address,
                                       uid=i, strategy=strat))
    for _ in range(100):
        try:
            httpx.get(endpoints[0].url + "/v1/health", timeout=1)
            break
        except Exception:
            time.sleep(0.1)

    parts = split(generate())
    v = Validator(vw, endpoints, parts["vault"], batch_size=a.batch_size, ground_truth_delay_rounds=1)

    async def relay(rec):
        # The relay adversary obtains the source miner's committed quotes for this
        # round through a colluding channel and resubmits them with tiny noise.
        src = services["uid0"].rounds.get(rec.round_id)
        if src is not None:
            services["uid5"].source_quotes[rec.round_id] = src["quotes"]

    async with httpx.AsyncClient(timeout=60) as client:
        # Unsigned request must be rejected.
        r = await client.post(endpoints[0].url + "/v1/commit", content=b"{}")
        unsigned_status = r.status_code
        for i in range(a.rounds):
            rec = await v.run_round(client, deferred={"uid5": relay})
            scored = v.score_due_rounds()
            print(f"round {i + 1}/{a.rounds} {rec.round_id}: commits={len(rec.commits)} reveals={len(rec.reveals)} "
                  f"invalid={rec.invalid or '{}'} scored={[s['round_id'] for s in scored]}", flush=True)
        # score remaining rounds by treating them as matured (end of run)
        for rec in v.rounds:
            if not rec.scored:
                v.score_round(rec)

    for s in servers:
        s.stop()

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    labels = {uid: label for uid, _, _, label in MINERS}
    hotkeys = {e.miner_id: e.hotkey for e in endpoints}
    artifact = {
        "generated_at": time.time(),
        "network": "local signed-HTTP subnet run",
        "dataset": DATASET_LABEL,
        "validator_hotkey": vw.hotkey.ss58_address,
        "unsigned_request_status": unsigned_status,
        "miners": [
            {"miner_id": uid, "uid": i, "hotkey": hotkeys[uid], "strategy": strat, "label": labels[uid],
             "model_commitment_hash": services[uid].model_hash}
            for i, (uid, _, strat, _) in enumerate(MINERS)
        ],
        "history": v.history,
        "latest_weights": v.latest_weights,
    }
    # latest scored round quote spread for the sample packet view
    last = v.rounds[-1]
    sample = []
    vault = parts["vault"].set_index("packet_id")
    for pid in last.packet_ids[:12]:
        row = vault.loc[pid]
        sample.append({
            "packet": {k: (row[k].item() if hasattr(row[k], "item") else row[k]) for k in row.index if k not in ("defaulted", "days_to_pay", "loss_given_default", "true_default_probability")},
            "quotes": {m: last.reveals[m][pid] for m in last.reveals},
            "outcome": {"defaulted": int(row["defaulted"]), "days_to_pay": float(row["days_to_pay"])},
        })
    artifact["sample_quotes"] = sample
    (out / "local_run.json").write_text(json.dumps(artifact, indent=2, default=str))

    print("\nminer  strategy   brier    logloss  pinball  ece     originality  copy  weight")
    agg = {}
    for h in v.history:
        for m in h["miners"]:
            agg.setdefault(m["miner_id"], []).append(m)
    for uid, rows in agg.items():
        f = lambda k: float(np.mean([r[k] for r in rows]))
        print(f"{uid:6s} {rows[-1]['strategy']:10s} {f('brier'):.4f}  {f('log_loss'):.4f}  {f('pinball_days'):.4f}  "
              f"{f('ece'):.4f}  {f('originality'):.4f}      {f('copy_score'):.3f} {v.latest_weights.get(uid, 0):.4f}")
    print("unsigned request status:", unsigned_status)


if __name__ == "__main__":
    asyncio.run(main())
