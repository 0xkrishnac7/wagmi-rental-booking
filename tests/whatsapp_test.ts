import { ok as assert, deepStrictEqual as assertEquals } from "node:assert";
import { reminderAt, templateParams, WA_TEMPLATES, waNumber, waSender } from "../supabase/functions/_shared/whatsapp.ts";
import { handleTgUpdate } from "../supabase/functions/_shared/telegram.ts";

const ist = (d: string) => new Date(d + "+05:30").toISOString();
const b = (plan_id: string, start: string, end: string, extra: Record<string, unknown> = {}) =>
  ({ ref: "WG-AB12C", plan_id, start_at: ist(start), end_at: ist(end), id_name: "Rohan Patil", phone: "9822012345", handover: "self", ...extra });

Deno.test("return reminder: 30% left on 12h/24h, 1 day before on 3 days and longer", () => {
  // 24 Hours: 24h × 30% = 7h12m before the end
  assertEquals(reminderAt(b("24h", "2027-01-05T10:00:00", "2027-01-06T10:00:00")).toISOString(), ist("2027-01-06T02:48:00"));
  // 12 Hours, 9 AM → 9 PM: 3h36m before
  assertEquals(reminderAt(b("12h", "2027-01-05T09:00:00", "2027-01-05T21:00:00")).toISOString(), ist("2027-01-05T17:24:00"));
  // 12 Hours picked up at 6 PM (back by midnight: 6h): 30% of the real 6 hours = 1h48m before
  assertEquals(reminderAt(b("12h", "2027-01-05T18:00:00", "2027-01-06T00:00:00")).toISOString(), ist("2027-01-05T22:12:00"));
  for (const [p, days] of [["3d", 3], ["1w", 7], ["1m", 30]] as const) {
    const end = new Date(new Date(ist("2027-01-05T11:00:00")).getTime() + days * 86400_000).toISOString();
    const r = b(p, "2027-01-05T11:00:00", "2027-01-05T11:00:00", { end_at: end });
    assertEquals(reminderAt(r).getTime(), new Date(end).getTime() - 86400_000, p);
  }
});

Deno.test("template values fit Meta's rules and match the template's placeholders", () => {
  for (const kind of ["confirmed", "reminder"] as const) {
    const ps = templateParams(b("1w", "2027-01-05T11:00:00", "2027-01-12T11:00:00", { id_name: "Rohan\nPatil", handover: "both" }), kind);
    const n = (WA_TEMPLATES[kind].body.match(/\{\{\d+\}\}/g) ?? []).length;
    assertEquals(ps.length, n, kind);
    assert(ps.every((p) => p && !/[\n\t]/.test(p) && !/ {4,}/.test(p)), kind);
  }
  const c = templateParams(b("12h", "2027-01-05T18:00:00", "2027-01-06T00:00:00"), "confirmed");
  assertEquals(c.slice(0, 3), ["Rohan", "WG-AB12C", "12 Hours"]);
  assertEquals(c[4], "Tue, 5 Jan, 12 midnight");
  assert(c[5].includes("Evolve Squash Court"));
  assert(templateParams(b("1w", "2027-01-05T11:00:00", "2027-01-12T11:00:00", { handover: "collect" }), "reminder")[3].includes("collect it from your address"));
});

Deno.test("sends the template through the Cloud API", async () => {
  assertEquals(waSender(() => undefined), undefined);
  assertEquals(waNumber("+91 98220 12345"), "919822012345"); assertEquals(waNumber("12345"), null);
  let sent: any = null, url = "";
  const fake = (async (u: string, init: RequestInit) => { url = u; sent = JSON.parse(String(init.body)); assertEquals((init.headers as any).Authorization, "Bearer TOKEN"); return Response.json({ messages: [{ id: "wamid.1" }] }); }) as typeof fetch;
  const send = waSender((k) => ({ WA_TOKEN: "TOKEN", WA_PHONE_ID: "PID" } as Record<string, string>)[k], fake)!;
  assertEquals(await send(b("1w", "2027-01-05T11:00:00", "2027-01-12T11:00:00"), "confirmed"), "sent");
  assertEquals(url, "https://graph.facebook.com/v23.0/PID/messages");
  assertEquals(sent.to, "919822012345"); assertEquals(sent.template.name, "ps5_booking_confirmed");
  assertEquals(sent.template.components[0].parameters.length, 6);
  const bad = waSender((k) => ({ WA_TOKEN: "T", WA_PHONE_ID: "P" } as Record<string, string>)[k], (async () => Response.json({ error: { message: "template not approved" } }, { status: 400 })) as typeof fetch)!;
  assertEquals(await bad(b("1w", "2027-01-05T11:00:00", "2027-01-12T11:00:00"), "reminder"), "failed");
});

Deno.test("Telegram Mark paid sends the WhatsApp confirmation and drops the manual button", async () => {
  const calls: any[] = [];
  const tg = { async call(m: string, body: any) { calls.push({ m, body }); return {}; } };
  let row: Record<string, any> = { ...b("1w", "2027-01-05T11:00:00", "2027-01-12T11:00:00"), status: "payment_submitted", total_inr: 6900, deposit_inr: 2000 };
  const store = { async getByRef() { return row; }, async update(_: string, p: any) { row = { ...row, ...p }; return row; } };
  const tap = (wa: any) => handleTgUpdate({ callback_query: { id: "q", data: "P:WG-AB12C", from: { first_name: "K" }, message: { message_id: 1, chat: { id: -1 } } } }, { tg, chatId: "-1", store, wa });
  assertEquals(await tap(async () => "sent"), "paid");
  const edit = calls.find((c) => c.m === "editMessageText");
  assert(edit.body.text.includes("WhatsApp confirmation sent")); assertEquals(edit.body.reply_markup.inline_keyboard, []);
  assert(row.wa_confirmed_at);
  // if WhatsApp fails, the manual button is still there
  row = { ...row, status: "payment_submitted" }; calls.length = 0;
  await tap(async () => "failed");
  const e2 = calls.find((c) => c.m === "editMessageText");
  assert(e2.body.text.includes("WhatsApp didn't send")); assert(e2.body.reply_markup.inline_keyboard[0][0].url.startsWith("https://wa.me/"));
});
