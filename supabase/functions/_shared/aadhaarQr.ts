// Aadhaar Secure QR: decode + verify UIDAI's digital signature. Free, no third party.
//
// The QR holds one big decimal number. It is the big-endian form of GZIP-compressed bytes.
// After decompression: text fields separated by 0xFF (ISO-8859-1), then the photo, then
// (legacy layout only) 32-byte email/mobile hashes, and finally a 256-byte RSA signature
// (SHA256withRSA) over every byte before it, made with a UIDAI offline certificate.
//
//   Legacy layout:  16 fields, photo, [email hash], [mobile hash], signature
//   V2/V3/V5:       "V2", 16 fields, mobile (last 4 digits; V5 cards print it masked, e.g. "xxxxxx1234"),
//                   [V5: a few more short fields], photo, signature
// Any newer "V<n>" is accepted too, as long as the fields parse and UIDAI's signature verifies:
// the signature, not the version number, is what proves the QR is genuine.
//
// We don't store the decoded reference id, the QR's photo or the raw QR. (The customer's
// Aadhaar photos are stored privately in the rental-docs bucket, with their consent.)

import type { UidaiKey } from "./uidaiKeys.ts";

export const SIGNATURE_BYTES = 256;
const MAX_DIGITS = 9000;
const MAX_DECOMPRESSED = 64 * 1024;
const MIN_VERSION = 2;
const FIELDS = [
  "email_mobile", "reference_id", "name", "dob", "gender",
  "careof", "dist", "landmark", "house", "loc", "pc", "po", "state", "street", "subdist", "vtc",
] as const;

export interface AadhaarQr {
  version: string | null;
  referenceId: string;
  name: string;
  dob: string;
  gender: string;
  address: Record<string, string>;
  pincode: string;
  mobileLastFour: string | null;
  mobileHashHex: string | null;
  signed: Uint8Array;
  signature: Uint8Array;
}

export class QrError extends Error {}

export function decimalToBytes(digits: string): Uint8Array {
  const s = String(digits ?? "").trim();
  if (!/^\d+$/.test(s) || s.length > MAX_DIGITS) throw new QrError("not_aadhaar_qr");
  let hex = BigInt(s).toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new QrError("not_aadhaar_qr");
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_DECOMPRESSED) throw new QrError("too_large");
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof QrError) throw e;
    throw new QrError("not_aadhaar_qr");
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

const latin1 = new TextDecoder("latin1");

