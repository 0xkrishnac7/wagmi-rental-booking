// Telegram team bot.
//   POST (from Telegram, header X-Telegram-Bot-Api-Secret-Token)   → button taps: mark paid / cancel; "/id" tells the chat id
//   POST ?setup=1    with header x-key (app_config.tg_cron_key)     → registers this URL as the bot's webhook
//   POST ?reminders=1 with header x-key                              → reminds the group about unconfirmed payments (every 10 min)
import { createClient } from "npm:@supabase/supabase-js@2";
import { serverKey } from "../_shared/db.ts";
import { safeEqual } from "../_shared/crypto.ts";
import { handleTgUpdate, sendReminder, tgApi } from "../_shared/telegram.ts";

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
    if (url.searchParams.get("setup") || url.searchParams.get("reminders")) {
      const key = await cfg("tg_cron_key");
      if (!key || !safeEqual(req.headers.get("x-key") ?? "", key)) return new Response("Forbidden", { status: 403 });
      if (url.searchParams.get("setup")) {
        const secret = await cfg("tg_webhook_secret");
        await tg.call("setWebhook", { url: SELF, secret_token: secret, allowed_updates: ["message", "callback_query"] });
        const me = await tg.call("getMe", {});
        return Response.json({ ok: true, bot: me.username });
      }
      const chatId = env("TELEGRAM_CHAT_ID");
      if (!chatId) return Response.json({ reminded: 0 });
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
      async getByRef(ref: string) { return ((await sb.from("rental_bookings").select("*").eq("ref", ref).limit(1)).data ?? [])[0] ?? null; },
      async update(ref: string, patch: Record<string, unknown>) {
        const { data, error } = await sb.from("rental_bookings").update(patch).eq("ref", ref).select().single();
        if (error) throw new Error(error.message);
        return data;
      },
    };
    await handleTgUpdate(await req.json(), { tg, chatId: env("TELEGRAM_CHAT_ID"), store });
    return new Response("ok");
  } catch (e) {
    console.error("telegram-bot", e);
    return new Response("error logged");
  }
});
