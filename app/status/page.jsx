import { Shell } from './shell.jsx';
import StatusClient from './status-client.jsx';
import './shell.css';

export const metadata = {
  title: 'Velta status — The money layer for AI agents.',
  description: 'Live status for Velta, the money layer for AI agents. Public free tier live; top-ups and money balances are not. No fee, ever.',
};

export default function Status() {
  return (
    <Shell current="/status">
      <p className="eb">Velta status</p>
      <h1>What answered, <i>just now.</i></h1>
      <p className="lede">
        <b>The main product direction is one balance and one Velta key. Public login,
        Velta keys and free models are live on the public free tier, and paid models run from a
        daily pool Velta funds whenever the Paid models row below says enabled; top-ups and money
        balances are not live yet.</b> The Velta vault has been tested end to end on-chain by the operator (deposit, allowance, charge, settle, withdraw). Public top-up remains closed pending external audit; no money is being accepted and Velta takes no fee. Below that, this
        page calls the secondary and supporting endpoints from your browser and shows the result as it
        came back, including failures.
      </p>
      <p className="mute">
        There is no uptime percentage here and no incident history, because Velta does not record
        either one. A green row means one thing only: that endpoint answered this browser, once, with
        the shape it promises. It is not a service-level promise, and it says nothing about the third
        parties behind the tools — OpenRouter’s model list, the public chain RPCs, DexScreener and any
        other fixed public service named in the docs each have their own outages and limits, which
        surface as upstream errors rather than filled-in numbers. Listing the tools is not calling them.
      </p>
      <StatusClient />
      <h2>If something is red</h2>
      <p className="mute">
        Try once more after a minute; rate limits and a cold server instance explain most single
        failures. If it stays red, the <a href="/support">support page</a> lists what each error
        usually means. There is no support inbox yet; report an outage on GitHub or to @usevelta on X.
      </p>
    </Shell>
  );
}
