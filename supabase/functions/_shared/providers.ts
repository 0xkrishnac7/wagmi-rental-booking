// Thin clients for Razorpay and Cashfree (DigiLocker). Secrets come from Supabase secrets only.
import { hmacSha256Hex, rsaOaepSha1Base64, safeEqual } from "./crypto.ts";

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

// ---------------- Cashfree Secure ID: DigiLocker ----------------
export class CashfreeDigiLocker {
  constructor(private env: Env, private fetcher: typeof fetch = fetch) {}

  private get base() {
    return this.env("CASHFREE_ENV") === "production"
      ? "https://api.cashfree.com/verification"
      : "https://sandbox.cashfree.com/verification";
  }

  private async headers(): Promise<Record<string, string>> {
    const clientId = need(this.env, "CASHFREE_CLIENT_ID");
    const h: Record<string, string> = {
      "x-client-id": clientId,
      "x-client-secret": need(this.env, "CASHFREE_CLIENT_SECRET"),
      "Content-Type": "application/json",
    };
    const apiVersion = this.env("CASHFREE_API_VERSION");
    if (apiVersion) h["x-api-version"] = apiVersion;
    // Supabase servers have no fixed IP, so Cashfree needs a signature made with your public key.
    const pem = this.env("CASHFREE_PUBLIC_KEY");
    if (pem) h["x-cf-signature"] = await rsaOaepSha1Base64(pem, `${clientId}.${Math.floor(Date.now() / 1000)}`);
    return h;
  }

  private async call(method: string, path: string, body?: unknown) {
    const r = await this.fetcher(`${this.base}${path}`, {
      method, headers: await this.headers(), body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Cashfree ${path.split("?")[0]} ${r.status}: ${j?.message ?? j?.code ?? "error"}`);
    return j;
  }

  createLink(verificationId: string, redirectUrl: string, documents: string[]) {
    return this.call("POST", "/digilocker", {
      verification_id: verificationId,
      document_requested: documents,
      redirect_url: redirectUrl,
      user_flow: "signup",
      purpose: "PS5 rental ID check",
      company_name: "WAGMI Gaming",
    });
  }
  status(verificationId: string) {
    return this.call("GET", `/digilocker?verification_id=${encodeURIComponent(verificationId)}`);
  }
  document(type: "AADHAAR" | "PAN", verificationId: string) {
    return this.call("GET", `/digilocker/document/${type}?verification_id=${encodeURIComponent(verificationId)}`);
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

export function formatAddress(a: Record<string, string> | undefined): { text: string; pincode: string } {
  if (!a) return { text: "", pincode: "" };
  const parts = [a.house, a.street, a.landmark, a.vtc, a.po, a.subdist, a.dist, a.state]
    .map((x) => (x ?? "").toString().trim()).filter(Boolean);
  const dedup = parts.filter((p, i) => parts.indexOf(p) === i);
  const pin = String(a.pincode ?? "").trim();
  return { text: dedup.join(", ") + (pin ? ` - ${pin}` : ""), pincode: pin };
}
