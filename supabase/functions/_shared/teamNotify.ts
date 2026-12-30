// Tells the team about a new booking: a Telegram alert and an email to WAGMI's Gmail, both with the
// payment screenshot from private storage. Either one works without the other.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serverKey } from "./db.ts";
import { teamMailer } from "./mailer.ts";
import { sendBookingAlert, tgApi, type Env, type Row } from "./telegram.ts";

export function teamNotifier(env: Env): ((row: Row) => Promise<void>) | undefined {
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  const mail = teamMailer(env);
  if ((!token || !chatId) && !mail) return undefined;   // nothing set up yet
  const sb = createClient(env("SUPABASE_URL")!, serverKey(env), { auth: { persistSession: false } });
  return async (row) => {
    let shot: Blob | null = null;
    if (row.payment_proof_path) {
      const { data } = await sb.storage.from("rental-docs").download(row.payment_proof_path);
      shot = data ?? null;
    }
    const jobs: Promise<unknown>[] = [];
    if (token && chatId) {
      jobs.push(sendBookingAlert(tgApi(token), chatId, row, shot)
        .then((mid) => sb.from("rental_bookings").update({ telegram_msg_id: mid }).eq("id", row.id)));
    }
    if (mail) {
      const att = shot ? { filename: `${row.ref}-payment.${shot.type.includes("png") ? "png" : "jpg"}`, contentType: shot.type || "image/jpeg", data: new Uint8Array(await shot.arrayBuffer()) } : null;
      jobs.push(mail(row, att));
    }
    const res = await Promise.allSettled(jobs);
    for (const r of res) if (r.status === "rejected") console.error("team notify", row.ref, r.reason);
  };
}
