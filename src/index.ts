// invaise #764: @invaise/sdk, the official invAIse SDK for JavaScript and TypeScript.
// Server-side only: every credential here is a secret. Never ship it to a browser, plugin or desktop app.
import { Transport, type FetchLike } from './http.js';
import { Checkout } from './checkout.js';
import { Licenses, publicLicenseStatus, type PublicLicenseStatus } from './licenses.js';
import { Portal } from './portal.js';
import { Rest } from './rest.js';
import { InvaiseConfigError } from './errors.js';
import { constructWebhookEvent, verifyWebhookSignature, type VerifyOptions, type AnyWebhookEvent } from './webhooks.js';

export const DEFAULT_BASE_URL = 'https://app.invaise.com';

/** A key and secret pair (Checkout API: per brand; Licence API: organisation or product line). */
export interface KeySecret { key: string; secret: string }

export interface InvaiseOptions {
  /** Brands -> (brand) -> Checkout API. Needed for `checkout`. */
  checkout?: KeySecret;
  /** Organisation -> Products & licences -> License API (lak_/las_), or a product line's pair (lpk_/lps_). Needed for `licenses` and `portal`. */
  license?: KeySecret;
  /** Organisation -> API (ivk_...). Needed for `rest`. */
  apiKey?: string;
  /** Product line -> Webhook signing secret (whsec_...). Used by `webhooks`. */
  webhookSecret?: string;
  /** Default https://app.invaise.com. */
  baseUrl?: string;
  /** Default 15000. */
  timeoutMs?: number;
  /** Your own fetch (tests, proxies). Default: the global fetch. */
  fetch?: FetchLike;
  /** Sent as User-Agent where the platform allows it. */
  userAgent?: string;
}

export class Invaise {
  /** Hosted checkout (Checkout API credentials). */
  readonly checkout: Checkout;
  /** Licence keys: activate, validate, deactivate, seats, number of users (Licence API credentials). */
  readonly licenses: Licenses;
  /** One-time signed-in portal links (a product line's Licence API credentials). */
  readonly portal: Portal;
  /** The REST API: customers, invoices, subscriptions, products, brands (API key). */
  readonly rest: Rest;
  /** Webhook signature checks with the configured `webhookSecret`. */
  readonly webhooks: {
    verify(payload: string | Uint8Array | ArrayBuffer, header: string | null | undefined, options?: VerifyOptions): Promise<boolean>;
    constructEvent(payload: string | Uint8Array | ArrayBuffer, header: string | null | undefined, options?: VerifyOptions): Promise<AnyWebhookEvent>;
  };
  private readonly transport: Transport;

  constructor(options: InvaiseOptions = {}) {
    this.transport = new Transport({
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs ?? 15000,
      userAgent: options.userAgent,
    });
    const pair = (name: 'checkout' | 'license', hint: string) => () => {
      const p = options[name];
      if (!p?.key || !p?.secret) throw new InvaiseConfigError(`Pass ${name}: { key, secret } to new Invaise() (${hint})`);
      return `${p.key}:${p.secret}`;
    };
    this.checkout = new Checkout(this.transport, pair('checkout', 'Brands -> (brand) -> Checkout API'));
    this.licenses = new Licenses(this.transport, pair('license', 'Organisation -> Products & licences -> License API'));
    this.portal = new Portal(this.transport, pair('license', "a product line's License API pair"));
    this.rest = new Rest(this.transport, () => {
      if (!options.apiKey) throw new InvaiseConfigError('Pass apiKey (ivk_...) to new Invaise() (Organisation -> API)');
      return options.apiKey;
    });
    const secret = () => {
      if (!options.webhookSecret) throw new InvaiseConfigError('Pass webhookSecret (whsec_...) to new Invaise()');
      return options.webhookSecret;
    };
    this.webhooks = {
      verify: async (payload, header, opts) => verifyWebhookSignature(payload, header, secret(), opts),
      constructEvent: async (payload, header, opts) => constructWebhookEvent(payload, header, secret(), opts),
    };
  }

  /**
   * The public status of a licence key, without credentials (safe in desktop apps; see publicLicenseStatus).
   */
  licenseStatus(licenseKey: string): Promise<PublicLicenseStatus> {
    return publicLicenseStatus(licenseKey, this.transport);
  }
}

export default Invaise;
export * from './errors.js';
export * from './checkout.js';
export * from './licenses.js';
export * from './portal.js';
export * from './webhooks.js';
export { Rest, REST_BASE_PATH } from './rest.js';
export type * from './generated/rest.js';
export { REST_OPERATIONS } from './generated/rest.js';
export type { FetchLike } from './http.js';
export { VERSION } from './version.js';
