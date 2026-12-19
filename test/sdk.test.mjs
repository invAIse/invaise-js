// invaise #764: unit tests of @invaise/sdk with a stand-in fetch (no network). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import Invaise, {
  InvaiseApiError, InvaiseAuthenticationError, InvaiseConfigError, InvaiseConnectionError, InvaiseRateLimitError,
  InvaiseSignatureError, verifyWebhookSignature, constructWebhookEvent, signWebhookPayload, publicLicenseStatus,
  REST_OPERATIONS, VERSION,
} from '../dist/esm/index.js';

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = await handler(url, init, calls.length);
    if (r instanceof Error) throw r;
    const { status = 200, body = {}, headers = {} } = r;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  };
  fn.calls = calls;
  return fn;
}

const creds = { checkout: { key: 'ck_1', secret: 'cs_1' }, license: { key: 'lak_1', secret: 'las_1' }, apiKey: 'ivk_1', webhookSecret: 'whsec_test' };

test('checkout.start posts to /api/v1/checkout/start with the brand pair', async () => {
  const fetch = fakeFetch(() => ({ body: { checkout_url: 'https://x/checkout/t', checkout_token: 't', expires_at: '2027-01-01T00:00:00.000Z' } }));
  const inv = new Invaise({ ...creds, baseUrl: 'http://127.0.0.1:4600/', fetch });
  const s = await inv.checkout.start({ activity_id: 42, success_url: 'https://a/ok', cancel_url: 'https://a/no', currency: 'USD' });
  assert.equal(s.checkout_url, 'https://x/checkout/t');
  const c = fetch.calls[0];
  assert.equal(c.url, 'http://127.0.0.1:4600/api/v1/checkout/start');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.Authorization, 'Bearer ck_1:cs_1');
  assert.equal(c.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(c.body, { activity_id: 42, success_url: 'https://a/ok', cancel_url: 'https://a/no', currency: 'USD' });
});

test('checkout errors carry status and code', async () => {
  const fetch = fakeFetch(() => ({ status: 410, body: { error: 'not_on_sale' } }));
  const inv = new Invaise({ ...creds, fetch });
  await assert.rejects(inv.checkout.start({ activity_id: 1, success_url: 'https://a', cancel_url: 'https://b' }),
    (e) => e instanceof InvaiseApiError && e.status === 410 && e.code === 'not_on_sale');
  const f2 = fakeFetch(() => ({ status: 409, body: { error: 'checkout_paused', code: 'checkout_paused', message: 'New orders are paused' } }));
  await assert.rejects(new Invaise({ ...creds, fetch: f2 }).checkout.start({ activity_id: 1, success_url: 'https://a', cancel_url: 'https://b' }),
    (e) => e.code === 'checkout_paused' && /New orders are paused/.test(e.message));
});

test('a call without its credentials throws InvaiseConfigError before any request', async () => {
  const fetch = fakeFetch(() => ({ body: {} }));
  const inv = new Invaise({ fetch });
  await assert.rejects(inv.checkout.start({ activity_id: 1, success_url: 'a', cancel_url: 'b' }), InvaiseConfigError);
  await assert.rejects(inv.licenses.validate({ license_key: 'K' }), InvaiseConfigError);
  await assert.rejects(inv.rest.getMe(), InvaiseConfigError);
  await assert.rejects(inv.portal.createSession({ license_key: 'K' }), InvaiseConfigError);
  await assert.rejects(inv.webhooks.verify('{}', 't=1,v1=00'), InvaiseConfigError);
  assert.equal(fetch.calls.length, 0);
});

test('licence activate / validate / deactivate', async () => {
  const fetch = fakeFetch((url) => {
    if (url.endsWith('/activate')) return { body: { valid: true, status: 'active', activations_used: 1, activations_limit: 3, product_code: 'pro' } };
    if (url.endsWith('/validate')) return { body: { valid: false, status: 'expired', activations_used: 1, activations_limit: 3 } };
    return { body: { success: true, activations_used: 0, activations_limit: 3 } };
  });
  const inv = new Invaise({ ...creds, fetch });
  const a = await inv.licenses.activate({ license_key: 'K-1', domain: 'shop.example.com' });
  assert.equal(a.valid, true);
  assert.equal(fetch.calls[0].init.headers.Authorization, 'Bearer lak_1:las_1');
  assert.deepEqual(fetch.calls[0].body, { license_key: 'K-1', domain: 'shop.example.com' });
  const v = await inv.licenses.validate({ license_key: 'K-1' }); // SaaS: no domain
  assert.equal(v.valid, false);
  assert.equal(v.status, 'expired');
  assert.deepEqual(fetch.calls[1].body, { license_key: 'K-1' });
  const d = await inv.licenses.deactivate({ license_key: 'K-1', domain: 'shop.example.com' });
  assert.equal(d.success, true);
  assert.match(fetch.calls[2].url, /\/api\/v1\/license\/deactivate$/);
});

