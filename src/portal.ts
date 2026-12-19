// invaise #764: one-time signed-in customer portal link (a product line's own License API pair).
import type { Transport } from './http.js';

export interface PortalSessionParams {
  license_key: string;
  /** Where the portal opens. Left out: the portal's start page. */
  section?: 'subscription' | 'invoices' | 'payment' | 'seats' | 'cancel';
  /** https URL on one of the product line's "Allowed return hosts"; shown as "Back to ...". */
  return_url?: string;
}

export interface PortalSession {
  /** Redirect the customer's browser here straight away: it works once and for 5 minutes. Never e-mail it. */
  url: string;
  expires_at: string;
}

export class Portal {
  constructor(private readonly transport: Transport, private readonly bearer: () => string) {}

  /** Creates a one-time link that signs the customer in to the invAIse customer portal. */
  createSession(params: PortalSessionParams): Promise<PortalSession> {
    return this.transport.request({ method: 'POST', path: '/api/v1/portal/session', bearer: this.bearer, body: params });
  }
}
