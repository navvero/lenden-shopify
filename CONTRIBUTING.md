# Contributing to Lenden for Shopify

Thanks for helping. This app decides when a Shopify order counts as paid, so changes are judged first on correctness and safety, then on everything else.

## Before you start
- **Bugs:** open an issue with steps to reproduce, what you expected and what happened. Never paste real API keys (`lak_…`), webhook secrets (`whsec_…`), Shopify tokens, phone numbers, TrxIDs or server addresses; replace them with made-up ones.
- **Security problems:** don't open an issue. Follow [SECURITY.md](SECURITY.md).
- **New features:** open an issue first and describe the problem it solves. The app only wraps Lenden's public API and webhooks; anything that needs a change in Lenden itself belongs in the [Lenden repository](https://github.com/navvero/lenden).

## Set up
See **Development** in the [README](README.md): `npm install`, `npm run config:link` with your own Partner account and development store, then `npm run dev`. Run a Lenden server you can reach from the tunnel to pay test orders end to end.

## Rules reviews check
- Orders change only through `applyPayment()` / `ensurePayment()` / `closeStalePayment()` in `app/lenden/sync.server.ts`, under the per-order lock, and every path stays safe to run twice (webhook retries, the buyer's return and the extensions can arrive in any order). Anything done once goes through a `done` marker, saved after the work, so a failed try is repeated.
- Never trust a webhook body for state: check the signature, then read the payment from the Lenden API.
- Never send the API key anywhere but the configured Lenden server, and never follow redirects with it.
- Amounts are compared in paisa (integers), never as floats.
- Add or update a test in `test/` for every change in order handling; `npm run check` must pass.
- Repository content (code, comments, docs, commit messages) is in English. Buyer-facing extension texts live in `extensions/*/locales` (English and Bangla).

## Pull requests
1. Fork, branch from the default branch, keep the change focused on one thing.
2. CI runs the TypeScript check, ESLint, the tests and a production build; it must pass.
3. Describe what changed and why, and how you checked it (which payment states, on which store).
4. By opening a pull request you agree that your contribution is licensed under the project's license, [GPL-2.0-or-later](LICENSE).
