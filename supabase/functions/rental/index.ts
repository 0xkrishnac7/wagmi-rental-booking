import { handle } from "../_shared/app.ts";
import { supabaseDb } from "../_shared/db.ts";
import { Razorpay } from "../_shared/providers.ts";
import { teamNotifier } from "../_shared/teamNotify.ts";
import { customerMailer } from "../_shared/mailer.ts";
import { issueLogger } from "../_shared/issues.ts";

const env = (k: string) => Deno.env.get(k);

Deno.serve((req) =>
  handle(req, { db: supabaseDb(env), env, razorpay: new Razorpay(env), notify: teamNotifier(env), mail: customerMailer(env), onIssue: issueLogger(env) })
);
