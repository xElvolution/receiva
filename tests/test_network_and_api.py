"""Integration tests: signed HTTP commit-reveal rounds, auth rejection, and the B2B API."""
import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn

from neurons.miner import MinerService, create_app
from neurons.validator import MinerEndpoint, Validator
from receiva.dataset import generate, packets_from_frame, split


def _port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def _wallet(hk):
    import bittensor as bt
    from pathlib import Path

    return bt.Wallet(name="receiva_owner", hotkey=hk, path=str(Path(__file__).resolve().parents[1] / ".wallets"))


class _Server(threading.Thread):
    def __init__(self, app, port):
        super().__init__(daemon=True)
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))

    def run(self):
        self.server.run()

    def stop(self):
        self.server.should_exit = True


def _start(svc):
    port = _port()
    srv = _Server(create_app(svc), port)
    srv.start()
    url = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            httpx.get(url + "/v1/health", timeout=1)
            break
        except Exception:
            time.sleep(0.1)
    return srv, url


def test_unsigned_and_foreign_validator_requests_are_rejected():
    vw = _wallet("validator")
    svc = MinerService("bayes", _wallet("miner3"), {vw.hotkey.ss58_address: 1})
    srv, url = _start(svc)
    try:
        assert httpx.post(url + "/v1/commit", content=b"{}").status_code == 403
        import bittensor as bt

        body = json.dumps({"protocol": "receiva/1", "round_id": "r", "phase": "commit",
                          "packets": packets_from_frame(generate().head(3))}).encode()
        foreign = _wallet("miner5")
        headers = bt.http_auth.sign(foreign, method="POST", path="/v1/commit", body=body,
                                    receiver_ss58=svc.hotkey)
        assert httpx.post(url + "/v1/commit", content=body, headers=headers).status_code == 403
        ok = bt.http_auth.sign(vw, method="POST", path="/v1/commit", body=body, receiver_ss58=svc.hotkey)
        assert httpx.post(url + "/v1/commit", content=body, headers=ok).status_code == 200
        # replay of the same signed request is rejected
        assert httpx.post(url + "/v1/commit", content=body, headers=ok).status_code == 401
    finally:
        srv.stop()


async def _rounds():
    vw = _wallet("validator")
    allowed = {vw.hotkey.ss58_address: 1}
    services, servers, eps = {}, [], []
    for i, (uid, hk, strat) in enumerate([("uid0", "miner1", "gbm"), ("uid2", "miner3", "bayes"),
                                         ("uid5", "miner6", "copycat")]):
        svc = MinerService(strat, _wallet(hk), allowed)
        srv, url = _start(svc)
        services[uid] = svc
        servers.append(srv)
        eps.append(MinerEndpoint(miner_id=uid, url=url, hotkey=svc.hotkey, uid=i, strategy=strat))

    async def relay(rec):
        src = services["uid0"].rounds.get(rec.round_id)
        if src is not None:
            services["uid5"].source_quotes[rec.round_id] = src["quotes"]

    vault = split(generate())["vault"]
    v = Validator(vw, eps, vault, batch_size=128)
    async with httpx.AsyncClient(timeout=60) as client:
        rec = await v.run_round(client, deferred={"uid5": relay})
        # tamper check: a reveal that does not match its commitment is rejected
        rid = rec.round_id
        services["uid2"].rounds[rid]["quotes"][0] = services["uid2"].rounds[rid]["quotes"][0].model_copy(
            update={"default_probability": 0.99, "ci_high": 0.999})
        from receiva.protocol import REVEAL_PATH, UnderwritingSynapse, quote_commitment

        body = UnderwritingSynapse(round_id=rid, phase="reveal").request_body()
        m = eps[1]
        headers = client  # noqa: F841
        r = await v._post(client, m, REVEAL_PATH, body)
        tampered_ok = all(
            rec.commits["uid2"]["commitments"][q["packet_id"]]
            == quote_commitment(rid, __import__("receiva.protocol", fromlist=["UnderwritingQuote"]).UnderwritingQuote(**q),
                                r[0]["nonces"][q["packet_id"]])
            for q in r[0]["quotes"]
        )
    for s in servers:
        s.stop()
    return rec, v, tampered_ok


def test_commit_reveal_round_over_signed_http():
    import asyncio

    rec, v, tampered_ok = asyncio.run(_rounds())
    assert set(rec.commits) == {"uid0", "uid2", "uid5"}
    assert "uid0" in rec.reveals and "uid5" in rec.reveals
    assert not tampered_ok, "tampered reveal must fail commitment verification"
    assert rec.commits["uid5"]["commit_time"] > rec.commits["uid0"]["commit_time"]
    entry = v.score_round(rec)
    w = entry["weights"]
    assert w["uid5"] < 0.01
    assert w["uid0"] > 0.3


def test_api_endpoints():
    from fastapi.testclient import TestClient

    from api.server import app

    c = TestClient(app)
    assert c.get("/api/health").json()["status"] == "ok"
    lb = c.get("/api/leaderboard").json()
    weights = {r["miner_id"]: r["weight"] for r in lb["rows"]}
    assert weights["uid5"] < 0.01 and weights["uid4"] == 0.0
    assert abs(sum(weights.values()) - 1) < 1e-5  # weights are rounded to 6 decimals
    assert c.get("/api/matrix").json()["fingerprint"]
    assert c.get("/api/weights").json()["rounds"]
    sample = c.get("/api/samples?limit=2").json()["samples"][0]
    q = c.post("/api/quote", json=sample).json()
    assert 0 <= q["consensus"]["default_probability"] <= 1
    assert len(q["spread"]) == 6
    bad = dict(sample, sector="nope")
    assert c.post("/api/quote", json=bad).status_code == 422
    assert c.get("/").status_code == 200
    assert c.get("/app/quote").status_code == 200
