#!/usr/bin/env python3
"""Local anvil simulation ONLY. Refuses anything but 127.0.0.1 + chain 31337.

No keys: anvil's unlocked dev accounts send via eth_sendTransaction.
Deploys VaultV2MockUSDG (6 decimals) + VeltaVaultV2 and runs the full
flow at the DEFAULT per-user daily cap (2 USDG/day): exact approve,
deposit, setOperatorAllowance, preCharge, settle with partial refund,
a second preCharge that fills the daily cap, warp +3601s past the
1-hour hold expiry, settle-after-expiry must revert (eth_call),
permissionless reclaimExpired by a third party, plain withdraw, and
owner withdrawOperator. Prints gasUsed per tx plus creation-bytecode
size/sha256. The vault here points at the MOCK token, so deploy gas is
an estimate: real USDG is a proxy and its decimals() call costs
slightly more.
Usage: anvil --port 8793 &  then  python3 sim/anvil_vault_v2_sim.py
"""
import hashlib, json, subprocess, sys, time, urllib.request
from pathlib import Path

RPC = "http://127.0.0.1:8793"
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

def b32(label):  # deterministic bytes32 id from a label, sim only
    return hashlib.sha256(label.encode()).hexdigest()

def bytecode(rel):
    return json.loads((ROOT / rel).read_text())["bytecode"]["object"]

def send(label, frm, data, to=None):
    tx = {"from": frm, "data": data}
    if to: tx["to"] = to
    h = rpc("eth_sendTransaction", [tx])
    r = None
    for _ in range(50):  # automine is usually instant; poll briefly anyway
        r = rpc("eth_getTransactionReceipt", [h])
        if r: break
        time.sleep(0.1)
    assert r and int(r["status"], 16) == 1, f"{label} reverted"
    print(f"{label:42} gasUsed={int(r['gasUsed'], 16)}")
    return r

def call(to, data):
    return int(rpc("eth_call", [{"to": to, "data": data}, "latest"]), 16)

def call_reverts(frm, to, data):
    try:
        rpc("eth_call", [{"from": frm, "to": to, "data": data}, "latest"])
        return False
    except RuntimeError:
        return True