test('an unknown licence key is an answer, not an exception', async () => {
  const fetch = fakeFetch(() => ({ status: 404, body: { valid: false, status: 'not_found' } }));
  const v = await new Invaise({ ...creds, fetch }).licenses.validate({ license_key: 'NOPE', domain: 'x' });
  assert.deepEqual(v, { valid: false, status: 'not_found' });
});

test('401, 429, 5xx and network errors', async () => {
  const mk = (r) => new Invaise({ ...creds, fetch: fakeFetch(() => r) });
  await assert.rejects(mk({ status: 401, body: { error: 'unauthorized' } }).licenses.validate({ license_key: 'K', domain: 'd' }), InvaiseAuthenticationError);
  await assert.rejects(mk({ status: 429, body: { error: 'rate_limited', message: 'slow down' }, headers: { 'Retry-After': '17' } }).rest.getMe(),
    (e) => e instanceof InvaiseRateLimitError && e.retryAfter === 17);
  await assert.rejects(mk({ status: 502, body: 'Bad gateway' }).licenses.validate({ license_key: 'K', domain: 'd' }), InvaiseConnectionError);
  await assert.rejects(mk(new TypeError('fetch failed')).licenses.validate({ license_key: 'K', domain: 'd' }),
    (e) => e instanceof InvaiseConnectionError && /fetch failed/.test(e.message));
  // A web page instead of JSON (wrong baseUrl) is not silently accepted.
  await assert.rejects(mk({ status: 200, body: '<!DOCTYPE html><html></html>' }).licenses.validate({ license_key: 'K', domain: 'd' }), InvaiseConnectionError);
});

test('timeout gives InvaiseConnectionError', async () => {
  const fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  await assert.rejects(new Invaise({ ...creds, fetch, timeoutMs: 30 }).licenses.validate({ license_key: 'K', domain: 'd' }),
    (e) => e instanceof InvaiseConnectionError && /within 30 ms/.test(e.message));
});

test('seats and quantity', async () => {
  const fetch = fakeFetch((url, init) => {
    if (init.method === 'DELETE') return { body: { ok: true } };
    if (url.includes('/seats?')) return { body: { seats_purchased: 5, seats_occupied: 0, product_id: 1, product_code: null, occupants: [] } };
    if (url.endsWith('/quantity')) return { status: 403, body: { error: 'product_line_credential_required' } };
    return { status: 409, body: { error: 'no_seats_available' } };
  });
  const inv = new Invaise({ ...creds, fetch });
  await assert.rejects(inv.licenses.seats.occupy({ license_key: 'K', occupant_id: 'a@b.c' }), (e) => e.status === 409 && e.code === 'no_seats_available');
  await inv.licenses.seats.release({ license_key: 'K 1', occupant_id: 'a/b@c.d' });
  assert.equal(fetch.calls[1].url, 'https://app.invaise.com/api/v1/license/seats/occupy/a%2Fb%40c.d?license_key=K+1');
  const list = await inv.licenses.seats.list({ license_key: 'K', activity_ids: [3, 4] });
  assert.equal(list.seats_purchased, 5);
  assert.match(fetch.calls[2].url, /\/api\/v1\/license\/seats\?license_key=K&activity_ids=3%2C4$/);
  await assert.rejects(inv.licenses.setQuantity({ license_key: 'K', quantity: 3, mode: 'raise', idempotency_key: 'x' }),
    (e) => e.status === 403 && e.code === 'product_line_credential_required');
});

test('public licence status needs no credentials', async () => {
  const fetch = fakeFetch(() => ({ body: { valid: true, status: 'active', product_id: 7, product_code: 'pro' } }));
  const r = await publicLicenseStatus('AB/CD', { fetch, baseUrl: 'http://h' });
  assert.equal(r.valid, true);
  assert.equal(fetch.calls[0].url, 'http://h/api/license/AB%2FCD/status');
  assert.equal(fetch.calls[0].init.headers.Authorization, undefined);
  const viaClient = new Invaise({ fetch });
  await viaClient.licenseStatus('X');
  assert.equal(fetch.calls[1].init.headers.Authorization, undefined);
});

test('portal session uses the licence pair', async () => {
  const fetch = fakeFetch(() => ({ body: { url: 'https://app.invaise.com/api/portal/verify?token=t', expires_at: 'x' } }));
  const inv = new Invaise({ ...creds, license: { key: 'lpk_1', secret: 'lps_1' }, fetch });
  const s = await inv.portal.createSession({ license_key: 'K', section: 'seats' });
  assert.match(s.url, /verify\?token=/);
  assert.equal(fetch.calls[0].init.headers.Authorization, 'Bearer lpk_1:lps_1');
});

