// invaise #764: live test of @invaise/sdk against a real invAIse server (a test copy, or ACC; never PROD).
//   INVAISE_LIVE_CONFIG=/path/config.json npm run test:live
// config.json: { baseUrl, checkout: {key, secret}, checkoutProductId, licenseLine5: {key, secret} (a pair that sees domainKey and
// suspendedKey), licenseLine6: {key, secret} (a pair that sees saasKey, a key of a "licence check without domain" product),
// apiKey (read scope), webhookSecret + webhookUrl (optional: the product line webhook of domainKey's line points at
// webhookUrl, an http://127.0.0.1:<port>/... address this test listens on), domainKey, saasKey, suspendedKey }.
// On an invAIse test copy, test/live-setup-copy.mjs makes this config.
// What it changes on that server: one checkout intent (no Stripe object), and it activates and then deactivates the domain
// "sdk-live-test.invalid" on domainKey (the activation count ends where it started).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import Invaise, { InvaiseApiError, InvaiseAuthenticationError, publicLicenseStatus, constructWebhookEvent } from '../dist/esm/index.js';

const cfgPath = process.env.INVAISE_LIVE_CONFIG;
if (!cfgPath) { console.log('INVAISE_LIVE_CONFIG not set: live test skipped'); process.exit(0); }
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
if (/app\.invaise\.com|admin\.invaise\.com/.test(cfg.baseUrl)) throw new Error('Never run the live test against PROD');
const DOMAIN = 'sdk-live-test.invalid';

const invaise = new Invaise({ baseUrl: cfg.baseUrl, checkout: cfg.checkout, license: cfg.licenseLine5, apiKey: cfg.apiKey, webhookSecret: cfg.webhookSecret || undefined });

// Webhook receiver: collects verified events.
const received = [];
let server;
if (cfg.webhookUrl && cfg.webhookSecret) {
  const u = new URL(cfg.webhookUrl);
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      try {
        const event = await constructWebhookEvent(new Uint8Array(raw), req.headers['invaise-signature'], cfg.webhookSecret);
        received.push({ event, eventIdHeader: req.headers['invaise-event-id'] });
        res.writeHead(204).end();
      } catch (err) {
        received.push({ error: err.message });
        res.writeHead(400).end('bad signature');
      }
    });
  });
  await new Promise((r) => server.listen(Number(u.port), u.hostname, r));
}
async function waitFor(pred, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const hit = received.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 250)); }
  return null;
}

test('checkout.start returns a hosted checkout link', async () => {
  const s = await invaise.checkout.start({ activity_id: cfg.checkoutProductId, success_url: 'https://example.com/thanks', cancel_url: 'https://example.com/pricing', customer_email: 'sdk-live-test@example.com' });
  assert.match(s.checkout_url, /\/checkout\/[A-Za-z0-9_-]{20,}$/);
  assert.ok(s.checkout_token && s.expires_at);
  const page = await fetch(s.checkout_url);
  assert.equal(page.status, 200);
});

test('checkout errors: unknown product 404, bad currency 400, wrong credentials 401', async () => {
  await assert.rejects(invaise.checkout.start({ activity_id: 999999, success_url: 'https://e.com/a', cancel_url: 'https://e.com/b' }), (e) => e instanceof InvaiseApiError && e.status === 404);
  await assert.rejects(invaise.checkout.start({ activity_id: cfg.checkoutProductId, success_url: 'https://e.com/a', cancel_url: 'https://e.com/b', currency: 'JPY' }),
    (e) => e.status === 400 && e.code === 'currency_not_available');
  const wrong = new Invaise({ baseUrl: cfg.baseUrl, checkout: { key: cfg.checkout.key, secret: 'wrong' } });
  await assert.rejects(wrong.checkout.start({ activity_id: cfg.checkoutProductId, success_url: 'https://e.com/a', cancel_url: 'https://e.com/b' }), InvaiseAuthenticationError);
});

