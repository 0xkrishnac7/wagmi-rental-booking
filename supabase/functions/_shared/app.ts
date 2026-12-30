// The booking API. One endpoint, POST {action, ...}.
//   plans          → rate card for the page
//   start          → checks the Aadhaar Secure QR (UIDAI signature, 18+), creates a verified booking
//   status         → booking summary (to resume a booking)
//   create_order   → Razorpay order for rent + add-ons + deposit (amount worked out here)
//   verify_payment → checks Razorpay's signature and payment, marks the booking paid
//   upi_start      → (PAYMENT_MODE=upi, the default) holds the PS5 and returns the amount + UPI details
//   submit_payment → customer uploads their UPI payment screenshot; staff confirm it and set status = paid
import { ADDONS, FREE_DELIVERY_FROM_HOURS, rentalEnd, SAME_DAY_MAX_HOURS, SAME_DAY_NOTE, FREE_GAMES, HANDOVER, HANDOVER_WINDOW, inHandoverWindow, PORTER_NOTE, SELF_PICKUP_ONLY_MAX_HOURS, INCLUDED, PAID_GAMES, PLANS, getPlan, quote, UserError } from "./pricing.ts";
import type { GamePick } from "./pricing.ts";
import { bookingRef, randomToken, safeEqual } from "./crypto.ts";
import { ageFrom, Env, Razorpay } from "./providers.ts";
import { addressCheck, proofAddressCheck, formatQrAddress, parseSecureQr, phoneMatches, QrError, verifyUidaiSignature } from "./aadhaarQr.ts";
import { UIDAI_KEYS, type UidaiKey } from "./uidaiKeys.ts";
import type { Booking, Db } from "./db.ts";

/** Bump when web/terms.html changes, so each booking records the version the customer agreed to. */
export const TERMS_VERSION = "v8-2026-12-30";

export interface Deps { db: Db; env: Env; razorpay: Razorpay; uidaiKeys?: UidaiKey[]; now?: () => Date;
  /** Tells the team about a booking waiting for payment confirmation (Telegram). Never blocks the booking. */
  notify?: (row: Booking) => Promise<void>;
  /** Emails the customer (from WAGMI's Gmail). Never blocks the booking. */
  mail?: (row: Booking, kind: "received" | "confirmed" | "cancelled") => Promise<string>;
  /** Records a refused booking attempt (and alerts the team if a customer is stuck). Never blocks. */
  onIssue?: (issue: { action: string; reason: string; body: any; userAgent: string }) => Promise<void> }

const MAX_BOOKINGS_PER_PHONE_PER_DAY = 4;

/** Pay by scanning our PhonePe business QR, then upload a screenshot. Staff check it in the bank app and mark it paid. */
export const UPI = { id: "Q005748020@ybl", payee: "WAGMI Gaming", qr: "upi-qr.jpg" };
export const PAY_HOLD_MINUTES = 30;   // PS5 held while the customer is on the pay step
export const PROOF_HOLD_HOURS = 2;    // PS5 held while staff confirm an uploaded screenshot
const payMode = (deps: Deps) => (deps.env("PAYMENT_MODE") || "upi").toLowerCase() === "razorpay" ? "razorpay" : "upi";
const CALL = "Call or WhatsApp +91 92723 99298.";
const CALL_LC = "call or WhatsApp +91 92723 99298.";

export async function handle(req: Request, deps: Deps): Promise<Response> {
  // ALLOWED_ORIGIN: one site address, or several separated by commas (e.g. old + new domain while moving).
  const allowed = (deps.env("ALLOWED_ORIGIN") || "*").split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
  const reqOrigin = req.headers.get("origin") ?? "";
  const origin = allowed.includes("*") ? "*" : allowed.includes(reqOrigin) ? reqOrigin : allowed[0];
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

  let lastBody: any = null;
  try {
    const body = await req.json().catch(() => { throw new UserError("Bad request."); });
    lastBody = body;
    const action = String(body?.action ?? "");
    switch (action) {
      case "plans":          return reply(await plansAction(deps));
      case "start":          return reply(await startAction(body, deps));
      case "check_address":  return reply(await checkAddressAction(body, deps));
      case "check_proof":    return reply(checkProofAction(body));
      case "status":         return reply(publicView(await load(body, deps.db)));
      case "create_order":   return reply(await createOrderAction(body, deps));
      case "upi_start":      return reply(await upiStartAction(body, deps));
      case "submit_payment": return reply(await submitPaymentAction(body, deps));
      case "verify_payment": return reply(await verifyPaymentAction(body, deps));
      default: throw new UserError("Unknown action.");
    }
  } catch (e) {
    if (e instanceof UserError) {
      if (lastBody?.action === "start" && deps.onIssue) {
        await deps.onIssue({ action: "start", reason: e.message, body: lastBody, userAgent: req.headers.get("user-agent") ?? "" }).catch((x) => console.error("issue log", x));
      }
      return reply({ error: e.message }, e.status);
    }
    if (lastBody?.action === "start" && deps.onIssue) {
      await deps.onIssue({ action: "start", reason: "server error: " + String((e as Error)?.message ?? e).slice(0, 200), body: lastBody, userAgent: req.headers.get("user-agent") ?? "" }).catch(() => {});
    }
    console.error(e);
    return reply({ error: `Something went wrong on our side. ${CALL}` }, 500);
  }
}

