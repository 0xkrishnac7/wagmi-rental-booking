import { handle } from "../_shared/app.ts";
import { supabaseDb } from "../_shared/db.ts";
import { CashfreeDigiLocker, Razorpay } from "../_shared/providers.ts";

const env = (k: string) => Deno.env.get(k);

Deno.serve((req) =>
  handle(req, { db: supabaseDb(env), env, razorpay: new Razorpay(env), kyc: new CashfreeDigiLocker(env) })
);
