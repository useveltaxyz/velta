#!/usr/bin/env python3
"""Local anvil simulation ONLY. Refuses anything but 127.0.0.1 + chain 31337.

No keys: anvil's unlocked dev accounts send via eth_sendTransaction.
Deploys ReceiptAnchor + MockUSDG + VCredit, runs one full flow
(anchor/verify, deposit/redeem; no fee exists to claim) and prints gasUsed per tx.
VCredit here points at the MOCK token, so its deploy gas is an estimate:
real USDG is a proxy and its decimals() call costs slightly more.
Usage: anvil --port 8791 &  then  python3 sim/anvil_sim.py
"""
import json, subprocess, sys, urllib.request
from pathlib import Path

RPC = "http://127.0.0.1:8791"
ROOT = Path(__file__).resolve().parent.parent
_id = 0

def rpc(method, params):
    global _id; _id += 1
    req = urllib.request.Request(RPC, data=json.dumps(
        {"jsonrpc": "2.0", "id": _id, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json"})
    out = json.load(urllib.request.urlopen(req, timeout=10))
    if "error" in out: raise RuntimeError(f"{method}: {out['error']}")
    return out["result"]

def sig(s):
    return subprocess.check_output(
        [str(Path.home() / ".foundry/bin/cast"), "sig", s], text=True).strip()

def word(v):
    if isinstance(v, str) and v.startswith("0x"): return v[2:].lower().rjust(64, "0")
    return format(v, "064x")

def bytecode(rel):
    return json.loads((ROOT / rel).read_text())["bytecode"]["object"]

def send(label, frm, data, to=None):
    tx = {"from": frm, "data": data}
    if to: tx["to"] = to
    h = rpc("eth_sendTransaction", [tx])
    r = rpc("eth_getTransactionReceipt", [h])
    assert r and int(r["status"], 16) == 1, f"{label} reverted"
    print(f"{label:34} gasUsed={int(r['gasUsed'], 16)}")
    return r

def call(to, data):
    return rpc("eth_call", [{"to": to, "data": data}, "latest"])

def main():
    chain = int(rpc("eth_chainId", []), 16)
    if chain != 31337: sys.exit(f"refusing: chain {chain} is not local anvil 31337")
    op, alice = rpc("eth_accounts", [])[:2]
    hour = int(rpc("eth_getBlockByNumber", ["latest", False])["timestamp"], 16) // 3600

    anchor = send("deploy ReceiptAnchor", op,
        bytecode("out/ReceiptAnchor.sol/ReceiptAnchor.json") + word(op) + word(hour - 1))["contractAddress"]
    mock = send("deploy MockUSDG (sim only)", op,
        bytecode("out/Velta.t.sol/MockUSDG.json"))["contractAddress"]
    credit = send("deploy VCredit (mock underlying)", op,
        # no fee arg: redeemFeeBps is constant 0 in the bytecode
        bytecode("out/VCredit.sol/VCredit.json") + word(mock))["contractAddress"]

    root = "11" * 32
    send("anchorRoot (1 leaf)", op, sig("anchorRoot(uint64,bytes32,uint64)")
         + word(hour - 1) + root + word(1), anchor)
    ok = call(anchor, sig("verify(uint64,bytes32,uint256,bytes32[])")
              + word(hour - 1) + root + word(0) + word(128) + word(0))
    assert int(ok, 16) == 1, "verify failed"
    print("verify(single leaf)               True")

    send("mock mint (sim only)", op, sig("mint(address,uint256)") + word(alice) + word(100_000_000), mock)
    send("USDG approve exact", alice, sig("approve(address,uint256)") + word(credit) + word(100_000_000), mock)
    send("VCredit deposit 100", alice, sig("deposit(uint256)") + word(100_000_000), credit)
    send("VCredit redeem 40", alice, sig("redeem(uint256)") + word(40_000_000), credit)
    supply = int(call(credit, sig("totalSupply()")), 16)
    reserves = int(call(credit, sig("reserves()")), 16)
    fee_bps = int(call(credit, sig("redeemFeeBps()")), 16)
    alice_usdg = int(call(mock, sig("balanceOf(address)") + word(alice)), 16)
    print(f"final totalSupply={supply} reserves={reserves} redeemFeeBps={fee_bps} aliceUSDG={alice_usdg}")
    assert supply == reserves == 60_000_000
    assert fee_bps == 0, "redeemFeeBps must be 0"
    assert alice_usdg == 40_000_000, "redeem paid out in full, no fee skimmed"
    print("ANVIL SIM OK (local 31337, nothing broadcast elsewhere)")

if __name__ == "__main__":
    main()
