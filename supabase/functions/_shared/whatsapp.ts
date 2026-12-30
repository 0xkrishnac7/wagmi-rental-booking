// Automatic WhatsApp messages to customers, from WAGMI's number, through Meta's WhatsApp Cloud API.
//   confirmed → when the team taps "Mark paid" in Telegram
//   reminder  → before the return time: when 30% of the rental is left on 12 Hours / 24 Hours,
//               and 1 day before on 3 Days, 1 Week and 1 Month
// Both are pre-approved "utility" templates (about ₹0.12 each + GST). Secrets: WA_TOKEN (permanent
// system-user token) and WA_PHONE_ID (the number's id in WhatsApp Manager). Without them nothing is sent.
import { getPlan } from "./pricing.ts";

export type Env = (k: string) => string | undefined;
export type Row = Record<string, any>;
export type WaKind = "confirmed" | "reminder";
export type WaResult = "sent" | "off" | "no_phone" | "failed";

/** Template names and wording, as submitted to Meta (WhatsApp Manager → Message templates). */
export const WA_TEMPLATES = {
  confirmed: {
    name: "ps5_booking_confirmed",
    body: "Hi {{1}}, your PS5 rental {{2}} is confirmed ✅\n\nPlan: {{3}}\nStarts: {{4}}\nReturn by: {{5}}\n{{6}}\n\nWithin 1 hour of getting the PS5, please send us photos and a short video of it working, here on WhatsApp, with your booking code. Anything not reported within 1 hour is treated as having happened during your rental.\n\nThanks for choosing WAGMI Gaming!",
  },
  reminder: {
    name: "ps5_return_reminder",
    body: "Hi {{1}}, a reminder that your PS5 rental {{2}} ends on {{3}}.\n\n{{4}}\n\nWant more time? Reply here before it ends and we'll check if we can extend it. Thanks, WAGMI Gaming",
  },
} as const;

const SHOP = "WAGMI Gaming, 1st Floor, Evolve Squash Court, Bhintade Nagar, Undri";

export function when(iso: string): string {
  const d = new Date(iso);
  if ((d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440 === 0) {
    return new Date(d.getTime() - 60_000).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" }) + ", 12 midnight";
  }
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** When the return reminder is due: 30% of the time left on 12 Hours / 24 Hours, 1 day before on longer plans.
 *  Never at night: if that falls between 10 PM and 9 AM (India time), it moves to 9 PM the evening before,
 *  or, if the rental hadn't started by then, to 9 AM (as long as that's still before the return). */
export function reminderAt(b: Row): Date {
  const start = new Date(b.start_at).getTime(), end = new Date(b.end_at).getTime();
  const hours = getPlan(b.plan_id)?.hours ?? (end - start) / 3600_000;
  const due = hours <= 24 ? end - 0.3 * (end - start) : end - 24 * 3600_000;
  const H = 3600_000, ist = due + 5.5 * H, dayStart = Math.floor(ist / (24 * H)) * 24 * H - 5.5 * H; // 00:00 IST of that day
  const hr = (ist % (24 * H)) / H;
  if (hr >= 9 && hr < 22) return new Date(due);
  const ninePm = hr >= 22 ? dayStart + 21 * H : dayStart - 3 * H;          // 9 PM that evening / the evening before
  if (ninePm >= start + 30 * 60_000) return new Date(ninePm);
  const nineAm = hr >= 22 ? dayStart + 33 * H : dayStart + 9 * H;           // 9 AM the next morning / that morning
  if (nineAm <= end - 30 * 60_000) return new Date(nineAm);
  return new Date(due);
}

// Meta rejects template values with new lines, tabs or more than 4 spaces in a row.
const val = (s: unknown) => String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 300) || "-";

export function templateParams(b: Row, kind: WaKind): string[] {
  const first = String(b.id_name || b.customer_name || "").trim().split(/\s+/)[0] || "there";
  const delivered = b.handover === "deliver" || b.handover === "both";
  const collected = b.handover === "collect" || b.handover === "both";
  if (kind === "confirmed") {
    const pick = delivered
      ? "We'll deliver it to your address at the start time and call before we arrive. Keep your original Aadhaar ready."
      : `Pick it up at ${SHOP} at the start time. Bring your original Aadhaar. Can't come? Book a Porter.`;
    return [first, b.ref, getPlan(b.plan_id)?.label ?? b.plan_id, when(b.start_at), when(b.end_at), pick].map(val);
  }
  const back = collected
    ? "We'll come to collect it from your address. Please keep the console, controllers, cables and games packed and ready."
    : `Please drop the console, controllers, cables and games back at ${SHOP} by then.`;
  return [first, b.ref, when(b.end_at), back].map(val);
}

/** The message as plain text (the template with its values filled in), for a prefilled wa.me link. */
export function waText(b: Row, kind: WaKind): string {
  const ps = templateParams(b, kind);
  return WA_TEMPLATES[kind].body.replace(/\{\{(\d+)\}\}/g, (_, i) => ps[Number(i) - 1] ?? "");
}
export function waLink(b: Row, kind: WaKind): string | null {
  const to = waNumber(b.phone);
  return to ? `https://wa.me/${to}?text=${encodeURIComponent(waText(b, kind))}` : null;
}

export const waNumber = (p: unknown) => { const d = String(p ?? "").replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(d) ? "91" + d : null; };

export function waSender(env: Env, fetcher: typeof fetch = fetch): ((b: Row, kind: WaKind) => Promise<WaResult>) | undefined {
  const token = env("WA_TOKEN"), phoneId = env("WA_PHONE_ID");
  if (!token || !phoneId) return undefined;
  return async (b, kind) => {
    const to = waNumber(b.phone);
    if (!to) return "no_phone";
    const t = WA_TEMPLATES[kind];
    try {
      const r = await fetcher(`https://graph.facebook.com/v23.0/${phoneId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp", to, type: "template",
          template: { name: t.name, language: { code: env("WA_LANG") || "en" },
            components: [{ type: "body", parameters: templateParams(b, kind).map((text) => ({ type: "text", text })) }] },
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { console.error("whatsapp", kind, b.ref, j?.error?.message ?? r.status); return "failed"; }
      return "sent";
    } catch (e) {
      console.error("whatsapp", kind, b.ref, (e as Error).message);
      return "failed";
    }
  };
}
