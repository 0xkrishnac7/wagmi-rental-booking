// End-to-end test of the booking flow with an in-memory database, fake Razorpay
// and Aadhaar Secure QRs signed with a test key.
import { ok as assert, deepStrictEqual as assertEquals, throws as assertThrows } from "node:assert";
import { handle, namesMatch } from "../supabase/functions/_shared/app.ts";
import { handleWebhook } from "../supabase/functions/_shared/webhook.ts";
import { Razorpay, ageFrom } from "../supabase/functions/_shared/providers.ts";
import { hmacSha256Hex } from "../supabase/functions/_shared/crypto.ts";
import { parseSecureQr, verifyUidaiSignature } from "../supabase/functions/_shared/aadhaarQr.ts";
import { UIDAI_KEYS } from "../supabase/functions/_shared/uidaiKeys.ts";
import { quote, rentalEnd } from "../supabase/functions/_shared/pricing.ts";
import type { Db, Booking } from "../supabase/functions/_shared/db.ts";
import { makeQr, testKeyPair } from "./qr_fixture.ts";

const SECRETS: Record<string, string> = {
  RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "secret123", RAZORPAY_WEBHOOK_SECRET: "whsec",
  PAYMENT_MODE: "razorpay", // the Razorpay tests below; the UPI test switches this off
};
const env = (k: string) => SECRETS[k];
const { privateKey, key: TEST_KEY } = await testKeyPair();
const forger = await testKeyPair(); // someone else's key: must be rejected

export function memDb(settings: Record<string, string> = {}): Db & { rows: Booking[] } {
  const rows: Booking[] = [];
  const s = { rental_units: "1", bookings_open: "true", ...settings };
  return {
    rows,
    async insert(r) { const b = { id: crypto.randomUUID(), kyc_attempts: 0, created_at: new Date().toISOString(), ...r } as Booking; rows.push(b); return { ...b }; },
    async get(id) { const b = rows.find((x) => x.id === id); return b ? { ...b } : null; },
    async getByOrder(o) { const b = rows.find((x) => x.razorpay_order_id === o); return b ? { ...b } : null; },
    async update(id, p) { const b = rows.find((x) => x.id === id)!; Object.assign(b, p); return { ...b }; },
    async countOverlapping(st, en, ex) {
      const hold = Date.now() - 30 * 60_000, proof = Date.now() - 2 * 3600_000;
      return rows.filter((b) => b.id !== ex && b.start_at < en && b.end_at > st &&
        (["paid", "active"].includes(b.status) || (b.status === "payment_pending" && Date.parse(b.order_created_at) > hold) ||
         (b.status === "payment_submitted" && Date.parse(b.payment_submitted_at) > proof))).length;
    },
    async countByPhoneSince(ph, since) { return rows.filter((b) => b.phone === ph && b.created_at >= since).length; },
    async countKycSince() { return 0; },
    async settings() { return s; },
    async uploadDoc(path, bytes) { docs.set(path, bytes.length); },
  };
}
export const docs = new Map<string, number>();
const fakeJpeg = () => { const b = crypto.getRandomValues(new Uint8Array(4000)); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; return btoa(String.fromCharCode(...b)); };

let payStatus = "captured";
let paidAmount = 0;
const calls: string[] = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input); const method = init?.method ?? "GET";
  calls.push(`${method} ${url}`);
  const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (url.endsWith("/v1/orders")) { const b = JSON.parse(String(init!.body)); return j({ id: "order_TEST1", amount: b.amount }); }
  if (url.endsWith("/payments/pay_TEST1/capture")) return j({ id: "pay_TEST1", status: "captured", order_id: "order_TEST1", amount: paidAmount, currency: "INR" });
  if (url.endsWith("/payments/pay_TEST1")) return j({ id: "pay_TEST1", status: payStatus, order_id: "order_TEST1", amount: paidAmount, currency: "INR" });
  return j({ error: { description: "not mocked" } }, 404);
};

const deps = (db: Db) => ({ db, env, razorpay: new Razorpay(env, fakeFetch), uidaiKeys: [TEST_KEY] });
const post = (d: ReturnType<typeof deps> & Partial<import("../supabase/functions/_shared/app.ts").Deps>, body: unknown) =>
  handle(new Request("https://x/rental", { method: "POST", body: JSON.stringify(body) }), d).then(async (r) => ({ status: r.status, body: await r.json() }));

