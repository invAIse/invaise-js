// invaise #764: Licence API (Organisation -> Products & licences -> License API, or a product line's own pair).
import { Transport, type FetchLike } from './http.js';

/** Why a licence is not valid (or `active` when it is). New values can be added: treat unknown ones as not valid. */
export type LicenseStatus =
  | 'active' | 'expired' | 'suspended' | 'revoked' | 'inactive' | 'disabled'
  | 'no_activations_left' | 'not_activated_for_domain' | 'not_found' | 'seller_inactive'
  | (string & {});

export interface LicenseSubscription {
  id: number;
  status: string;
  /** YYYY-MM-DD. */
  renewal_date: string | null;
  /** YYYY-MM-DD while the subscription is trialing, otherwise null. */
  trial_end: string | null;
  /** A free trial without card: the licence is suspended on trial_end unless a plan is bought. */
  free_trial: boolean;
  commitment_months: number | null;
  /** YYYY-MM-DD: end of the contract term (fewer users and a cancellation take effect then). */
  commitment_end: string | null;
  /** YYYY-MM-DD: a cancellation takes effect on this day. */
  cancel_at: string | null;
}

export interface LicenseCustomer {
  /** The customer number in invAIse. */
  id: number | null;
  company_name: string | null;
  contact_name: string | null;
  email: string | null;
  /** The language invAIse writes to this customer in ("EN", "NL", ...). */
  language: string | null;
}

/** Answer of activate and validate. Always check `valid`: a licence that is not valid is not an error. */
export interface LicenseCheck {
  valid: boolean;
  status: LicenseStatus;
  activations_used?: number;
  activations_limit?: number;
  /** ISO 8601 or null (validate only). */
  expires_at?: string | null;
  /** The product's name (validate only). */
  product?: string;
  product_id?: number;
  /** The Product code you gave the product in invAIse (e.g. "waw.professional.v1"), null when it has none. */
  product_code?: string | null;
  /** Only for licences with seats. seats_occupied is null when it is unknown. */
  seats_purchased?: number;
  seats_occupied?: number | null;
  subscription?: LicenseSubscription | null;
  customer?: LicenseCustomer;
}

export interface LicenseDeactivation {
  success: boolean;
  activations_used?: number;
  activations_limit?: number;
  /** "not_found" for an unknown key. */
  error?: string;
}

export interface LicenseParams {
  license_key: string;
  /**
   * What identifies one installation to you (a hostname, a device id); send the same value every time.
   * Required, except for validate of a SaaS product ("licence check without domain activation").
   */
  domain?: string;
  /** Only accept keys of these products (optional). */
  activity_ids?: number[];
}

export interface PublicLicenseStatus {
  valid: boolean;
  status: LicenseStatus | null;
  product_id?: number | null;
  product_code?: string | null;
}

export interface SeatOccupyParams {
  license_key: string;
  /** A stable id of the person (e.g. their e-mail address, not a session id). */
  occupant_id: string;
  /** A readable name shown in seat management (optional). */
  occupant_label?: string;
  domain?: string;
  activity_ids?: number[];
}

export interface SeatOccupation {
  occupied: true;
  seats_purchased: number;
  seats_occupied: number;
  product_id: number;
  product_code: string | null;
}

export interface SeatOccupant {
  occupant_id: string;
  occupant_label: string | null;
  domain: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface SeatList {
  seats_purchased: number;
  seats_occupied: number;
  product_id: number;
  product_code: string | null;
  occupants: SeatOccupant[];
}

export interface QuantityParams {
  license_key: string;
  quantity: number;
  /** "raise": more users now, pro rata (Stripe only). "set_for_next_invoice": up or down from the next invoice. */
  mode: 'raise' | 'set_for_next_invoice';
  /** Required: the same key with the same request returns the first answer again (30 days). */
  idempotency_key: string;
  reason?: string;
}

export interface QuantityChange {
  previous_quantity: number;
  quantity: number;
  seats_now: number;
  pending_quantity: number | null;
  effective: 'now' | 'next_invoice' | 'commitment_end';
  effective_date: string | null;
  commitment_end: string | null;
  next_invoice?: unknown;
  [key: string]: unknown;
}

export class Licenses {
  /** Seat occupancy for products sold per seat. */
  readonly seats: Seats;

