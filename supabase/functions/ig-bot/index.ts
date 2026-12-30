// Instagram DM bot endpoint.
//   GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…   → Meta's webhook verification
//   POST (from Meta, signed with the app secret)                     → new DMs: reply to rental enquiries
//   POST ?poll=1 with header x-bot-key (key kept in ig_bot_config)  → backup: check the inbox (pg_cron, every 2 min)
//   POST ?setup=1 with header x-bot-key                             → find the account and subscribe it to DM webhooks
import { connectUrl, finishConnect, handleDm, handleEcho, igAccountId, igSender, maybeRefreshToken, parseWebhook, pollInbox, subscribeAccount, supabaseBotStore, verifySignature } from "../_shared/igBot.ts";
import { safeEqual } from "../_shared/crypto.ts";

const env = (k: string) => Deno.env.get(k);

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const page = (title: string, body: string, status = 200) => new Response(
    `<!doctype html><meta name=viewport content="width=device-width"><title>${title}</title><body style="font:16px system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem"><h2>${title}</h2><p>${body}</p>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
  const base = `${env("SUPABASE_URL")}/functions/v1/ig-bot`;
  if (req.method === "GET" && url.pathname.endsWith("/connect")) {
    const state = crypto.randomUUID();
    await supabaseBotStore(env).setConfig("oauth_state", `${state}|${Date.now()}`);
    return Response.redirect(connectUrl(env, `${base}/callback`, state), 302);
  }
  if (req.method === "GET" && url.pathname.endsWith("/callback")) {
    const store = supabaseBotStore(env);
    try {
      const [saved, at] = String(await store.getConfig("oauth_state") ?? "").split("|");
      const st = url.searchParams.get("state") ?? "";
      if (!saved || !safeEqual(st, saved) || Date.now() - Number(at) > 30 * 60_000) return page("Link expired", "Please start again from the connect link.", 400);
      await store.setConfig("oauth_state", "");
      const code = url.searchParams.get("code");
      if (!code) return page("Not connected", "Meta didn't send a login code. Please try the connect link again.", 400);
      const r = await finishConnect(env, store, code, `${base}/callback`);
      return page("Instagram bot connected ✓", `@${r.username ?? "wagmigaming"} is connected and its DMs will reach the bot. You can close this window.`);
    } catch (e) {
      console.error("ig-bot connect", e);
      return page("Not connected", String((e as Error).message).replace(/[<>&]/g, ""), 400);
    }
  }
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
