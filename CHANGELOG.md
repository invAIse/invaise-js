# Changelog

All notable changes to `@invaise/sdk`. The version follows [Semantic Versioning](https://semver.org); 0.x versions may change the API in a minor release.

## 0.1.1 (unreleased)

- The CI spec-drift check passes again: `scripts/generate.mjs` leaves out the Microsoft Entra sign-in of the Copilot agent (security scheme `entra`) that the live spec now lists. The SDK signs in with API keys only; no change to the API, the types or the generated REST code.

## 0.1.0 (19 Dec 2026)

- First version: `checkout.start`, `licenses.activate/validate/deactivate` (SaaS check without domain), `licenses.seats.*`, `licenses.setQuantity`, `portal.createSession`, `publicLicenseStatus`, webhook verification (`verifyWebhookSignature`, `constructWebhookEvent`, typed events), REST client generated from the OpenAPI spec (API 1.0.0) with `paginate`.
- ESM + CommonJS builds with types, Node 18+, Web Crypto (Edge runtimes), no runtime dependencies.
