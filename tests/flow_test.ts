// End-to-end test of the booking flow with an in-memory database and fake Razorpay / Cashfree.
import { ok as assert, deepStrictEqual as assertEquals } from "node:assert";
import { handle } from "../supabase/functions/_shared/app.ts";
import { handleWebhook } from "../supabase/functions/_shared/webhook.ts";
import { CashfreeDigiLocker, Razorpay, ageFrom } from "../supabase/functions/_shared/providers.ts";
import { hmacSha256Hex } from "../supabase/functions/_shared/crypto.ts";
import { quote } from "../supabase/functions/_shared/pricing.ts";
import type { Db, Booking } from "../supabase/functions/_shared/db.ts";

const SECRETS: Record<string, string> = {
  RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "secret123", RAZORPAY_WEBHOOK_SECRET: "whsec",
  CASHFREE_CLIENT_ID: "cf_id", CASHFREE_CLIENT_SECRET: "cf_secret", CASHFREE_ENV: "sandbox",
  SITE_URL: "https://wagmi.example/rent/",
};
const env = (k: string) => SECRETS[k];

function memDb(settings: Record<string, string> = {}): Db & { rows: Booking[] } {
  const rows: Booking[] = [];
  const s = { rental_units: "1", require_pan: "false", kyc_daily_cap: "40", bookings_open: "true", ...settings };
  return {
    rows,
    async insert(r) { const b = { id: crypto.randomUUID(), kyc_attempts: 0, created_at: new Date().toISOString(), ...r } as Booking; rows.push(b); return { ...b }; },
    async get(id) { const b = rows.find((x) => x.id === id); return b ? { ...b } : null; },
    async getByOrder(o) { const b = rows.find((x) => x.razorpay_order_id === o); return b ? { ...b } : null; },
    async update(id, p) { const b = rows.find((x) => x.id === id)!; Object.assign(b, p); return { ...b }; },
    async countOverlapping(st, en, ex) {
      const hold = Date.now() - 15 * 60_000;
      return rows.filter((b) => b.id !== ex && b.start_at < en && b.end_at > st &&
        (["paid", "active"].includes(b.status) || (b.status === "payment_pending" && Date.parse(b.order_created_at) > hold))).length;
    },
    async countByPhoneSince(ph, since) { return rows.filter((b) => b.phone === ph && b.created_at >= since).length; },
    async countKycSince(since) { return rows.filter((b) => b.kyc_attempts > 0 && b.created_at >= since).length; },
    async settings() { return s; },
  };
}

// Fake providers
let cfStatus = "AUTHENTICATED";
let aadhaarDob = "02-02-1995";
let payStatus = "captured";
const calls: string[] = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input); const method = init?.method ?? "GET";
  calls.push(`${method} ${url.replace(/\?.*/, "")}`);
  const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (url.includes("razorpay.com/v1/orders")) {
    const b = JSON.parse(String(init!.body));
    return j({ id: "order_TEST1", amount: b.amount, currency: "INR", receipt: b.receipt });
  }
  if (url.includes("razorpay.com/v1/payments/pay_TEST1/capture")) return j({ id: "pay_TEST1", status: "captured", order_id: "order_TEST1", amount: 450000, currency: "INR" });
  if (url.includes("razorpay.com/v1/payments/pay_TEST1")) return j({ id: "pay_TEST1", status: payStatus, order_id: "order_TEST1", amount: 450000, currency: "INR" });
  if (url.endsWith("/verification/digilocker") && method === "POST") {
    const b = JSON.parse(String(init!.body));
    assertEquals(b.document_requested, ["AADHAAR", "PAN"]);
    assert(b.redirect_url.startsWith("https://wagmi.example/rent/?b="));
    return j({ verification_id: b.verification_id, reference_id: 777, url: "https://verification-test.cashfree.com/dgl/x", status: "PENDING" });
  }
  if (url.includes("/verification/digilocker/document/AADHAAR")) {
    return j({ status: "SUCCESS", name: "Rohan Patil", dob: aadhaarDob, gender: "M", uid: "xxxxxxxx1234",
      split_address: { house: "B-402", street: "Bhintade Nagar", vtc: "Undri", dist: "Pune", state: "Maharashtra", pincode: "411060" } });
  }
  if (url.includes("/verification/digilocker/document/PAN")) return j({ status: "SUCCESS", pan: "ABCDE1234F", name_pan_card: "ROHAN PATIL" });
  if (url.includes("/verification/digilocker")) return j({ status: cfStatus, document_consent: ["AADHAAR", "PAN"] });
  return j({ message: "not mocked" }, 404);
};