// ---------- actions ----------

async function plansAction(deps: Deps) {
  const s = await deps.db.settings();
  return {
    open: s.bookings_open !== "false", included: INCLUDED, plans: PLANS, addons: ADDONS,
    games: { paid: PAID_GAMES, free: FREE_GAMES },
    handover: HANDOVER, free_delivery_from_hours: FREE_DELIVERY_FROM_HOURS, self_pickup_only_max_hours: SELF_PICKUP_ONLY_MAX_HOURS, handover_window: HANDOVER_WINDOW, porter_note: PORTER_NOTE, same_day_max_hours: SAME_DAY_MAX_HOURS, same_day_note: SAME_DAY_NOTE, manual_id_check: (deps.env("KYC_MANUAL_FALLBACK") ?? "on") !== "off",
    payment: payMode(deps) === "upi"
      ? { mode: "upi", upi_id: UPI.id, payee: UPI.payee, qr: UPI.qr, hold_minutes: PAY_HOLD_MINUTES, proof_hold_hours: PROOF_HOLD_HOURS }
      : { mode: "razorpay" },
  };
}

async function startAction(b: any, deps: Deps) {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const s = await db.settings();
  if (s.bookings_open === "false") throw new UserError(`Online bookings are paused right now. ${CALL}`);

  const q = quote(b.plan_id, b.extra_controllers, b.handover, cleanPick(b.games));
  const typedName = String(b.name ?? "").trim().replace(/\s+/g, " ");
  if (typedName.length < 2 || typedName.length > 60) throw new UserError("Enter your full name.");
  const phone = normalisePhone(b.phone);
  const email = String(b.email ?? "").trim();
  if (!email) throw new UserError("Add your email: we send your booking confirmation there.");
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email)) throw new UserError("That email doesn't look right.");
  if (b.consent !== true) throw new UserError("Please tick the declaration to continue.");
  if (b.terms !== true) throw new UserError("Please agree to the Terms & Conditions to continue.");
  const altName = cleanText(b.alt_name, 60);
  if (altName.length < 2) throw new UserError("Add an alternate contact's name.");
  const altPhone = normalisePhone(b.alt_phone, "alternate contact's");
  if (altPhone === phone) throw new UserError("The alternate contact needs a different number from yours.");
  const address = cleanText(b.address, 300);
  if (address.length < 10) throw new UserError("Add your current address.");
  const pincode = String(b.pincode ?? "").trim();
  if (!/^[1-9]\d{5}$/.test(pincode)) throw new UserError("Enter a 6-digit pincode.");
  const gamesNote = q.games.map((l) => l.name + (l.kind === "included" ? " (free)" : l.kind === "f2p" ? " (free-to-play)" : ` (+₹${l.price})`)).join(", ");
  const selfie = jpegFrom(b.selfie, "photo of you");
  if (!selfie) throw new UserError("Add a clear photo of yourself.");
  const addressProof = jpegFrom(b.address_proof, "address proof");
  // Aadhaar: 1 or 2 images (photos, or pages of the e-Aadhaar PDF made into images on the phone).
  const rawDocs: unknown[] = Array.isArray(b.aadhaar_docs) ? b.aadhaar_docs : [b.aadhaar_front, b.aadhaar_back];
  const aadhaarDocs = rawDocs.filter((x) => x).slice(0, 3).map((x, i) => jpegFrom(x, `Aadhaar file ${i + 1}`)!);
  if (!aadhaarDocs.length) throw new UserError("Upload your Aadhaar (front and back, or the e-Aadhaar PDF).");
  if (aadhaarDocs.length > 2) throw new UserError("Upload up to 2 Aadhaar files.");

  const start = new Date(String(b.start_at ?? ""));
  if (isNaN(start.getTime())) throw new UserError("Pick a start date and time.");
  if (start.getTime() < now.getTime() + 60 * 60_000) throw new UserError("Start time must be at least 1 hour from now.");
  if (start.getTime() > now.getTime() + 60 * 24 * 3600_000) throw new UserError("You can book up to 60 days ahead.");
  const end = rentalEnd(q.plan.hours, start);
  const W = HANDOVER_WINDOW.label;
  if (q.handover !== "self" && start.getUTCMinutes() % 30 !== 0)
    throw new UserError(`For delivery or collection, pick one of our slots between ${W}.`);
  if ((q.handover === "deliver" || q.handover === "both") && !inHandoverWindow(start))
    throw new UserError(`We deliver every day between ${W}. Pick a start time in that window, or choose self pick-up (you can book a Porter).`);
  if ((q.handover === "collect" || q.handover === "both") && !inHandoverWindow(end))
    throw new UserError(`We collect every day between ${W}. Your return time is outside that, so please choose self drop (you can book a Porter).`);

  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  if (await db.countByPhoneSince(phone, since) >= MAX_BOOKINGS_PER_PHONE_PER_DAY) {
    throw new UserError(`Too many booking attempts from this number today. ${CALL}`, 429);
  }

  // ---- ID check: Aadhaar Secure QR, verified against UIDAI's own signing keys ----
  // Temporary manual fallback (on unless KYC_MANUAL_FALLBACK=off): if the automatic check fails for any reason
  // other than age, the booking still goes through as MANUAL_REVIEW and the team checks the Aadhaar photos by hand.
  const manualFallback = (deps.env("KYC_MANUAL_FALLBACK") ?? "on") !== "off";
  let id: Awaited<ReturnType<typeof checkAadhaarQr>> | null = null, kycProblem = "";
  try {
    id = await checkAadhaarQr(String(b.qr ?? ""), phone, typedName, now, deps.uidaiKeys ?? UIDAI_KEYS);
  } catch (e) {
    if (!manualFallback || !(e instanceof UserError) || /18 or older/.test(e.message)) throw e;
    kycProblem = e.message;
  }
  // ---- Address check: same pincode AND >= 70% of the typed address words on the Aadhaar, else proof is compulsory ----
  // (Manual review: the team compares the address with the Aadhaar photos instead.)
  const addr = id ? addressCheck(address, pincode, id.rawAddress) : { match: true, score: null as number | null, pinMatch: null as boolean | null };
  if (!addr.match && !addressProof) {
    throw new UserError("Your address doesn't match your Aadhaar, so an address proof (utility bill or rent agreement) is needed. Add it and try again.");
  }
  // ---- Address proof must itself show the typed address (pincode + 70% of the words) ----
  const proofText = String(b.address_proof_text ?? "").slice(0, 20000);
  const proof = !addr.match ? proofAddressCheck(address, pincode, proofText) : null;
  if (proof && !proof.match) {
    throw new UserError(!proof.pinMatch
      ? `We couldn't find your pincode ${pincode} on the address proof. Upload a clear photo or PDF of a proof showing this address.`
      : "The address on your proof doesn't match the address you typed. Upload a clear photo or PDF of a proof showing this address.");
  }

  await assertAvailable(db, s, start.toISOString(), end.toISOString());

  // Private photos, stored under the booking code.
  const ref = bookingRef();
  await db.uploadDoc(`${ref}/photo.jpg`, selfie, "image/jpeg");
  if (addressProof) await db.uploadDoc(`${ref}/address-proof.jpg`, addressProof, "image/jpeg");
  for (const [i, img] of aadhaarDocs.entries()) await db.uploadDoc(`${ref}/aadhaar-${i + 1}.jpg`, img, "image/jpeg");

  const row = await db.insert({
    ref, access_token: randomToken(), status: "verified",
    plan_id: q.plan.id, extra_controllers: q.extraControllers, extra_games: q.extraGames,
    games: q.games, games_inr: q.games.reduce((n, l) => n + l.price, 0),
    start_at: start.toISOString(), end_at: end.toISOString(),
    customer_name: typedName, phone, email: email || null,
    alt_contact_name: altName, alt_contact_phone: altPhone, address, pincode,
    handover: q.handover, delivery_fee_inr: q.delivery, extra_games_note: gamesNote || null,
    selfie_path: `${ref}/photo.jpg`, address_proof_path: addressProof ? `${ref}/address-proof.jpg` : null,
    aadhaar_front_path: `${ref}/aadhaar-1.jpg`, aadhaar_back_path: aadhaarDocs[1] ? `${ref}/aadhaar-2.jpg` : null,
    address_proof_text: proof ? proofText.slice(0, 4000) : null,
    address_proof_score: proof ? proof.score : null, address_proof_match: proof ? proof.match : null,
    declared_at: now.toISOString(), terms_version: TERMS_VERSION, terms_accepted_at: now.toISOString(),
    kyc_status: id ? "QR_VERIFIED" : "MANUAL_REVIEW", kyc_checked_at: now.toISOString(), kyc_attempts: 1,
    ...(id ? {} : { staff_notes: `ID auto-check failed, check the Aadhaar photos by hand: ${kycProblem}`.slice(0, 500) }),
    id_name: id?.name ?? null, id_dob: id?.dob ?? null, id_gender: id?.gender ?? null, id_address: id?.address ?? null, id_pincode: id?.pincode ?? null,
    id_qr_signer: id?.signer ?? null, id_phone_match: id?.phoneMatch ?? null, id_name_match: id?.nameMatch ?? null,
    id_address_match: id ? addr.match : null, id_address_score: id ? addr.score : null, id_pincode_match: id ? addr.pinMatch : null,
    rent_inr: q.rent, addons_inr: q.addons, deposit_inr: q.deposit, total_inr: q.total,
  });
  return { id: row.id, token: row.access_token, ref: row.ref, booking: publicView(row) };
}

