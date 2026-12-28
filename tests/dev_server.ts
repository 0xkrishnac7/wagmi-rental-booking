// Local test server: serves the page + the real booking API, with an in-memory database
// and FAKE DigiLocker / Razorpay. For testing only. Run: deno run -A tests/dev_server.ts
import { handle } from "../supabase/functions/_shared/app.ts";
import { CashfreeDigiLocker, Razorpay } from "../supabase/functions/_shared/providers.ts";
import { hmacSha256Hex } from "../supabase/functions/_shared/crypto.ts";
import type { Booking, Db } from "../supabase/functions/_shared/db.ts";

const PORT = 8787, ORIGIN = `http://localhost:${PORT}`;
const S: Record<string, string> = {
  RAZORPAY_KEY_ID: "rzp_test_LOCAL", RAZORPAY_KEY_SECRET: "local_secret", CASHFREE_CLIENT_ID: "x",
  CASHFREE_CLIENT_SECRET: "y", SITE_URL: ORIGIN + "/",
};
const env = (k: string) => S[k];
const rows: Booking[] = [];
const settings = { rental_units: "1", require_pan: "false", kyc_daily_cap: "40", bookings_open: "true" };
const db: Db = {
  async insert(r) { const b = { id: crypto.randomUUID(), kyc_attempts: 0, created_at: new Date().toISOString(), ...r } as Booking; rows.push(b); return { ...b }; },
  async get(id) { const b = rows.find((x) => x.id === id); return b ? { ...b } : null; },
  async getByOrder(o) { const b = rows.find((x) => x.razorpay_order_id === o); return b ? { ...b } : null; },
  async update(id, p) { const b = rows.find((x) => x.id === id)!; Object.assign(b, p); return { ...b }; },
  async countOverlapping(st, en, ex) { return rows.filter((b) => b.id !== ex && b.start_at < en && b.end_at > st && ["paid", "active"].includes(b.status)).length; },
  async countByPhoneSince() { return 0; },
  async countKycSince() { return 0; },
  async settings() { return settings; },
};
const consented = new Set<string>();
const payments = new Map<string, { order_id: string; amount: number }>();
let n = 0;
const fake: typeof fetch = async (input, init) => {
  const url = String(input), m = init?.method ?? "GET";
  const j = (o: unknown) => new Response(JSON.stringify(o));
  if (url.endsWith("/verification/digilocker") && m === "POST") {
    const b = JSON.parse(String(init!.body));
    return j({ reference_id: 1, status: "PENDING", url: `${ORIGIN}/fake-digilocker?vid=${b.verification_id}&r=${encodeURIComponent(b.redirect_url)}` });
  }
  if (url.includes("/document/AADHAAR")) return j({ status: "SUCCESS", name: "Rohan Patil", dob: "02-02-1995", gender: "M", split_address: { house: "B-402", street: "Bhintade Nagar", vtc: "Undri", dist: "Pune", state: "Maharashtra", pincode: "411060" } });
  if (url.includes("/document/PAN")) return j({ status: "SUCCESS", pan: "ABCDE1234F", name_pan_card: "ROHAN PATIL" });
  if (url.includes("/verification/digilocker?")) {
    const vid = new URL(url).searchParams.get("verification_id")!;
    return j({ status: consented.has(vid) ? "AUTHENTICATED" : "PENDING", document_consent: ["AADHAAR", "PAN"] });
  }
  if (url.endsWith("/v1/orders")) { const b = JSON.parse(String(init!.body)); return j({ id: `order_LOCAL${++n}`, amount: b.amount }); }
  const pm = url.match(/\/v1\/payments\/([^/]+)$/);
  if (pm) { const p = payments.get(pm[1])!; return j({ id: pm[1], status: "captured", currency: "INR", ...p }); }
  return new Response("{}", { status: 404 });
};
const deps = { db, env, razorpay: new Razorpay(env, fake), kyc: new CashfreeDigiLocker(env, fake) };

const FAKE_CHECKOUT = `window.Razorpay=function(o){this.o=o;this.h={}};
Razorpay.prototype.on=function(e,f){this.h[e]=f};
Razorpay.prototype.open=async function(){const r=await fetch('/fake-pay?order='+this.o.order_id+'&amount='+this.o.amount).then(r=>r.json());
document.title='PAID';setTimeout(()=>this.o.handler(r),300)};`;

Deno.serve({ port: PORT }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/api") return handle(req, deps);
  if (u.pathname === "/fake-digilocker") {
    consented.add(u.searchParams.get("vid")!);
    return new Response(`<body style="font:20px sans-serif;background:#eef;padding:40px">FAKE DigiLocker: shared Aadhaar + PAN<script>setTimeout(()=>location.href=${JSON.stringify(u.searchParams.get("r"))},400)</script>`, { headers: { "content-type": "text/html" } });
  }
  if (u.pathname === "/fake-checkout.js") return new Response(FAKE_CHECKOUT, { headers: { "content-type": "text/javascript" } });
  if (u.pathname === "/fake-pay") {
    const order = u.searchParams.get("order")!, id = `pay_LOCAL${++n}`;
    payments.set(id, { order_id: order, amount: Number(u.searchParams.get("amount")) });
    return Response.json({ razorpay_order_id: order, razorpay_payment_id: id, razorpay_signature: await hmacSha256Hex(S.RAZORPAY_KEY_SECRET, `${order}|${id}`) });
  }
  if (u.pathname === "/rows") return Response.json(rows);
  const file = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
  try {
    let body: string | Uint8Array = await Deno.readFile(new URL(`../web/${file}`, import.meta.url));
    if (file === "index.html") body = new TextDecoder().decode(body).replace(/window\.WAGMI_API = "[^"]*"/, 'window.WAGMI_API = "/api"').replace("https://checkout.razorpay.com/v1/checkout.js", "/fake-checkout.js");
    return new Response(body, { headers: { "content-type": file.endsWith(".html") ? "text/html" : (file.endsWith(".ttf") ? "font/ttf" : "image/png") } });
  } catch { return new Response("not found", { status: 404 }); }
});
