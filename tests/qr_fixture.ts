// Builds Aadhaar Secure QR payloads in UIDAI's exact format, signed with a TEST key.
// Lets us test the whole check without real Aadhaar data.
import type { UidaiKey } from "../supabase/functions/_shared/uidaiKeys.ts";

export interface FakeId {
  version?: "V2" | "V5" | "V7" | null; name: string; dob: string; gender?: string; mobile?: string;
  aadhaarLast4?: string; pc?: string; photoBytes?: number;
}

export async function testKeyPair() {
  const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  const key: UidaiKey = { label: "TEST KEY", sha256: "test", spki: btoa(String.fromCharCode(...spki)) };
  return { privateKey: kp.privateKey, key };
}

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function sha256Times(s: string, n: number): Promise<Uint8Array> {
  let data = new TextEncoder().encode(s); let h = new Uint8Array();
  for (let i = 0; i < Math.max(1, n); i++) {
    h = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    data = new TextEncoder().encode([...h].map((b) => b.toString(16).padStart(2, "0")).join(""));
  }
  return h;
}

export async function makeQr(id: FakeId, privateKey: CryptoKey): Promise<string> {
  const last4 = id.aadhaarLast4 ?? "1234";
  const refId = last4 + "20261228103000123";
  const mobileFlag = id.mobile ? "2" : "0";
  const fields = [
    mobileFlag, refId, id.name, id.dob, id.gender ?? "M",
    "S/O Test Father", "Pune", "Near Bellagio", "B-402", "Bhintade Nagar", id.pc ?? "411060",
    "Undri", "Maharashtra", "Undri Road", "Haveli", "Undri",
  ];
  // Stand-in photo: random bytes (like a real JPEG 2000, they barely compress), 0xFF included.
  const photo = crypto.getRandomValues(new Uint8Array(id.photoBytes ?? 300));
  let body: Uint8Array;
  if (id.version) {
    // V2: last 4 digits of the mobile. V5 (2026 cards): masked mobile "xxxxxx1234", then 2 more short fields.
    const mob = id.mobile ? (id.version === "V2" ? id.mobile.slice(-4) : "xxxxxx" + id.mobile.slice(-4)) : "";
    const extra = id.version === "V2" ? [] : ["", "N"];
    const text = [id.version, ...fields, mob, ...extra].join("\xff") + "\xff";
    body = cat(latin1(text), photo);
  } else {
    const text = fields.join("\xff") + "\xff";
    const hash = id.mobile ? await sha256Times(id.mobile, Number(last4.charAt(3))) : new Uint8Array();
    body = cat(latin1(text), photo, hash);
  }
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, body as Uint8Array<ArrayBuffer>));
  const raw = cat(body, sig);
  const gz = new Uint8Array(await new Response(new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  const hex = [...gz].map((b) => b.toString(16).padStart(2, "0")).join("");
  return BigInt("0x" + hex).toString(10);
}