export async function checkAadhaarQr(digits: string, phone: string, typedName: string, now: Date, keys: UidaiKey[]) {
  if (!digits) throw new UserError("We couldn't read the QR code on your Aadhaar. Retake the back photo so the QR is clear.");
  let qr;
  try {
    qr = await parseSecureQr(digits);
  } catch (e) {
    if (e instanceof QrError && e.message === "unsupported_version") {
      throw new UserError(`This Aadhaar QR is a newer type we can't read yet. ${CALL}`);
    }
    throw new UserError("That isn't an Aadhaar secure QR code. Retake the back of your Aadhaar so its big QR code is clear.");
  }
  const signer = await verifyUidaiSignature(qr, keys);
  if (!signer) {
    throw new UserError(`We couldn't confirm this Aadhaar is genuine (UIDAI's digital signature didn't match). Try a fresh e-Aadhaar download, or ${CALL_LC}`);
  }
  const age = ageFrom(qr.dob);
  if (age === null) throw new UserError(`We couldn't read your date of birth from the QR. ${CALL}`);
  if (age < 18) throw new UserError("You need to be 18 or older to rent a PS5.");
  return {
    name: qr.name, dob: qr.dob, gender: qr.gender || null,
    address: formatQrAddress(qr.address) || null, pincode: qr.pincode || null,
    signer, phoneMatch: await phoneMatches(qr, phone), nameMatch: namesMatch(typedName, qr.name),
    rawAddress: qr.address,
  };
}

