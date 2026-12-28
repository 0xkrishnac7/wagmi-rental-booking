// Backup for when the customer closes the page right after paying:
// Razorpay calls this with "payment.captured" / "order.paid" and we mark the booking paid.
import { handleWebhook } from "../_shared/webhook.ts";
import { supabaseDb } from "../_shared/db.ts";
import { CashfreeDigiLocker, Razorpay } from "../_shared/providers.ts";

const env = (k: string) => Deno.env.get(k);

Deno.serve((req) =>
  handleWebhook(req, { db: supabaseDb(env), env, razorpay: new Razorpay(env), kyc: new CashfreeDigiLocker(env) })
);
