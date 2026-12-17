# Velta

The money layer for AI agents.

One account, one balance and one Velta key for AI agents, with agent budgets and spending limits. Velta takes no fee and adds no markup.

Live: https://www.usevelta.xyz

## Status

- Public free tier live: sign in with Google, create a Velta key, call free models (10 requests per account per UTC day).
- Top-ups and money balances are not live yet. Public top-up remains closed pending external audit; no money is being accepted.
- The Velta vault contract is deployed on Robinhood Chain (4663) and operator-tested end to end. See `contracts/`.

## Develop

```bash
npm install
cp .env.example .env.local
npm run dev
npm test
```

Never commit real secrets. `.env.example` documents required variables with placeholders only.
