// Team alerts in a Telegram group: every new booking (with the UPI payment screenshot) and
// buttons to mark it paid or cancel it, a reminder if nobody confirms within 90 minutes.
import { getPlan } from "./pricing.ts";
import { waLink, waText, when as waWhen } from "./whatsapp.ts";

export type Env = (k: string) => string | undefined;
export type Row = Record<string, any>;

export interface TgApi { call(method: string, body: Record<string, unknown> | FormData): Promise<any> }

export function tgApi(token: string, fetcher: typeof fetch = fetch): TgApi {
  return {
    async call(method, body) {
      const r = await fetcher(`https://api.telegram.org/bot${token}/${method}`, body instanceof FormData
        ? { method: "POST", body }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? r.status}`);
      return j.result;
    },
  };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const inr = (n: unknown) => "₹" + Number(n ?? 0).toLocaleString("en-IN");
export const ist = (iso: string) => {
  const d = new Date(iso);
  // 12 Hours rentals end at midnight: say "Tue, 5 Jan, 12 midnight" rather than "Wed, 6 Jan, 12:00 am"
  if ((d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440 === 0) {
    return new Date(d.getTime() - 60_000).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" }) + ", 12 midnight";
  }
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};
const HANDOVER: Record<string, string> = {
  self: "Self pick-up & drop at WAGMI", deliver: "We deliver · they return", collect: "They pick up · we collect", both: "Delivery + collection",
};
const phone10 = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);

/** The alert text (Telegram HTML). */
export function bookingCaption(b: Row, headline = "🎮 <b>New PS5 booking — payment to confirm</b>"): string {
  const plan = getPlan(b.plan_id)?.label ?? b.plan_id;
  const manual = b.kyc_status === "MANUAL_REVIEW";
  const id = manual ? "⚠️ <b>ID NOT auto-verified: check the Aadhaar photos (sent below and by email) before handover</b>"
    : b.id_name_match === false ? "⚠️ Aadhaar verified, name differs" : "✓ Aadhaar verified";
  const addr = manual ? (b.address_proof_path ? "address proof uploaded" : "compare the address with the Aadhaar")
    : b.id_address_match ? "address matches Aadhaar"
    : b.address_proof_match ? `address proof matches (${b.address_proof_score ?? "?"}%)` : "⚠️ check address proof";
  const extras = b.extra_controllers ? ` · ${b.extra_controllers} extra controller${b.extra_controllers > 1 ? "s" : ""}` : "";
  const p = phone10(b.phone);
  return [
    `${headline}`,
    `<b>${esc(b.ref)}</b> · ${esc(plan)}`,
    `${esc(ist(b.start_at))} → ${esc(ist(b.end_at))}`,
    `${esc(HANDOVER[b.handover ?? "self"] ?? b.handover)}`,
    ``,
    `👤 ${esc(b.id_name || b.customer_name)} · <a href="tel:+91${p}">${p.slice(0, 5)} ${p.slice(5)}</a>`,
    `${id} · ${addr}`,
    `📍 ${esc(b.address)} ${esc(b.pincode)}`,
    b.extra_games_note ? `🕹 ${esc(b.extra_games_note)}${extras}` : extras ? `🕹${extras}` : "",
    ``,
    `💰 <b>${inr(b.total_inr)}</b> (incl. ${inr(b.deposit_inr)} deposit) · check it in PhonePe Business before confirming`,
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
}

export const mainKeyboard = (ref: string) => ({ inline_keyboard: [[
  { text: "✅ Mark paid", callback_data: `p:${ref}` }, { text: "❌ Cancel", callback_data: `c:${ref}` },
]] });
const confirmKeyboard = (ref: string, paid: boolean) => ({ inline_keyboard: [[
  paid ? { text: "Yes, money received ✅", callback_data: `P:${ref}` } : { text: "Yes, cancel booking ❌", callback_data: `C:${ref}` },
  { text: "Back", callback_data: `b:${ref}` },
]] });

export function whatsappConfirmLink(b: Row): string {
  return waLink(b, "confirmed") ?? `https://wa.me/91${phone10(b.phone)}?text=${encodeURIComponent(waText(b, "confirmed"))}`;
}

/** Return reminder for the team: one tap opens WhatsApp (on the WAGMI phone) with the reminder typed out. */
export async function sendReturnNudge(tg: TgApi, chatId: string, b: Row) {
  const plan = getPlan(b.plan_id)?.label ?? b.plan_id;
  const url = waLink(b, "reminder");
  const back = b.handover === "collect" || b.handover === "both" ? "We collect it from them" : "They drop it back at WAGMI";
  await tg.call("sendMessage", {
    chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true,
    text: `⏰ <b>Return reminder due</b>\n<b>${esc(b.ref)}</b> · ${esc(b.id_name || b.customer_name)} · ${esc(plan)}\n` +
      `Return by <b>${esc(waWhen(b.end_at))}</b> · ${esc(back)}\n\nTap below to send the reminder from WhatsApp, then hit Send.`,
    ...(url ? { reply_markup: { inline_keyboard: [[{ text: "💬 Send reminder on WhatsApp", url }]] } } : {}),
    ...(b.telegram_msg_id ? { reply_parameters: { message_id: Number(b.telegram_msg_id), allow_sending_without_reply: true } } : {}),
  });
}

/** Sends the new-booking alert (with the payment screenshot if we have it). Returns the Telegram message id. */
export async function sendBookingAlert(tg: TgApi, chatId: string, b: Row, screenshot?: Blob | null): Promise<number> {
  const caption = bookingCaption(b);
  if (screenshot) {
    const fd = new FormData();
    fd.set("chat_id", chatId); fd.set("caption", caption); fd.set("parse_mode", "HTML");
    fd.set("reply_markup", JSON.stringify(mainKeyboard(b.ref)));
    fd.set("photo", screenshot, `${b.ref}-payment.jpg`);
    return (await tg.call("sendPhoto", fd)).message_id;
  }
  return (await tg.call("sendMessage", { chat_id: chatId, text: caption, parse_mode: "HTML", reply_markup: mainKeyboard(b.ref), disable_web_page_preview: true })).message_id;
}

export interface TgStore {
  getByRef(ref: string): Promise<Row | null>;
  update(ref: string, patch: Row): Promise<Row>;
}

/** Handles a Telegram update: button taps from the team group, and /id to find the group's chat id. */
type Mailer = (row: Row, kind: "confirmed" | "cancelled") => Promise<string>;
/** One line for the team saying whether the customer got the email. */
export function mailLine(r: string | undefined, b: Row): string {
  if (r === "sent") return `\n📧 Email sent to ${esc(b.email)}`;
  if (r === "no_email") return `\n📧 No email on this booking: use WhatsApp`;
  if (r === "failed") return `\n⚠️ Email didn't send: use WhatsApp`;
  return "";
}

type WaSend = (row: Row, kind: "confirmed") => Promise<string>;

export async function handleTgUpdate(u: any, deps: { tg: TgApi; chatId?: string; store: TgStore; now?: () => Date; mail?: Mailer; wa?: WaSend }): Promise<string> {
  const { tg, store } = deps;
  const msg = u?.message;
  if (msg && /^\/(id|start)\b/.test(String(msg.text ?? ""))) {
    await tg.call("sendMessage", { chat_id: msg.chat.id, text: `This chat's ID is ${msg.chat.id}. Send it to Claude to finish the setup.` });
    return "told_id";
  }
  const cq = u?.callback_query;
  if (!cq) return "ignored";
  const chat = String(cq.message?.chat?.id ?? "");
  const answer = (text: string) => tg.call("answerCallbackQuery", { callback_query_id: cq.id, text, show_alert: false });
  if (!deps.chatId || chat !== String(deps.chatId)) { await answer("Not allowed here."); return "wrong_chat"; }
  const [op, ref] = String(cq.data ?? "").split(":");
  const b = ref ? await store.getByRef(ref) : null;
  if (!b) { await answer("Booking not found."); return "not_found"; }
  const msgRef = { chat_id: chat, message_id: cq.message.message_id };
  const who = [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(" ") || "team";
  const when = ist((deps.now?.() ?? new Date()).toISOString());
  const isPhoto = !!cq.message?.photo;
  const editText = (text: string, markup?: unknown) => tg.call(isPhoto ? "editMessageCaption" : "editMessageText",
    { ...msgRef, [isPhoto ? "caption" : "text"]: text, parse_mode: "HTML", reply_markup: markup ?? { inline_keyboard: [] } });

  if (op === "p" || op === "c") { await tg.call("editMessageReplyMarkup", { ...msgRef, reply_markup: confirmKeyboard(ref, op === "p") }); await answer(op === "p" ? "Check PhonePe first" : "Sure?"); return "asked"; }
  if (op === "b") { await tg.call("editMessageReplyMarkup", { ...msgRef, reply_markup: mainKeyboard(ref) }); await answer(""); return "back"; }
  if (op === "P") {
    if (b.status === "paid" || b.status === "active") { await answer("Already marked paid."); return "already_paid"; }
    if (b.status === "cancelled") { await answer("This booking was cancelled."); return "was_cancelled"; }
    const row = await store.update(ref, { status: "paid", paid_at: new Date().toISOString(), staff_notes: `Paid confirmed on Telegram by ${who}` });
    const sent = deps.mail ? await deps.mail(row, "confirmed").catch(() => "failed") : undefined;
    const wa = deps.wa ? await deps.wa(row, "confirmed").catch(() => "failed") : undefined;
    if (wa === "sent") await store.update(ref, { wa_confirmed_at: new Date().toISOString() }).catch(() => {});
    const waLine = wa === "sent" ? "\n💬 WhatsApp confirmation sent" : wa === "failed" || wa === "no_phone" ? "\n⚠️ WhatsApp didn't send: tap the button below" : "";
    await editText(bookingCaption(row, "✅ <b>PS5 booking confirmed</b>") + `\n\n✅ <b>Marked PAID</b> by ${esc(who)} · ${esc(when)}` + mailLine(sent, row) + waLine,
      wa === "sent" ? { inline_keyboard: [] } : { inline_keyboard: [[{ text: "💬 Send confirmation on WhatsApp", url: whatsappConfirmLink(row) }]] });
    await answer("Marked paid ✅");
    return "paid";
  }
  if (op === "C") {
    if (b.status === "paid" || b.status === "active") { await answer("Already paid: cancel it in Supabase if needed."); return "already_paid"; }
    const row = await store.update(ref, { status: "cancelled", staff_notes: `Cancelled on Telegram by ${who}` });
    const sent = deps.mail ? await deps.mail(row, "cancelled").catch(() => "failed") : undefined;
    await editText(bookingCaption(row, "❌ <b>PS5 booking cancelled</b>") + `\n\n❌ <b>Cancelled</b> by ${esc(who)} · ${esc(when)}` + mailLine(sent, row));
    await answer("Cancelled");
    return "cancelled";
  }
  await answer(""); return "unknown";
}

/** Reminder for bookings whose payment nobody confirmed in 90 minutes (the PS5 hold ends at 2 hours). */
export async function sendReminder(tg: TgApi, chatId: string, b: Row) {
  await tg.call("sendMessage", {
    chat_id: chatId, parse_mode: "HTML",
    text: `⏰ <b>${esc(b.ref)}</b>: payment of ${inr(b.total_inr)} still not confirmed. Check PhonePe Business and tap ✅ Mark paid. The PS5 hold ends 2 hours after the screenshot came in.`,
    ...(b.telegram_msg_id ? { reply_parameters: { message_id: Number(b.telegram_msg_id), allow_sending_without_reply: true } } : {}),
  });
}
