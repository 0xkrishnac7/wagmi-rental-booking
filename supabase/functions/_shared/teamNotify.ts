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
    // Manual ID review: the team needs the Aadhaar photos too
    const idDocs: { name: string; blob: Blob }[] = [];
    if (row.kyc_status === "MANUAL_REVIEW") {
      for (const [i, path] of [row.aadhaar_front_path, row.aadhaar_back_path].filter(Boolean).entries()) {
        const { data } = await sb.storage.from("rental-docs").download(path);
        if (data) idDocs.push({ name: `${row.ref}-aadhaar-${i + 1}.jpg`, blob: data });
      }
    }
    const jobs: Promise<unknown>[] = [];
    if (token && chatId) {
      const tg = tgApi(token);
      jobs.push(sendBookingAlert(tg, chatId, row, shot).then(async (mid) => {
        await sb.from("rental_bookings").update({ telegram_msg_id: mid }).eq("id", row.id);
        for (const d of idDocs) {
          const form = new FormData();
          form.set("chat_id", chatId); form.set("caption", `🪪 ${row.ref}: Aadhaar photo for manual check`);
          form.set("reply_parameters", JSON.stringify({ message_id: Number(mid), allow_sending_without_reply: true }));
          form.set("photo", d.blob, d.name);
          await tg.call("sendPhoto", form).catch((e) => console.error("tg aadhaar photo", e));
        }
      }));
    }
    if (mail) {
      const atts = [];
      if (shot) atts.push({ filename: `${row.ref}-payment.${shot.type.includes("png") ? "png" : "jpg"}`, contentType: shot.type || "image/jpeg", data: new Uint8Array(await shot.arrayBuffer()) });
      for (const d of idDocs) atts.push({ filename: d.name, contentType: "image/jpeg", data: new Uint8Array(await d.blob.arrayBuffer()) });
      jobs.push(mail(row, atts));
    }
    const res = await Promise.allSettled(jobs);
    for (const r of res) if (r.status === "rejected") console.error("team notify", row.ref, r.reason);
  };
}