function deps(db: Db) {
  return { db, env, razorpay: new Razorpay(env, fakeFetch), kyc: new CashfreeDigiLocker(env, fakeFetch) };
}
const post = (d: ReturnType<typeof deps>, body: unknown) =>
  handle(new Request("https://x/rental", { method: "POST", body: JSON.stringify(body) }), d).then(async (r) => ({ status: r.status, body: await r.json() }));

const tomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();
const startBody = (over: Record<string, unknown> = {}) => ({
  action: "start", plan_id: "3d", extra_controllers: 1, extra_games: 0, start_at: tomorrow(),
  name: "Rohan", phone: "+91 98220 12345", email: "rohan@example.com", consent: true, ...over,
});

Deno.test("prices match the poster", () => {
  assertEquals(quote("12h", 0, 0).total, 800 + 2000);
  assertEquals(quote("24h", 0, 0).total, 1200 + 2000);
  assertEquals(quote("3d", 1, 0).total, 2900 + 250 + 2000);
  assertEquals(quote("1w", 1, 1).total, 3900 + 500 + 2000);
  assertEquals(quote("1m", 0, 0).total, 12000 + 5000);
  assertEquals(quote("1m", 0, 0).totalPaise, 1700000);
});

Deno.test("full happy path: book → ID check → pay → paid", async () => {
  cfStatus = "AUTHENTICATED"; aadhaarDob = "02-02-1995"; payStatus = "captured";
  const db = memDb(); const d = deps(db);

  const s = await post(d, startBody());
  assertEquals(s.status, 200, JSON.stringify(s.body));
  assert(s.body.kyc_url.includes("cashfree"));
  const { id, token } = s.body;

  // Paying before the ID check is refused
  cfStatus = "PENDING";
  const early = await post(d, { action: "create_order", id, token });
  assertEquals(early.status, 400);

  // Customer comes back from DigiLocker
  cfStatus = "AUTHENTICATED";
  const st = await post(d, { action: "status", id, token });
  assertEquals(st.body.id_verified, true);
  assertEquals(st.body.name, "Rohan Patil");
  assertEquals(st.body.pan_verified, true);
  assertEquals(st.body.total, 5150);
  // Nothing sensitive stored or returned
  assert(!JSON.stringify(db.rows[0]).includes("1234F"), "PAN number must not be stored");
  assert(!JSON.stringify(db.rows[0]).includes("xxxxxxxx1234"), "Aadhaar number must not be stored");
  assert(!("access_token" in st.body));

  // Wrong token is refused
  assertEquals((await post(d, { action: "status", id, token: "nope" })).status, 404);

  const o = await post(d, { action: "create_order", id, token });
  assertEquals(o.status, 200, JSON.stringify(o.body));
  assertEquals(o.body.amount, 515000);

  // A forged signature is refused
  const bad = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: "f".repeat(64) });
  assertEquals(bad.status, 400);

  // Amount mismatch is refused (fake Razorpay says ₹4,500 was paid, booking is ₹5,150)
  const sig = await hmacSha256Hex("secret123", "order_TEST1|pay_TEST1");
  const mism = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: sig });
  assertEquals(mism.status, 400);
  assertEquals(db.rows[0].status, "payment_pending");
});

Deno.test("correct payment is marked paid, and the PS5 is then blocked for that time", async () => {
  cfStatus = "AUTHENTICATED"; aadhaarDob = "02-02-1995"; payStatus = "authorized";
  const db = memDb(); const d = deps(db);
  // The fake Razorpay always reports ₹4,500 paid, so the booking total is set to ₹4,500 below.
  const s = await post(d, startBody({ plan_id: "24h", extra_controllers: 2, extra_games: 3 })); // 1200 + 1250 + 2000 = 4450
  const { id, token } = s.body;
  await post(d, { action: "status", id, token });
  db.rows[0].total_inr = 4500; // make the fake payment amount line up for this test
  // re-quote happens in create_order, so patch after it:
  await post(d, { action: "create_order", id, token });
  db.rows[0].total_inr = 4500;
  const sig = await hmacSha256Hex("secret123", "order_TEST1|pay_TEST1");
  const v = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: sig });
  assertEquals(v.status, 200, JSON.stringify(v.body));
  assertEquals(v.body.paid, true);
  assert(calls.some((c) => c.includes("/capture")), "authorized payment should be captured");

  // Same time slot, second customer: no PS5 left (rental_units = 1)
  const s2 = await post(d, startBody({ phone: "9876543210", plan_id: "12h" }));
  assertEquals(s2.status, 409);
});

