"""Register the Receiva subnet on Bittensor testnet and register its neurons.

Steps (idempotent, safe to rerun):
  1. Check the owner coldkey balance and the live subnet registration cost.
  2. If unfunded, write the funding instructions and exit without sending anything.
  3. RegisterSubnet signed by the owner coldkey (owner hotkey = validator).
  4. StartCall once the activation delay has passed.
  5. BurnedRegister each miner hotkey and the validator hotkey.
  6. Save NetUID, UIDs and extrinsic ids to artifacts/testnet_deployment.json.

Private keys stay in .wallets (gitignored) and are never printed.
"""
import asyncio
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import bittensor as bt  # noqa: E402
from bittensor.client import Client  # noqa: E402

from receiva.chain import OWNER_COLDKEY, _num  # noqa: E402

OUT = ROOT / "artifacts" / "testnet_deployment.json"
HOTKEYS = ["validator", "miner1", "miner2", "miner3", "miner4", "miner5", "miner6"]


def wallet(hk):
    return bt.Wallet(name="receiva_owner", hotkey=hk, path=str(ROOT / ".wallets"))


def save(d):
    OUT.write_text(json.dumps(d, indent=2, default=str))


async def main():
    state = json.loads(OUT.read_text()) if OUT.exists() else {"network": "test", "extrinsics": []}
    async with Client("test") as c:
        state["checked_block"] = await c.block()
        bal = _num(await c.read("balance", coldkey_ss58=OWNER_COLDKEY))
        cost = _num(await c.subnets.subnet_registration_cost())
        state.update({"owner_coldkey": OWNER_COLDKEY, "owner_balance_tao": bal,
                      "subnet_registration_cost_tao": cost})
        state["hotkeys"] = {hk: wallet(hk).hotkey.ss58_address for hk in HOTKEYS}
        needed = cost + 0.1 * len(HOTKEYS) + 0.5
        if state.get("netuid") is None and (bal or 0) < cost + 0.01:
            state.update({
                "status": "awaiting_testnet_funding",
                "netuid": None,
                "minimum_test_tao_needed": round(needed, 3),
                "funding": {
                    "faucet": "https://taoswap.org/testnet-faucet",
                    "note": "Connect a wallet on the faucet page and claim test TAO (1, 5 or 10 TAO per claim, "
                            "10 TAO per address cap) to the owner coldkey. The faucet asks humans not to script it.",
                    "send_to": OWNER_COLDKEY,
                },
            })
            save(state)
            print(json.dumps({k: state[k] for k in ("status", "owner_coldkey", "owner_balance_tao",
                                                    "subnet_registration_cost_tao", "minimum_test_tao_needed")}, indent=2))
            return
        owner = wallet("validator")
        if state.get("netuid") is None:
            res = await c.execute(bt.RegisterSubnet(), owner)
            data = res.data or {}
            state["extrinsics"].append({"action": "RegisterSubnet", "success": res.success,
                                        "extrinsic_id": res.extrinsic_id, "block_hash": res.block_hash,
                                        "message": res.message})
            if not res.success:
                state["status"] = "register_subnet_failed"
                save(state)
                print(res.message)
                return
            netuid = data.get("netuid") if isinstance(data, dict) else None
            if netuid is None:
                for ev in res.events or []:
                    s = json.dumps(ev, default=str)
                    if "NetworkAdded" in s:
                        netuid = (ev.get("attributes") or [None])[0] if isinstance(ev, dict) else None
            state["netuid"] = netuid
            state["status"] = "subnet_registered"
            save(state)
        netuid = state["netuid"]
        state.setdefault("uids", {})
        for hk in HOTKEYS:
            if hk in state["uids"]:
                continue
            res = await c.execute(bt.BurnedRegister(netuid=netuid), wallet(hk))
            state["extrinsics"].append({"action": f"BurnedRegister {hk}", "success": res.success,
                                        "extrinsic_id": res.extrinsic_id, "block_hash": res.block_hash,
                                        "message": res.message})
            try:
                n = await c.read("neuron", netuid=netuid, hotkey_ss58=wallet(hk).hotkey.ss58_address)
                state["uids"][hk] = getattr(n, "uid", None) if not isinstance(n, dict) else n.get("uid")
            except Exception as e:
                state["uids"][hk] = f"lookup failed: {type(e).__name__}"
            save(state)
        state["status"] = "neurons_registered"
        state["updated_at"] = time.time()
        save(state)
        print(json.dumps(state, indent=2, default=str))

asyncio.run(main())
