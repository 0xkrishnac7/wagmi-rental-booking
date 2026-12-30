// Instagram DM bot: replies to PS5 *rental* enquiries with the booking link; leaves café and
// unclear messages for the team. Messages arrive by webhook from Meta, and (as a backup, since
// webhooks for own-account apps can be unreliable) by polling the inbox every couple of minutes.
import { createClient } from "npm:@supabase/supabase-js@2";
import { classifyDm, rentalReply, type Intent } from "./igIntent.ts";
import { hmacSha256Hex, safeEqual } from "./crypto.ts";
import { serverKey } from "./db.ts";

export type Env = (k: string) => string | undefined;

export interface InboundDm {
  mid: string;            // message id (dedupe key)
  sender: string;         // Instagram-scoped id of the customer
  text: string;
  at: number;             // ms
  adId?: string | null;   // set when the chat was opened from an ad
  via: "webhook" | "poll";
}

export interface BotStore {
  seen(mid: string): Promise<boolean>;
  log(row: Record<string, unknown>): Promise<void>;
  contact(igsid: string): Promise<{ last_bot_reply_at?: string | null; last_human_reply_at?: string | null } | null>;
  touch(igsid: string, patch: Record<string, unknown>): Promise<void>;
  isOwnSend(mid: string): Promise<boolean>;
  cronKey(): Promise<string | null>;
  getConfig(key: string): Promise<string | null>;
  setConfig(key: string, value: string): Promise<void>;
}

export interface BotDeps {
  env: Env;
  store: BotStore;
  send: (recipient: string, text: string) => Promise<{ mid?: string }>;
  now?: () => number;
}

const DAY = 24 * 3600_000;
const HUMAN_QUIET = 6 * 3600_000; // don't jump into a chat the team replied to in the last 6 hours

