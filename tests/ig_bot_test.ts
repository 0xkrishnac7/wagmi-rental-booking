import { ok as assert, deepStrictEqual as assertEquals } from "node:assert";
import { connectUrl, finishConnect, handleDm, handleEcho, igSender, maybeRefreshToken, parseWebhook, pollInbox, subscribeAccount, verifySignature, type BotStore } from "../supabase/functions/_shared/igBot.ts";
import { hmacSha256Hex } from "../supabase/functions/_shared/crypto.ts";

function memStore() {
  const log: Record<string, any>[] = [], contacts = new Map<string, any>(), cfg = new Map<string, string>();
  const store: BotStore = {
    async seen(mid) { return log.some((r) => r.mid === mid); },
    async log(row) { log.push(row); },
    async contact(id) { return contacts.get(id) ?? null; },
    async touch(id, p) { contacts.set(id, { ...(contacts.get(id) ?? {}), ...p }); },
    async isOwnSend(mid) { return log.some((r) => r.reply_mid === mid); },
    async cronKey() { return "k"; },
    async getConfig(k) { return cfg.get(k) ?? null; },
    async setConfig(k, v) { cfg.set(k, v); },
  };
  return { store, log, contacts, cfg };
}
const ENV: Record<string, string> = { IG_RENTAL_AD_IDS: "120250048107690177" };
function bot(now = Date.now()) {
  const m = memStore(), sent: { to: string; text: string }[] = [];
  let n = 0;
  const deps = { env: (k: string) => ENV[k], store: m.store, now: () => now,
    send: async (to: string, text: string) => { sent.push({ to, text }); return { mid: `bot-${++n}` }; } };
  return { ...m, sent, deps };
}
const dm = (mid: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ mid, sender: "u1", text, at: Date.now(), via: "webhook" as const, ...extra });

Deno.test("replies to rental enquiries with the booking link, leaves café ones", async () => {
  const b = bot();
  assertEquals(await handleDm(dm("m1", "What are your timings?"), b.deps), "left_for_team");
  assertEquals(await handleDm(dm("m2", "ps5 rent pe milega 3 din ke liye?", { sender: "u2" }), b.deps), "replied");
  assertEquals(b.sent.length, 1); assert(b.sent[0].text.includes("https://gamingrental.wagmitribe.xyz"));
  assertEquals(b.sent[0].to, "u2");
  // mixed question: rental reply + "team will reply"
  assertEquals(await handleDm(dm("m3", "cafe timings? and do you rent ps5 for home?", { sender: "u3" }), b.deps), "replied");
  assert(b.sent[1].text.includes("our team will reply"));
  // unclear "Hi" left alone, unless they came from the rental ad
  assertEquals(await handleDm(dm("m4", "Hi", { sender: "u4" }), b.deps), "left_for_team");
  assertEquals(await handleDm(dm("m5", "Hi", { sender: "u5", adId: "120250048107690177" }), b.deps), "replied");
  // logged with intent
  assertEquals(b.log.find((r) => r.mid === "m1")?.intent, "cafe");
});

Deno.test("once a day per person, no duplicates, quiet when the team is chatting", async () => {
  const b = bot();
  assertEquals(await handleDm(dm("a1", "rent ps5 for a week"), b.deps), "replied");
  assertEquals(await handleDm(dm("a1", "rent ps5 for a week"), b.deps), "duplicate");
  assertEquals(await handleDm(dm("a2", "monthly rent kitna?"), b.deps), "skipped_already_replied_today");
  assertEquals(b.sent.length, 1);
  // Bot's own echo doesn't count as the team; a staff reply does
  await handleEcho("u9", "bot-1", Date.now(), b.deps); assertEquals(b.contacts.get("u9"), undefined);
  await handleEcho("u9", "staff-1", Date.now(), b.deps);
  assertEquals(await handleDm(dm("a3", "ps5 rent please", { sender: "u9" }), b.deps), "skipped_team_is_chatting");
  // Old messages (bot was down) are not answered late
  assertEquals(await handleDm(dm("a4", "rent ps5", { sender: "u8", at: Date.now() - 5 * 3600_000 }), b.deps), "skipped_old");
  // Switch off with IG_BOT_ENABLED=false
  ENV.IG_BOT_ENABLED = "false";
  assertEquals(await handleDm(dm("a5", "rent ps5", { sender: "u7" }), b.deps), "skipped_bot_off");
  delete ENV.IG_BOT_ENABLED;
});

Deno.test("webhook: signature checked, messages/echoes/ad referral parsed", async () => {
  const body = { object: "instagram", entry: [{ id: "OWN", messaging: [
    { sender: { id: "c1" }, recipient: { id: "OWN" }, timestamp: 1, message: { mid: "x1", text: "price?", referral: { ad_id: "120250048107690177", source: "ADS" } } },
    { sender: { id: "OWN" }, recipient: { id: "c1" }, timestamp: 2, message: { mid: "x2", text: "hello", is_echo: true } },
  ] }] };
  const raw = JSON.stringify(body);
  assert(await verifySignature(raw, "sha256=" + await hmacSha256Hex("appsecret", raw), "appsecret"));
  assert(!(await verifySignature(raw, "sha256=" + "0".repeat(64), "appsecret")));
  assert(!(await verifySignature(raw, null, "appsecret")));
  const p = parseWebhook(body, "OWN");
  assertEquals(p.dms.length, 1); assertEquals(p.dms[0].adId, "120250048107690177"); assertEquals(p.dms[0].sender, "c1");
  assertEquals(p.echoes, [{ recipient: "c1", mid: "x2", at: 2 }]);
});