test('REST: typed methods map to the spec paths; paginate walks pages', async () => {
  const fetch = fakeFetch((url) => {
    if (url.includes('/invoices/12/write-off')) return { body: { id: 12, status: 'written_off', stripe_result: null } };
    if (url.includes('/invoices/12')) return { body: { id: 12 } };
    const offset = Number(new URL(url).searchParams.get('offset'));
    return { body: { data: offset === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }], paging: { limit: 2, offset, total: 3, next_offset: offset === 0 ? 2 : null } } };
  });
  const inv = new Invaise({ ...creds, fetch });
  await inv.rest.getInvoice(12);
  assert.equal(fetch.calls[0].url, 'https://app.invaise.com/api/v1/public/invoices/12');
  assert.equal(fetch.calls[0].init.headers.Authorization, 'Bearer ivk_1');
  const w = await inv.rest.writeOffInvoice(12, { reason: 'too_small' });
  assert.equal(w.status, 'written_off');
  assert.deepEqual(fetch.calls[1].body, { reason: 'too_small' });
  const ids = [];
  for await (const c of inv.rest.paginate('listCustomers', { limit: 2, search: 'acme' })) ids.push(c.id);
  assert.deepEqual(ids, [1, 2, 3]);
  assert.match(fetch.calls[2].url, /\/customers\?limit=2&search=acme&offset=0$/);
});

test('REST_OPERATIONS covers every operation of the spec snapshot, and the generated file is current', () => {
  const spec = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
  const ids = [];
  for (const [p, item] of Object.entries(spec.paths)) for (const [m, op] of Object.entries(item)) {
    ids.push(op.operationId);
    assert.deepEqual(REST_OPERATIONS[op.operationId], { method: m.toUpperCase(), path: p, scope: op['x-scope'] ?? null });
  }
  assert.deepEqual(Object.keys(REST_OPERATIONS).sort(), ids.sort());
  execFileSync(process.execPath, [new URL('../scripts/generate.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' });
});

// ── webhooks ─────────────────────────────────────────────────────────────
const SECRET = 'whsec_0123456789abcdef';
const body = JSON.stringify({ id: 'evt_1', type: 'license.activated', data: { domain: 'shop.example.com' } });
// Independent reference: node:crypto, exactly as the invAIse server signs (lib/product-webhooks.mjs).
const ref = (t, b = body, s = SECRET) => `t=${t},v1=${crypto.createHmac('sha256', s).update(`${t}.${b}`, 'utf8').digest('hex')}`;
const now = 1765199112;

test('verifyWebhookSignature accepts a valid signature (string, Uint8Array, ArrayBuffer)', async () => {
  const header = ref(now);
  assert.equal(await verifyWebhookSignature(body, header, SECRET, { now: now * 1000 }), true);
  const bytes = new TextEncoder().encode(body);
  assert.equal(await verifyWebhookSignature(bytes, header, SECRET, { now: now * 1000 }), true);
  assert.equal(await verifyWebhookSignature(bytes.buffer, header, SECRET, { now: now * 1000 }), true);
  // Non-ASCII body: bytes, not characters, are signed.
  const nl = JSON.stringify({ customer: { company_name: 'Bäckerei Müller € — 日本' } });
  assert.equal(await verifyWebhookSignature(nl, ref(now, nl), SECRET, { now: now * 1000 }), true);
  assert.equal(await verifyWebhookSignature(new TextEncoder().encode(nl), ref(now, nl), SECRET, { now: now * 1000 }), true);
});

test('verifyWebhookSignature refuses tampering, wrong secret, old or missing signatures', async () => {
  const o = { now: now * 1000 };
  assert.equal(await verifyWebhookSignature(body + ' ', ref(now), SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, ref(now, body, 'whsec_other'), SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, ref(now - 301), SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, ref(now + 301), SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, ref(now - 299), SECRET, o), true);
  assert.equal(await verifyWebhookSignature(body, ref(now - 600), SECRET, { ...o, toleranceSeconds: 900 }), true);
  assert.equal(await verifyWebhookSignature(body, '', SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, null, SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, 'v1=abc', SECRET, o), false);
  assert.equal(await verifyWebhookSignature(body, `t=${now},v1=zz`, SECRET, o), false);
  // A second v1 (e.g. during a secret change) is accepted when one matches.
  assert.equal(await verifyWebhookSignature(body, `t=${now},v1=${'0'.repeat(64)},${ref(now).split(',')[1]}`, SECRET, o), true);
});

test('constructWebhookEvent returns the typed event or throws InvaiseSignatureError', async () => {
  const e = await constructWebhookEvent(body, ref(now), SECRET, { now: now * 1000 });
  assert.equal(e.type, 'license.activated');
  assert.equal(e.data.domain, 'shop.example.com');
  await assert.rejects(constructWebhookEvent(body, ref(now), 'whsec_wrong', { now: now * 1000 }), InvaiseSignatureError);
  const inv = new Invaise({ webhookSecret: SECRET });
  assert.equal((await inv.webhooks.constructEvent(body, ref(now), { now: now * 1000 })).id, 'evt_1');
});

test('signWebhookPayload matches the server-side signature', async () => {
  assert.equal(await signWebhookPayload(body, SECRET, now), ref(now));
});

test('CommonJS build works with require()', () => {
  const require = createRequire(import.meta.url);
  const cjs = require('../dist/cjs/index.js');
  assert.equal(typeof cjs.Invaise, 'function');
  assert.equal(typeof cjs.verifyWebhookSignature, 'function');
  assert.equal(cjs.default, cjs.Invaise);
});

test('VERSION matches package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});