test('licence: activate, validate, deactivate a domain (and the webhooks they send)', async () => {
  const before = await invaise.licenses.validate({ license_key: cfg.domainKey, domain: DOMAIN });
  assert.equal(before.valid, false);
  assert.equal(before.status, 'not_activated_for_domain');
  const a = await invaise.licenses.activate({ license_key: cfg.domainKey, domain: DOMAIN });
  assert.equal(a.valid, true, JSON.stringify(a));
  assert.equal(a.status, 'active');
  assert.equal(typeof a.activations_used, 'number');
  assert.ok('product_code' in a && 'subscription' in a && 'customer' in a);
  const v = await invaise.licenses.validate({ license_key: cfg.domainKey, domain: DOMAIN });
  assert.equal(v.valid, true);
  const d = await invaise.licenses.deactivate({ license_key: cfg.domainKey, domain: DOMAIN });
  assert.equal(d.success, true);
  assert.equal(d.activations_used, a.activations_used - 1);
  const after = await invaise.licenses.validate({ license_key: cfg.domainKey, domain: DOMAIN });
  assert.equal(after.status, 'not_activated_for_domain');
  if (server) {
    const act = await waitFor((r) => r.event?.type === 'license.activated' && r.event.data.domain === DOMAIN);
    assert.ok(act, `no verified license.activated webhook arrived; got ${JSON.stringify(received.map((r) => r.error || r.event.type))}`);
    assert.equal(act.eventIdHeader, act.event.id);
    assert.equal(act.event.license.key, cfg.domainKey);
    const deact = await waitFor((r) => r.event?.type === 'license.deactivated' && r.event.data.domain === DOMAIN);
    assert.ok(deact, 'no verified license.deactivated webhook arrived');
    assert.ok(!received.some((r) => r.error), 'a webhook failed verification');
  }
});

test('licence: unknown key, suspended key, wrong secret', async () => {
  assert.deepEqual(await invaise.licenses.validate({ license_key: 'NOPE-0000-0000-0000', domain: DOMAIN }), { valid: false, status: 'not_found' });
  const s = await invaise.licenses.validate({ license_key: cfg.suspendedKey, domain: DOMAIN });
  assert.equal(s.valid, false);
  assert.equal(s.status, 'suspended');
  const wrong = new Invaise({ baseUrl: cfg.baseUrl, license: { key: cfg.licenseLine5.key, secret: 'wrong' } });
  await assert.rejects(wrong.licenses.validate({ license_key: cfg.domainKey, domain: DOMAIN }), InvaiseAuthenticationError);
  // A domain-bound licence without domain: 400.
  await assert.rejects(invaise.licenses.validate({ license_key: cfg.domainKey }), (e) => e.status === 400);
});

test('licence: SaaS check without domain', async () => {
  const saas = new Invaise({ baseUrl: cfg.baseUrl, license: cfg.licenseLine6 });
  const v = await saas.licenses.validate({ license_key: cfg.saasKey });
  assert.equal(v.valid, true, JSON.stringify(v));
  assert.equal(v.status, 'active');
});

test('public licence status (no credentials)', async () => {
  const ok = await publicLicenseStatus(cfg.domainKey, { baseUrl: cfg.baseUrl });
  assert.equal(ok.valid, true);
  const no = await publicLicenseStatus('NOPE-0000-0000-0000', { baseUrl: cfg.baseUrl });
  assert.deepEqual(no, { valid: false, status: null });
});

test('REST: me, products, customers (paginate), one invoice', async () => {
  const me = await invaise.rest.getMe();
  assert.ok(me.tenant.id);
  assert.deepEqual(me.api_key.scopes, ['read']);
  const products = await invaise.rest.listProducts({ limit: 5 });
  assert.ok(Array.isArray(products.data) && products.paging.total >= products.data.length);
  let n = 0;
  for await (const c of invaise.rest.paginate('listCustomers', { limit: 100 })) { assert.ok(c.id); n++; }
  const customers = await invaise.rest.listCustomers({ limit: 1 });
  assert.equal(n, customers.paging.total);
  const inv = await invaise.rest.listInvoices({ limit: 1, status: 'paid' });
  if (inv.data[0]) assert.equal((await invaise.rest.getInvoice(inv.data[0].id)).id, inv.data[0].id);
  await assert.rejects(invaise.rest.getInvoice(999999999), (e) => e.status === 404 && e.code === 'not_found');
  // A read key cannot write.
  await assert.rejects(invaise.rest.writeOffInvoice(1, { reason: 'too_small' }), (e) => e.status === 403);
});

test.after(() => server?.close());
