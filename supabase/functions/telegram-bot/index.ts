// Telegram team bot.
//   POST (from Telegram, header X-Telegram-Bot-Api-Secret-Token)   → button taps: mark paid / cancel; "/id" tells the chat id
//   POST ?setup=1    with header x-key (app_config.tg_cron_key)     → registers this URL as the bot's webhook
//   POST ?testmail=1 with header x-key                              → sends a sample confirmation email to WAGMI's own Gmail
//   POST ?testnudge=1 with header x-key                             → sample return-reminder message in the group (button opens WhatsApp to WAGMI's own number)
//   POST ?reminders=1 with header x-key                              → reminds the group about unconfirmed payments (every 10 min)
import { createClient } from "npm:@supabase/supabase-js@2";
import { serverKey } from "../_shared/db.ts";
import { safeEqual } from "../_shared/crypto.ts";
import { bookingCaption, handleTgUpdate, mainKeyboard, sendReminder, sendReturnNudge, tgApi } from "../_shared/telegram.ts";
import { customerMailer, GMAIL_DEFAULT, teamMailer } from "../_shared/mailer.ts";
import { reminderAt, waSender } from "../_shared/whatsapp.ts";

// Sample booking for a test alert (?test=1). Its buttons work but change nothing in the database.
const TEST_REF = "WG-TEST1";
const sample = () => ({
  ref: TEST_REF, status: "payment_submitted", plan_id: "1w", handover: "both",
  start_at: new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 11) + "05:30:00Z",
  end_at: new Date(Date.now() + 9 * 86400_000).toISOString().slice(0, 11) + "05:30:00Z",
  id_name: "Test Customer", customer_name: "Test Customer", phone: "9272399298", id_name_match: true, id_address_match: true,
  address: "B-402, Bellagio, Bhintade Nagar, Undri, Pune", pincode: "411060",
  extra_games_note: "GTA VI (free), Tekken 8 (+₹300)", extra_controllers: 1, total_inr: 6900, deposit_inr: 2000,
});

