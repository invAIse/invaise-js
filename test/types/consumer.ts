// invaise #764: compile-only check that the published types read well for a TypeScript user (npm run typecheck:consumer).
import Invaise, { InvaiseApiError, type AnyWebhookEvent, type LicenseCheck, type Invoice } from '../../dist/esm/index.js';

async function main() {
  const invaise = new Invaise({ license: { key: 'lak_x', secret: 'las_x' }, apiKey: 'ivk_x', checkout: { key: 'k', secret: 's' }, webhookSecret: 'whsec_x' });
  const check: LicenseCheck = await invaise.licenses.validate({ license_key: 'K' });
  if (check.valid && check.subscription?.trial_end) console.log(check.subscription.trial_end.slice(0, 4));
  const session = await invaise.checkout.start({ activity_id: 1, success_url: 'https://a', cancel_url: 'https://b' });
  const url: string = session.checkout_url;
  const inv: Invoice = await invaise.rest.getInvoice(1);
  const status: 'draft' | 'sent' | 'overdue' | 'paid' | 'written_off' = inv.status;
  const page = await invaise.rest.listInvoices({ status: 'overdue', limit: 10 });
  const n: number | null = page.paging.next_offset;
  for await (const c of invaise.rest.paginate('listCustomers', { search: 'acme' })) { const name: string = c.company_name; void name; }
  // @ts-expect-error activate needs a domain
  await invaise.licenses.activate({ license_key: 'K' });
  const event: AnyWebhookEvent = await invaise.webhooks.constructEvent('{}', 't=1,v1=0');
  switch (event.type) {
    case 'license.activated': { const d: string = event.data.domain; void d; break; }
    case 'webhook.test': { const m: string = event.data.message; void m; break; }
    default: { const s: string | undefined = event.subscription?.status; void s; }
  }
  try { await invaise.checkout.start({ activity_id: 1, success_url: 'a', cancel_url: 'b' }); } catch (e) {
    if (e instanceof InvaiseApiError && e.code === 'already_subscribed') console.log(e.status);
  }
  void url; void status; void n;
}
void main;
