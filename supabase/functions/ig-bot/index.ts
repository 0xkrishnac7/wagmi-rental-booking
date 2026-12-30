// Instagram DM bot endpoint.
//   GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…   → Meta's webhook verification
//   POST (from Meta, signed with the app secret)                     → new DMs: reply to rental enquiries
//   POST ?poll=1 with header x-bot-key (key kept in ig_bot_config)  → backup: check the inbox (pg_cron, every 2 min)
//   POST ?setup=1 with header x-bot-key                             → find the account and subscribe it to DM webhooks
import { handleDm, handleEcho, igAccountId, igSender, maybeRefreshToken, parseWebhook, pollInbox, subscribeAccount, supabaseBotStore, verifySignature } from "../_shared/igBot.ts";
import { safeEqual } from "../_shared/crypto.ts";

const env = (k: string) => Deno.env.get(k);

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && env("IG_VERIFY_TOKEN") &&
      safeEqual(url.searchParams.get("hub.verify_token") ?? "", env("IG_VERIFY_TOKEN")!);
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "") : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Use POST", { status: 405 });

  const store = supabaseBotStore(env);
  const deps = { env, store, send: igSender(env, store) };
  try {
    if (url.searchParams.get("poll") || url.searchParams.get("setup")) {
      const key = await deps.store.cronKey();
      if (!key || !safeEqual(req.headers.get("x-bot-key") ?? "", key)) return new Response("Forbidden", { status: 403 });
      if (url.searchParams.get("setup")) return Response.json(await subscribeAccount(env, store));
      const refresh = await maybeRefreshToken(env, store);
      const { dms, echoes } = await pollInbox(env, store);
      for (const e of echoes) await handleEcho(e.recipient, e.mid, e.at, deps);
      const done: string[] = [];
      for (const m of dms) done.push(await handleDm(m, deps));
      return Response.json({ checked: dms.length, done, token: refresh });
    }
    const raw = await req.text();
    if (!(await verifySignature(raw, req.headers.get("x-hub-signature-256"), env("IG_APP_SECRET")))) {
      return new Response("Bad signature", { status: 401 });
    }
    const ownId = await igAccountId(env, store).catch(() => undefined);
    const { dms, echoes } = parseWebhook(JSON.parse(raw), ownId);
    for (const e of echoes) await handleEcho(e.recipient, e.mid, e.at, deps);
    for (const m of dms) await handleDm(m, deps);
    return new Response("ok");
  } catch (e) {
    console.error("ig-bot", e);
    // 200 so Meta doesn't keep retrying the same event; the poll will catch anything missed.
    return new Response("error logged");
  }
});
