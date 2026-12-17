import { Shell } from '../status/shell.jsx';
import VaultClient from './vault-client.jsx';
import '../status/shell.css';
import './vault.css';

export const metadata = {
  title: 'Velta vault — The money layer for AI agents.',
  description: 'The Velta vault, tested end to end by the operator. Public top-up remains closed pending external audit; no money accepted. No fee, ever.',
};

export default function Vault() {
  return (
    <Shell current="/vault">
      <p className="eb">Velta vault</p>
      <h1>One balance, <i>on record.</i></h1>
      <p className="lede">
        <b>The Velta vault has been tested end to end on-chain by the operator (deposit, allowance, charge, settle, withdraw). Public top-up remains closed pending external audit; no money is being accepted and Velta takes no fee.</b> This page reads the deployed USDG vault on
        Robinhood Chain (4663) straight from contract state and events:
        deposits, withdrawals, per-call pre-charges, settlements and refunds.
        Billing and x402 code is ready but fail-closed.
      </p>
      <p className="mute">
        Velta vault: <code>0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248</code> (per-user daily cap, user-set operator allowance, expiring holds; deployed 2026-12-17, external audit pending). Do not
        send USDG to it on the strength of this page: the address is shown for
        verification, not as a deposit instruction, until top-up is announced
        as open after the audit. Looking up an address only reads public chain
        history; it never asks for a signature or a key.
      </p>
      <VaultClient />
      <h2>How the numbers will work</h2>
      <p className="mute">
        A deposit adds to the balance and a withdrawal subtracts from it. Each
        agent call pre-charges an estimate, then settles at the real cost with
        the difference refunded; a failed call refunds the whole pre-charge.
        Spend is the sum of settled costs, and Velta adds no fee or markup on
        top of the model cost. Every figure traces back to a contract event,
        listed in the history with its transaction.
      </p>
    </Shell>
  );
}