Deno.test("webhook: rejects bad signature, marks paid with good one", async () => {
  payStatus = "captured";
  const db = memDb(); const d = deps(db);
  const s = await post(d, startBody({ plan_id: "24h" }));
  await post(d, { action: "status", id: s.body.id, token: s.body.token });
  await post(d, { action: "create_order", id: s.body.id, token: s.body.token });
  db.rows[0].total_inr = 4500;
  const evt = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_TEST1", order_id: "order_TEST1" } } } });
  const bad = await handleWebhook(new Request("https://x", { method: "POST", body: evt, headers: { "x-razorpay-signature": "00" } }), d);
  assertEquals(bad.status, 401);
  const good = await handleWebhook(new Request("https://x", { method: "POST", body: evt, headers: { "x-razorpay-signature": await hmacSha256Hex("whsec", evt) } }), d);
  assertEquals(good.status, 200);
  assertEquals(db.rows[0].status, "paid");
});

Deno.test("under-18 is refused; consent and phone are checked", async () => {
  cfStatus = "AUTHENTICATED"; aadhaarDob = "10-05-2010";
  const db = memDb(); const d = deps(db);
  const s = await post(d, startBody());
  const st = await post(d, { action: "status", id: s.body.id, token: s.body.token });
  assertEquals(st.body.status, "kyc_failed");
  assert(String(st.body.kyc_message).includes("18"));
  assertEquals((await post(d, startBody({ consent: false }))).status, 400);
  assertEquals((await post(d, startBody({ phone: "12345" }))).status, 400);
  assertEquals((await post(d, startBody({ plan_id: "free" }))).status, 400);
  assertEquals((await post(d, startBody({ extra_games: 9 }))).status, 400);
  assertEquals((await post(d, startBody({ start_at: new Date().toISOString() }))).status, 400);
  aadhaarDob = "02-02-1995";
});

Deno.test("consent denied can retry, max 3 ID checks", async () => {
  cfStatus = "CONSENT_DENIED";
  const db = memDb(); const d = deps(db);
  const s = await post(d, startBody({ phone: "9000000001" }));
  const st = await post(d, { action: "status", id: s.body.id, token: s.body.token });
  assertEquals(st.body.can_retry_kyc, true);
  assert(st.body.kyc_message.includes("Allow"));
  assertEquals((await post(d, { action: "kyc_start", id: s.body.id, token: s.body.token })).status, 200);
  assertEquals((await post(d, { action: "kyc_start", id: s.body.id, token: s.body.token })).status, 200);
  assertEquals((await post(d, { action: "kyc_start", id: s.body.id, token: s.body.token })).status, 429);
  cfStatus = "AUTHENTICATED";
});

Deno.test("age parsing", () => {
  const now = new Date("2026-12-27T00:00:00Z");
  assertEquals(ageFrom("27-12-2008", undefined, now), 18);
  assertEquals(ageFrom("28-12-2008", undefined, now), 17);
  assertEquals(ageFrom("1995-02-02", undefined, now), 31);
  assertEquals(ageFrom(undefined, "2008", now), 17); // year only: assume birthday at year end (safe side)
});

Deno.test("Cashfree x-cf-signature decrypts back to clientId.timestamp", async () => {
  const { rsaOaepSha1Base64 } = await import("../supabase/functions/_shared/crypto.ts");
  const kp = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" }, true, ["encrypt", "decrypt"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  const pem = "-----BEGIN PUBLIC KEY-----\n" + btoa(String.fromCharCode(...spki)).replace(/(.{64})/g, "$1\n") + "\n-----END PUBLIC KEY-----";
  const sig = await rsaOaepSha1Base64(pem, "cf_id.1767000000");
  const plain = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, kp.privateKey, Uint8Array.from(atob(sig), (c) => c.charCodeAt(0)));
  assertEquals(new TextDecoder().decode(plain), "cf_id.1767000000");
});