/** Lets the page check the text read from an address proof against the typed address before submitting. */
function checkProofAction(b: any) {
  const r = proofAddressCheck(String(b.address ?? ""), String(b.pincode ?? ""), String(b.text ?? "").slice(0, 20000));
  return { match: r.match, pin_match: r.pinMatch, score: r.score };
}

/** Lets the page know, before submitting, whether the address proof is compulsory. */
async function checkAddressAction(b: any, deps: Deps) {
  const qr = await parseSecureQr(String(b.qr ?? "")).catch(() => null);
  if (!qr || !(await verifyUidaiSignature(qr, deps.uidaiKeys ?? UIDAI_KEYS))) return { known: false, proof_required: true };
  const r = addressCheck(String(b.address ?? ""), String(b.pincode ?? ""), qr.address);
  return { known: true, proof_required: !r.match, pincode_match: r.pinMatch, score: r.score };
}

async function upiStartAction(b: any, deps: Deps) {
  const { db } = deps;
  if (payMode(deps) !== "upi") throw new UserError("Please use the online payment button.");
  let row = await load(b, db);
  if (row.status === "paid" || row.status === "active") throw new UserError("This booking is already paid.");
  if (row.status === "payment_submitted") return { ...upiDetails(row), booking: publicView(row) };
  if (!["verified", "payment_pending"].includes(row.status)) throw new UserError("Please finish the ID check first.");
  const q = quote(row.plan_id, row.extra_controllers, row.handover ?? "self", pickFromLines(row.games));
  await assertAvailable(db, await db.settings(), row.start_at, row.end_at, row.id);
  row = await db.update(row.id, {
    status: "payment_pending", order_created_at: new Date().toISOString(),
    rent_inr: q.rent, addons_inr: q.addons, delivery_fee_inr: q.delivery, deposit_inr: q.deposit, total_inr: q.total,
  });
  return { ...upiDetails(row), booking: publicView(row) };
}

