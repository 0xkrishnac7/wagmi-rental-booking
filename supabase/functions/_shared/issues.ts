// Refused booking attempts: logged (no Aadhaar content, only the QR's format facts) and, when the same
// customer is refused twice within 30 minutes, a Telegram alert so the team can call them straight away.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serverKey } from "./db.ts";
import { qrDiagnostics } from "./aadhaarQr.ts";
import { tgApi, type Env } from "./telegram.ts";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

export interface IssueStore {
  add(row: Record<string, unknown>): Promise<number>;
  recent(phone: string, sinceIso: string): Promise<{ id: number; alerted: boolean }[]>;
  markAlerted(id: number): Promise<void>;
}

export function issueHandler(store: IssueStore, alert: ((html: string) => Promise<void>) | undefined, now = () => new Date()) {
  return async ({ action, reason, body, userAgent }: { action: string; reason: string; body: any; userAgent: string }) => {
    const phone = String(body?.phone ?? "").replace(/\D/g, "").slice(-10) || null;
    const name = String(body?.name ?? "").trim().slice(0, 80) || null;
    const d = await qrDiagnostics(String(body?.qr ?? ""));
    const id = await store.add({ action, reason: reason.slice(0, 500), phone, name, qr_digits: d.digits, qr_gzip: d.gzip,
      qr_version: d.version, qr_fields: d.fields, user_agent: userAgent.slice(0, 200) });
    if (!phone || !alert) return;
    const recent = await store.recent(phone, new Date(now().getTime() - 30 * 60_000).toISOString());
    if (recent.length < 2 || recent.some((r) => r.alerted)) return;   // 2nd refusal in 30 min, one alert per 30 min
    await alert(
      `🆘 <b>Customer stuck on the booking site</b>\n${esc(name)} · <a href="tel:+91${phone}">${phone.slice(0, 5)} ${phone.slice(5)}</a>\n` +
      `Refused ${recent.length} times in 30 min. Last reason:\n<i>${esc(reason.slice(0, 300))}</i>\n` +
      (d.digits ? `Aadhaar QR: ${d.gzip ? `read, format ${d.version ?? "legacy"}` : "not readable"}\n` : "") +
      `\nPlease call or WhatsApp them.`,
    );
    await store.markAlerted(id);
  };
}

export function issueLogger(env: Env) {
  const sb = createClient(env("SUPABASE_URL")!, serverKey(env), { auth: { persistSession: false } });
  const store: IssueStore = {
    async add(row) { const { data, error } = await sb.from("booking_issues").insert(row).select("id").single(); if (error) throw error; return data.id; },
    async recent(phone, since) { const { data } = await sb.from("booking_issues").select("id, alerted").eq("phone", phone).gte("at", since); return data ?? []; },
    async markAlerted(id) { await sb.from("booking_issues").update({ alerted: true }).eq("id", id); },
  };
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  const alert = token && chatId
    ? async (html: string) => { await tgApi(token).call("sendMessage", { chat_id: chatId, parse_mode: "HTML", text: html, disable_web_page_preview: true }); }
    : undefined;
  return issueHandler(store, alert);
}
