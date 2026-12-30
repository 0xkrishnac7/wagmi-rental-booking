// Reads an Instagram DM and decides whether it's a PS5 *rental* enquiry (bot replies with the booking
// link) or something for the café team (bot stays quiet). Works on English, Hinglish and simple
// Hindi/Marathi words. Conservative: when unsure, it leaves the message for a person.

export type Intent = "rental" | "mixed" | "cafe" | "unclear";

// Strong signs someone wants to take a PS5 home.
const RENTAL: RegExp[] = [
  /\brent(s|al|als|ing|ed)?\b/, /\bon\s+hire\b/, /\bhire\b/, /\blease\b/,
  /\bkira[yi]?a?e?\b/, /\bkiraye?\b/, /\bkiray[ae]\b/, /\bbhad[ea]\b/, /\bbhadyane\b/, /\bbhadyavar\b/, /किराय|किराए|भाड्याने|भाडे|रेंट/,
  /\bghar\s*(pe|par|me|mein|le\s*ja|ke\s*liye)\b/, /\bghari\b/, /\bat\s+(my\s+)?home\b/, /\bfor\s+(my\s+)?home\b/, /\b(take|taking|bring)\s+(it\s+|a\s+|the\s+)?(ps5|console|playstation)?\s*home\b/,
  /\bhome\s+(delivery|use|setup)\b/, /\bdeliver(y|ed)?\b/, /\bdrop\s*(off)?\b/, /\bpick\s*-?\s*up\b/, /\bporter\b/,
  /\b(1|one|2|two|3|three|7|seven|30)\s*(day|days|din)\b/, /\b(a|one|1|per)\s*(week|month)\b/, /\bweekly\b/, /\bmonthly\b/, /\bweekend\b/, /\bper\s*day\b/, /\b\/\s*day\b/, /\b24\s*(hr|hrs|hour|hours)\b/, /\b12\s*(hr|hrs|hour|hours)\b/,
  /\bdeposit\b/, /\bsecurity\b/, /\baadhaa?r\b/, /\bkyc\b/,
  /\bbooking\s*link\b/, /\bbook\s+(a\s+)?(ps5|console|playstation)\b/, /\b400\b/,
];
// Signs it's about playing at the café.
const CAFE: RegExp[] = [
  /\bcaf[eé]\b/, /\bvisit\b/, /\bcome\s+(to|over|today|tomorrow|now)\b/, /\bwalk\s*-?\s*in\b/,
  /\btimings?\b/, /\b(open|close|closing|opening)\b/, /\bhours?\b(?!\s*(ps5|rent))/, /\bper\s*(hr|hour)\b/, /\bhourly\b/, /\/\s*hr\b/, /\bslot\b/,
  /\btournament\b/, /\bbirthday\b/, /\bparty\b/, /\bnye\b/, /\bnew\s*year\b/, /\bevent\b/, /\bcorporate\b/,
  /\bpc\b/, /\bpcs\b/, /\bvr\b/, /\bsim(ulator)?\b/, /\bracing\b/, /\bprojector\b/, /\btekken\s*3\b/, /\barcade\b/,
  /\bhappy\s*hours?\b/, /\bmembership\b/, /\bfood\b/, /\bsnacks?\b/, /\bcombo\b/,
  /\b80\b/, /\b99\b/, /\b150\b/,
];
// Words that make a "how much / details" question count, once we already know the topic.
const PRICE_ASK = /\b(price|prices|pricing|rate|rates|cost|charges?|kitna|kitne|kya\s*rate|details?|info|interested|available|availability|how\s*much)\b|\?|₹/;

export interface IntentContext { fromRentalAd?: boolean }

export function classifyDm(raw: string, ctx: IntentContext = {}): { intent: Intent; rental: number; cafe: number } {
  const t = String(raw ?? "").toLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").trim();
  const rental = RENTAL.filter((r) => r.test(t)).length;
  // "hours" inside a rental plan ("24 hours") isn't a café signal
  const cafe = CAFE.filter((r) => r.test(t.replace(/\b(12|24)\s*(hr|hrs|hour|hours)\b/g, ""))).length;
  let intent: Intent;
  if (rental && cafe) intent = rental >= cafe + 2 ? "rental" : "mixed";
  else if (rental) intent = "rental";
  else if (cafe) intent = "cafe";
  else intent = "unclear";
  // Came from the PS5-rental ad and asked something general ("price?", "details", "hi"): it's about the rental.
  if (ctx.fromRentalAd && intent === "unclear") intent = "rental";
  if (ctx.fromRentalAd && intent === "cafe" && !PRICE_ASK.test(t) && cafe < 2) intent = "unclear";
  return { intent, rental, cafe };
}

export const BOOKING_URL = "https://gamingrental.wagmitribe.xyz";

export function rentalReply(intent: Intent): string {
  const body = `🎮 Rent a PS5 for home: book online in 2 minutes 👉 ${BOOKING_URL}\n\n` +
    "• 12 hrs ₹800 · 24 hrs ₹1,200 · 3 days ₹2,900 · 1 week ₹3,900 · 1 month ₹12,000 (just ₹400/day)\n" +
    "• 2 controllers + 1 game free with every plan\n" +
    "• ₹2,000 refundable deposit · pay by UPI · Aadhaar check takes 2 minutes\n" +
    "• Free delivery on 1 week & 1 month plans (11 AM–2 PM)\n\n";
  return intent === "mixed"
    ? `Hey! 👋 Thanks for messaging WAGMI Gaming.\n\n${body}For your other question, our team will reply here shortly 🙌`
    : `Hey! 👋 Thanks for messaging WAGMI Gaming.\n\n${body}Any questions? Reply here or WhatsApp +91 92723 99298 🙌`;
}
