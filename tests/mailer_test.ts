import { ok as assert, deepStrictEqual as assertEquals } from "node:assert";
import { bookingEmail, buildMessage, customerMailer, smtpSend, type Connect } from "../supabase/functions/_shared/mailer.ts";
import { handleTgUpdate } from "../supabase/functions/_shared/telegram.ts";

const booking = {
  ref: "WG-AB12C", plan_id: "1w", handover: "both", status: "payment_submitted",
  start_at: "2027-01-05T05:30:00Z", end_at: "2027-01-12T05:30:00Z",
  customer_name: "Rohan Patil", id_name: "Rohan Patil", email: "rohan@example.com", phone: "9822012345",
  address: "B-402, Bellagio, Undri, Pune", pincode: "411060",
  extra_games_note: "GTA VI (free), Tekken 8 (+₹300)", extra_controllers: 1, total_inr: 6900, deposit_inr: 2000,
};

/** A pretend Gmail server: answers like smtp.gmail.com and records what we sent. */
function fakeGmail(opts: { badLogin?: boolean } = {}) {
  const sent: string[] = [];
  let pending: string[] = ["220 smtp.gmail.com ESMTP ready"], data = false, body = "";
  const enc = new TextEncoder(), dec = new TextDecoder();
  const connect: Connect = async (host, port) => {
    assertEquals([host, port], ["smtp.gmail.com", 465]);
    return {
      async write(p) {
        const s = dec.decode(p);
        if (data) {
          body += s;
          if (body.endsWith("\r\n.\r\n")) { data = false; sent.push(body); pending.push("250 2.0.0 OK queued"); }
          return p.length;
        }
        for (const line of s.split("\r\n").filter(Boolean)) {
          sent.push(line);
          if (line.startsWith("EHLO")) pending.push("250-smtp.gmail.com at your service", "250 AUTH LOGIN PLAIN");
          else if (line.startsWith("AUTH PLAIN")) pending.push(opts.badLogin ? "535 5.7.8 Username and Password not accepted" : "235 2.7.0 Accepted");
          else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO")) pending.push("250 2.1.0 OK");
          else if (line === "DATA") { pending.push("354 Go ahead"); data = true; }
          else if (line === "QUIT") pending.push("221 bye");
        }
        return p.length;
      },
      async read(p) {
        if (!pending.length) return null;
        const out = enc.encode(pending.join("\r\n") + "\r\n"); pending = [];
        p.set(out); return out.length;
      },
      close() {},
    };
  };
  return { connect, sent };
}
const env = (pass?: string) => (k: string) => ({ GMAIL_APP_PASSWORD: pass } as Record<string, string | undefined>)[k];

Deno.test("emails say the right things", () => {
  const r = bookingEmail(booking, "received");
  assert(r.subject.includes("WG-AB12C") && r.text.includes("₹6,900") && r.text.includes("within 2 hours"));
  const c = bookingEmail(booking, "confirmed");
  assert(c.subject.includes("confirmed"));
  for (const s of ["Hi Rohan", "1 Week", "Tuesday, 5 January", "We deliver to your address", "We collect it", "Tekken 8", "₹2,000 refundable deposit", "1 hour", "Aadhaar", "refund"]) assert(c.text.includes(s), s);
  assert(!c.text.includes("same-day"));
  // 12 Hours, self pick-up, ends at midnight
  const h = bookingEmail({ ...booking, plan_id: "12h", handover: "self", end_at: "2027-01-05T18:30:00Z" }, "confirmed");
  assert(h.text.includes("Evolve Squash Court") && h.text.includes("Porter") && h.text.includes("Tuesday, 5 January, 12 midnight") && h.text.includes("same-day"));
  const x = bookingEmail(booking, "cancelled");
  assert(x.subject.includes("cancelled") && x.text.includes("transaction ID") && !x.text.includes("Total paid"));
  // names can't inject HTML
  assert(!bookingEmail({ ...booking, id_name: "<script>x</script>" }, "confirmed").html.includes("<script>"));
});

Deno.test("MIME message: UTF-8 subject, text + HTML, no header injection", () => {
  const m = buildMessage("wagmigaminglounge@gmail.com", "WAGMI Gaming", "evil@x.com\r\nBcc: a@b.com", bookingEmail(booking, "confirmed"));
  assert(m.includes("From: WAGMI Gaming <wagmigaminglounge@gmail.com>"));
  assert(m.includes("Subject: =?UTF-8?B?"));
  assert(m.includes("text/plain; charset=UTF-8") && m.includes("text/html; charset=UTF-8"));
  assert(!/\r\nBcc:/i.test(m));
});

Deno.test("sends through Gmail SMTP with the app password", async () => {
  const g = fakeGmail();
  const mail = customerMailer(env("abcd efgh ijkl mnop"), g.connect)!;
  assertEquals(await mail(booking, "confirmed"), "sent");
  assertEquals(g.sent[0], "EHLO wagmitribe.xyz");
  const auth = atob(g.sent[1].slice("AUTH PLAIN ".length));
  assertEquals(auth, "\0wagmigaminglounge@gmail.com\0abcdefghijklmnop");   // spaces in the app password are fine
  assertEquals(g.sent[2], "MAIL FROM:<wagmigaminglounge@gmail.com>");
  assertEquals(g.sent[3], "RCPT TO:<rohan@example.com>");
  assert(g.sent.some((s) => s.includes("Content-Type: multipart/alternative")));
  assertEquals(g.sent.at(-1), "QUIT");
});

Deno.test("no password: off; no email on booking: skipped; wrong password: failed, not thrown", async () => {
  assertEquals(customerMailer(env(undefined)), undefined);
  const g = fakeGmail();
  assertEquals(await customerMailer(env("pw"), g.connect)!({ ...booking, email: "" }, "confirmed"), "no_email");
  assertEquals(g.sent.length, 0);
  assertEquals(await customerMailer(env("pw"), fakeGmail({ badLogin: true }).connect)!(booking, "confirmed"), "failed");
});

Deno.test("Telegram: Mark paid emails the customer and tells the team", async () => {
  const calls: { m: string; b: any }[] = [];
  const tg = { async call(m: string, b: any) { calls.push({ m, b }); return {}; } };
  let row: Record<string, any> = { ...booking };
  const store = { async getByRef() { return row; }, async update(_: string, p: any) { row = { ...row, ...p }; return row; } };
  const mailed: string[] = [];
  const mail = async (r: any, k: string) => { mailed.push(`${k}:${r.email}`); return "sent"; };
  const tap = (data: string) => handleTgUpdate({ callback_query: { id: "q", data, from: { first_name: "Krishna" }, message: { message_id: 5, chat: { id: -1 } } } },
    { tg, chatId: "-1", store, mail });
  assertEquals(await tap("P:WG-AB12C"), "paid");
  assertEquals(mailed, ["confirmed:rohan@example.com"]);
  assert(calls.some((c) => String(c.b.text ?? "").includes("📧 Email sent to rohan@example.com")));
  row = { ...booking, email: null };
  const noMail = async () => "no_email";
  await handleTgUpdate({ callback_query: { id: "q", data: "C:WG-AB12C", from: { first_name: "K" }, message: { message_id: 6, chat: { id: -1 } } } }, { tg, chatId: "-1", store, mail: noMail });
  assert(calls.some((c) => String(c.b.text ?? "").includes("No email on this booking")));
});
