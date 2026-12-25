# Lenden for Shopify

[![CI](https://github.com/navvero/lenden-shopify/actions/workflows/ci.yml/badge.svg)](https://github.com/navvero/lenden-shopify/actions/workflows/ci.yml)
[![License: GPL v2 or later](https://img.shields.io/badge/License-GPL_v2%2B-blue.svg)](LICENSE)

A Shopify app for [Lenden](https://github.com/navvero/lenden), the self-hosted payment server that takes bKash, Nagad, Rocket and other mobile wallet payments (and bank transfers or Bangla QR) into your own accounts and confirms them from the money-received SMS.

The buyer places the order with a manual payment method such as "bKash / Nagad / Bangla QR (Lenden)", then presses **Pay now** on the thank-you page, the order status page or the payment link. That opens your Lenden payment page for the amount due. When Lenden confirms the payment, a signed webhook tells the app, and the app marks the Shopify order as paid.

## Why a manual payment method and not a real gateway

Shopify lets only approved **payments partners** add payment gateways to its checkout, through the [Payments Apps API](https://shopify.dev/docs/apps/build/payments). A payments partner signs a revenue share agreement with Shopify, passes a review, and runs a payment service with mTLS, 99.95 % uptime and support for every merchant. A payments extension may also use only the Payments Apps API, with no other Shopify APIs and no network access ([requirements](https://shopify.dev/docs/apps/build/payments/requirements)). A self-hosted server that each shop runs for itself can't meet that, so this app works around the checkout instead of inside it:

- The buyer finishes Shopify's checkout with a **manual payment method** you create, so the order is placed as *Payment pending*.
- The app then starts a Lenden payment for the order and shows the buyer a **Pay now** button on the thank-you page and the order status page. The link is also saved on the order for emails.
- When Lenden reports the payment as paid, the app records it on the order with `orderMarkAsPaid`.

What this means in practice:

- The buyer pays **after** placing the order, not inside the checkout. Some buyers will leave without paying; those orders stay *Payment pending*, as with bank transfer or cash on delivery.
- Shopify's own order confirmation email goes out before the payment link exists. The default email links to the order status page, where the **Pay now** button is, and you can add a button to the email yourself (see [Emails](#emails)).
- The payment shows in Shopify as a manual payment (a sale on the manual method), not as a gateway transaction. The wallet, TrxID and payer number are in the order note.
- Refunds are made in Lenden (the money goes back from your wallet by hand); the app notes them on the order, and you record the refund in Shopify.
- Only Taka (BDT). The app leaves orders whose shop currency isn't BDT alone.
- One paid Lenden payment per order. If you add items to an order that is already paid, collect the difference another way.

## What the app does

- **Order placed** (`orders/create` webhook) with the watched manual method: creates the Lenden payment (`POST /api/v1/payments`; `externalId` = the Shopify order id; amount = the amount due in Taka; `metadata` = shop, order id and name). The buyer's name, phone and email go along if you allow it. The app saves the buyer's payment link in the order metafield `lenden.payment_url` and in the order note.
- **Payment link** `/pay/<shop>/<order>/<signature>`: signed per shop and never expiring. Opening it reuses the order's open Lenden payment or makes a new one, then sends the buyer to the Lenden payment page. If the amount due changed (the order was edited), the old payment is cancelled and a new one made, as Lenden's `409 external_id_conflict` requires. If the last payment expired, a new one is made. Shopify lets the app read orders of the last 60 days, so older ones can't be paid through the link.
- **Back from Lenden**: the buyer comes back through the same link with `?return=1`. The app checks the payment at once (in case the webhook is late), then opens Shopify's order status page. Shopify counts that page's address as protected customer data: without access to it the buyer sees a short message instead.
- **Thank-you page and order status page** extensions: show **Pay now** while the order waits for payment, "being checked" while a bank or QR proof is reviewed, and "Payment received" once it is paid. They call the app with Shopify's session token and the order's random confirmation number, only read the order's state, and keep checking for a while so the page updates by itself.
- **Lenden webhooks** at `/webhooks/lenden?shop=<shop>.myshopify.com`: check `X-Lenden-Signature` (HMAC-SHA256 of `"<t>.<body>"`, constant-time compare, at most 5 minutes old). Then the app reads the payment fresh from Lenden and applies it under a per-order lock, so events can come late, twice or out of order:
  - `payment.paid` → the order is marked as paid (`orderMarkAsPaid`), tagged `lenden-paid`, with a note (wallet, TrxID, payer number, fee, and whether the SMS is still to come). If the payment's amount doesn't match the amount due, the order is **not** marked as paid; it is flagged instead.
  - `payment.paid` again with `paidAmount` below `amount + fee` (Lenden recorded less money than was asked) → the order is flagged, once per payment. If you release it after checking, a later webhook doesn't flag it again.
  - `payment.cancelled` after the order was marked as paid (Lenden reversed a payment confirmed before its SMS, and the money never came) → flagged. A cancelled payment on an unpaid order → tagged `lenden-check` with a note; the order isn't cancelled automatically.
  - `payment.expired` → a note; the buyer can still pay from the order status page or the link, which makes a new payment.
  - `payment.refunded` (or a partial refund on a paid payment) → tagged `lenden-refunded` with a note, once per refunded amount.
  - A second paid payment for an order that is already paid → tagged `lenden-check` with a note asking you to refund it in Lenden.
- **Order cancelled, paid another way or edited in Shopify** (`orders/cancelled`, `orders/paid`, `orders/edited`) → its open Lenden payment is closed if it no longer fits, so the buyer can't pay a cancelled order, pay twice or pay an old amount. If something is still due, **Pay now** makes a new payment.
- **Flagged** means: the order's open fulfillment orders are put **on hold**, the order is tagged `lenden-check`, and the note says why (also when Shopify didn't allow the hold). Filter orders by the `lenden-check` tag to find them, with the ones that only need a look.
- The API key and webhook secret are stored encrypted. The app never follows a redirect with the API key, and the Lenden server URL must use `https://`.

## Requirements

- A Lenden server you run, reachable over HTTPS from where this app runs, and able to reach the app for webhooks. Lenden calls only public addresses, so the app can't sit on a private network.
- A Shopify store whose currency is Bangladeshi Taka (BDT).
- A [Shopify Partner](https://www.shopify.com/partners) account (free) to create the app in the Dev Dashboard. Each shop owner runs their own copy of this app, installed on their own store (custom distribution). It isn't a public App Store app.
- Node.js 22.20 or later (or Docker) to run it, and [Shopify CLI](https://shopify.dev/docs/api/shopify-cli) (`npm install -g @shopify/cli`) to set it up.

## Setup

### 1. Make an app in Lenden

In Lenden, open **Apps**, add an app for the store, and copy its API key (`lak_…`, shown once) and webhook secret (`whsec_…`). Keep the page open: the webhook URL comes from the app's settings page in step 5.

### 2. Create the Shopify app

```bash
git clone https://github.com/navvero/lenden-shopify.git
```

```bash
cd lenden-shopify && npm install
```

```bash
npm run config:link
```

`config:link` logs in to your Partner account, lets you create a new app (or pick one), and fills in `client_id` and the URLs in `shopify.app.toml`. For production, set `application_url` and `redirect_urls` to the address where you will host the app (see [Hosting](#hosting)), then push the configuration and the extensions:

```bash
npm run deploy
```

### 3. Grant the access Shopify asks for

In the [Dev Dashboard](https://dev.shopify.com/dashboard/), open the app:

- **Protected customer data**: request access to protected customer data (orders are protected data). Choose the reasons that match: the app reads orders to take their payment. To send the buyer's name, phone and email to Lenden, also select those fields. Without them the app works, but Lenden payments are made without the buyer's details, and buyers coming back from Lenden see a short message instead of the order status page. On a development store this is granted at once; for a live store, follow the steps the dashboard shows.
- **Network access** (Settings → Access requests): turn on network access for checkout and account UI extensions. It is approved at once. The **Pay now** extensions need it to call the app.

### 4. Install the app and fill in the settings

Install the app on your store from the Dev Dashboard (or with `shopify app dev`, below). Open it in the Shopify admin (**Apps → Lenden**) and enter:

- the **Lenden server URL**, for example `https://pay.example.com`,
- the **API key** and **webhook secret** from step 1,
- the **manual payment method name**. The default is `bKash / Nagad / Bangla QR (Lenden)`; it must match the method you create in step 6, compared without regard to upper or lower case. Renaming it later is safe: orders already followed by the app stay with it.

Press **Test connection** to check the URL and key.

### 5. Point Lenden at the app

Copy the **Webhook URL** from the app's settings page (`https://<app>/webhooks/lenden?shop=<your-shop>.myshopify.com`) into the app in Lenden. If the Lenden app has **allowed domains**, add the app's host name (shown on the settings page): Lenden sends the buyer back to the app, which then opens Shopify's order status page. Send a ping from Lenden to check that the app answers.

### 6. Create the manual payment method

In Shopify: **Settings → Payments → Manual payment methods → Create custom payment method**. Use exactly the name from step 4. In **Additional details**, tell the buyer what happens next, for example:

> After placing your order, press **Pay now** on the next page (or open your order from the confirmation email) to pay with bKash, Nagad, Rocket or Bangla QR.

### 7. Add the Pay now blocks

In **Settings → Checkout → Customize**, open the **Thank you** page and add the app block **Lenden payment (thank-you page)**. Then open the **Order status** page and add **Lenden payment (order status page)**. Save.

### 8. Try it

Place a small order with the manual method, press **Pay now**, pay it in Lenden, and check that the order turns *Paid* with the TrxID in its note.

## Emails

Shopify sends the order confirmation as soon as the order is placed, before the app has made the Lenden payment. The default template already links to the order status page (**View your order**), where the **Pay now** block is. To make it more obvious, you can add a button to **Settings → Notifications → Order confirmation**, for example under the order summary. Check it with **Preview**, as template variables differ between email types:

```liquid
{% assign lenden_order = false %}
{% for transaction in transactions %}
  {% if transaction.gateway_display_name contains "Lenden" %}{% assign lenden_order = true %}{% endif %}
{% endfor %}
{% if lenden_order and financial_status != "paid" %}
  <p>Your order waits for payment. Pay with bKash, Nagad, Rocket or Bangla QR:</p>
  <p><a href="{{ order_status_url }}" class="button__text">Pay now</a></p>
{% endif %}
```

Emails sent later (for example a payment reminder or an edited order) can link straight to the payment link the app saved on the order: `{{ order.metafields.lenden.payment_url }}`.

## Order notes and tags

Shopify's Admin API can't add comments to an order's timeline, so the app writes its messages as lines at the end of the order **note**, each starting with `[Lenden <date> UTC]`. The buyer's own note stays at the top. Tags:

| Tag | Meaning |
| --- | --- |
| `lenden-paid` | Marked as paid for a Lenden payment. |
| `lenden-check` | Needs a look; the note says why. For an amount mismatch, less money than asked, a reversed payment or an order Shopify won't mark as paid, fulfillment is also put on hold. A cancelled payment or a second payment only gets the tag. |
| `lenden-refunded` | Money was refunded in Lenden; record the refund in Shopify. |

## Development

Run the app against a development store with the Shopify CLI. It starts a tunnel, updates the app's URLs, installs the app on the store and serves the extensions:

```bash
npm run dev
```

Notes for local testing:

- The tunnel address changes on every run, so update the webhook URL in Lenden (or pass a fixed one with `npm run dev -- --tunnel-url https://<your-tunnel>:443`). Open the app's settings page once per run as well: that saves the current app address on the shop, where the **Pay now** extensions read it.
- Lenden in production calls only public addresses, which the tunnel is. A Lenden server on your own machine has to run in development mode to call a local address.
- The development database is SQLite at `data/lenden.sqlite`, created by `prisma migrate deploy` when the app starts.

Checks (CI runs the same):

```bash
npm run check
```

`npm run check` runs the TypeScript check (app and both extensions), ESLint and the tests. The tests run the order flow against a fake Shopify Admin API and a fake Lenden server on a throwaway database. They cover payment creation and reuse, marking paid exactly once, a failed or lost answer from Shopify, short SMS, mismatches, a changed amount, reversal, expiry, refunds, a second payment, orders cancelled, paid or edited in Shopify, what the **Pay now** blocks may see, and the webhook signature.

### How the code is organised

- `app/lenden/api.server.ts`: the Lenden REST client (create, get, find by `externalId`, cancel; no redirects).
- `app/lenden/sync.server.ts`: `ensurePayment()` (make or reuse the order's payment), `applyPayment()`, the one place that changes an order to match its Lenden payment, and `closeStalePayment()` (close a payment the order no longer needs). Every path is safe to run twice.
- `app/lenden/extension.server.ts`: what the **Pay now** blocks are told about an order (read only).
- `app/lenden/shopify-orders.server.ts`: the Admin GraphQL calls (order, mark as paid, note, tags, metafields, fulfillment hold).
- `app/lenden/signature.server.ts`, `links.server.ts`, `lock.server.ts`, `settings.server.ts`: webhook signatures, signed payment links, the per-order lock, encrypted settings.
- `app/routes.ts`: every address the app answers and the file that handles it.
- `app/routes/webhooks.lenden.tsx`, `webhooks.orders.*.tsx`, `pay.$shop.$order.$sig.tsx`, `api.*.payment.tsx`, `app._index.tsx`: Lenden webhooks, Shopify webhooks, the payment link, the extension endpoints and the settings page.
- `extensions/lenden-thank-you`, `extensions/lenden-order-status`: the **Pay now** blocks (Preact, Polaris web components; English and Bangla).

## Hosting

The app is a Node.js server (React Router) with a small database. Anywhere that runs a Docker image or Node 22 works, behind HTTPS on a fixed address.

```bash
docker build -t lenden-shopify .
```

```bash
docker run -d --name lenden-shopify -p 3000:3000 -v lenden-shopify-data:/app/data -e SHOPIFY_API_KEY=... -e SHOPIFY_API_SECRET=... -e SHOPIFY_APP_URL=https://shopify-app.example.com -e SCOPES=read_orders,write_orders,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders,read_third_party_fulfillment_orders,write_third_party_fulfillment_orders lenden-shopify
```

| Variable | Value |
| --- | --- |
| `SHOPIFY_API_KEY` | The app's client ID (Dev Dashboard, or `npm run env -- show`). |
| `SHOPIFY_API_SECRET` | The app's client secret. It also encrypts the saved Lenden keys: after rotating it, enter the API key and webhook secret again. |
| `SHOPIFY_APP_URL` | The app's public HTTPS address, the same as `application_url` in `shopify.app.toml`. |
| `SCOPES` | The scopes from `shopify.app.toml`. |
| `PORT` | Optional, default 3000. |

The container applies database migrations when it starts. Keep `/app/data` on a volume and back it up: it holds the shop's session, its Lenden settings and which Lenden payments belong to which order. To use PostgreSQL or MySQL instead of SQLite, change the `datasource` in `prisma/schema.prisma` and make a new initial migration for that database.

After changing `shopify.app.toml` or the extensions, run `npm run deploy` again.

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, report security problems privately as described in [SECURITY.md](SECURITY.md), and follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

GPL-2.0-or-later. Copyright (C) 2026 Navvero. The app scaffolding started from Shopify's app template, which is MIT-licensed; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
