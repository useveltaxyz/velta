#!/usr/bin/env node
// Daily Velta vault reserves check. Read-only, no keys, no broadcast.
// Exit 0 = reserves cover liabilities. Exit 2 = SHORTFALL (critical,
// alert the operator immediately; freeze needs owner Safe setKillSwitch(true),
// this script cannot freeze). Exit 1 = RPC/read error (also alert:
// unverified is not ok). Prints one JSON line for cron logs.
import { checkVaultReserves } from '../lib/vault-monitor.js';

try {
  const r = await checkVaultReserves();
  console.log(JSON.stringify(r));
  if (!r.ok) {
    console.error(`CRITICAL: Velta vault reserves shortfall ${r.shortfall} atomic USDG — alert operator, Safe setKillSwitch(true) needed`);
    process.exit(2);
  }
} catch (e) {
  console.error(`ERROR: Velta vault reserves unverified: ${String(e?.message || e).slice(0, 240)}`);
  process.exit(1);
}
