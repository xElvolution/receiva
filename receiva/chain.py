"""Bittensor chain access for Receiva: telemetry, registration status and weight submission."""

from __future__ import annotations

import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTNET_ENDPOINT = "wss://test.finney.opentensor.ai:443"
OWNER_COLDKEY = "5Cm4ywH2azxJ8gWPFgpsdw76PbNsgMKmCVzomTgCZSvk2M9M"


def _num(x):
    if x is None:
        return None
    for attr in ("tao",):
        if hasattr(x, attr):
            try:
                return float(getattr(x, attr)())
            except Exception:
                pass
    if hasattr(x, "rao"):
        return int(x.rao) / 1e9
    try:
        return float(x)
    except Exception:
        return str(x)


async def testnet_telemetry(netuid: int | None = None, network: str = "test") -> dict:
    """Read live chain state: block, subnet registration cost, and subnet metagraph if a NetUID exists."""
    from bittensor.client import Client

    out: dict = {"network": network, "endpoint": TESTNET_ENDPOINT if network == "test" else network,
                 "queried_at": time.time()}
    async with Client(network) as c:
        out["block"] = await c.block()
        out["subnet_registration_cost_tao"] = _num(await c.subnets.subnet_registration_cost())
        try:
            names = await c.subnets.subnet_names()
            out["subnet_count"] = len(names)
        except Exception:
            pass
        try:
            bal = await c.read("balance", coldkey_ss58=OWNER_COLDKEY)
            out["owner_coldkey_balance_tao"] = _num(bal)
        except Exception:
            out["owner_coldkey_balance_tao"] = None
        out["owner_coldkey"] = OWNER_COLDKEY
        if netuid is not None:
            mg = await c.subnets.metagraph(netuid)
            neurons = mg.get("neurons", []) if isinstance(mg, dict) else []
            out["subnet"] = {
                "netuid": netuid,
                "name": mg.get("name") if isinstance(mg, dict) else None,
                "tempo": mg.get("tempo") if isinstance(mg, dict) else None,
                "num_uids": len(neurons),
                "neurons": [
                    {
                        "uid": n.get("uid"),
                        "hotkey": n.get("hotkey"),
                        "validator_permit": n.get("validator_permit"),
                        "incentive": n.get("incentive"),
                        "dividends": n.get("dividends"),
                        "stake": _num(n.get("total_stake")),
                        "last_update": n.get("last_update"),
                    }
                    for n in neurons
                ],
            }
    return out


def load_deployment() -> dict:
    p = ROOT / "artifacts" / "testnet_deployment.json"
    if p.exists():
        return json.loads(p.read_text())
    return {"status": "not_registered", "netuid": None}