def main():
    chain = int(rpc("eth_chainId", []), 16)
    if chain != 31337: sys.exit(f"refusing: chain {chain} is not local anvil 31337")
    owner, operator, alice, carol = rpc("eth_accounts", [])[:4]
    now = int(rpc("eth_getBlockByNumber", ["latest", False])["timestamp"], 16)

    mock = send("deploy VaultV2MockUSDG (sim only)", owner,
        bytecode("out/VeltaVaultV2.t.sol/VaultV2MockUSDG.json"))["contractAddress"]
    assert call(mock, sig("decimals()")) == 6, "mock must be 6 decimals"
    creation = bytecode("out/VeltaVaultV2.sol/VeltaVaultV2.json")
    creation_bytes = bytes.fromhex(creation[2:])
    print(f"VeltaVaultV2 creation bytecode size={len(creation_bytes)} bytes "
          f"sha256={hashlib.sha256(creation_bytes).hexdigest()}")
    initcode = creation + word(mock) + word(owner) + word(operator)
    print(f"VeltaVaultV2 initcode (with sim args) size={len(bytes.fromhex(initcode[2:]))} bytes "
          f"sha256={hashlib.sha256(bytes.fromhex(initcode[2:])).hexdigest()}")
    vault = send("deploy VeltaVaultV2 (mock underlying)", owner, initcode)["contractAddress"]
    runtime = rpc("eth_getCode", [vault, "latest"])
    print(f"VeltaVaultV2 deployed runtime size={(len(runtime) - 2) // 2} bytes at {vault}")
    assert call(vault, sig("dailyCapPerUser()")) == 2_000_000, "default cap 2 USDG/day per user"
    assert call(vault, sig("allowanceRemaining(address)") + word(alice)) == 0, \
        "allowance defaults to 0: operator cannot charge yet"

    send("mock mint 1000 to alice (sim only)", owner,
         sig("mint(address,uint256)") + word(alice) + word(1_000_000_000), mock)
    send("USDG approve exact 100", alice,
         sig("approve(address,uint256)") + word(vault) + word(100_000_000), mock)
    send("deposit 100", alice, sig("deposit(uint256)") + word(100_000_000), vault)

    # User grants a gross session budget: 10 USDG for 7 days. Without
    # this, preCharge reverts (allowance default 0).
    send("setOperatorAllowance 10 / 7 days", alice,
         sig("setOperatorAllowance(uint256,uint256)") + word(10_000_000) + word(now + 7 * 86400), vault)

    key = b32("velta-v2-sim-key-1")
    call1, call2 = b32("velta-v2-sim-call-1"), b32("velta-v2-sim-call-2")
    send("preCharge 1.2 (call 1)", operator,
         sig("preCharge(address,bytes32,uint256,bytes32)")
         + word(alice) + key + word(1_200_000) + call1, vault)
    send("settle 0.8 (refund 0.4)", operator,
         sig("settle(bytes32,uint256,bytes32,bytes32)")
         + call1 + word(800_000) + b32("model-hash-sim") + b32("prompt-hash-sim"), vault)

    # Second hold fills the default 2 USDG/day per-user gross cap
    # (1.2 + 0.8). A fresh keyId must not reset it.
    send("preCharge 0.8 (call 2, cap full)", operator,
         sig("preCharge(address,bytes32,uint256,bytes32)")
         + word(alice) + b32("velta-v2-sim-fresh-key") + word(800_000) + call2, vault)
    assert call_reverts(operator, vault,
        sig("preCharge(address,bytes32,uint256,bytes32)")
        + word(alice) + b32("velta-v2-sim-fresher-key") + word(1) + b32("velta-v2-sim-call-3")), \
        "fresh keyId must not bypass the per-user daily cap"
    print("fresh-keyId cap bypass attempt reverts as expected (eth_call)")

    # Expiry reclaim flow: warp past the 1-hour hold expiry. Settle is
    # then dead; anyone (here carol, no role) reclaims in full to alice.
    rpc("evm_increaseTime", [3601])
    rpc("evm_mine", [])
    assert call_reverts(operator, vault,
        sig("settle(bytes32,uint256,bytes32,bytes32)")
        + call2 + word(1) + b32("model-hash-sim") + b32("prompt-hash-sim")), \
        "settle after hold expiry must revert"
    print("settle after expiry reverts as expected (eth_call)")
    send("reclaimExpired call 2 (by carol)", carol,
         sig("reclaimExpired(bytes32)") + call2, vault)

    send("withdraw 10 (plain)", alice, sig("withdraw(uint256)") + word(10_000_000), vault)
    send("withdrawOperator 0.8 to owner", owner,
         sig("withdrawOperator(address,uint256)") + word(owner) + word(800_000), vault)

    alice_ledger = call(vault, sig("balances(address)") + word(alice))
    total_bal = call(vault, sig("totalBalances()"))
    total_held = call(vault, sig("totalHeld()"))
    op_bal = call(vault, sig("operatorBalance()"))
    reserves = call(vault, sig("reserves()"))
    liabilities = call(vault, sig("totalLiabilities()"))
    allowance_left = call(vault, sig("allowanceRemaining(address)") + word(alice))
    alice_usdg = call(mock, sig("balanceOf(address)") + word(alice))
    carol_usdg = call(mock, sig("balanceOf(address)") + word(carol))
    owner_usdg = call(mock, sig("balanceOf(address)") + word(owner))
    print(f"final aliceLedger={alice_ledger} totalBalances={total_bal} totalHeld={total_held} "
          f"operatorBalance={op_bal} reserves={reserves} totalLiabilities={liabilities} "
          f"allowanceRemaining={allowance_left}")
    print(f"final aliceUSDG={alice_usdg} carolUSDG={carol_usdg} ownerUSDG={owner_usdg}")
    assert alice_ledger == total_bal == 89_200_000  # 100 - 0.8 settled - 10 withdrawn; call 2 reclaimed in full
    assert total_held == 0 and op_bal == 0
    assert reserves == liabilities == 89_200_000
    assert allowance_left == 8_000_000  # 10 granted - 1.2 - 0.8 gross; settle/reclaim restore nothing
    assert alice_usdg == 910_000_000 and carol_usdg == 0 and owner_usdg == 800_000
    print("ANVIL VAULT V2 SIM OK (local 31337, nothing broadcast elsewhere)")

if __name__ == "__main__":
    main()
