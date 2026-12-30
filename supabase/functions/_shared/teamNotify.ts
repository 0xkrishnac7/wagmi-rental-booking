// Sends the Telegram alert for a new booking, with the payment screenshot from private storage.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serverKey } from "./db.ts";
import { sendBookingAlert, tgApi, type Env, type Row } from "./telegram.ts";

export function teamNotifier(env: Env): ((row: Row) => Promise<void>) | undefined {
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  if (!token || !chatId) return undefined;   // not set up yet
  const sb = createClient(env("SUPABASE_URL")!, serverKey(env), { auth: { persistSession: false } });
  return async (row) => {
    let shot: Blob | null = null;
    if (row.payment_proof_path) {
      const { data } = await sb.storage.from("rental-docs").download(row.payment_proof_path);
      shot = data ?? null;
    }
    const mid = await sendBookingAlert(tgApi(token), chatId, row, shot);
    await sb.from("rental_bookings").update({ telegram_msg_id: mid }).eq("id", row.id);
  };
}
