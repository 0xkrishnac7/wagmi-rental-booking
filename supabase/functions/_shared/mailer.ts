// Booking emails to customers, sent from WAGMI's Gmail (wagmigaminglounge@gmail.com) through Gmail's
// SMTP server with an App Password (secret GMAIL_APP_PASSWORD). Without that secret, no email is sent.
//   received  → after the customer uploads the payment screenshot
//   confirmed → when the team taps "Mark paid" in Telegram (or a Razorpay payment succeeds)
//   cancelled → when the team taps "Cancel" in Telegram
// An email that fails never blocks a booking; the Telegram message says whether it went.
import { getPlan } from "./pricing.ts";

export type Env = (k: string) => string | undefined;
export type Row = Record<string, any>;
export type MailKind = "received" | "confirmed" | "cancelled";
export type MailResult = "sent" | "no_email" | "off" | "failed";

export const GMAIL_DEFAULT = "wagmigaminglounge@gmail.com";
const SITE = "https://gamingrental.wagmitribe.xyz";
const PHONE = "+91 92723 99298";
const WA = "https://wa.me/919272399298";
const SHOP = "WAGMI Gaming, 1st Floor, Evolve Squash Court, Bhintade Nagar, Bellagio, Undri, Pune 411060";
const MAP = "https://maps.google.com/?q=WAGMI+Gaming+Evolve+Squash+Court+Undri+Pune";

// ---------- the emails ----------

const inr = (n: unknown) => "₹" + Number(n ?? 0).toLocaleString("en-IN");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
export function when(iso: string): string {
  const d = new Date(iso);
  if ((d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440 === 0) {   // midnight: say it's that night
    return new Date(d.getTime() - 60_000).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }) + ", 12 midnight";
  }
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
}

export interface Attachment { filename: string; contentType: string; data: Uint8Array }
export interface Mail { subject: string; text: string; html: string; replyTo?: string; attachments?: Attachment[] }