export async function parseSecureQr(digits: string): Promise<AadhaarQr> {
  const bytes = await gunzip(decimalToBytes(digits));
  if (bytes.length <= SIGNATURE_BYTES + 20) throw new QrError("not_aadhaar_qr");
  const signed = bytes.subarray(0, bytes.length - SIGNATURE_BYTES);
  const signature = bytes.subarray(bytes.length - SIGNATURE_BYTES);

  // Version marker?
  let version: string | null = null;
  const firstSep = signed.indexOf(0xff);
  const first = firstSep > 0 ? latin1.decode(signed.subarray(0, firstSep)) : "";
  if (/^V\d+$/.test(first)) {
    if (Number(first.slice(1)) < MIN_VERSION) throw new QrError("unsupported_version");
    version = first;
  }
  const names: string[] = version ? ["version", ...FIELDS, "mobile_last_four"] : [...FIELDS];
  const f: Record<string, string> = {};
  let offset = 0;
  for (const n of names) {
    const end = signed.indexOf(0xff, offset);
    if (end < 0) throw new QrError("not_aadhaar_qr");
    f[n] = latin1.decode(signed.subarray(offset, end)).trim();
    offset = end + 1;
  }
  if (!["0", "1", "2", "3"].includes(f.email_mobile)) throw new QrError("not_aadhaar_qr");
  if (!f.name || !f.reference_id) throw new QrError("not_aadhaar_qr");

  let mobileHashHex: string | null = null;
  if (!version && ["2", "3"].includes(f.email_mobile) && signed.length - offset >= 32) {
    // Mobile hash is the last 32 bytes before the signature.
    mobileHashHex = [...signed.subarray(signed.length - 32)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const address: Record<string, string> = {};
  for (const k of ["careof", "house", "street", "landmark", "loc", "vtc", "po", "subdist", "dist", "state", "pc"]) {
    if (f[k]) address[k] = f[k];
  }
  const ml4 = (f.mobile_last_four ?? "").match(/(\d{4})$/)?.[1] ?? "";
  return {
    version, referenceId: f.reference_id, name: f.name, dob: f.dob, gender: f.gender,
    address, pincode: f.pc ?? "", mobileLastFour: /^\d{4}$/.test(ml4) ? ml4 : null,
    mobileHashHex, signed, signature,
  };
}

/** What we can say about a QR without any personal data: for the issue log when a check fails. */
export async function qrDiagnostics(digits: string): Promise<{ digits: number; gzip: boolean; version: string | null; fields: number | null }> {
  const out = { digits: digits.length, gzip: false, version: null as string | null, fields: null as number | null };
  if (!/^\d{100,9000}$/.test(digits)) return out;
  try {
    const bytes = await gunzip(decimalToBytes(digits));
    out.gzip = true;
    const head = bytes.subarray(0, Math.min(bytes.length, 600));
    const first = latin1.decode(head.subarray(0, Math.max(0, head.indexOf(0xff))));
    out.version = /^V\d+$/.test(first) ? first : null;
    out.fields = head.reduce((n, b) => n + (b === 0xff ? 1 : 0), 0);
  } catch { /* not a gzip QR */ }
  return out;
}

/** True if UIDAI (one of the pinned keys) signed this QR. Returns the key label. */
export async function verifyUidaiSignature(qr: AadhaarQr, keys: UidaiKey[]): Promise<string | null> {
  if (qr.signature.length !== SIGNATURE_BYTES) return null;
  for (const k of keys) {
    const der = Uint8Array.from(atob(k.spki), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("spki", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, qr.signature as Uint8Array<ArrayBuffer>, qr.signed as Uint8Array<ArrayBuffer>)) return k.label;
  }
  return null;
}

/**
 * Does the phone the customer typed match the mobile registered with this Aadhaar?
 * V2+: compares the last 4 digits. Legacy: UIDAI's hash = SHA-256 applied N times to the
 * 10-digit mobile, N = last digit of the Aadhaar number (4th char of reference id), min 1.
 * Returns null if the QR doesn't carry a mobile.
 */
export async function phoneMatches(qr: AadhaarQr, phone10: string): Promise<boolean | null> {
  if (qr.mobileLastFour) return phone10.endsWith(qr.mobileLastFour);
  if (!qr.mobileHashHex) return null;
  const n = Math.max(1, Number(qr.referenceId.charAt(3)) || 0);
  let data: Uint8Array<ArrayBuffer> = new TextEncoder().encode(phone10);
  let hex = "";
  for (let i = 0; i < n; i++) {
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    hex = [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
    data = new TextEncoder().encode(hex);
  }
  return hex === qr.mobileHashHex;
}

export function formatQrAddress(a: Record<string, string>): string {
  const parts = ["house", "street", "landmark", "loc", "vtc", "po", "subdist", "dist", "state"]
    .map((k) => a[k]).filter(Boolean);
  const dedup = parts.filter((p, i) => parts.indexOf(p) === i);
  return dedup.join(", ") + (a.pc ? ` - ${a.pc}` : "");
}

// ---------------- Address check ----------------
// The address matches when the pincode is the same AND at least 70% of the words the customer
// typed are found in the Aadhaar address (small spelling differences allowed).
export const ADDRESS_MATCH_THRESHOLD = 0.7;

const ADDRESS_STOPWORDS = new Set([
  "near", "nr", "opp", "opposite", "behind", "beside", "next", "to", "the", "of", "and", "at", "in", "on",
  "flat", "no", "house", "plot", "road", "rd", "street", "st", "lane", "marg", "post", "po", "dist",
  "district", "tal", "taluka", "tehsil", "india", "s", "o", "w", "d", "c", "co", "so", "wo", "do",
]);

export function addressTokens(text: string): string[] {
  return String(text ?? "").toLowerCase()
    .replace(/\b\d{6}\b/g, " ")          // pincode is checked separately
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && (t.length >= 2 || /\d/.test(t)) && !ADDRESS_STOPWORDS.has(t));
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function tokenMatches(t: string, pool: string[]): boolean {
  for (const p of pool) {
    if (p === t) return true;
    if (t.length >= 4 && p.length >= 4 && (p.includes(t) || t.includes(p))) return true;
    if (t.length >= 4 && p.length >= 4 && 1 - levenshtein(t, p) / Math.max(t.length, p.length) >= 0.8) return true;
  }
  return false;
}

/** Share (0..1) of the typed address's words that appear in the Aadhaar address. */
export function addressScore(typed: string, aadhaar: Record<string, string>): number {
  const pool = addressTokens(Object.entries(aadhaar).filter(([k]) => k !== "pc" && k !== "careof").map(([, v]) => v).join(" "));
  const words = [...new Set(addressTokens(typed))];
  if (!words.length || !pool.length) return 0;
  return words.filter((w) => tokenMatches(w, pool)).length / words.length;
}

export function addressCheck(typedAddress: string, typedPin: string, aadhaar: Record<string, string>) {
  const pinMatch = !!aadhaar.pc && String(typedPin).trim() === String(aadhaar.pc).trim();
  const score = addressScore(typedAddress, aadhaar);
  return { pinMatch, score: Math.round(score * 100), match: pinMatch && score >= ADDRESS_MATCH_THRESHOLD };
}

/** Address proof (bill, rent agreement): text read from the document must show the typed pincode AND
 *  at least 70% of the typed address words (same fuzzy word match as the Aadhaar check). */
export function proofAddressCheck(typedAddress: string, typedPin: string, proofText: string) {
  const pin = String(typedPin).trim();
  const text = String(proofText ?? "");
  const pinMatch = /^\d{6}$/.test(pin) && new RegExp(`(^|\\D)${pin.slice(0, 3)}\\s?-?\\s?${pin.slice(3)}(\\D|$)`).test(text);
  const pool = addressTokens(text);
  const words = [...new Set(addressTokens(typedAddress))];
  const score = !words.length || !pool.length ? 0 : words.filter((w) => tokenMatches(w, pool)).length / words.length;
  return { pinMatch, score: Math.round(score * 100), match: pinMatch && score >= ADDRESS_MATCH_THRESHOLD };
}
