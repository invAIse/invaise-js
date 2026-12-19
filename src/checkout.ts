// invaise #764: Checkout API (per brand: Brands -> (brand) -> Checkout API).
import type { Transport } from './http.js';

export interface CheckoutStartParams {
  /** The product id (shown on the product in invAIse and in its shortcode). */
  activity_id: number;
  /** Where the buyer goes after paying (http or https). */
  success_url: string;
  /** Where the buyer goes when they cancel (http or https). */
  cancel_url: string;
  /** Number of seats for products per seat (1-1000). Default 1. */
  quantity?: number;
  /** Pre-fills the buyer's e-mail address on the checkout page; the buyer can change it. */
  customer_email?: string;
  /** The currency the page starts in (one the product has a price in, e.g. "USD"). The buyer can still switch. */
  currency?: string;
  /** An affiliate referral code from your site (optional). */
  affiliate_ref?: string;
  /** GA4 client id and session id from your site, only with the visitor's analytics consent (optional). */
  ga_client_id?: string;
  ga_session_id?: string;
}

export interface CheckoutSession {
  /** Send the buyer here (redirect). The link works for 7 days. */
  checkout_url: string;
  /** Unguessable id of this checkout; keep it to match the paid order later. */
  checkout_token: string;
  /** ISO 8601 time the link stops working. */
  expires_at: string;
}

export class Checkout {
  constructor(private readonly transport: Transport, private readonly bearer: () => string) {}

  /**
   * Starts a hosted checkout and returns the link to send the buyer to.
   * Errors (InvaiseApiError.code): 400 invalid field or `currency_not_available`, 401 wrong credentials,
   * 404 product not of this brand, 409 `already_subscribed` / `checkout_paused`, 410 `not_on_sale`.
   */
  start(params: CheckoutStartParams): Promise<CheckoutSession> {
    return this.transport.request<CheckoutSession>({ method: 'POST', path: '/api/v1/checkout/start', bearer: this.bearer, body: params });
  }
}
