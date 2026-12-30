// Database access. The real version uses the service role key that Supabase gives
// Edge Functions automatically (SUPABASE_SERVICE_ROLE_KEY). It never leaves the server.
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

export type Booking = Record<string, any> & { id: string };

export interface Db {
  insert(row: Record<string, unknown>): Promise<Booking>;
  get(id: string): Promise<Booking | null>;
  getByOrder(orderId: string): Promise<Booking | null>;
  update(id: string, patch: Record<string, unknown>): Promise<Booking>;
  /** Bookings holding a PS5 in [start, end): paid/active, pay step opened in the last 30 min,
   *  or a UPI payment screenshot sent in the last 2 hours (waiting for staff to confirm). */
  countOverlapping(startIso: string, endIso: string, excludeId?: string): Promise<number>;
  countByPhoneSince(phone: string, sinceIso: string): Promise<number>;
  countKycSince(sinceIso: string): Promise<number>;
  settings(): Promise<Record<string, string>>;
  /** Saves a private file (selfie / address proof) to the rental-docs bucket. */
  uploadDoc(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

const T = "rental_bookings";

/** Server key: the new SUPABASE_SECRET_KEYS (JSON) if present, else the legacy service role key. */
export function serverKey(env: (k: string) => string | undefined): string {
  const raw = env("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, string>;
      const k = keys.default ?? Object.values(keys)[0];
      if (k) return k;
    } catch { /* fall through */ }
  }
  const legacy = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!legacy) throw new Error("No Supabase server key available to the function");
  return legacy;
}

export function supabaseDb(env: (k: string) => string | undefined): Db {
  const sb: SupabaseClient = createClient(env("SUPABASE_URL")!, serverKey(env), {
    auth: { persistSession: false },
  });
  const one = async (q: any) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };
  return {
    insert: (row) => one(sb.from(T).insert(row).select().single()),
    get: async (id) => (await one(sb.from(T).select("*").eq("id", id).limit(1)))[0] ?? null,
    getByOrder: async (o) => (await one(sb.from(T).select("*").eq("razorpay_order_id", o).limit(1)))[0] ?? null,
    update: (id, patch) => one(sb.from(T).update(patch).eq("id", id).select().single()),
    async countOverlapping(start, end, excludeId) {
      const holdSince = new Date(Date.now() - 30 * 60_000).toISOString();
      const proofSince = new Date(Date.now() - 2 * 3600_000).toISOString();
      let q = sb.from(T).select("id", { count: "exact", head: true })
        .lt("start_at", end).gt("end_at", start)
        .or(`status.in.(paid,active),and(status.eq.payment_pending,order_created_at.gt.${holdSince}),and(status.eq.payment_submitted,payment_submitted_at.gt.${proofSince})`);
      if (excludeId) q = q.neq("id", excludeId);
      const { count, error } = await q;
      if (error) throw new Error(error.message);
      return count ?? 0;
    },
    async countByPhoneSince(phone, since) {
      const { count, error } = await sb.from(T).select("id", { count: "exact", head: true })
        .eq("phone", phone).gte("created_at", since);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },
    async countKycSince(since) {
      const { count, error } = await sb.from(T).select("id", { count: "exact", head: true })
        .gt("kyc_attempts", 0).gte("created_at", since);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },
    async uploadDoc(path, bytes, contentType) {
      const { error } = await sb.storage.from("rental-docs").upload(path, bytes, { contentType, upsert: true });
      if (error) throw new Error(`storage: ${error.message}`);
    },
    async settings() {
      const rows = await one(sb.from("rental_settings").select("key,value"));
      return Object.fromEntries((rows ?? []).map((r: any) => [r.key, r.value]));
    },
  };
}
