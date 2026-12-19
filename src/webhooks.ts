// invaise #764: webhook signature verification and typed event payloads.
// invAIse signs every delivery with `invaise-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
// Uses Web Crypto (crypto.subtle), so it works in Node 18+, Next.js route handlers (Node and Edge), Deno, Bun and Workers.
import { InvaiseSignatureError } from './errors.js';

export const SIGNATURE_HEADER = 'invaise-signature';
export const EVENT_ID_HEADER = 'invaise-event-id';
export const EVENT_TYPE_HEADER = 'invaise-event-type';
/** Signatures older (or newer) than this are refused, against replays. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export type WebhookEventType =
  | 'subscription.created' | 'trial.ending' | 'subscription.activated' | 'subscription.renewed'
  | 'payment.failed' | 'subscription.past_due' | 'subscription.suspended' | 'subscription.reactivated'
  | 'subscription.cancelled' | 'subscription.ended' | 'seats.changed' | 'plan.changed'
  | 'license.activated' | 'license.deactivated' | 'webhook.test';

export interface WebhookSubscription {
  id: number;
  status: string;
  payment_method: string | null;
  interval: string | null;
  quantity: number | null;
  seats: number | null;
  pending_seats: number | null;
  trial_end: string | null;
  current_period_end: string | null;
  cancel_at: string | null;
  commitment_months?: number | null;
  commitment_end?: string | null;
  ended_at: string | null;
  created_at: string | null;
}

export interface WebhookLicense {
  key: string;
  status: string;
  activation_limit: number;
  activations_used: number;
}

export interface WebhookCustomer {
  id: number;
  email: string | null;
  company_name: string | null;
  contact_name: string | null;
  language: string | null;
  country: string | null;
}

/** One webhook delivery. `data` holds event-specific extras (e.g. `domain` for licence events). New fields can appear: ignore what you don't know. */
export interface WebhookEvent<T extends WebhookEventType = WebhookEventType> {
  /** evt_...: the same on every retry and on Resend. Store processed ids and skip repeats. */
  id: string;
  type: T;
  api_version: string;
  created_at: string;
  test: boolean;
  tenant: { id: number; name: string | null };
  product_line: { id: number; code: string | null; name: string } | null;
  product: { id: number; product_code: string | null; name: string };
  /** The state at the moment of the event (events can arrive out of order). Null for a key without a subscription. */
  subscription: WebhookSubscription | null;
  license: WebhookLicense | null;
  customer: WebhookCustomer | null;
  data: T extends 'license.activated' | 'license.deactivated' ? { domain: string; [key: string]: unknown }
    : T extends 'webhook.test' ? { message: string; [key: string]: unknown }
    : { previous_status?: string | null; [key: string]: unknown };
}

/** A union of every event type, so `switch (event.type)` narrows `event.data`. */
export type AnyWebhookEvent = { [K in WebhookEventType]: WebhookEvent<K> }[WebhookEventType];

export interface VerifyOptions {
  /** Default 300 seconds. */
  toleranceSeconds?: number;
  /** For tests: the current time in ms. */
  now?: number;
}

type Payload = string | Uint8Array | ArrayBuffer;

/**
 * True when `header` is a valid, recent invAIse signature of `payload` (the raw request body, exactly as
 * received: do not parse and re-serialise the JSON first).
 */
export async function verifyWebhookSignature(payload: Payload, header: string | null | undefined, secret: string, options: VerifyOptions = {}): Promise<boolean> {
  try {
    await assertSignature(payload, header, secret, options);
    return true;
  } catch (err) {
    if (err instanceof InvaiseSignatureError) return false;
    throw err;
  }
}

/**
 * Verifies the signature and returns the parsed event; throws InvaiseSignatureError when it is not valid.
 * Answer 2xx within 10 seconds and do slow work afterwards.
 */
export async function constructWebhookEvent(payload: Payload, header: string | null | undefined, secret: string, options: VerifyOptions = {}): Promise<AnyWebhookEvent> {
  await assertSignature(payload, header, secret, options);
  const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
  try {
    return JSON.parse(text) as AnyWebhookEvent;
  } catch {
    throw new InvaiseSignatureError('The webhook body is not valid JSON');
  }
}

/** Computes a signature header, e.g. to test your own endpoint. */
export async function signWebhookPayload(payload: Payload, secret: string, timestamp: number = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${timestamp},v1=${await hmacHex(secret, timestamp, payload)}`;
}

async function assertSignature(payload: Payload, header: string | null | undefined, secret: string, options: VerifyOptions): Promise<void> {
  if (!secret) throw new InvaiseSignatureError('No webhook signing secret given');
  if (!header) throw new InvaiseSignatureError(`No ${SIGNATURE_HEADER} header`);
  const parts: Record<string, string[]> = {};
  for (const piece of header.split(',')) {
    const i = piece.indexOf('=');
    if (i < 1) continue;
    const k = piece.slice(0, i).trim();
    (parts[k] ||= []).push(piece.slice(i + 1).trim());
  }
  const t = Number(parts.t?.[0]);
  const signatures = parts.v1 || [];
  if (!Number.isInteger(t) || !signatures.length) throw new InvaiseSignatureError(`Malformed ${SIGNATURE_HEADER} header`);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = (options.now ?? Date.now()) / 1000;
  if (Math.abs(now - t) > tolerance) throw new InvaiseSignatureError('The webhook signature is too old (or the clock is off)');
  const expected = await hmacHex(secret, t, payload);
  if (!signatures.some((s) => timingSafeEqualHex(s.toLowerCase(), expected))) {
    throw new InvaiseSignatureError('The webhook signature does not match (wrong secret, or the body was changed)');
  }
}

async function hmacHex(secret: string, timestamp: number, payload: Payload): Promise<string> {
  const subtle = await getSubtle();
  const enc = new TextEncoder();
  const bodyBytes = typeof payload === 'string' ? enc.encode(payload)
    : payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const prefix = enc.encode(`${timestamp}.`);
  const message = new Uint8Array(prefix.length + bodyBytes.length);
  message.set(prefix, 0);
  message.set(bodyBytes, prefix.length);
  const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign('HMAC', key, message));
  let hex = '';
  for (const b of sig) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

let subtlePromise: Promise<SubtleCrypto> | null = null;
function getSubtle(): Promise<SubtleCrypto> {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.subtle) return Promise.resolve(c.subtle);
  // Node 18 without the global: its webcrypto module.
  subtlePromise ||= import(/* webpackIgnore: true */ 'node:crypto' as string)
    .then((m: { webcrypto: Crypto }) => m.webcrypto.subtle);
  return subtlePromise;
}