  constructor(private readonly transport: Transport, private readonly bearer: () => string) {
    this.seats = new Seats(transport, bearer);
  }

  private post<T>(action: string, params: object, passStatuses: number[] = [404]): Promise<T> {
    return this.transport.request<T>({ method: 'POST', path: `/api/v1/license/${action}`, bearer: this.bearer, body: params, passStatuses });
  }

  /**
   * Activates the key for one installation (call once, when the customer enters the key).
   * Calling it again for the same domain does not use a second activation.
   * An unknown key returns `{ valid: false, status: 'not_found' }`.
   */
  activate(params: LicenseParams & { domain: string }): Promise<LicenseCheck> {
    return this.post('activate', params);
  }

  /**
   * Checks the licence (for example once a day). Leave `domain` out for a SaaS product.
   * Always check `valid`. An unknown key returns `{ valid: false, status: 'not_found' }`.
   */
  validate(params: LicenseParams): Promise<LicenseCheck> {
    return this.post('validate', params);
  }

  /** Frees the activation of this domain (uninstall, move to another installation). */
  deactivate(params: LicenseParams & { domain: string }): Promise<LicenseDeactivation> {
    return this.post('deactivate', params);
  }

  /**
   * Changes the number of users the customer pays for (only the product line's own credential, and only
   * when the product allows it). Refusals throw InvaiseApiError with codes such as `mode_not_allowed`.
   */
  setQuantity(params: QuantityParams): Promise<QuantityChange> {
    return this.post('quantity', params, []);
  }
}

export class Seats {
  constructor(private readonly transport: Transport, private readonly bearer: () => string) {}

  /**
   * Lets a user in (a returning user is always let in). Throws InvaiseApiError: 409 `no_seats_available`
   * when all seats are taken, 400 `license_not_active` / `not_seats_based`, 404 `not_found`.
   */
  occupy(params: SeatOccupyParams): Promise<SeatOccupation> {
    return this.transport.request({ method: 'POST', path: '/api/v1/license/seats/occupy', bearer: this.bearer, body: params });
  }

  /** Frees the seat of this occupant (always succeeds). */
  release(params: { license_key: string; occupant_id: string; activity_ids?: number[] }): Promise<{ ok: true }> {
    const { occupant_id, ...query } = params;
    return this.transport.request({ method: 'DELETE', path: `/api/v1/license/seats/occupy/${encodeURIComponent(occupant_id)}`, bearer: this.bearer, query });
  }

  /** Who holds a seat, with first and last seen times. */
  list(params: { license_key: string; activity_ids?: number[] }): Promise<SeatList> {
    return this.transport.request({ method: 'GET', path: '/api/v1/license/seats', bearer: this.bearer, query: params });
  }
}

/**
 * The public status of a key, without any credentials: `GET /api/license/{key}/status`.
 * Safe for desktop apps and plugins that cannot keep a secret: it only says whether the key is valid
 * (and its product), not who bought it, and it cannot activate or use activations. Rate limited
 * (60 per minute per IP and per key). An unknown key: `{ valid: false, status: null }`.
 */
export function publicLicenseStatus(licenseKey: string, options: { baseUrl?: string; fetch?: FetchLike; timeoutMs?: number } | Transport = {}): Promise<PublicLicenseStatus> {
  const transport = options instanceof Transport ? options
    : new Transport({ baseUrl: options.baseUrl ?? 'https://app.invaise.com', fetch: options.fetch, timeoutMs: options.timeoutMs ?? 15000 });
  return transport.request({ method: 'GET', path: `/api/license/${encodeURIComponent(licenseKey)}/status`, bearer: null });
}
