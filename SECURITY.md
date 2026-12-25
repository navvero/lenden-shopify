# Security policy

This app marks Shopify orders as paid, so a bug that lets someone get an order marked paid without paying, forge a webhook, open another buyer's payment or read store data matters a lot. Thank you for reporting it privately.

## Reporting a vulnerability
Use GitHub's private reporting: **Security → Report a vulnerability** on this repository. Please include:
- what an attacker can do and what they need (nothing, a buyer's order link, a customer account, the webhook URL),
- steps or a small proof of concept against a development store and a local Lenden server,
- the version or commit you tested.

Don't open a public issue, and don't test against stores you don't own.

## What to expect
We aim to reply within a few days, agree on a fix and a date with you, and credit you in the release notes if you wish.

## Supported versions
Only the latest release receives fixes.

## Scope
In scope: this repository (the app and its extensions). Problems in the Lenden server itself go to the [Lenden repository](https://github.com/navvero/lenden/security).
