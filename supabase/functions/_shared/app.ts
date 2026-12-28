// The booking API. One endpoint, POST {action, ...}. See README for the flow.
import { ADDONS, INCLUDED, PLANS, getPlan, quote, UserError } from "./pricing.ts";
import { bookingRef, randomToken, safeEqual } from "./crypto.ts";
import { ageFrom, CashfreeDigiLocker, Env, formatAddress, Razorpay } from "./providers.ts";
import type { Booking, Db } from "./db.ts";

export interface Deps { db: Db; env: Env; razorpay: Razorpay; kyc: CashfreeDigiLocker; now?: () => Date }

const MAX_KYC_ATTEMPTS = 3;
const MAX_BOOKINGS_PER_PHONE_PER_DAY = 4;

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const origin = deps.env("ALLOWED_ORIGIN") || "*";
  const cors = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method !== "POST") return reply({ error: "Use POST" }, 405);

  try {
    const body = await req.json().catch(() => { throw new UserError("Bad request."); });
    const action = String(body?.action ?? "");
    switch (action) {
      case "plans":          return reply(await plansAction(deps));
      case "start":          return reply(await startAction(body, deps));
      case "kyc_start":      return reply(await kycStartAction(body, deps));
      case "status":         return reply(await statusAction(body, deps));
      case "create_order":   return reply(await createOrderAction(body, deps));
      case "verify_payment": return reply(await verifyPaymentAction(body, deps));
      default: throw new UserError("Unknown action.");
    }
  } catch (e) {
    if (e instanceof UserError) return reply({ error: e.message }, e.status);
    console.error(e);
    return reply({ error: "Something went wrong on our side. Please call or WhatsApp +91 92723 99298." }, 500);
  }
}

// ---------- actions ----------

async function plansAction({ db }: Deps) {
  const s = await db.settings();
  return {
    open: s.bookings_open !== "false",
    included: INCLUDED,
    plans: PLANS,
    addons: ADDONS,
    require_pan: s.require_pan === "true",
  };
}