function upiDetails(row: Booking) {
  const amount = Number(row.total_inr);
  const link = `upi://pay?pa=${encodeURIComponent(UPI.id)}&pn=${encodeURIComponent(UPI.payee)}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent("PS5 rental " + row.ref)}`;
  return { amount, upi_id: UPI.id, payee: UPI.payee, qr: UPI.qr, upi_link: link, hold_minutes: PAY_HOLD_MINUTES, proof_hold_hours: PROOF_HOLD_HOURS };
}

async function submitPaymentAction(b: any, deps: Deps) {
  const { db } = deps;
  if (payMode(deps) !== "upi") throw new UserError("Please use the online payment button.");
  let row = await load(b, db);
  if (row.status === "paid" || row.status === "active") return publicView(row);
  if (!["verified", "payment_pending", "payment_submitted"].includes(row.status)) throw new UserError("Please finish the ID check first.");
  const shot = jpegFrom(b.screenshot, "payment screenshot");
  if (!shot) throw new UserError("Add a screenshot of your UPI payment.");
  const q = quote(row.plan_id, row.extra_controllers, row.handover ?? "self", pickFromLines(row.games));
  if (row.status !== "payment_submitted") await assertAvailable(db, await db.settings(), row.start_at, row.end_at, row.id);
  const path = `${row.ref}/payment.jpg`;
  await db.uploadDoc(path, shot, "image/jpeg");
  const firstTime = row.status !== "payment_submitted";
  row = await db.update(row.id, {
    status: "payment_submitted", payment_proof_path: path, payment_submitted_at: new Date().toISOString(),
    rent_inr: q.rent, addons_inr: q.addons, delivery_fee_inr: q.delivery, deposit_inr: q.deposit, total_inr: q.total,
  });
  if (firstTime && deps.notify) await deps.notify(row).catch((e) => console.error("notify", e));
  if (firstTime && deps.mail) await deps.mail(row, "received").catch((e) => console.error("mail", e));
  return publicView(row);
}

async function createOrderAction(b: any, deps: Deps) {
  if (payMode(deps) === "upi") throw new UserError("Please pay by UPI using the QR code.");
  const { db, razorpay } = deps;
  let row = await load(b, db);
  if (row.status === "paid" || row.status === "active") throw new UserError("This booking is already paid.");
  if (!["verified", "payment_pending"].includes(row.status)) throw new UserError("Please finish the ID check first.");

  // Re-quote on the server. Never trust an amount from the browser.
  const q = quote(row.plan_id, row.extra_controllers, row.handover ?? "self", pickFromLines(row.games));
  const s = await db.settings();
  await assertAvailable(db, s, row.start_at, row.end_at, row.id);

  const order = await razorpay.createOrder(q.totalPaise, row.ref, {
    booking_id: row.id, booking_ref: row.ref,
    plan: q.plan.label, rent_inr: String(q.rent + q.addons), delivery_inr: String(q.delivery),
    deposit_inr: String(q.deposit), handover: q.handover, phone: row.phone,
  });
  row = await db.update(row.id, {
    status: "payment_pending", razorpay_order_id: order.id, order_created_at: new Date().toISOString(),
    rent_inr: q.rent, addons_inr: q.addons, delivery_fee_inr: q.delivery, deposit_inr: q.deposit, total_inr: q.total,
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
    throw new UserError(`We couldn't confirm that payment. If money was taken, ${CALL_LC}`);
  }
  return publicView(await markPaid(row, paymentId, deps));
}

// ---------- shared steps ----------

/** Confirms the payment with Razorpay itself (amount + order), captures it if needed, marks paid. */
export async function markPaid(row: Booking, paymentId: string, { db, razorpay, mail }: Deps): Promise<Booking> {
  if (row.status === "paid" || row.status === "active") return row;
  let p = await razorpay.getPayment(paymentId);
  const expected = Number(row.total_inr) * 100;
  if (p.order_id !== row.razorpay_order_id || Number(p.amount) !== expected || p.currency !== "INR") {
    throw new UserError(`Payment amount doesn't match. ${CALL}`);
  }
  if (p.status === "authorized") p = await razorpay.capture(paymentId, expected);
  if (p.status !== "captured") throw new UserError(`Payment isn't complete yet. If money was taken, ${CALL_LC}`);
  const paid = await db.update(row.id, { status: "paid", razorpay_payment_id: paymentId, paid_at: new Date().toISOString() });
  if (mail) await mail(paid, "confirmed").catch((e) => console.error("mail", e));
  return paid;
}

/** Loose name check: every word of the shorter name appears in the other (ignores case, dots, initials order). */
export function namesMatch(a: string, b: string): boolean {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w));
}

