"""Print and save live Bittensor testnet telemetry for Receiva."""
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from receiva.chain import load_deployment, testnet_telemetry  # noqa: E402


async def main():
    dep = load_deployment()
    t = await testnet_telemetry(dep.get("netuid"))
    t["deployment"] = dep
    (ROOT / "artifacts" / "testnet_telemetry.json").write_text(json.dumps(t, indent=2, default=str))
    print(json.dumps(t, indent=2, default=str))

asyncio.run(main())
