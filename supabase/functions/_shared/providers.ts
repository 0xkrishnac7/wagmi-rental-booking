// Thin Razorpay client. Secrets come from Supabase secrets only.
import { hmacSha256Hex, safeEqual } from "./crypto.ts";

export type Env = (name: string) => string | undefined;

function need(env: Env, name: string): string {
  const v = env(name);
  if (!v) throw new Error(`Missing secret ${name}`);
  return v;
}

// ---------------- Razorpay ----------------
export class Razorpay {
  constructor(private env: Env, private fetcher: typeof fetch = fetch) {}

  get keyId() { return need(this.env, "RAZORPAY_KEY_ID"); }
  private get auth() {
    return "Basic " + btoa(`${this.keyId}:${need(this.env, "RAZORPAY_KEY_SECRET")}`);
  }

  private async call(method: string, path: string, body?: unknown) {
    const r = await this.fetcher(`https://api.razorpay.com/v1${path}`, {
      method,
      headers: { Authorization: this.auth, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Razorpay ${path} ${r.status}: ${j?.error?.description ?? "error"}`);
    return j;
  }

  createOrder(amountPaise: number, receipt: string, notes: Record<string, string>) {
    return this.call("POST", "/orders", { amount: amountPaise, currency: "INR", receipt, notes });
  }
  getPayment(id: string) { return this.call("GET", `/payments/${encodeURIComponent(id)}`); }
  capture(id: string, amountPaise: number) {
    return this.call("POST", `/payments/${encodeURIComponent(id)}/capture`, { amount: amountPaise, currency: "INR" });
  }

  /** Checkout signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
  async checkoutSignatureOk(orderId: string, paymentId: string, signature: string) {
    const expected = await hmacSha256Hex(need(this.env, "RAZORPAY_KEY_SECRET"), `${orderId}|${paymentId}`);
    return safeEqual(expected, String(signature ?? ""));
  }

  /** Webhook signature: HMAC_SHA256(raw body, webhook secret). */
  async webhookSignatureOk(rawBody: string, signature: string) {
    const expected = await hmacSha256Hex(need(this.env, "RAZORPAY_WEBHOOK_SECRET"), rawBody);
    return safeEqual(expected, String(signature ?? ""));
  }
}

/** Age in whole years from "DD-MM-YYYY", "YYYY-MM-DD" or a year of birth. Null if unknown. */
export function ageFrom(dob?: string, yearOfBirth?: string | number, now = new Date()): number | null {
  let y: number, m = 1, d = 1;
  const s = String(dob ?? "").trim();
  let mt;
  if ((mt = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else if ((mt = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else if (yearOfBirth && /^\d{4}$/.test(String(yearOfBirth))) { y = +yearOfBirth; m = 12; d = 31; } // safest guess
  else return null;
  let age = now.getUTCFullYear() - y;
  const md = (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
  if (md < m * 100 + d) age--;
  return age;
}