export function bookingEmail(b: Row, kind: MailKind): Mail {
  const first = String(b.id_name || b.customer_name || "").trim().split(/\s+/)[0] || "there";
  const plan = getPlan(b.plan_id);
  const planLabel = plan?.label ?? String(b.plan_id ?? "");
  const delivered = b.handover === "deliver" || b.handover === "both";
  const collected = b.handover === "collect" || b.handover === "both";
  const ctrl = Number(b.extra_controllers ?? 0);
  const rows: [string, string][] = [
    ["Booking code", b.ref],
    ["Plan", planLabel],
    ["Starts", when(b.start_at)],
    ["Return by", when(b.end_at)],
    ["Pick-up", delivered ? `We deliver to your address: ${b.address ?? ""} ${b.pincode ?? ""}`.trim() : `You pick up at ${SHOP}`],
    ["Return", collected ? "We collect it from your address" : "You drop it back at WAGMI Gaming"],
    ...(b.extra_games_note ? [["Games", String(b.extra_games_note)] as [string, string]] : []),
    ...(ctrl ? [["Extra controllers", String(ctrl)] as [string, string]] : []),
    ["Total paid", `${inr(b.total_inr)} (includes ${inr(b.deposit_inr)} refundable deposit)`],
  ];

  let subject: string, intro: string[], after: string[];
  if (kind === "received") {
    subject = `We got your PS5 booking ${b.ref}: checking your payment`;
    intro = [
      `Hi ${first},`,
      `Thanks for booking a PS5 with WAGMI Gaming. We've got your booking and your payment screenshot for ${inr(b.total_inr)}.`,
      `We're checking the payment now. You'll get another email (and a WhatsApp) as soon as your booking is confirmed, usually within 2 hours. Your PS5 is held for you meanwhile.`,
    ];
    after = [];
  } else if (kind === "confirmed") {
    subject = `Your PS5 rental ${b.ref} is confirmed ✅`;
    intro = [`Hi ${first},`, `Your payment is received and your PS5 rental is confirmed. Here are the details.`];
    after = [
      delivered
        ? `Delivery: we'll bring the PS5 at your start time and call you before we arrive. Please keep your original Aadhaar ready.`
        : `Pick-up: come to ${SHOP} at your start time with your original Aadhaar. Can't come yourself? You can book a Porter to collect it (you book and pay Porter directly).`,
      `Within 1 hour of getting the PS5, send us photos and a short video of the console, controllers and cables working, with your booking code, on WhatsApp ${PHONE}. Report any scratch, dent, missing item or fault in that message: anything not reported within 1 hour is treated as having happened during your rental.`,
      ...(plan && plan.hours <= 12 ? [`12 Hours is a same-day rental: the PS5 must be back by ${when(b.end_at)}.`] : []),
      `Your ${inr(b.deposit_inr)} deposit is refunded after we check everything on return, as set out in our refund policy.`,
    ];
  } else {
    subject = `Your PS5 booking ${b.ref} was cancelled`;
    intro = [
      `Hi ${first},`,
      `Your PS5 booking ${b.ref} has been cancelled, because we couldn't confirm the payment for it.`,
      `If you did pay, please reply to this email or WhatsApp us on ${PHONE} with your UPI transaction ID, and we'll sort it out straight away.`,
    ];
    after = [];
  }
  const showTable = kind !== "cancelled";
  const links = [`Terms: ${SITE}/terms.html`, `Refund policy: ${SITE}/refund.html`];
  const sign = [`Questions? Reply to this email or call/WhatsApp ${PHONE}.`, `Team WAGMI Gaming, Undri, Pune 🎮`];

  const text = [
    ...intro, "",
    ...(showTable ? rows.map(([k, v]) => `${k}: ${v}`) : []), ...(showTable ? [""] : []),
    ...after.flatMap((l) => [l, ""]),
    ...(kind === "confirmed" ? [`Map: ${MAP}`, ...links, ""] : []),
    ...sign,
  ].join("\n").replace(/\n{3,}/g, "\n\n");

  const p = (s: string) => `<p style="margin:0 0 14px">${esc(s)}</p>`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f1f1;font-family:Arial,Helvetica,sans-serif;color:#1b1111">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1f1;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
<tr><td style="background:#b3151b;color:#fff;padding:18px 24px;font-size:20px;font-weight:bold">WAGMI Gaming · PS5 rental</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.5">
${intro.map(p).join("\n")}
${showTable ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:4px 0 18px;font-size:14px">
${rows.map(([k, v]) => `<tr><td style="padding:7px 10px 7px 0;color:#6b5a5a;border-bottom:1px solid #eee;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid #eee;font-weight:${k === "Booking code" || k === "Total paid" ? "bold" : "normal"}">${esc(v)}</td></tr>`).join("\n")}
</table>` : ""}
${after.map(p).join("\n")}
${kind === "confirmed" ? `<p style="margin:0 0 14px"><a href="${MAP}" style="color:#b3151b">Map to WAGMI Gaming</a> · <a href="${SITE}/terms.html" style="color:#b3151b">Terms</a> · <a href="${SITE}/refund.html" style="color:#b3151b">Refund policy</a></p>` : ""}
<p style="margin:18px 0 0;color:#6b5a5a">Questions? Reply to this email or <a href="${WA}" style="color:#b3151b">WhatsApp ${PHONE}</a>.<br>Team WAGMI Gaming, Undri, Pune 🎮</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

// ---------- sending (Gmail SMTP, port 465, TLS) ----------

export interface SmtpConn { write(p: Uint8Array): Promise<number>; read(p: Uint8Array): Promise<number | null>; close(): void }
export type Connect = (host: string, port: number) => Promise<SmtpConn>;
const denoConnect: Connect = (hostname, port) => Deno.connectTls({ hostname, port });

const b64Bytes = (u: Uint8Array) => { let bin = ""; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(bin); };
const b64 = (s: string) => b64Bytes(new TextEncoder().encode(s));
const lines76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");
const b64Lines = (s: string) => lines76(b64(s));
const hdr = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const clean = (s: string) => String(s).replace(/[\r\n<>]/g, "").trim();

export function buildMessage(from: string, fromName: string, to: string, m: Mail, now = new Date()): string {
  const boundary = "wagmi-" + crypto.randomUUID();
  const mixed = m.attachments?.length ? "wagmi-mix-" + crypto.randomUUID() : null;
  const head = [
    `From: ${hdr(fromName)} <${clean(from)}>`,
    `To: <${clean(to)}>`,
    `Reply-To: <${clean(m.replyTo || from)}>`,
    `Subject: ${hdr(m.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@wagmitribe.xyz>`,
    `MIME-Version: 1.0`,
  ];
  const body = alternative(boundary, m);
  if (!mixed) return [...head, `Content-Type: multipart/alternative; boundary="${boundary}"`, ``, ...body].join("\r\n");
  return [
    ...head, `Content-Type: multipart/mixed; boundary="${mixed}"`, ``,
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${boundary}"`, ``, ...body,
    ...m.attachments!.flatMap((a) => [
      `--${mixed}`,
      `Content-Type: ${clean(a.contentType)}; name="${clean(a.filename).replace(/"/g, "")}"`,
      `Content-Disposition: attachment; filename="${clean(a.filename).replace(/"/g, "")}"`,
      `Content-Transfer-Encoding: base64`, ``, lines76(b64Bytes(a.data)),
    ]),
    `--${mixed}--`, ``,
  ].join("\r\n");
}

function alternative(boundary: string, m: Mail): string[] {
  return [
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    b64Lines(m.text),
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    b64Lines(m.html),
    `--${boundary}--`,
    ``,
  ];
}

export async function smtpSend(opts: { user: string; pass: string; to: string; fromName: string; mail: Mail }, connect: Connect = denoConnect) {
  const conn = await connect("smtp.gmail.com", 465);
  const enc = new TextEncoder(), dec = new TextDecoder();
  let buf = "";
  const reply = async (): Promise<string> => {
    for (;;) {
      const lines = buf.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) { const out = lines.slice(0, i + 1).join("\n"); buf = lines.slice(i + 1).join("\r\n"); return out; }
      }
      const chunk = new Uint8Array(4096);
      const n = await conn.read(chunk);
      if (n === null) throw new Error("smtp: connection closed");
      buf += dec.decode(chunk.subarray(0, n));
    }
  };
  const expect = async (code: string, what: string) => {
    const r = await reply();
    if (!r.startsWith(code)) throw new Error(`smtp ${what}: ${r.split("\n").pop()?.slice(0, 120)}`);
  };
  const send = async (line: string) => { await conn.write(enc.encode(line + "\r\n")); };
  try {
    await expect("220", "greeting");
    await send("EHLO wagmitribe.xyz"); await expect("250", "ehlo");
    await send("AUTH PLAIN " + b64(`\0${opts.user}\0${opts.pass}`)); await expect("235", "login");
    await send(`MAIL FROM:<${clean(opts.user)}>`); await expect("250", "from");
    await send(`RCPT TO:<${clean(opts.to)}>`); await expect("250", "to");
    await send("DATA"); await expect("354", "data");
    const body = buildMessage(opts.user, opts.fromName, opts.to, opts.mail).replace(/\r\n\./g, "\r\n..");
    await conn.write(enc.encode(body + "\r\n.\r\n")); await expect("250", "send");
    await send("QUIT");
  } finally {
    try { conn.close(); } catch { /* already closed */ }
  }
}