async function assertAvailable(db: Db, s: Record<string, string>, startIso: string, endIso: string, excludeId?: string) {
  const units = Math.max(0, Number(s.rental_units ?? "1"));
  if (await db.countOverlapping(startIso, endIso, excludeId) >= units) {
    throw new UserError(`All our rental PS5s are booked for that time. Try another start time or ${CALL_LC}`, 409);
  }
}

async function load(b: any, db: Db): Promise<Booking> {
  const id = String(b?.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new UserError("Booking not found.", 404);
  const row = await db.get(id);
  if (!row || !safeEqual(row.access_token, String(b?.token ?? ""))) throw new UserError("Booking not found.", 404);
  return row;
}

function normalisePhone(v: unknown, whose = "your"): string {
  const d = String(v ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(d)) throw new UserError(`Enter ${whose} 10-digit Indian mobile number.`);
  return d;
}

function cleanPick(v: any): GamePick {
  const id = (x: unknown) => (typeof x === "string" && /^[a-z0-9]{2,20}$/.test(x) ? x : "");
  return { free: id(v?.free), extra: id(v?.extra) || null, f2p: Array.isArray(v?.f2p) ? v.f2p.map(id).filter(Boolean).slice(0, 3) : [] };
}
/** Rebuilds the customer's pick from the stored game lines (to re-price at payment time). */
function pickFromLines(lines: any[] | null): GamePick {
  const l = lines ?? [];
  return { free: l.find((x) => x.kind === "included")?.id ?? "", extra: l.find((x) => x.kind === "paid")?.id ?? null,
    f2p: l.filter((x) => x.kind === "f2p").map((x) => x.id) };
}

function cleanText(v: unknown, max: number): string {
  return String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

const MAX_PHOTO_BYTES = 1_800_000;
/** A base64 JPEG from the page (already shrunk on the phone). Null if not given. */
function jpegFrom(v: unknown, what: string): Uint8Array | null {
  if (v == null || v === "") return null;
  const b64 = String(v).replace(/^data:image\/jpeg;base64,/, "");
  if (b64.length > MAX_PHOTO_BYTES * 1.4) throw new UserError(`The ${what} photo is too large. Try again.`);
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { throw new UserError(`The ${what} photo didn't upload properly. Try again.`); }
  if (bytes.length < 2000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new UserError(`The ${what} photo didn't upload properly. Try again.`);
  return bytes;
}

function publicView(row: Booking) {
  const plan = getPlan(row.plan_id);
  return {
    id: row.id, ref: row.ref, status: row.status,
    plan: plan ? { id: plan.id, label: plan.label } : null,
    extra_controllers: row.extra_controllers, extra_games: row.extra_games,
    games: (row.games ?? []).map((l: any) => ({ name: l.name, kind: l.kind, price: l.price })),
    start_at: row.start_at, end_at: row.end_at,
    name: row.id_name || row.customer_name, phone: row.phone,
    id_verified: ["verified", "payment_pending", "payment_submitted", "paid", "active", "returned"].includes(row.status),
    payment_submitted: row.status === "payment_submitted",
    handover: row.handover ?? "self", delivery: row.delivery_fee_inr ?? 0,
    rent: row.rent_inr, addons: row.addons_inr, deposit: row.deposit_inr, total: row.total_inr,
    paid: row.status === "paid" || row.status === "active",
    payment_id: row.razorpay_payment_id ?? null,
  };
}