// Tomorrow (India date) at the given India time; default 11:00 IST, inside the 11 AM–2 PM delivery window.
const tomorrow = (hhmm = "11:00") => {
  const ist = new Date(Date.now() + 330 * 60_000 + 24 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${ist}T${hhmm}:00+05:30`).toISOString();
};
const adult = { version: "V2" as const, name: "Rohan Patil", dob: "02-02-1995", mobile: "9822012345" };
const startBody = async (over: Record<string, unknown> = {}, id = adult) => ({
  action: "start", plan_id: "3d", extra_controllers: 1, games: { free: "gta6" }, start_at: tomorrow(),
  name: "Rohan Patil", phone: "+91 98220 12345", email: "rohan@example.com", consent: true, terms: true,
  alt_name: "Suresh Patil", alt_phone: "9890011122", address: "B-402, Bellagio, Bhintade Nagar, Undri, Pune", pincode: "411060",
  handover: "self", selfie: fakeJpeg(), aadhaar_docs: [fakeJpeg(), fakeJpeg()], qr: await makeQr(id, privateKey), ...over,
});

Deno.test("prices match the poster", () => {
  const G = { free: "gta6" };
  assertEquals(quote("12h", 0, "self", G).total, 800 + 2000);
  assertEquals(quote("24h", 0, "self", G).total, 1200 + 2000);
  assertEquals(quote("3d", 1, "self", G).total, 2900 + 450 + 2000);
  assertEquals(quote("1m", 0, "self", G).total, 12000 + 2000);
  // Delivery: ₹200 one side, ₹300 both, free for a week or more
  assertEquals(quote("24h", 0, "deliver", G).total, 1200 + 200 + 2000);
  assertEquals(quote("24h", 0, "collect", G).delivery, 200);
  assertEquals(quote("3d", 1, "both", G).total, 2900 + 450 + 300 + 2000);
  assertEquals(quote("1w", 0, "both", G).delivery, 0);
  assertEquals(quote("1m", 0, "deliver", G).delivery, 0);
  // 12 Hours: self pick-up only
  assertThrows(() => quote("12h", 0, "deliver", G));
  assertThrows(() => quote("12h", 0, "both", G));
  // Extra controller price by plan: up to 1 day ₹250, 3 days ₹450, 1 week ₹700, 1 month ₹1,000
  assertEquals(["12h", "24h", "3d", "1w", "1m"].map((p) => quote(p, 2, "self", G).addons), [500, 500, 900, 1400, 2000]);
  // Deposit is ₹2,000 on every plan
  assert(["12h", "24h", "3d", "1w", "1m"].every((p) => quote(p, 0, "self", G).deposit === 2000));
});

Deno.test("games: 1 paid game free; short plans up to 2 games, week/month up to 2 paid + 2 free-to-play", () => {
  // Short plan: free game + a second paid game at the "up to 3 days" price
  const a = quote("3d", 0, "self", { free: "gta6", extra: "fc27" });
  assertEquals(a.addons, 250); assertEquals(a.total, 2900 + 250 + 2000);
  assertEquals(a.games.map((l) => l.kind), ["included", "paid"]);
  // Short plan: second game can be free-to-play instead
  assertEquals(quote("24h", 0, "self", { free: "rdr2", extra: "valorant" }).addons, 0);
  // 12 Hours: just the 1 free game
  assertEquals(quote("12h", 0, "self", { free: "gta6" }).games.length, 1);
  assertThrows(() => quote("12h", 0, "self", { free: "gta6", extra: "fc27" }));
  assertThrows(() => quote("12h", 0, "self", { free: "gta6", extra: "valorant" }));
  // Short plan: only 2 games
  assertThrows(() => quote("12h", 0, "self", { free: "gta6", extra: "fc27", f2p: ["fortnite"] }));
  // Weekly: extra paid game at weekly price + 2 free-to-play
  const w = quote("1w", 1, "self", { free: "gta6", extra: "tekken8", f2p: ["valorant", "fortnite"] });
  assertEquals(w.addons, 700 + 300); assertEquals(w.games.length, 4);
  // Monthly price tier
  assertEquals(quote("1m", 0, "self", { free: "gta6", extra: "spidey2" }).addons, 1000);
  // Limits and validation
  assertThrows(() => quote("1w", 0, "self", { free: "gta6", f2p: ["valorant", "fortnite", "apex"] }));
  assertThrows(() => quote("1w", 0, "self", { free: "gta6", extra: "gta6" }));        // same game twice
  assertThrows(() => quote("1w", 0, "self", { free: "valorant" }));                  // free game must be a paid title
  assertThrows(() => quote("1w", 0, "self", { free: "" }));                          // free game is required
  assertThrows(() => quote("1w", 0, "self", { free: "gta6", extra: "minecraft" }));  // not in the list
});

Deno.test("QR decode: V2 and legacy layouts, signature, phone match", async () => {
  const v2 = await parseSecureQr(await makeQr(adult, privateKey));
  assertEquals(v2.version, "V2"); assertEquals(v2.name, "Rohan Patil"); assertEquals(v2.mobileLastFour, "2345");
  assertEquals(await verifyUidaiSignature(v2, [TEST_KEY]), "TEST KEY");
  assertEquals(await verifyUidaiSignature(v2, [forger.key]), null);
  const legacy = await parseSecureQr(await makeQr({ ...adult, version: null, aadhaarLast4: "5677" }, privateKey));
  assertEquals(legacy.version, null); assert(legacy.mobileHashHex);
  const { phoneMatches } = await import("../supabase/functions/_shared/aadhaarQr.ts");
  assertEquals(await phoneMatches(legacy, "9822012345"), true);
  assertEquals(await phoneMatches(legacy, "9822012346"), false);
  assertEquals(await verifyUidaiSignature(legacy, [TEST_KEY]), "TEST KEY");
});

Deno.test("real UIDAI keys are pinned and load", async () => {
  assert(UIDAI_KEYS.length >= 2);
  for (const k of UIDAI_KEYS) {
    await crypto.subtle.importKey("spki", Uint8Array.from(atob(k.spki), (c) => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  }
  // A QR signed with our test key must NOT pass the real UIDAI keys.
  assertEquals(await verifyUidaiSignature(await parseSecureQr(await makeQr(adult, privateKey)), UIDAI_KEYS), null);
});

Deno.test("full happy path: QR check → pay → paid", async () => {
  payStatus = "captured";
  const db = memDb(); const d = deps(db);
  const s = await post(d, await startBody());
  assertEquals(s.status, 200, JSON.stringify(s.body));
  const { id, token } = s.body;
  assertEquals(s.body.booking.id_verified, true);
  assertEquals(s.body.booking.name, "Rohan Patil");
  assertEquals(s.body.booking.total, 5350);
  const row = db.rows[0];
  assertEquals(row.id_phone_match, true); assertEquals(row.id_name_match, true); assertEquals(row.id_address_match, true);
  assertEquals(row.id_address, "B-402, Undri Road, Near Bellagio, Bhintade Nagar, Undri, Haveli, Pune, Maharashtra - 411060");
  assertEquals(row.alt_contact_phone, "9890011122"); assertEquals(row.pincode, "411060");
  assertEquals(row.games[0].name, "GTA VI"); assertEquals(row.extra_games_note, "GTA VI (free)");
  assertEquals(row.terms_version, "v8-2026-12-30"); assert(row.terms_accepted_at);
  assertEquals(row.selfie_path, `${row.ref}/photo.jpg`); assert(docs.has(`${row.ref}/photo.jpg`));
  assertEquals(row.address_proof_path, null);
  assert(docs.has(`${row.ref}/aadhaar-1.jpg`) && docs.has(`${row.ref}/aadhaar-2.jpg`));
  assertEquals(row.aadhaar_back_path, `${row.ref}/aadhaar-2.jpg`);
  // No Aadhaar digits, reference id, photo or raw QR stored
  const stored = JSON.stringify(row);
  assert(!stored.includes("1234202612"), "reference id must not be stored");
  assert(!("qr" in row));

  assertEquals((await post(d, { action: "status", id, token: "nope" })).status, 404);

  const o = await post(d, { action: "create_order", id, token });
  assertEquals(o.status, 200, JSON.stringify(o.body));
  assertEquals(o.body.amount, 535000);

  const bad = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: "f".repeat(64) });
  assertEquals(bad.status, 400);

  const sig = await hmacSha256Hex("secret123", "order_TEST1|pay_TEST1");
  paidAmount = 450000; // wrong amount
  const mism = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: sig });
  assertEquals(mism.status, 400);
  paidAmount = 535000; payStatus = "authorized"; // correct amount, needs capture
  const v = await post(d, { action: "verify_payment", id, token, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_TEST1", razorpay_signature: sig });
  assertEquals(v.status, 200, JSON.stringify(v.body));
  assertEquals(v.body.paid, true);
  assert(calls.some((c) => c.endsWith("/capture")));

  // Same slot, rental_units = 1: next customer is told it's booked
  const s2 = await post(d, await startBody({ phone: "9876543210", plan_id: "12h" }));
  assertEquals(s2.status, 409);
});

Deno.test("ID checks: forged, not-a-QR, under 18, phone/name mismatch flagged", async () => {
  const db = memDb(); const d = { ...deps(db), env: (k: string) => k === "KYC_MANUAL_FALLBACK" ? "off" : SECRETS[k] };
  const forged = await post(d, await startBody({ qr: await makeQr(adult, forger.privateKey) }));
  assertEquals(forged.status, 400); assert(forged.body.error.includes("genuine"));
  const junk = await post(d, await startBody({ qr: "12345678901234567890" }));
  assertEquals(junk.status, 400); assert(junk.body.error.includes("isn't an Aadhaar"));
  const none = await post(d, await startBody({ qr: "" }));
  assertEquals(none.status, 400);
  const kid = await post(d, await startBody({}, { ...adult, dob: "10-05-2010" }));
  assertEquals(kid.status, 400); assert(kid.body.error.includes("18"));
  assertEquals(db.rows.length, 0, "failed checks must not create bookings");

  const other = await post(d, await startBody({ name: "Amit Shah", phone: "9000000001" }));
  assertEquals(other.status, 200);
  assertEquals(db.rows[0].id_phone_match, false);
  assertEquals(db.rows[0].id_name_match, false);
  assertEquals(other.body.booking.name, "Rohan Patil", "booking uses the name on the Aadhaar");
});

Deno.test("delivery and collection only 11 AM to 2 PM; other times self pick-up", async () => {
  const d = deps(memDb());
  const late = await post(d, await startBody({ plan_id: "24h", handover: "deliver", start_at: tomorrow("15:00"), address_proof: fakeJpeg() }));
  assertEquals(late.status, 400); assert(String(late.body.error).includes("11 AM to 2 PM"));
  const early = await post(d, await startBody({ plan_id: "3d", handover: "collect", start_at: tomorrow("10:30"), address_proof: fakeJpeg() }));
  assertEquals(early.status, 400);
  const odd = await post(d, await startBody({ plan_id: "24h", handover: "deliver", start_at: tomorrow("11:15"), address_proof: fakeJpeg() }));
  assertEquals(odd.status, 400);
  const edge = await post(d, await startBody({ plan_id: "24h", handover: "both", start_at: tomorrow("14:00"), address_proof: fakeJpeg() }));
  assertEquals(edge.status, 200, JSON.stringify(edge.body));
  const self = await post(d, await startBody({ phone: "9876543210", plan_id: "24h", handover: "self", start_at: tomorrow("19:00"), address_proof: fakeJpeg() }));
  assertEquals(self.status, 200, JSON.stringify(self.body));
});

Deno.test("delivery fee is charged on short plans and saved", async () => {
  const db = memDb(); const d = deps(db);
  const s = await post(d, await startBody({ plan_id: "24h", extra_controllers: 0, handover: "both", address_proof: fakeJpeg() }));
  assertEquals(s.status, 200, JSON.stringify(s.body));
  assertEquals(s.body.booking.total, 1200 + 300 + 2000);
  assertEquals(db.rows[0].delivery_fee_inr, 300);
  assert(db.rows[0].address_proof_path.endsWith("address-proof.jpg"));
  const o = await post(d, { action: "create_order", id: s.body.id, token: s.body.token });
  assertEquals(o.body.amount, 350000);
});

Deno.test("address check: different pincode needs address proof", async () => {
  const db = memDb(); const d = deps(db);
  const noProof = await post(d, await startBody({ pincode: "411048" }));
  assertEquals(noProof.status, 400); assert(noProof.body.error.includes("address proof"), noProof.body.error);
  assertEquals(db.rows.length, 0);
  // Proof that doesn't show the typed pincode is refused
  const wrongPin = await post(d, await startBody({ pincode: "411048", address_proof: fakeJpeg(), address_proof_text: "MSEDCL Bill B-402 Bellagio Bhintade Nagar Undri Pune 411060" }));
  assertEquals(wrongPin.status, 400); assert(wrongPin.body.error.includes("pincode 411048"), wrongPin.body.error);
  const withProof = await post(d, await startBody({ pincode: "411048", address_proof: fakeJpeg(), address_proof_text: "Electricity bill\nB-402, Bellagio, Bhintade Nagar, Undri, Pune 411048" }));
  assertEquals(withProof.status, 200, JSON.stringify(withProof.body));
  assertEquals(db.rows[0].address_proof_match, true); assertEquals(db.rows[0].address_proof_score, 100);
  assertEquals(db.rows[0].id_address_match, false);
  assert(db.rows[0].address_proof_path);
});

Deno.test("address check: pincode + 70% of typed words", async () => {
  const { addressCheck } = await import("../supabase/functions/_shared/aadhaarQr.ts");
  const aad = { house: "B-402", street: "Undri Road", landmark: "Near Bellagio", loc: "Bhintade Nagar", vtc: "Undri",
    po: "Undri", subdist: "Haveli", dist: "Pune", state: "Maharashtra", pc: "411060" };
  // Same place, written differently (spacing, abbreviations, small typo)
  assertEquals(addressCheck("B 402, Bellagio Society, Bhintade Ngr, Undri Rd, Pune", "411060", aad).match, true);
  assertEquals(addressCheck("Flat B-402, Belagio, Bhintade Nagar, Undri, Pune", "411060", aad).match, true);
  // Different address, same pincode
  const other = addressCheck("Flat 12, Marvel Bounty, Kondhwa Annex, Pune", "411060", aad);
  assertEquals(other.match, false); assert(other.score < 70, String(other.score));
  // Right words, wrong pincode
  assertEquals(addressCheck("B-402, Bellagio, Bhintade Nagar, Undri, Pune", "411048", aad).match, false);
});

Deno.test("address mismatch makes the address proof compulsory", async () => {
  const db = memDb(); const d = deps(db);
  const diff = { address: "Flat 12, Marvel Bounty, Kondhwa Annex, Pune", pincode: "411048" };
  const no = await post(d, await startBody(diff));
  assertEquals(no.status, 400); assert(no.body.error.includes("address proof"), no.body.error);
  assertEquals(db.rows.length, 0);
  // Proof without readable text, or showing another address, is refused
  assertEquals((await post(d, await startBody({ ...diff, address_proof: fakeJpeg() }))).status, 400);
  const otherAddr = await post(d, await startBody({ ...diff, address_proof: fakeJpeg(), address_proof_text: "Rent agreement: Flat 7, Kumar Palms, Wanowrie, Pune 411048" }));
  assertEquals(otherAddr.status, 400); assert(otherAddr.body.error.includes("doesn't match"), otherAddr.body.error);
  assertEquals(db.rows.length, 0);
  // OCR-style text from a phone photo: line breaks, odd spacing, a typo
  const yes = await post(d, await startBody({ ...diff, address_proof: fakeJpeg(),
    address_proof_text: "MAHARASHTRA STATE ELECTRICITY\nName: ROHAN PATIL\nFLAT NO 12, MARVEL BOUNTI\nKONDHWA ANNEX, PUNE - 411 048\nAmount due 1,230" }));
  assertEquals(yes.status, 200, JSON.stringify(yes.body));
  assertEquals(db.rows[0].id_address_match, false); assertEquals(db.rows[0].id_pincode_match, false);
  assertEquals(db.rows[0].address_proof_match, true); assert(db.rows[0].address_proof_text.includes("MARVEL"));
  // Page pre-check of the proof text
  const pc = await post(d, { action: "check_proof", ...diff, text: "Flat 7, Kumar Palms, Wanowrie, Pune 411048" });
  assertEquals(pc.body.match, false); assertEquals(pc.body.pin_match, true);
  // Page pre-check
  const chk = await post(d, { action: "check_address", qr: await makeQr(adult, privateKey), ...diff });
  assertEquals(chk.body.proof_required, true);
  const ok = await post(d, { action: "check_address", qr: await makeQr(adult, privateKey), address: "B-402 Bellagio, Bhintade Nagar, Undri", pincode: "411060" });
  assertEquals(ok.body.proof_required, false); assertEquals(ok.body.score, 100);
  // A forged QR never says "not needed"
  const forged = await post(d, { action: "check_address", qr: await makeQr(adult, forger.privateKey), address: "B-402 Bellagio", pincode: "411060" });
  assertEquals(forged.body.proof_required, true);
});

Deno.test("form checks", async () => {
  const d = deps(memDb());
  assertEquals((await post(d, await startBody({ selfie: "" }))).status, 400);
  assertEquals((await post(d, await startBody({ aadhaar_docs: [] }))).status, 400);
  assertEquals((await post(d, await startBody({ aadhaar_docs: [fakeJpeg(), fakeJpeg(), fakeJpeg()] }))).status, 400);
  assertEquals((await post(d, await startBody({ aadhaar_docs: [fakeJpeg()] }))).status, 200, "one file (e-Aadhaar PDF page) is enough");
  assertEquals((await post(d, await startBody({ selfie: btoa("not a photo".repeat(300)) }))).status, 400);
  assertEquals((await post(d, await startBody({ alt_phone: "9822012345" }))).status, 400);
  assertEquals((await post(d, await startBody({ alt_name: "" }))).status, 400);
  assertEquals((await post(d, await startBody({ pincode: "4110" }))).status, 400);
  assertEquals((await post(d, await startBody({ address: "Pune" }))).status, 400);
  assertEquals((await post(d, await startBody({ handover: "drone" }))).status, 400);
  assertEquals((await post(d, await startBody({ games: {} }))).status, 400);
  assertEquals((await post(d, await startBody({ games: { free: "gta6", extra: "fc27", f2p: ["fortnite"] } }))).status, 400);
  assertEquals((await post(d, await startBody({ consent: false }))).status, 400);
  const noTerms = await post(d, await startBody({ terms: false }));
  assertEquals(noTerms.status, 400);
  assertEquals(noTerms.body.error, "Please agree to the Terms & Conditions to continue.");
  assertEquals((await post(d, await startBody({ phone: "12345" }))).status, 400);
  assertEquals((await post(d, await startBody({ plan_id: "free" }))).status, 400);
  assertEquals((await post(d, await startBody({ extra_controllers: 3 }))).status, 400);
  assertEquals((await post(d, await startBody({ start_at: new Date().toISOString() }))).status, 400);
});

Deno.test("webhook: rejects bad signature, marks paid with good one", async () => {
  payStatus = "captured";
  const db = memDb(); const d = deps(db);
  const s = await post(d, await startBody({ plan_id: "24h", extra_controllers: 0 }));
  await post(d, { action: "create_order", id: s.body.id, token: s.body.token });
  paidAmount = 320000;
  const evt = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_TEST1", order_id: "order_TEST1" } } } });
  const bad = await handleWebhook(new Request("https://x", { method: "POST", body: evt, headers: { "x-razorpay-signature": "00" } }), d);
  assertEquals(bad.status, 401);
  const good = await handleWebhook(new Request("https://x", { method: "POST", body: evt, headers: { "x-razorpay-signature": await hmacSha256Hex("whsec", evt) } }), d);
  assertEquals(good.status, 200);
  assertEquals(db.rows[0].status, "paid");
});

Deno.test("name matching and age parsing", () => {
  assert(namesMatch("Rohan Patil", "ROHAN SURESH PATIL"));
  assert(namesMatch("rohan", "Rohan Patil"));
  assert(!namesMatch("Amit Shah", "Rohan Patil"));
  const now = new Date("2026-12-27T00:00:00Z");
  assertEquals(ageFrom("27-12-2008", undefined, now), 18);
  assertEquals(ageFrom("28-12-2008", undefined, now), 17);
  assertEquals(ageFrom("1995-02-02", undefined, now), 31);
});

Deno.test("allowed origins: several site addresses, comma-separated", async () => {
  const d = { ...deps(memDb()), env: (k: string) => k === "ALLOWED_ORIGIN" ? "https://0xkrishnac7.github.io, https://gamingrentals.wagmitribe.xyz/" : "" } as any;
  const ask = (o: string) => handle(new Request("https://x/rental", { method: "OPTIONS", headers: { origin: o } }), d);
  assertEquals((await ask("https://gamingrentals.wagmitribe.xyz")).headers.get("access-control-allow-origin"), "https://gamingrentals.wagmitribe.xyz");
  assertEquals((await ask("https://0xkrishnac7.github.io")).headers.get("access-control-allow-origin"), "https://0xkrishnac7.github.io");
  assertEquals((await ask("https://evil.example")).headers.get("access-control-allow-origin"), "https://0xkrishnac7.github.io");
});

Deno.test("UPI mode: QR details, screenshot upload, PS5 held until staff confirm", async () => {
  const db = memDb();
  const notified: string[] = [];
  const d = { ...deps(db), env: (k: string) => k === "PAYMENT_MODE" ? "" : SECRETS[k], notify: async (r: any) => { notified.push(r.ref); } };
  const p = await post(d, { action: "plans" });
  assertEquals(p.body.payment.mode, "upi"); assertEquals(p.body.payment.upi_id, "Q005748020@ybl");
  const s = await post(d, await startBody());
  assertEquals(s.status, 200, JSON.stringify(s.body));
  const { id, token } = s.body;
  assertEquals((await post(d, { action: "create_order", id, token })).status, 400); // Razorpay is off
  // Can't send a screenshot that isn't a photo
  assertEquals((await post(d, { action: "submit_payment", id, token, screenshot: "abc" })).status, 400);
  const u = await post(d, { action: "upi_start", id, token });
  assertEquals(u.status, 200, JSON.stringify(u.body));
  assertEquals(u.body.amount, 5350);
  assert(u.body.upi_link.startsWith("upi://pay?pa=Q005748020%40ybl&pn=WAGMI%20Gaming&am=5350.00&cu=INR&tn=PS5%20rental%20WG-"));
  assertEquals(db.rows[0].status, "payment_pending");
  const sub = await post(d, { action: "submit_payment", id, token, screenshot: fakeJpeg() });
  assertEquals(sub.status, 200, JSON.stringify(sub.body));
  assertEquals(sub.body.payment_submitted, true); assertEquals(sub.body.paid, false); assertEquals(sub.body.id_verified, true);
  const row = db.rows[0];
  assertEquals(row.status, "payment_submitted"); assertEquals(row.payment_proof_path, `${row.ref}/payment.jpg`);
  assert(docs.has(`${row.ref}/payment.jpg`)); assertEquals(row.total_inr, 5350);
  // The PS5 stays held while staff check the screenshot
  assertEquals(await db.countOverlapping(row.start_at, row.end_at), 1);
  // Re-sending a screenshot is fine; staff mark it paid in Supabase
  assertEquals((await post(d, { action: "submit_payment", id, token, screenshot: fakeJpeg() })).status, 200);
  assertEquals(notified, [row.ref], "team alerted once per booking");
  row.status = "paid";
  const st = await post(d, { action: "status", id, token });
  assertEquals(st.body.paid, true);
});

Deno.test("12 Hours is same-day: full 12h before noon, otherwise back by midnight IST", () => {
  const ist = (d: string) => new Date(d + "+05:30");
  // 9 AM pick-up: full 12 hours, back 9 PM
  assertEquals(rentalEnd(12, ist("2027-01-05T09:00:00")).toISOString(), ist("2027-01-05T21:00:00").toISOString());
  // 11:45 AM: 11:45 PM, still the same day
  assertEquals(rentalEnd(12, ist("2027-01-05T11:45:00")).toISOString(), ist("2027-01-05T23:45:00").toISOString());
  // Noon or later: back by 12 AM that night
  assertEquals(rentalEnd(12, ist("2027-01-05T12:00:00")).toISOString(), ist("2027-01-06T00:00:00").toISOString());
  assertEquals(rentalEnd(12, ist("2027-01-05T18:30:00")).toISOString(), ist("2027-01-06T00:00:00").toISOString());
  // Longer plans keep their full hours
  assertEquals(rentalEnd(24, ist("2027-01-05T18:30:00")).toISOString(), ist("2027-01-06T18:30:00").toISOString());
});

Deno.test("manual ID fallback (default on): unreadable or unverified QR still books, as MANUAL_REVIEW; under 18 still refused", async () => {
  const db = memDb(); const d = deps(db);
  const none = await post(d, await startBody({ qr: "", address: "Flat 9, Somewhere Else Road, Kharadi, Pune", pincode: "411014" }));
  assertEquals(none.status, 200, JSON.stringify(none.body));
  assertEquals(db.rows[0].kyc_status, "MANUAL_REVIEW");
  assert(String(db.rows[0].staff_notes).includes("check the Aadhaar photos"));
  assertEquals(db.rows[0].id_name, null);
  const forged = await post(d, await startBody({ phone: "9876500001", qr: await makeQr(adult, forger.privateKey) }));
  assertEquals(forged.status, 200);
  assertEquals(db.rows[1].kyc_status, "MANUAL_REVIEW");
  const kid = await post(d, await startBody({ phone: "9876500002" }, { ...adult, dob: "10-05-2010" }));
  assertEquals(kid.status, 400); assert(kid.body.error.includes("18"));
  const ok = await post(d, await startBody({ phone: "9876500003" }));
  assertEquals(ok.status, 200); assertEquals(db.rows.at(-1)!.kyc_status, "QR_VERIFIED");
});

Deno.test("Aadhaar QR formats: V5 (2026 cards, masked mobile + extra fields) and future versions are read and verified", async () => {
  const { parseSecureQr, verifyUidaiSignature, qrDiagnostics } = await import("../supabase/functions/_shared/aadhaarQr.ts");
  for (const version of ["V2", "V5", "V7"] as const) {
    const digits = await makeQr({ ...adult, version }, privateKey);
    const q = await parseSecureQr(digits);
    assertEquals(q.version, version);
    assertEquals(q.mobileLastFour, adult.mobile!.slice(-4), version);
    assertEquals(q.pincode, "411060", version);
    assert(await verifyUidaiSignature(q, [TEST_KEY]), version);
    const diag = await qrDiagnostics(digits);
    assertEquals([diag.gzip, diag.version], [true, version]);
    // and the whole booking goes through with automatic verification
    const db = memDb(); const d = deps(db);
    const r = await post(d, await startBody({ qr: digits }));
    assertEquals(r.status, 200, `${version}: ${JSON.stringify(r.body)}`);
    assertEquals(db.rows[0].kyc_status, "QR_VERIFIED", version);
    assertEquals(db.rows[0].id_phone_match, true, version);
  }
  assertEquals((await qrDiagnostics("123")).gzip, false);
});

Deno.test("refused bookings are logged (no Aadhaar content) and a stuck customer alerts the team once", async () => {
  const { issueHandler } = await import("../supabase/functions/_shared/issues.ts");
  const rows: any[] = []; const alerts: string[] = [];
  const store = {
    async add(r: any) { rows.push({ ...r, id: rows.length + 1, alerted: false, at: Date.now() }); return rows.length; },
    async recent(phone: string) { return rows.filter((r) => r.phone === phone); },
    async markAlerted(id: number) { rows[id - 1].alerted = true; },
  };
  const onIssue = issueHandler(store, async (h) => { alerts.push(h); });
  const d = { ...deps(memDb()), env: (k: string) => k === "KYC_MANUAL_FALLBACK" ? "off" : SECRETS[k], onIssue };
  for (let i = 0; i < 3; i++) await post(d, await startBody({ qr: await makeQr(adult, (await testKeyPair()).privateKey) }));
  assertEquals(rows.length, 3);
  assertEquals(rows[0].phone, "9822012345"); assertEquals(rows[0].qr_version, "V2"); assert(rows[0].reason.includes("genuine"));
  assert(!JSON.stringify(rows).includes("Rohan Patil\\u00ff"), "no QR content stored");
  assertEquals(alerts.length, 1, "one alert for the 2nd refusal, not again for the 3rd");
  assert(alerts[0].includes("Customer stuck") && alerts[0].includes("98220") && alerts[0].includes("genuine"));
  // a normal booking logs nothing
  const ok = await post({ ...deps(memDb()), onIssue }, await startBody({ phone: "9876500009" }));
  assertEquals(ok.status, 200); assertEquals(rows.length, 3);
});