// ---------- the team's copy of each new booking ----------

export function teamBookingEmail(b: Row, att?: Attachment | Attachment[] | null): Mail {
  const atts = (Array.isArray(att) ? att : att ? [att] : []).filter(Boolean);
  const shot = atts.find((a) => a.filename.includes("payment")) ?? null;
  const manual = b.kyc_status === "MANUAL_REVIEW";
  const plan = getPlan(b.plan_id)?.label ?? String(b.plan_id ?? "");
  const name = String(b.id_name || b.customer_name || "");
  const handover: Record<string, string> = { self: "Self pick-up and drop", deliver: "We deliver, they drop", collect: "They pick up, we collect", both: "Delivery + collection" };
  const p = String(b.phone ?? "").replace(/\D/g, "").slice(-10);
  const rows: [string, string][] = [
    ["Booking code", b.ref], ["Plan", plan], ["Starts", when(b.start_at)], ["Return by", when(b.end_at)],
    ["Handover", handover[b.handover ?? "self"] ?? String(b.handover)],
    ["Name", name], ["Phone", p ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : "-"], ["Email", String(b.email ?? "-")],
    ["Address", `${b.address ?? ""} ${b.pincode ?? ""}`.trim() || "-"],
    ["Aadhaar", manual ? "⚠️ NOT auto-verified: check the attached Aadhaar photos by hand before handover" : b.id_name_match === false ? "Verified, but the name differs from the one typed" : "Verified"],
    ["Address check", manual ? (b.address_proof_path ? "Address proof uploaded: compare with the Aadhaar" : "Compare the typed address with the Aadhaar") : b.id_address_match ? "Matches Aadhaar" : b.address_proof_match ? `Address proof matches (${b.address_proof_score ?? "?"}%)` : "Check the address proof"],
    ["Games", String(b.extra_games_note || "-")],
    ["Extra controllers", String(b.extra_controllers ?? 0)],
    ["Total", `${inr(b.total_inr)} (includes ${inr(b.deposit_inr)} deposit)`],
  ];
  const subject = `New PS5 booking ${b.ref} · ${inr(b.total_inr)} · ${name || "customer"}: confirm payment${manual ? " + CHECK ID" : ""}`;
  const lead = `A new PS5 rental booking came in. Check the ${inr(b.total_inr)} payment in PhonePe Business${shot ? " (screenshot attached)" : ""}, then tap ✅ Mark paid in the Telegram group. That sends the customer their confirmation.`;
  const text = [lead, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", "Reply to this email to write to the customer."].join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1b1111;font-size:14px;line-height:1.5">
<p style="margin:0 0 12px">${esc(lead)}</p>
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:5px 14px 5px 0;color:#6b5a5a;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:5px 0;${k === "Booking code" || k === "Total" ? "font-weight:bold" : ""}">${esc(v)}</td></tr>`).join("\n")}
</table>
<p style="margin:14px 0 0;color:#6b5a5a">Reply to this email to write to the customer.</p></body></html>`;
  const okReply = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(String(b.email ?? ""));
  return { subject, text, html, replyTo: okReply ? String(b.email) : undefined, attachments: atts.length ? atts : undefined };
}

/** Emails the team (TEAM_EMAIL, default WAGMI's Gmail) each new booking with the payment screenshot. */
export function teamMailer(env: Env, connect?: Connect): ((row: Row, att?: Attachment | Attachment[] | null) => Promise<MailResult>) | undefined {
  const pass = (env("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  if (!pass) return undefined;
  const user = env("GMAIL_USER") || GMAIL_DEFAULT;
  const to = env("TEAM_EMAIL") || user;
  return async (row, att) => {
    try {
      await smtpSend({ user, pass, to, fromName: "WAGMI Rental Bookings", mail: teamBookingEmail(row, att) }, connect);
      return "sent";
    } catch (e) {
      console.error("team mail", row.ref, (e as Error).message);
      return "failed";
    }
  };
}

/** The customer mailer, or undefined if the Gmail App Password isn't set yet. */
export function customerMailer(env: Env, connect?: Connect): ((row: Row, kind: MailKind) => Promise<MailResult>) | undefined {
  const pass = (env("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  if (!pass) return undefined;
  const user = env("GMAIL_USER") || GMAIL_DEFAULT;
  return async (row, kind) => {
    const to = String(row.email ?? "").trim();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(to)) return "no_email";
    try {
      await smtpSend({ user, pass, to, fromName: "WAGMI Gaming", mail: bookingEmail(row, kind) }, connect);
      return "sent";
    } catch (e) {
      console.error("mail", kind, row.ref, (e as Error).message);
      return "failed";
    }
  };
}
