// Velta vault reserves monitor — READ-ONLY.
//
// Invariant: reserves (USDG actually in the vault) must cover everything
// the ledger owes: totalBalances + totalHeld + operatorBalance
// (= totalLiabilities() on-chain). Any shortfall, even 1 atomic unit,
// is a critical alert. Surplus is reported (plain-transfer USDG is stuck
// surplus by design) but is not a shortfall.
//
// Freeze honesty: setKillSwitch is owner-only (Velta Safe). The operator
// key CANNOT freeze the vault, so this monitor alerts the operator immediately
// and must never claim an automatic freeze happened. The freeze action
// is the operator signing setKillSwitch(true) via the Safe; packet in
// contracts/RESERVES_MONITOR.md.
import { fetchVaultState } from './vault-indexer.js';

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v ?? 0));

export function evaluateReserves(state) {
  const reserves = big(state.reserves);
  const totalBalances = big(state.totalBalances);
  const totalHeld = big(state.totalHeld);
  const operatorBalance = big(state.operatorBalance);
  const liabilities = totalBalances + totalHeld + operatorBalance;
  const diff = reserves - liabilities;
  return {
    ok: diff >= 0n,
    severity: diff < 0n ? 'critical' : diff > 0n ? 'surplus' : 'exact',
    reserves, totalBalances, totalHeld, operatorBalance, liabilities,
    diff, shortfall: diff < 0n ? -diff : 0n, surplus: diff > 0n ? diff : 0n,
    killSwitch: !!state.killSwitch,
    // v2 cap is per user; fall back to the v1 per-key field, and say
    // which scope answered so a monitor report never mislabels it.
    dailyCapPerUser: (state.dailyCapPerUser ?? state.dailyCapPerKey) != null
      ? big(state.dailyCapPerUser ?? state.dailyCapPerKey) : null,
    dailyCapPerKey: (state.dailyCapPerKey ?? state.dailyCapPerUser) != null
      ? big(state.dailyCapPerKey ?? state.dailyCapPerUser) : null,
    dailyCapScope: state.dailyCapScope ?? (state.dailyCapPerUser != null ? 'user' : 'key'),
    // Never true: kill switch is owner/Safe-only, monitor cannot freeze.
    autoFreezePossible: false,
    freezeAction: diff < 0n
      ? 'ALERT operator now: owner (Velta Safe) must sign setKillSwitch(true); operator cannot freeze'
      : null,
  };
}

export function serializeMonitor(result, { address, at } = {}) {
  const str = (v) => (typeof v === 'bigint' ? v.toString() : v);
  return {
    at: at || new Date().toISOString(),
    vault: address || null,
    ...Object.fromEntries(Object.entries(result).map(([k, v]) => [k, str(v)])),
  };
}

export async function checkVaultReserves({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { address, state } = await fetchVaultState({ env, fetchImpl });
  return serializeMonitor(evaluateReserves(state), { address });
}