const env = (k: string) => Deno.env.get(k);
const SELF = "https://ipintcyoncyxthwvhrwi.supabase.co/functions/v1/telegram-bot";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Use POST", { status: 405 });
  const url = new URL(req.url);
  const sb = createClient(env("SUPABASE_URL")!, serverKey(env), { auth: { persistSession: false } });
  const cfg = async (k: string) => ((await sb.from("app_config").select("value").eq("key", k).limit(1)).data ?? [])[0]?.value as string | undefined;
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token) return new Response("Telegram not set up", { status: 503 });
  const tg = tgApi(token);
  try {
    if (url.searchParams.get("setup") || url.searchParams.get("reminders") || url.searchParams.get("test") || url.searchParams.get("testmail") || url.searchParams.get("testnudge")) {
      const key = await cfg("tg_cron_key");
      if (!key || !safeEqual(req.headers.get("x-key") ?? "", key)) return new Response("Forbidden", { status: 403 });
      if (url.searchParams.get("testmail")) {
        // Sends the sample "confirmed" email to WAGMI's own Gmail, to check the Gmail App Password works.
        const m = customerMailer(env);
        if (!m) return Response.json({ mail: "off: GMAIL_APP_PASSWORD not set" });
        const to = env("GMAIL_USER") || GMAIL_DEFAULT;
        const team = teamMailer(env);
        const tiny = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
        const teamRes = team ? await team({ ...sample(), email: "test.customer@example.com" }, { filename: `${TEST_REF}-payment.png`, contentType: "image/png", data: tiny }) : "off";
        return Response.json({ mail: await m({ ...sample(), status: "paid", email: to }, "confirmed"), team: teamRes, to });
      }
      if (url.searchParams.get("setup")) {
        const secret = await cfg("tg_webhook_secret");
        await tg.call("setWebhook", { url: SELF, secret_token: secret, allowed_updates: ["message", "callback_query"] });
        const me = await tg.call("getMe", {});
        return Response.json({ ok: true, bot: me.username });
      }
      if (url.searchParams.get("reminders")) {
        // Return reminders for paid rentals whose reminder time has come and that haven't ended.
        // With the WhatsApp Cloud API set up (WA_TOKEN) they go out by themselves; otherwise the team gets a
        // Telegram message with a one-tap "Send reminder on WhatsApp" button (free, from WAGMI's own number).
        const waSend = waSender(env), group = env("TELEGRAM_CHAT_ID");
        const nowIso = new Date().toISOString();
        const { data: due } = await sb.from("rental_bookings").select("*").in("status", ["paid", "active"])
          .is("wa_reminded_at", null).gt("end_at", nowIso).lt("start_at", nowIso).limit(50);
        for (const b of due ?? []) {
          if (reminderAt(b).getTime() > Date.now()) continue;
          let done = false;
          if (waSend) { const r = await waSend(b, "reminder"); done = r === "sent" || r === "no_phone"; }
          else if (group) { await sendReturnNudge(tg, group, b); done = true; }
          if (done) await sb.from("rental_bookings").update({ wa_reminded_at: nowIso }).eq("id", b.id);
        }
      }
      const chatId = env("TELEGRAM_CHAT_ID");
      if (!chatId) return Response.json({ reminded: 0 });
      if (url.searchParams.get("testnudge")) {
        await sendReturnNudge(tg, chatId, { ...sample(), phone: "9272399298", id_name: "Test Customer" });
        return Response.json({ nudged: true });
      }
      if (url.searchParams.get("test")) {
        const m = await tg.call("sendMessage", { chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true,
          text: bookingCaption(sample(), "🧪 <b>TEST alert</b> (not a real booking) — this is how new bookings will look"), reply_markup: mainKeyboard(TEST_REF) });
        return Response.json({ sent: m.message_id });
      }
      const cutoff = new Date(Date.now() - 90 * 60_000).toISOString();
      const { data } = await sb.from("rental_bookings").select("*").eq("status", "payment_submitted")
        .lt("payment_submitted_at", cutoff).is("telegram_reminded_at", null).limit(20);
      for (const b of data ?? []) {
        await sendReminder(tg, chatId, b);
        await sb.from("rental_bookings").update({ telegram_reminded_at: new Date().toISOString() }).eq("id", b.id);
      }
      return Response.json({ reminded: (data ?? []).length });
    }
    const secret = await cfg("tg_webhook_secret");
    if (!secret || !safeEqual(req.headers.get("x-telegram-bot-api-secret-token") ?? "", secret)) return new Response("Forbidden", { status: 403 });
    const store = {
      async getByRef(ref: string) {
        if (ref === TEST_REF) return sample(); return ((await sb.from("rental_bookings").select("*").eq("ref", ref).limit(1)).data ?? [])[0] ?? null; },
      async update(ref: string, patch: Record<string, unknown>) {
        if (ref === TEST_REF) return { ...sample(), ...patch };
        const { data, error } = await sb.from("rental_bookings").update(patch).eq("ref", ref).select().single();
        if (error) throw new Error(error.message);
        return data;
      },
    };
    const mailer = customerMailer(env);
    // The sample test booking never emails anyone
    const mail = mailer && (async (row: Record<string, any>, kind: "confirmed" | "cancelled") => row.ref === TEST_REF ? "off" : mailer(row, kind));
    const waSend = waSender(env);
    const wa = waSend && (async (row: Record<string, any>, kind: "confirmed") => row.ref === TEST_REF ? "off" : waSend(row, kind));
    await handleTgUpdate(await req.json(), { tg, chatId: env("TELEGRAM_CHAT_ID"), store, mail: mail || undefined, wa: wa || undefined });
    return new Response("ok");
  } catch (e) {
    console.error("telegram-bot", e);
    return new Response("error logged");
  }
});
