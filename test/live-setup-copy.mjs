// invaise #764: makes a config for test/live.mjs on an invAIse TEST COPY (invaise-test-gate, ACC's data), never ACC/PROD.
//   node test/live-setup-copy.mjs <port> <invaise_sid cookie> <out.json> [webhook url, e.g. http://127.0.0.1:3764/api/webhooks/invaise]
// On that copy only: new Checkout API pair for brand 1, new Licence API pairs for product lines 5 (MFS Print) and 6 (Why at Work),
// a read-only REST key "invaise #764 test", and (optional) the line 5 webhook pointing at the given loopback URL.
// Keys used: subscription 67 (MFS Print, active, domain-bound), 101 (Why at Work Team, SaaS) and 66 (MFS Print, suspended).
// out.json holds secrets of the copy: keep it out of git and delete it afterwards.
import { writeFileSync } from 'node:fs';
const [,, port, cookie, out, hookUrl] = process.argv;
const base = `http://127.0.0.1:${port}`;
if (!/^46[0-4][0-9]$/.test(String(port))) throw new Error("only an invAIse test copy (port 4600-4649)");
async function api(method, path, body) {
  const r = await fetch(base + path, { method, headers: { cookie: `invaise_sid=${cookie}`, origin: base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${t.slice(0, 300)}`);
  return j;
}
const subs = await api('GET', '/api/subscriptions');
const list = Array.isArray(subs) ? subs : subs.subscriptions;
const key = (id) => list.find((s) => s.id === id).key_value;
const checkout = await api('POST', '/api/brands/1/checkout-credentials');
const line5 = await api('POST', '/api/organisation/product-lines/5/license-credentials');
const line6 = await api('POST', '/api/organisation/product-lines/6/license-credentials');
const apiKey = await api('POST', '/api/organisation/api-keys', { name: 'invaise #764 test', scopes: ['read'] });
let hook = null;
if (hookUrl) hook = await api('PUT', '/api/organisation/product-lines/5/webhook', { url: hookUrl, events: ['license.activated', 'license.deactivated'], enabled: true });
// The webhook existed already (secret not shown again): make a new secret on the copy.
if (hook && !hook.secret) hook.secret = (await api('POST', '/api/organisation/product-lines/5/webhook/rotate-secret')).secret;
writeFileSync(out, JSON.stringify({
  baseUrl: base,
  checkout: { key: checkout.checkout_api_key, secret: checkout.checkout_api_secret }, checkoutProductId: 30,
  licenseLine5: { key: line5.license_api_key, secret: line5.license_api_secret },
  licenseLine6: { key: line6.license_api_key, secret: line6.license_api_secret },
  apiKey: apiKey.key,
  webhookSecret: hook?.secret || null, webhookUrl: hookUrl || null,
  domainKey: key(67), saasKey: key(101), suspendedKey: key(66),
}, null, 2));
console.log('ok; webhook', hook ? 'set, signing secret in the config' : 'not set');
