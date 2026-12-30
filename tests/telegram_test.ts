import { ok as assert, deepStrictEqual as assertEquals } from "node:assert";
import { bookingCaption, handleTgUpdate, sendBookingAlert, sendReminder, whatsappConfirmLink, type TgApi } from "../supabase/functions/_shared/telegram.ts";

const booking = () => ({
  id: "b1", ref: "WG-7K3P9", status: "payment_submitted", plan_id: "1w", handover: "both",
  start_at: "2027-01-03T05:30:00Z", end_at: "2027-01-10T05:30:00Z", id_name: "Rohan Patil", customer_name: "Rohan Patil",
  phone: "9822012345", id_name_match: true, id_address_match: false, address_proof_match: true, address_proof_score: 86,
  address: "Flat 12, Marvel Bounty, Kondhwa Annex, Pune", pincode: "411048",
  extra_games_note: "GTA VI (free), Tekken 8 (+₹300)", extra_controllers: 1, total_inr: 6900, deposit_inr: 2000, telegram_msg_id: 55,
});
function fakeTg() {
  const calls: { method: string; body: any }[] = [];
  const tg: TgApi = { async call(method, body) { calls.push({ method, body }); return { message_id: 77, username: "wagmi_team_bot" }; } };
  return { tg, calls };
}
const tap = (data: string, chat = "-100123", photo = true) => ({ callback_query: { id: "q1", data, from: { first_name: "Krishna" },
  message: { message_id: 77, chat: { id: chat }, ...(photo ? { photo: [{}] } : {}) } } });

Deno.test("alert caption has what staff need", () => {
  const c = bookingCaption(booking());
  for (const s of ["WG-7K3P9", "1 Week", "Delivery + collection", "Rohan Patil", "98220 12345", "Aadhaar verified", "address proof matches (86%)", "Tekken 8", "1 extra controller", "₹6,900", "₹2,000", "Sun, 3 Jan"]) assert(c.includes(s), `${s} missing in:\n${c}`);
  assert(!c.includes("<script"));
  assert(bookingCaption({ ...booking(), address: "<b>x</b>" }).includes("&lt;b&gt;x"));
  const wa = whatsappConfirmLink(booking());
  assert(wa.startsWith("https://wa.me/919822012345?text=")); assert(decodeURIComponent(wa).includes("WG-7K3P9 is confirmed"));
});

Deno.test("alert sends the screenshot with Mark paid / Cancel buttons", async () => {
  const { tg, calls } = fakeTg();
  assertEquals(await sendBookingAlert(tg, "-100123", booking(), new Blob([new Uint8Array([0xff, 0xd8, 1, 2])], { type: "image/jpeg" })), 77);
  assertEquals(calls[0].method, "sendPhoto");
  const fd = calls[0].body as FormData;
  assertEquals(fd.get("chat_id"), "-100123");
  assertEquals(JSON.parse(String(fd.get("reply_markup"))).inline_keyboard[0].map((b: any) => b.callback_data), ["p:WG-7K3P9", "c:WG-7K3P9"]);
  const { tg: tg2, calls: c2 } = fakeTg();
  await sendBookingAlert(tg2, "-100123", booking(), null);
  assertEquals(c2[0].method, "sendMessage");
});

Deno.test("buttons: confirm step, mark paid, cancel, wrong group, double tap", async () => {
  let row: any = booking();
  const store = { async getByRef(ref: string) { return ref === row.ref ? { ...row } : null; }, async update(_r: string, p: any) { row = { ...row, ...p }; return { ...row }; } };
  const { tg, calls } = fakeTg();
  const d = { tg, chatId: "-100123", store };
  assertEquals(await handleTgUpdate(tap("p:WG-7K3P9", "-999"), d), "wrong_chat");
  assertEquals(row.status, "payment_submitted");
  assertEquals(await handleTgUpdate(tap("p:WG-7K3P9"), d), "asked");           // "Yes, money received" / "Back"
  assertEquals(row.status, "payment_submitted");
  assertEquals(await handleTgUpdate(tap("b:WG-7K3P9"), d), "back");
  assertEquals(await handleTgUpdate(tap("P:WG-7K3P9"), d), "paid");
  assertEquals(row.status, "paid"); assert(row.paid_at); assert(row.staff_notes.includes("Krishna"));
  const edit = calls.find((c) => c.method === "editMessageCaption")!;
  assert(edit.body.caption.includes("Marked PAID")); assert(edit.body.reply_markup.inline_keyboard[0][0].url.startsWith("https://wa.me/91"));
  assertEquals(await handleTgUpdate(tap("P:WG-7K3P9"), d), "already_paid");
  assertEquals(await handleTgUpdate(tap("C:WG-7K3P9"), d), "already_paid");   // can't cancel a paid one from Telegram
  row = { ...booking() };
  assertEquals(await handleTgUpdate(tap("C:WG-7K3P9"), d), "cancelled");
  assertEquals(row.status, "cancelled");
  assertEquals(await handleTgUpdate(tap("P:WG-NOPE1"), d), "not_found");
  // /id tells the chat id; nothing changes
  assertEquals(await handleTgUpdate({ message: { text: "/id", chat: { id: -100555 } } }, d), "told_id");
  assert(calls.at(-1)!.body.text.includes("-100555"));
  // No chat configured yet: buttons do nothing
  assertEquals(await handleTgUpdate(tap("P:WG-7K3P9"), { tg, store }), "wrong_chat");
});

Deno.test("reminder replies to the original alert", async () => {
  const { tg, calls } = fakeTg();
  await sendReminder(tg, "-100123", booking());
  assert(calls[0].body.text.includes("WG-7K3P9")); assertEquals(calls[0].body.reply_parameters.message_id, 55);
});

Deno.test("midnight return reads as the same night", async () => {
  const { ist } = await import("../supabase/functions/_shared/telegram.ts");
  assertEquals(ist("2027-01-05T18:30:00Z"), "Tue, 5 Jan, 12 midnight");   // 00:00 IST on the 6th
});
