// Local test server: serves the page + the real booking API, with an in-memory database
// FAKE Razorpay and test-signed Aadhaar QRs. For testing only. Run: deno run -A tests/dev_server.ts
import { handle } from "../supabase/functions/_shared/app.ts";
import { Razorpay } from "../supabase/functions/_shared/providers.ts";
import { makeQr, testKeyPair } from "./qr_fixture.ts";
import { hmacSha256Hex } from "../supabase/functions/_shared/crypto.ts";
import type { Booking, Db } from "../supabase/functions/_shared/db.ts";

const PORT = 8787, ORIGIN = `http://localhost:${PORT}`;
const S: Record<string, string> = {
  RAZORPAY_KEY_ID: "rzp_test_LOCAL", RAZORPAY_KEY_SECRET: "local_secret", SITE_URL: ORIGIN + "/",
};
const env = (k: string) => k === "KYC_MANUAL_FALLBACK" ? Deno.env.get("KYC_MANUAL_FALLBACK") : S[k];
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
  async uploadDoc(path, bytes) { docs.set(path, bytes.length); },
};
const docs = new Map<string, number>();
const payments = new Map<string, { order_id: string; amount: number }>();
let n = 0;
const fake: typeof fetch = async (input, init) => {
  const url = String(input);
  const j = (o: unknown) => new Response(JSON.stringify(o));
  if (url.endsWith("/v1/orders")) { const b = JSON.parse(String(init!.body)); return j({ id: `order_LOCAL${++n}`, amount: b.amount }); }
  const pm = url.match(/\/v1\/payments\/([^/]+)$/);
  if (pm) { const p = payments.get(pm[1])!; return j({ id: pm[1], status: "captured", currency: "INR", ...p }); }
  return new Response("{}", { status: 404 });
};
// Test QRs (signed with a throwaway test key that only this local server trusts)
const tk = await testKeyPair(), forger = await testKeyPair();
await Deno.writeTextFile("/tmp/qr_good.txt", await makeQr({ version: "V2", name: "Rohan Patil", dob: "02-02-1995", mobile: "9822012345", photoBytes: 1800 }, tk.privateKey));
await Deno.writeTextFile("/tmp/qr_forged.txt", await makeQr({ version: "V2", name: "Rohan Patil", dob: "02-02-1995", mobile: "9822012345", photoBytes: 1800 }, forger.privateKey));
const deps = { db, env, razorpay: new Razorpay(env, fake), uidaiKeys: [tk.key] };

const FAKE_CHECKOUT = `window.Razorpay=function(o){this.o=o;this.h={}};
Razorpay.prototype.on=function(e,f){this.h[e]=f};
Razorpay.prototype.open=async function(){const r=await fetch('/fake-pay?order='+this.o.order_id+'&amount='+this.o.amount).then(r=>r.json());
document.title='PAID';setTimeout(()=>this.o.handler(r),300)};`;

Deno.serve({ port: PORT }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/api") return handle(req, deps);
  if (u.pathname === "/fake-checkout.js") return new Response(FAKE_CHECKOUT, { headers: { "content-type": "text/javascript" } });
  if (u.pathname === "/fake-pay") {
    const order = u.searchParams.get("order")!, id = `pay_LOCAL${++n}`;
    payments.set(id, { order_id: order, amount: Number(u.searchParams.get("amount")) });
    return Response.json({ razorpay_order_id: order, razorpay_payment_id: id, razorpay_signature: await hmacSha256Hex(S.RAZORPAY_KEY_SECRET, `${order}|${id}`) });
  }
  if (u.pathname === "/rows") return Response.json(rows);
  if (u.pathname === "/docs") return Response.json(Object.fromEntries(docs));
  const file = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
  try {
    let body: string | Uint8Array = await Deno.readFile(new URL(`../web/${file}`, import.meta.url));
    if (file === "index.html") body = new TextDecoder().decode(body).replace(/window\.WAGMI_API = "[^"]*"/, 'window.WAGMI_API = "/api"').replace("https://checkout.razorpay.com/v1/checkout.js", "/fake-checkout.js");
    return new Response(body as BodyInit, { headers: { "content-type": ({ html: "text/html", ttf: "font/ttf", js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm" } as Record<string, string>)[file.split(".").pop()!] ?? "image/png" } });
  } catch { return new Response("not found", { status: 404 }); }
});
