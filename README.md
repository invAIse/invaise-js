# invAIse SDK for JavaScript and TypeScript

The official [invAIse](https://invaise.com) SDK for Node.js 18+, Next.js (route handlers, server actions, Node and Edge runtimes), Deno and Bun:

- **Checkout**: start a hosted checkout for a product and send the buyer to it.
- **Licences**: activate, validate and deactivate licence keys (also the SaaS check without a domain), seats, number of users.
- **Webhooks**: verify the `invaise-signature` header and get typed events.
- **REST API**: typed methods for customers, invoices, subscriptions, products and brands, generated from the OpenAPI spec.

ESM and CommonJS, full TypeScript types, no runtime dependencies.

> **Server-side only.** Every key and secret below is a secret. Use the SDK on your server (route handlers, API routes, server actions), never in code that runs in a browser or ships inside a desktop app or plugin. Never prefix them with `NEXT_PUBLIC_`. For desktop apps see [Licence checks in desktop apps](#licence-checks-in-desktop-apps).

## Install

```bash
npm install @invaise/sdk
```

## Credentials

| What | Where in invAIse | Option |
|---|---|---|
| Checkout API key + secret | **Brands → (brand) → Checkout API** | `checkout: { key, secret }` |
| Licence API key + secret (`lak_`/`las_`, or a product line's `lpk_`/`lps_`) | **Organisation → Products & licences → License API** | `license: { key, secret }` |
| REST API key (`ivk_…`) | **Organisation → API** | `apiKey` |
| Webhook signing secret (`whsec_…`) | **Organisation → Products & licences → Product lines → Webhook** | `webhookSecret` |

You only need the credentials for the parts you use.

```ts
import Invaise from '@invaise/sdk';

const invaise = new Invaise({
  checkout: { key: process.env.INVAISE_CHECKOUT_KEY!, secret: process.env.INVAISE_CHECKOUT_SECRET! },
  license: { key: process.env.INVAISE_LICENSE_KEY!, secret: process.env.INVAISE_LICENSE_SECRET! },
  apiKey: process.env.INVAISE_API_KEY,
  webhookSecret: process.env.INVAISE_WEBHOOK_SECRET,
  // baseUrl: 'https://app.invaise.com' (default)
});
```

## 1. Start a checkout

```ts
// app/api/checkout/route.ts (Next.js)
import { NextResponse } from 'next/server';

export async function POST() {
  const session = await invaise.checkout.start({
    activity_id: 42,                          // the product id from invAIse
    success_url: 'https://example.com/thanks',
    cancel_url: 'https://example.com/pricing',
    // quantity: 5, customer_email: 'buyer@example.com', currency: 'USD'
  });
  return NextResponse.redirect(session.checkout_url, 303);
}
```

The buyer fills in their details and pays on invAIse's hosted page in your brand's style; invAIse makes the invoice and, for products with licence keys, issues the key. Use a webhook to set up the customer in your app.

## 2. Validate and activate a licence key

```ts
// Once, when the customer enters the key:
const activation = await invaise.licenses.activate({ license_key: key, domain: 'customer-site.example.com' });

// Regularly, e.g. once a day:
const check = await invaise.licenses.validate({ license_key: key, domain: 'customer-site.example.com' });
if (!check.valid) {
  console.log(check.status); // expired, suspended, no_activations_left, not_activated_for_domain, not_found, ...
}

// A SaaS product ("licence check without domain activation" on the product): leave domain out.
const saas = await invaise.licenses.validate({ license_key: key });

// When the customer uninstalls or moves:
await invaise.licenses.deactivate({ license_key: key, domain: 'customer-site.example.com' });
```

**Always check `valid`.** A licence that is not valid is an answer (`valid: false` with a `status`), not an exception; an unknown key returns `{ valid: false, status: 'not_found' }`. The answer also has `product_id`, `product_code`, `activations_used`/`activations_limit`, the `subscription` (status, renewal date, trial end, commitment, cancel date) and the `customer`.

If invAIse cannot be reached the SDK throws `InvaiseConnectionError`: **let the user in and log it**, don't lock out a paying customer because of a network hiccup.

```ts
import { InvaiseConnectionError } from '@invaise/sdk';

try {
  const check = await invaise.licenses.validate({ license_key: key, domain });
  return check.valid;
} catch (err) {
  if (err instanceof InvaiseConnectionError) return true; // and log it
  throw err;
}
```

Seats and the number of users:

```ts
await invaise.licenses.seats.occupy({ license_key: key, occupant_id: user.email }); // 409 no_seats_available when full
await invaise.licenses.seats.release({ license_key: key, occupant_id: user.email });
const { occupants } = await invaise.licenses.seats.list({ license_key: key });
await invaise.licenses.setQuantity({ license_key: key, quantity: 12, mode: 'set_for_next_invoice', idempotency_key: 'acme-2027-01' });
```

A signed-in customer portal link (needs a product line's own `lpk_`/`lps_` pair):

```ts
const { url } = await invaise.portal.createSession({ license_key: key, section: 'seats', return_url: 'https://app.example.com/settings' });
// redirect the customer to url straight away: it works once, for 5 minutes
```

## 3. Verify a webhook

```ts
// app/api/webhooks/invaise/route.ts (Next.js; also works with export const runtime = 'edge')
import { InvaiseSignatureError } from '@invaise/sdk';

export async function POST(request: Request) {
  const raw = await request.text(); // the raw body, before any JSON parsing
  let event;
  try {
    event = await invaise.webhooks.constructEvent(raw, request.headers.get('invaise-signature'));
  } catch (err) {
    if (err instanceof InvaiseSignatureError) return new Response('bad signature', { status: 400 });
    throw err;
  }
  switch (event.type) {
    case 'subscription.created': /* give access to event.customer.email */ break;
    case 'subscription.ended':   /* remove access */ break;
    case 'license.activated':    console.log(event.data.domain); break;
  }
  return new Response(null, { status: 204 }); // answer within 10 seconds
}
```

Express: use `express.raw({ type: 'application/json' })` on the webhook route and pass `req.body` (a Buffer). Signatures older than 5 minutes are refused (`toleranceSeconds` to change). The event id stays the same on retries: store the ids you handled and skip repeats. Without a client: `verifyWebhookSignature(raw, header, secret)` and `constructWebhookEvent(raw, header, secret)`.

## REST API

```ts
const overdue = await invaise.rest.listInvoices({ status: 'overdue', limit: 50 });
const invoice = await invaise.rest.getInvoice(123);
const draft = await invaise.rest.createInvoice({ customer_id: 12, brand_id: 1, line_items: [{ description: 'Consultancy', quantity: 4, unit_price: 95 }] });
for await (const customer of invaise.rest.paginate('listCustomers', { country: 'NL' })) { /* every page */ }
```

Every operation of the [API reference](https://app.invaise.com/api/v1/public/docs) has a typed method (generated from `openapi.json` by `npm run generate`). Limit: 60 requests per minute per key (`InvaiseRateLimitError` with `retryAfter`).

## Errors

| Error | When |
|---|---|
| `InvaiseApiError` | invAIse answered 4xx: `status`, `code` (e.g. `not_on_sale`, `already_subscribed`, `checkout_paused`, `currency_not_available`, `no_seats_available`), `body` |
| `InvaiseAuthenticationError` | 401: wrong, revoked or expired credentials |
| `InvaiseRateLimitError` | 429: `retryAfter` seconds |
| `InvaiseConnectionError` | network error, timeout (`timeoutMs`, default 15 s) or a 5xx |
| `InvaiseConfigError` | a call without the credentials it needs |
| `InvaiseSignatureError` | a webhook signature that is missing, wrong or too old |

## Licence checks in desktop apps

A desktop app, browser extension or plugin cannot keep a secret, so it must not contain your Licence API credentials. Two options:

1. **Your own server in between** (recommended): the app sends the key to your server, your server calls `invaise.licenses.activate/validate` with the secret and answers the app.
2. **The public status check**, no credentials: `publicLicenseStatus(key)` (or `invaise.licenseStatus(key)`) calls `GET /api/license/{key}/status` and only answers whether the key is valid, plus its `product_id` and `product_code`. It cannot activate or count installations and does not say who bought it. Rate limited to 60 calls per minute per IP and per key.

```ts
import { publicLicenseStatus } from '@invaise/sdk';
const { valid, status } = await publicLicenseStatus(key);
```

## Testing

Use **Send test event** under **Product lines → Webhook** to check your webhook endpoint, and try the licence calls with a licence key of your own. `baseUrl` points the SDK at another invAIse server when invAIse gives you one for testing.

## Development

```bash
npm install
npm test                      # build (ESM + CJS), unit tests, TypeScript consumer check
INVAISE_LIVE_CONFIG=./live.json npm run test:live   # against a test server (see test/live.mjs)
npm run generate -- --spec https://app.invaise.com/api/v1/public/openapi.json --write-spec   # refresh the REST types
```

## License

MIT