export function rentalAdIds(env: Env): string[] {
  return (env("IG_RENTAL_AD_IDS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Decides and (maybe) replies to one customer message. Returns what it did. */
export async function handleDm(m: InboundDm, deps: BotDeps): Promise<string> {
  const { store } = deps;
  const now = deps.now?.() ?? Date.now();
  if (!m.text?.trim() || !m.mid || !m.sender) return "ignored_empty";
  if (await store.seen(m.mid)) return "duplicate";
  if (now - m.at > 2 * 3600_000) { await store.log({ mid: m.mid, sender: m.sender, text: m.text, via: m.via, action: "skipped_old" }); return "skipped_old"; }

  const fromRentalAd = !!m.adId && (rentalAdIds(deps.env).length === 0 || rentalAdIds(deps.env).includes(String(m.adId)));
  const c = classifyDm(m.text, { fromRentalAd });
  const base = { mid: m.mid, sender: m.sender, text: m.text.slice(0, 1000), via: m.via, intent: c.intent, rental_score: c.rental, cafe_score: c.cafe, ad_id: m.adId ?? null };

  let action = "left_for_team";
  if (c.intent === "rental" || c.intent === "mixed") {
    const ct = await store.contact(m.sender);
    if (ct?.last_bot_reply_at && now - Date.parse(ct.last_bot_reply_at) < DAY) action = "skipped_already_replied_today";
    else if (ct?.last_human_reply_at && now - Date.parse(ct.last_human_reply_at) < HUMAN_QUIET) action = "skipped_team_is_chatting";
    else if (deps.env("IG_BOT_ENABLED") === "false") action = "skipped_bot_off";
    else {
      try {
        const sent = await deps.send(m.sender, rentalReply(c.intent as Intent));
        await store.touch(m.sender, { last_bot_reply_at: new Date(now).toISOString() });
        await store.log({ ...base, action: "replied", reply_mid: sent.mid ?? null });
        return "replied";
      } catch (e) {
        await store.log({ ...base, action: "send_failed", error: String((e as Error).message ?? e).slice(0, 500) });
        return "send_failed";
      }
    }
  }
  await store.log({ ...base, action });
  return action;
}

/** Our own outgoing message (echo): if a person on the team sent it, the bot keeps out of that chat for a while. */
export async function handleEcho(recipient: string, mid: string, at: number, deps: BotDeps) {
  if (!recipient || await deps.store.isOwnSend(mid)) return;
  await deps.store.touch(recipient, { last_human_reply_at: new Date(at).toISOString() });
}

// ---------- webhook ----------

export async function verifySignature(raw: string, header: string | null, appSecret: string | undefined): Promise<boolean> {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  return safeEqual(header.slice(7), await hmacSha256Hex(appSecret, raw));
}

/** Pulls customer messages + echoes out of a Meta webhook body (Instagram "messages" field). */
export function parseWebhook(body: any, ownId?: string): { dms: InboundDm[]; echoes: { recipient: string; mid: string; at: number }[] } {
  const dms: InboundDm[] = [], echoes: { recipient: string; mid: string; at: number }[] = [];
  for (const entry of body?.entry ?? []) {
    for (const ev of entry?.messaging ?? []) {
      const msg = ev?.message; if (!msg) continue;
      const at = Number(ev.timestamp) || Date.now();
      if (msg.is_echo || (ownId && ev.sender?.id === ownId)) { echoes.push({ recipient: ev.recipient?.id, mid: msg.mid, at }); continue; }
      const ref = msg.referral ?? ev.referral;
      dms.push({ mid: msg.mid, sender: ev.sender?.id, text: msg.text ?? "", at, adId: ref?.ad_id ?? null, via: "webhook" });
    }
  }
  return { dms, echoes };
}

// ---------- Instagram API ----------
// Two Meta setups are supported:
//  - "unified" (default; new Meta apps only offer this): a never-expiring business token,
//    calls go to graph.facebook.com/<IG account id>/…
//  - "instagram" (older apps, set IG_LOGIN=instagram): an Instagram user token that must be
//    renewed, calls go to graph.instagram.com/me/…

type Mode = "unified" | "instagram";
export const igMode = (env: Env): Mode => (env("IG_LOGIN") === "instagram" ? "instagram" : "unified");
const graph = (m: Mode) => m === "instagram" ? "https://graph.instagram.com/v23.0" : "https://graph.facebook.com/v23.0";

/** Access token: the auto-renewed one saved in ig_bot_config, else the IG_ACCESS_TOKEN secret. */
export async function igToken(env: Env, store: BotStore): Promise<string> {
  return (await store.getConfig("ig_token").catch(() => null)) || env("IG_ACCESS_TOKEN") || "";
}

/** The Instagram account's id: IG_ACCOUNT_ID, else found once with the token and remembered. */
export async function igAccountId(env: Env, store: BotStore, fetcher: typeof fetch = fetch): Promise<string> {
  const fixed = env("IG_ACCOUNT_ID"); if (fixed) return fixed;
  const saved = await store.getConfig("ig_account_id").catch(() => null); if (saved) return saved;
  const mode = igMode(env), token = await igToken(env, store);
  const url = mode === "unified" ? `${graph(mode)}/me/assigned_instagram_accounts?fields=id,username` : `${graph(mode)}/me?fields=user_id,username`;
  const r = await fetcher(url, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`account ${r.status}: ${j?.error?.message ?? "error"}`);
  const acc = mode === "unified" ? j.data?.[0] : j;
  const id = String(acc?.user_id ?? acc?.id ?? "");
  if (!id) throw new Error("no Instagram account on this token");
  await store.setConfig("ig_account_id", id);
  if (acc?.username) await store.setConfig("ig_username", String(acc.username));
  return id;
}

/** Instagram-login tokens last 60 days: renew about weekly. Unified tokens never expire. */
export async function maybeRefreshToken(env: Env, store: BotStore, fetcher: typeof fetch = fetch, now = Date.now()) {
  if (igMode(env) === "unified") return "never_expires";
  const last = Number(await store.getConfig("ig_token_refreshed_at") ?? 0);
  if (now - last < 7 * 24 * 3600_000) return "fresh";
  const r = await fetcher(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(await igToken(env, store))}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) return "refresh_failed";
  await store.setConfig("ig_token", j.access_token);
  await store.setConfig("ig_token_refreshed_at", String(now));
  return "refreshed";
}

// ---------- connecting the account (Unified login) ----------
// /ig-bot/connect sends the owner to Meta's login; Meta sends them back to /ig-bot/callback with a
// code, which we swap for the token and keep in ig_bot_config. Nobody copies the token by hand.
// Only the expected Instagram account (IG_ACCOUNT_ID) is accepted, so a stranger can't swap it.

export const IG_APP_ID_DEFAULT = "1171747801930097";      // public Meta app id (WAGMI DM Bot)
export const IG_CONFIG_ID_DEFAULT = "1687408150092463";   // public login configuration id
export const IG_ACCOUNT_DEFAULT = "17841423569802680";    // @wagmigaming

export function connectUrl(env: Env, redirectUri: string, state: string) {
  const q = new URLSearchParams({
    client_id: env("IG_APP_ID") || IG_APP_ID_DEFAULT,
    config_id: env("IG_CONFIG_ID") || IG_CONFIG_ID_DEFAULT,
    redirect_uri: redirectUri, response_type: "code", state,
  });
  return `https://www.facebook.com/v23.0/dialog/oauth?${q}`;
}

export async function finishConnect(env: Env, store: BotStore, code: string, redirectUri: string, fetcher: typeof fetch = fetch) {
  const q = new URLSearchParams({
    client_id: env("IG_APP_ID") || IG_APP_ID_DEFAULT,
    client_secret: env("IG_APP_SECRET") ?? "",
    redirect_uri: redirectUri, code,
  });
  const r = await fetcher(`https://graph.facebook.com/v23.0/oauth/access_token?${q}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`token ${r.status}: ${j?.error?.message ?? "no token"}`);
  const a = await fetcher(`https://graph.facebook.com/v23.0/me/assigned_instagram_accounts?fields=id,username`, { headers: { Authorization: `Bearer ${j.access_token}` } });
  const aj = await a.json().catch(() => ({}));
  const want = env("IG_ACCOUNT_ID") || IG_ACCOUNT_DEFAULT;
  const acc = (aj.data ?? []).find((x: any) => String(x.id) === want);
  if (!acc) throw new Error("this login didn't share the WAGMI Instagram account");
  await store.setConfig("ig_token", j.access_token);
  await store.setConfig("ig_account_id", want);
  if (acc.username) await store.setConfig("ig_username", String(acc.username));
  return await subscribeAccount(env, store, fetcher);
}

/** Unified setup only: ask Meta to send this account's DMs to our webhook. */
export async function subscribeAccount(env: Env, store: BotStore, fetcher: typeof fetch = fetch) {
  const mode = igMode(env);
  const id = await igAccountId(env, store, fetcher);
  const who = mode === "unified" ? id : "me";
  const r = await fetcher(`${graph(mode)}/${who}/subscribed_apps?subscribed_fields=messages`, {
    method: "POST", headers: { Authorization: `Bearer ${await igToken(env, store)}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`subscribe ${r.status}: ${j?.error?.message ?? "error"}`);
  return { account: id, username: await store.getConfig("ig_username").catch(() => null), subscribed: !!j.success };
}

export function igSender(env: Env, store: BotStore, fetcher: typeof fetch = fetch) {
  return async (recipient: string, text: string) => {
    const mode = igMode(env);
    const who = mode === "unified" ? await igAccountId(env, store, fetcher) : "me";
    const r = await fetcher(`${graph(mode)}/${who}/messages`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${await igToken(env, store)}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: recipient }, message: { text } }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`send ${r.status}: ${j?.error?.message ?? "error"}`);
    return { mid: j.message_id };
  };
}

/** Backup: recent messages from the inbox (for when Meta doesn't deliver the webhook). */
export async function pollInbox(env: Env, store: BotStore, fetcher: typeof fetch = fetch): Promise<{ dms: InboundDm[]; echoes: { recipient: string; mid: string; at: number }[] }> {
  const mode = igMode(env), token = await igToken(env, store);
  const ownId = await igAccountId(env, store, fetcher);
  const who = mode === "unified" ? ownId : "me";
  const url = `${graph(mode)}/${who}/conversations?platform=instagram&limit=25&fields=updated_time,messages.limit(5){id,created_time,from,to,message}`;
  const r = await fetcher(url, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  if (!r.ok) throw new Error(`poll ${r.status}: ${j?.error?.message ?? "error"}`);
  const dms: InboundDm[] = [], echoes: { recipient: string; mid: string; at: number }[] = [];
  const since = Date.now() - 30 * 60_000;
  for (const conv of j.data ?? []) {
    for (const m of conv.messages?.data ?? []) {
      const at = Date.parse(m.created_time); if (!(at > since)) continue;
      const from = String(m.from?.id ?? "");
      if (from === ownId) echoes.push({ recipient: String(m.to?.data?.[0]?.id ?? ""), mid: m.id, at });
      else dms.push({ mid: m.id, sender: from, text: m.message ?? "", at, adId: null, via: "poll" });
    }
  }
  // Oldest first, so a chat is handled in order
  dms.sort((a, b) => a.at - b.at);
  return { dms, echoes };
}

// ---------- storage (Supabase, server key only) ----------

export function supabaseBotStore(env: Env): BotStore {
  const sb = createClient(env("SUPABASE_URL")!, serverKey(env), { auth: { persistSession: false } });
  const ok = async (q: any) => { const { data, error } = await q; if (error) throw new Error(error.message); return data; };
  return {
    async seen(mid) { return (await ok(sb.from("ig_bot_log").select("mid").eq("mid", mid).limit(1))).length > 0; },
    async log(row) {
      const { error } = await sb.from("ig_bot_log").insert(row);
      if (error && !/duplicate key/i.test(error.message)) throw new Error(error.message);
    },
    async contact(id) { return (await ok(sb.from("ig_bot_contacts").select("*").eq("igsid", id).limit(1)))[0] ?? null; },
    async touch(id, patch) { await ok(sb.from("ig_bot_contacts").upsert({ igsid: id, ...patch }, { onConflict: "igsid" })); },
    async isOwnSend(mid) { return (await ok(sb.from("ig_bot_log").select("mid").eq("reply_mid", mid).limit(1))).length > 0; },
    async cronKey() { return this.getConfig("cron_key"); },
    async getConfig(key) { return (await ok(sb.from("ig_bot_config").select("value").eq("key", key).limit(1)))[0]?.value ?? null; },
    async setConfig(key, value) { await ok(sb.from("ig_bot_config").upsert({ key, value }, { onConflict: "key" })); },
  };
}
