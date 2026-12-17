#!/usr/bin/env python3
"""Local anvil simulation ONLY. Refuses anything but 127.0.0.1 + chain 31337.

No keys: anvil's unlocked dev accounts send via eth_sendTransaction and
sign the EIP-712 withdraw via eth_signTypedData_v4. Deploys VaultMockUSDG
+ VeltaVault, runs the full flow (exact approve, deposit, preCharge,
settle with partial refund, preCharge + refund, plain withdraw, signed
withdraw relayed by a third account, owner withdrawOperator) and prints
gasUsed per tx plus creation-bytecode size/sha256. The vault here points
at the MOCK token, so deploy gas is an estimate: real USDG is a proxy
and its decimals() call costs slightly more.
Usage: anvil --port 8792 &  then  python3 sim/anvil_vault_sim.py
"""
import hashlib, json, subprocess, sys, urllib.request
from pathlib import Path

RPC = "http://127.0.0.1:8792"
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
    r = rpc("eth_getTransactionReceipt", [h])
    assert r and int(r["status"], 16) == 1, f"{label} reverted"
    print(f"{label:38} gasUsed={int(r['gasUsed'], 16)}")
    return r

def call(to, data):
    return int(rpc("eth_call", [{"to": to, "data": data}, "latest"]), 16)

def main():
    chain = int(rpc("eth_chainId", []), 16)
    if chain != 31337: sys.exit(f"refusing: chain {chain} is not local anvil 31337")
    owner, operator, alice, carol = rpc("eth_accounts", [])[:4]
    now = int(rpc("eth_getBlockByNumber", ["latest", False])["timestamp"], 16)

    mock = send("deploy VaultMockUSDG (sim only)", owner,
        bytecode("out/VeltaVault.t.sol/VaultMockUSDG.json"))["contractAddress"]
    creation = bytecode("out/VeltaVault.sol/VeltaVault.json")
    creation_bytes = bytes.fromhex(creation[2:])
    print(f"VeltaVault creation bytecode size={len(creation_bytes)} bytes "
          f"sha256={hashlib.sha256(creation_bytes).hexdigest()}")
    initcode = creation + word(mock) + word(owner) + word(operator)
    print(f"VeltaVault initcode (with sim args) size={len(bytes.fromhex(initcode[2:]))} bytes "
          f"sha256={hashlib.sha256(bytes.fromhex(initcode[2:])).hexdigest()}")
    vault = send("deploy VeltaVault (mock underlying)", owner, initcode)["contractAddress"]
    runtime = rpc("eth_getCode", [vault, "latest"])
    print(f"VeltaVault deployed runtime size={(len(runtime) - 2) // 2} bytes at {vault}")

    send("mock mint 1000 to alice (sim only)", owner,
         sig("mint(address,uint256)") + word(alice) + word(1_000_000_000), mock)
    send("USDG approve exact 100", alice,
         sig("approve(address,uint256)") + word(vault) + word(100_000_000), mock)
    send("deposit 100", alice, sig("deposit(uint256)") + word(100_000_000), vault)

    key = b32("velta-sim-key-1")
    call1, call2 = b32("velta-sim-call-1"), b32("velta-sim-call-2")
    send("preCharge 5 (call 1)", operator,
         sig("preCharge(address,bytes32,uint256,bytes32)")
         + word(alice) + key + word(5_000_000) + call1, vault)
    send("settle 3.25 (refund 1.75)", operator,
         sig("settle(bytes32,uint256,bytes32,bytes32)")
         + call1 + word(3_250_000) + b32("model-hash-sim") + b32("prompt-hash-sim"), vault)
    send("preCharge 2 (call 2)", operator,
         sig("preCharge(address,bytes32,uint256,bytes32)")
         + word(alice) + key + word(2_000_000) + call2, vault)
    send("refund call 2 in full", operator,
         sig("refund(bytes32)") + call2, vault)
    send("withdraw 10 (plain)", alice, sig("withdraw(uint256)") + word(10_000_000), vault)

    # Signed withdraw: alice signs EIP-712, operator relays, carol receives.
    deadline = now + 3600
    typed = {
        "types": {
            "EIP712Domain": [
                {"name": "name", "type": "string"},
                {"name": "version", "type": "string"},
                {"name": "chainId", "type": "uint256"},
                {"name": "verifyingContract", "type": "address"},
            ],
            "Withdraw": [
                {"name": "user", "type": "address"},
                {"name": "to", "type": "address"},
                {"name": "amount", "type": "uint256"},
                {"name": "nonce", "type": "uint256"},
                {"name": "deadline", "type": "uint256"},
            ],
        },
        "primaryType": "Withdraw",
        "domain": {"name": "VeltaVault", "version": "1", "chainId": chain,
                   "verifyingContract": vault},
        "message": {"user": alice, "to": carol, "amount": "7000000",
                    "nonce": "0", "deadline": str(deadline)},
    }
    signature = rpc("eth_signTypedData_v4", [alice, json.dumps(typed)])[2:]
    assert len(signature) == 130, "65-byte signature expected"
    send("withdrawWithSig 7 to carol (relayed)", operator,
         sig("withdrawWithSig(address,address,uint256,uint256,uint256,bytes)")
         + word(alice) + word(carol) + word(7_000_000) + word(0) + word(deadline)
         + word(192) + word(65) + signature + "00" * 31, vault)

    send("withdrawOperator 3.25 to owner", owner,
         sig("withdrawOperator(address,uint256)") + word(owner) + word(3_250_000), vault)

    alice_ledger = call(vault, sig("balances(address)") + word(alice))
    total_bal = call(vault, sig("totalBalances()"))
    total_held = call(vault, sig("totalHeld()"))
    op_bal = call(vault, sig("operatorBalance()"))
    reserves = call(vault, sig("reserves()"))
    liabilities = call(vault, sig("totalLiabilities()"))
    alice_usdg = call(mock, sig("balanceOf(address)") + word(alice))
    carol_usdg = call(mock, sig("balanceOf(address)") + word(carol))
    owner_usdg = call(mock, sig("balanceOf(address)") + word(owner))
    print(f"final aliceLedger={alice_ledger} totalBalances={total_bal} totalHeld={total_held} "
          f"operatorBalance={op_bal} reserves={reserves} totalLiabilities={liabilities}")
    print(f"final aliceUSDG={alice_usdg} carolUSDG={carol_usdg} ownerUSDG={owner_usdg}")
    assert alice_ledger == total_bal == 79_750_000  # 100 - 3.25 settled - 10 - 7
    assert total_held == 0 and op_bal == 0
    assert reserves == liabilities == 79_750_000
    assert alice_usdg == 910_000_000 and carol_usdg == 7_000_000 and owner_usdg == 3_250_000
    print("ANVIL VAULT SIM OK (local 31337, nothing broadcast elsewhere)")

if __name__ == "__main__":
    main()