async function startAction(b: any, deps: Deps) {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const s = await db.settings();
  if (s.bookings_open === "false") throw new UserError("Online bookings are paused right now. Please call +91 92723 99298.");

  const q = quote(b.plan_id, b.extra_controllers, b.extra_games);
  const name = String(b.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) throw new UserError("Enter your full name.");
  const phone = normalisePhone(b.phone);
  const email = String(b.email ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new UserError("That email doesn't look right.");
  if (b.consent !== true) throw new UserError("Please tick the box to agree to the ID check and rental terms.");

  const start = new Date(String(b.start_at ?? ""));
  if (isNaN(start.getTime())) throw new UserError("Pick a start date and time.");
  if (start.getTime() < now.getTime() + 60 * 60_000) throw new UserError("Start time must be at least 1 hour from now.");
  if (start.getTime() > now.getTime() + 60 * 24 * 3600_000) throw new UserError("You can book up to 60 days ahead.");
  const end = new Date(start.getTime() + q.plan.hours * 3600_000);

  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  if (await db.countByPhoneSince(phone, since) >= MAX_BOOKINGS_PER_PHONE_PER_DAY) {
    throw new UserError("Too many booking attempts from this number today. Please call +91 92723 99298.", 429);
  }
  await assertAvailable(db, s, start.toISOString(), end.toISOString());

  const row = await db.insert({
    ref: bookingRef(), access_token: randomToken(), status: "kyc_pending",
    plan_id: q.plan.id, extra_controllers: q.extraControllers, extra_games: q.extraGames,
    start_at: start.toISOString(), end_at: end.toISOString(),
    customer_name: name, phone, email: email || null,
    rent_inr: q.rent, addons_inr: q.addons, deposit_inr: q.deposit, total_inr: q.total,
  });
  const kyc = await beginKyc(row, deps, String(b.return_url ?? ""));
  return { id: row.id, token: row.access_token, ref: row.ref, kyc_url: kyc };
}

async function kycStartAction(b: any, deps: Deps) {
  const row = await load(b, deps.db);
  if (row.status !== "kyc_pending") throw new UserError("Your ID is already checked for this booking.");
  return { kyc_url: await beginKyc(row, deps, String(b.return_url ?? "")) };
}

async function statusAction(b: any, deps: Deps) {
  let row = await load(b, deps.db);
  if (row.status === "kyc_pending" && row.kyc_verification_id) row = await checkKyc(row, deps);
  return publicView(row);
}

async function createOrderAction(b: any, deps: Deps) {
  const { db, razorpay } = deps;
  let row = await load(b, db);
  if (row.status === "paid" || row.status === "active") throw new UserError("This booking is already paid.");
  if (!["verified", "payment_pending"].includes(row.status)) throw new UserError("Please finish the ID check first.");

  // Re-quote on the server. Never trust an amount from the browser.
  const q = quote(row.plan_id, row.extra_controllers, row.extra_games);
  const s = await db.settings();
  await assertAvailable(db, s, row.start_at, row.end_at, row.id);

  const order = await razorpay.createOrder(q.totalPaise, row.ref, {
    booking_id: row.id, booking_ref: row.ref,
    plan: q.plan.label, rent_inr: String(q.rent + q.addons), deposit_inr: String(q.deposit),
    phone: row.phone,
  });
  row = await db.update(row.id, {
    status: "payment_pending", razorpay_order_id: order.id, order_created_at: new Date().toISOString(),
    rent_inr: q.rent, addons_inr: q.addons, deposit_inr: q.deposit, total_inr: q.total,
  });
  return {
    key_id: razorpay.keyId, order_id: order.id, amount: q.totalPaise, currency: "INR",
    name: row.id_name || row.customer_name, phone: row.phone, email: row.email ?? "",
    description: `PS5 rental ${q.plan.label} · ${row.ref}`,
  };
}

async function verifyPaymentAction(b: any, deps: Deps) {
  const { db, razorpay } = deps;
  const row = await load(b, db);
  if (row.status === "paid" || row.status === "active") return publicView(row);
  const orderId = String(b.razorpay_order_id ?? "");
  const paymentId = String(b.razorpay_payment_id ?? "");
  if (!row.razorpay_order_id || orderId !== row.razorpay_order_id) throw new UserError("Payment doesn't match this booking.");
  if (!(await razorpay.checkoutSignatureOk(orderId, paymentId, b.razorpay_signature))) {
    throw new UserError("We couldn't confirm that payment. If money was taken, call +91 92723 99298.");
  }
  return publicView(await markPaid(row, paymentId, deps));
}

// ---------- shared steps ----------

/** Confirms the payment with Razorpay itself (amount + order), captures it if needed, marks paid. */
export async function markPaid(row: Booking, paymentId: string, { db, razorpay }: Deps): Promise<Booking> {
  if (row.status === "paid" || row.status === "active") return row;
  let p = await razorpay.getPayment(paymentId);
  const expected = Number(row.total_inr) * 100;
  if (p.order_id !== row.razorpay_order_id || Number(p.amount) !== expected || p.currency !== "INR") {
    throw new UserError("Payment amount doesn't match. Please call +91 92723 99298.");
  }
  if (p.status === "authorized") p = await razorpay.capture(paymentId, expected);
  if (p.status !== "captured") throw new UserError("Payment isn't complete yet. If money was taken, call +91 92723 99298.");
  return db.update(row.id, { status: "paid", razorpay_payment_id: paymentId, paid_at: new Date().toISOString() });
}

async function beginKyc(row: Booking, deps: Deps, returnUrl: string): Promise<string> {
  const { db, kyc, env } = deps;
  if (row.kyc_attempts >= MAX_KYC_ATTEMPTS) {
    throw new UserError("ID check tried too many times. Please call +91 92723 99298.", 429);
  }
  const s = await db.settings();
  const cap = Number(s.kyc_daily_cap ?? "40");
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  if (await db.countKycSince(since) >= cap) {
    throw new UserError("Online ID checks are busy today. Please call +91 92723 99298 to book.", 429);
  }
  const verificationId = `${row.ref}-${row.kyc_attempts + 1}`;
  const redirect = buildReturnUrl(returnUrl || env("SITE_URL") || "", row);
  const docs = ["AADHAAR", "PAN"];
  const res = await kyc.createLink(verificationId, redirect, docs);
  await db.update(row.id, {
    kyc_attempts: row.kyc_attempts + 1, kyc_verification_id: verificationId,
    kyc_reference_id: res.reference_id ?? null, kyc_status: res.status ?? "PENDING",
  });
  return res.url;
}

async function checkKyc(row: Booking, deps: Deps): Promise<Booking> {
  const { db, kyc } = deps;
  const vid = row.kyc_verification_id;
  const st = await kyc.status(vid);
  const status = String(st.status ?? "PENDING");
  if (status === "PENDING") return row;
  if (status !== "AUTHENTICATED") {
    return db.update(row.id, { kyc_status: status, kyc_checked_at: new Date().toISOString() });
  }
  const consent: string[] = st.document_consent ?? [];
  if (!consent.includes("AADHAAR")) {
    return db.update(row.id, { kyc_status: "AADHAAR_NOT_SHARED", kyc_checked_at: new Date().toISOString() });
  }
  const a = await kyc.document("AADHAAR", vid);
  if (a.status !== "SUCCESS") {
    return db.update(row.id, { kyc_status: String(a.status ?? "AADHAAR_FAILED"), kyc_checked_at: new Date().toISOString() });
  }
  let panOk = false, panName: string | null = null;
  if (consent.includes("PAN")) {
    try {
      const p = await kyc.document("PAN", vid);
      panOk = ["SUCCESS", "VALID"].includes(String(p.status)) && !!p.pan;
      panName = p.name_pan_card ?? null;
    } catch (_) { panOk = false; }
  }
  const s = await db.settings();
  const age = ageFrom(a.dob, a.year_of_birth);
  const addr = formatAddress(a.split_address);
  const base = {
    kyc_checked_at: new Date().toISOString(),
    id_name: a.name ?? null, id_dob: a.dob ?? (a.year_of_birth ? String(a.year_of_birth) : null),
    id_gender: a.gender ?? null, id_address: addr.text || null, id_pincode: addr.pincode || null,
    pan_verified: panOk, pan_name: panName,
  };
  if (age !== null && age < 18) return db.update(row.id, { ...base, status: "kyc_failed", kyc_status: "UNDER_18" });
  if (s.require_pan === "true" && !panOk) {
    return db.update(row.id, { ...base, kyc_status: "PAN_NOT_SHARED" }); // can retry
  }
  return db.update(row.id, { ...base, status: "verified", kyc_status: "AUTHENTICATED" });
}

async function assertAvailable(db: Db, s: Record<string, string>, startIso: string, endIso: string, excludeId?: string) {
  const units = Math.max(0, Number(s.rental_units ?? "1"));
  if (await db.countOverlapping(startIso, endIso, excludeId) >= units) {
    throw new UserError("All our rental PS5s are booked for that time. Try another start time or call +91 92723 99298.", 409);
  }
}

async function load(b: any, db: Db): Promise<Booking> {
  const id = String(b?.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new UserError("Booking not found.", 404);
  const row = await db.get(id);
  if (!row || !safeEqual(row.access_token, String(b?.token ?? ""))) throw new UserError("Booking not found.", 404);
  return row;
}

function normalisePhone(v: unknown): string {
  const d = String(v ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(d)) throw new UserError("Enter a 10-digit Indian mobile number.");
  return d;
}

function buildReturnUrl(base: string, row: Booking): string {
  let u: URL;
  try { u = new URL(base); } catch { throw new Error("SITE_URL secret is missing or not a full https:// address"); }
  u.search = ""; u.hash = "";
  u.searchParams.set("b", row.id);
  u.searchParams.set("t", row.access_token);
  return u.toString();
}

const KYC_MESSAGES: Record<string, string> = {
  EXPIRED: "The DigiLocker link expired (it lasts 10 minutes). Try again.",
  CONSENT_DENIED: "You chose not to share your documents in DigiLocker. Try again and tap Allow.",
  AADHAAR_NOT_SHARED: "Please share your Aadhaar in DigiLocker. Try again.",
  AADHAAR_NOT_LINKED: "Your DigiLocker account isn't linked to Aadhaar yet. Link it in the DigiLocker app, then try again.",
  PAN_NOT_SHARED: "Please also share your PAN in DigiLocker. Try again.",
  UNDER_18: "You need to be 18 or older to rent a PS5.",
};

function publicView(row: Booking) {
  const plan = getPlan(row.plan_id);
  return {
    id: row.id, ref: row.ref, status: row.status,
    plan: plan ? { id: plan.id, label: plan.label } : null,
    extra_controllers: row.extra_controllers, extra_games: row.extra_games,
    start_at: row.start_at, end_at: row.end_at,
    name: row.id_name || row.customer_name, phone: row.phone,
    id_verified: ["verified", "payment_pending", "paid", "active", "returned"].includes(row.status),
    pan_verified: !!row.pan_verified,
    kyc_waiting: row.status === "kyc_pending" && (!row.kyc_status || row.kyc_status === "PENDING"),
    kyc_message: KYC_MESSAGES[row.kyc_status] ?? null,
    can_retry_kyc: row.status === "kyc_pending" && row.kyc_attempts < MAX_KYC_ATTEMPTS,
    rent: row.rent_inr, addons: row.addons_inr, deposit: row.deposit_inr, total: row.total_inr,
    paid: row.status === "paid" || row.status === "active",
    payment_id: row.razorpay_payment_id ?? null,
  };
}
