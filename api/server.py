"""Receiva B2B underwriting API and web host.

  GET  /api/health
  GET  /api/leaderboard        miner leaderboard with proper-scoring metrics and originality
  GET  /api/weights            validator weight vector per scored round
  GET  /api/matrix             anti-copycat fingerprint matrix of the latest scored round
  GET  /api/rounds             scored round history
  GET  /api/samples            held-out benchmark packets for the quote engine
  POST /api/quote              price a receivable packet with every miner and return the weighted consensus
  GET  /api/telemetry          live Bittensor testnet telemetry and deployment status
  GET  /                       marketing landing
  GET  /app, /app/...          product workspace
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from pathlib import Path

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from receiva import __version__
from receiva.chain import load_deployment, testnet_telemetry
from receiva.dataset import DATASET_LABEL, generate, packets_from_frame, split
from receiva.models import MODEL_REGISTRY
from receiva.protocol import ReceivablePacket
from receiva.scoring import consensus_quote

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "artifacts"
WEB = ROOT / "web"

app = FastAPI(title="Receiva API", version=__version__)

_state: dict = {"models": None, "run": None, "parts": None, "telemetry": None, "telemetry_at": 0.0}
_lock = threading.Lock()


def _run() -> dict:
    p = ART / "local_run.json"
    if not p.exists():
        raise HTTPException(503, "No subnet run artifact yet. Run scripts/run_local_network.py first.")
    mtime = p.stat().st_mtime
    if _state["run"] is None or _state.get("run_mtime") != mtime:
        _state["run"] = json.loads(p.read_text())
        _state["run_mtime"] = mtime
    return _state["run"]


def _parts():
    if _state["parts"] is None:
        _state["parts"] = split(generate())
    return _state["parts"]


def _models() -> dict:
    with _lock:
        if _state["models"] is None:
            train = _parts()["train"]
            models = {}
            for m in _run()["miners"]:
                s = m["strategy"]
                if s in MODEL_REGISTRY:
                    models[m["miner_id"]] = MODEL_REGISTRY[s]().fit(train)
            _state["models"] = models
    return _state["models"]


def _labels() -> dict:
    return {m["miner_id"]: m for m in _run()["miners"]}


def _latest() -> dict:
    h = _run()["history"]
    return h[-1] if h else {}


@app.get("/api/health")
def health():
    run = _run()
    return {"status": "ok", "version": __version__, "scored_rounds": len(run["history"]),
            "dataset": DATASET_LABEL, "miners": len(run["miners"])}


@app.get("/api/leaderboard")
def leaderboard():
    run = _run()
    labels = _labels()
    agg: dict[str, list] = {}
    for h in run["history"]:
        for m in h["miners"]:
            agg.setdefault(m["miner_id"], []).append(m)
    rows = []
    for mid, rs in agg.items():
        mean = lambda k: float(np.mean([r[k] for r in rs]))  # noqa: E731
        rows.append({
            "miner_id": mid,
            "uid": labels[mid]["uid"],
            "hotkey": labels[mid]["hotkey"],
            "strategy": labels[mid]["strategy"],
            "label": labels[mid]["label"],
            "model_commitment_hash": labels[mid]["model_commitment_hash"],
            "brier": round(mean("brier"), 5),
            "log_loss": round(mean("log_loss"), 5),
            "pinball_days": round(mean("pinball_days"), 5),
            "mae_days": round(mean("mae_days"), 3),
            "ece": round(mean("ece"), 5),
            "accuracy": round(mean("accuracy"), 5),
            "originality": round(mean("originality"), 5),
            "copy_score": round(mean("copy_score"), 5),
            "copied_from": rs[-1]["copied_from"],
            "weight": round(float(run["latest_weights"].get(mid, 0.0)), 6),
            "rounds_scored": len(rs),
        })
    rows.sort(key=lambda r: (-r["weight"], r["brier"]))
    for i, r in enumerate(rows):
        r["rank"] = i + 1
    return {"rows": rows, "scored_rounds": len(run["history"]), "network": run["network"], "dataset": run["dataset"]}


@app.get("/api/weights")
def weights():
    run = _run()
    return {
        "latest": run["latest_weights"],
        "rounds": [{"round_id": h["round_id"], "weights": h["weights"], "ema_weights": h["ema_weights"]} for h in run["history"]],
        "miners": [{k: m[k] for k in ("miner_id", "uid", "label", "strategy")} for m in run["miners"]],
    }


@app.get("/api/matrix")
def matrix():
    h = _latest()
    return {"round_id": h.get("round_id"), "ids": h.get("ids"), "fingerprint": h.get("fingerprint"),
            "residual_similarity": h.get("residual_similarity"), "commit_times": h.get("commit_times"),
            "labels": {m["miner_id"]: m["label"] for m in _run()["miners"]}}


@app.get("/api/rounds")
def rounds():
    run = _run()
    return {"rounds": [{"round_id": h["round_id"], "tasks": h["tasks"], "default_rate": round(h["default_rate"], 4),
                        "invalid": h["invalid"],
                        "weights": {k: round(v, 5) for k, v in h["ema_weights"].items()},
                        "brier": {m["miner_id"]: round(m["brier"], 5) for m in h["miners"]}}
                       for h in run["history"]],
            "unsigned_request_status": run.get("unsigned_request_status")}


@app.get("/api/samples")
def samples(limit: int = 8):
    pub = _parts()["vault"]
    picks = pub.sample(min(limit, 24), random_state=int(time.time() // 3600)).reset_index(drop=True)
    return {"samples": packets_from_frame(picks), "dataset": DATASET_LABEL}


@app.post("/api/quote")
def quote(packet: dict):
    try:
        pk = ReceivablePacket(**packet)
    except ValidationError as e:
        return JSONResponse({"error": "invalid packet", "details": json.loads(e.json())}, status_code=422)
    df = pd.DataFrame([pk.model_dump()])
    models = _models()
    run = _run()
    weights = run["latest_weights"]
    quotes = {}
    labels = _labels()
    for mid, model in models.items():
        quotes[mid] = model.quote(df)[0].model_dump()
    src = quotes.get("uid0")
    if src is not None and "uid5" in labels:
        quotes["uid5"] = dict(src, model_commitment_hash="copycat-relay")
    consensus = consensus_quote(quotes, weights)
    spread = [{
        "miner_id": mid,
        "uid": labels[mid]["uid"],
        "label": labels[mid]["label"],
        "strategy": labels[mid]["strategy"],
        "weight": round(float(weights.get(mid, 0.0)), 6),
        **{k: q[k] for k in ("default_probability", "expected_days_to_pay", "fair_discount_bps", "ci_low", "ci_high",
                             "model_commitment_hash")},
    } for mid, q in quotes.items()]
    spread.sort(key=lambda r: r["uid"])
    lgd = float(np.clip(0.62 - 0.30 * min(pk.collateral_coverage, 1.5), 0.05, 0.95))
    advance = pk.face_value * (1 - consensus["fair_discount_bps"] / 10000)
    return {
        "packet": pk.model_dump(),
        "consensus": consensus,
        "spread": spread,
        "implied": {
            "loss_given_default": round(lgd, 4),
            "expected_loss": round(consensus["default_probability"] * lgd * pk.face_value, 2),
            "advance_amount": round(advance, 2),
            "currency": pk.currency,
        },
        "weights_round": _latest().get("round_id"),
        "dataset": DATASET_LABEL,
    }


@app.get("/api/telemetry")
async def telemetry():
    dep = load_deployment()
    now = time.time()
    if _state["telemetry"] is None or now - _state["telemetry_at"] > 30:
        try:
            _state["telemetry"] = await asyncio.wait_for(testnet_telemetry(dep.get("netuid")), timeout=25)
            _state["telemetry_at"] = now
        except Exception as e:
            cached = ART / "testnet_telemetry.json"
            _state["telemetry"] = json.loads(cached.read_text()) if cached.exists() else {"error": type(e).__name__}
            _state["telemetry"]["stale"] = True
    return {"telemetry": _state["telemetry"], "deployment": dep}


# ---------------------------------------------------------------- web
app.mount("/static", StaticFiles(directory=str(WEB)), name="static")


@app.get("/")
def landing():
    return FileResponse(WEB / "index.html")


@app.get("/app")
@app.get("/app/{path:path}")
def product(path: str = ""):
    return FileResponse(WEB / "app.html")