Deno.test("unified login: finds the account, polls, sends and subscribes on graph.facebook.com", async () => {
  const now = new Date().toISOString();
  const calls: string[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/me/assigned_instagram_accounts")) return Response.json({ data: [{ id: "IG1", username: "wagmigaming" }] });
    if (url.includes("/subscribed_apps")) return Response.json({ success: true });
    if (url.endsWith("/messages")) return Response.json({ recipient_id: "c1", message_id: "sent1" });
    return Response.json({ data: [{ messages: { data: [
      { id: "p2", created_time: now, from: { id: "IG1" }, to: { data: [{ id: "c1" }] }, message: "reply" },
      { id: "p1", created_time: now, from: { id: "c1" }, to: { data: [{ id: "IG1" }] }, message: "ps5 rent?" },
      { id: "p0", created_time: "2020-01-01T00:00:00Z", from: { id: "c1" }, message: "old" },
    ] } }] });
  }) as typeof fetch;
  const m = memStore();
  const env = (k: string) => k === "IG_ACCESS_TOKEN" ? "SUAT" : undefined;
  const r = await pollInbox(env, m.store, fake);
  assertEquals(r.dms.map((d) => d.mid), ["p1"]); assertEquals(r.echoes.map((e) => e.mid), ["p2"]);
  assertEquals(m.cfg.get("ig_account_id"), "IG1");
  assertEquals((await igSender(env, m.store, fake)("c1", "hi")).mid, "sent1");
  assertEquals(await subscribeAccount(env, m.store, fake), { account: "IG1", username: "wagmigaming", subscribed: true });
  assert(calls.every((c) => c.includes("https://graph.facebook.com/")));
  assert(calls.some((c) => c === "POST https://graph.facebook.com/v23.0/IG1/messages"));
  assert(calls.some((c) => c.startsWith("GET https://graph.facebook.com/v23.0/IG1/conversations")));
  assertEquals(calls.filter((c) => c.includes("assigned_instagram_accounts")).length, 1); // remembered after the first time
  assertEquals(await maybeRefreshToken(env, m.store, fake), "never_expires");
});

Deno.test("instagram login (older apps): polls graph.instagram.com/me", async () => {
  const now = new Date().toISOString();
  const fake = (async (url: string) => {
    assert(url.startsWith("https://graph.instagram.com/"));
    if (url.includes("/me?")) return Response.json({ user_id: "OWN", username: "wagmigaming" });
    return Response.json({ data: [{ messages: { data: [
      { id: "p2", created_time: now, from: { id: "OWN" }, to: { data: [{ id: "c1" }] }, message: "reply" },
      { id: "p1", created_time: now, from: { id: "c1" }, to: { data: [{ id: "OWN" }] }, message: "ps5 rent?" },
    ] } }] });
  }) as typeof fetch;
  const env = (k: string) => ({ IG_LOGIN: "instagram", IG_ACCESS_TOKEN: "t" } as Record<string, string>)[k];
  const r = await pollInbox(env, memStore().store, fake);
  assertEquals(r.dms.map((d) => d.mid), ["p1"]); assertEquals(r.echoes.map((e) => e.mid), ["p2"]);
});

Deno.test("instagram-login token renews about weekly and is kept in config", async () => {
  const m = memStore();
  let calls = 0;
  const fake = (async () => { calls++; return Response.json({ access_token: "NEW" + calls, expires_in: 5184000 }); }) as typeof fetch;
  const env = (k: string) => k === "IG_ACCESS_TOKEN" ? "OLD" : k === "IG_LOGIN" ? "instagram" : undefined;
  assertEquals(await maybeRefreshToken(env, m.store, fake, 1_000_000_000_000), "refreshed");
  assertEquals(m.cfg.get("ig_token"), "NEW1");
  assertEquals(await maybeRefreshToken(env, m.store, fake, 1_000_000_000_000 + 3600_000), "fresh");
  assertEquals(calls, 1);
});

Deno.test("connect: swaps the code for a token, keeps it, accepts only the WAGMI account", async () => {
  const mk = (accounts: { id: string; username: string }[]) => (async (url: string) => {
    if (url.includes("/oauth/access_token")) {
      assert(url.includes("client_secret=SECRET") && url.includes("code=CODE"));
      return Response.json({ access_token: "SUAT1" });
    }
    if (url.includes("assigned_instagram_accounts")) return Response.json({ data: accounts });
    if (url.includes("/subscribed_apps")) return Response.json({ success: true });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const env = (k: string) => ({ IG_APP_SECRET: "SECRET" } as Record<string, string>)[k];
  const good = memStore();
  const r = await finishConnect(env, good.store, "CODE", "https://x/ig-bot/callback", mk([{ id: "17841423569802680", username: "wagmigaming" }]));
  assertEquals(r, { account: "17841423569802680", username: "wagmigaming", subscribed: true });
  assertEquals(good.cfg.get("ig_token"), "SUAT1");
  const bad = memStore();
  let err = "";
  await finishConnect(env, bad.store, "CODE", "https://x/ig-bot/callback", mk([{ id: "999", username: "someoneelse" }])).catch((e) => err = e.message);
  assert(err.includes("WAGMI"));
  assertEquals(bad.cfg.get("ig_token"), undefined);
  const u = new URL(connectUrl(env, "https://x/ig-bot/callback", "S1"));
  assertEquals(u.searchParams.get("config_id"), "1687408150092463");
  assertEquals(u.searchParams.get("state"), "S1");
});
