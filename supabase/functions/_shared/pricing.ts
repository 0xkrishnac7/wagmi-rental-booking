// The rate card. This is the ONLY place prices live: the booking page reads them from here,
// and the amount charged is always worked out here on the server.
// Source: WAGMI "PS5 Rental with GTA VI" poster (Dec 2026).

export type PlanId = "12h" | "24h" | "3d" | "1w" | "1m";

export interface Plan {
  id: PlanId;
  label: string;
  hours: number;
  rent: number;     // ₹
  deposit: number;  // ₹, refundable
  controller: number; // ₹ per extra controller for this plan
  note: string;
}

export const PLANS: Plan[] = [
  { id: "12h", label: "12 Hours", hours: 12,  rent: 800,   deposit: 2000, controller: 250,  note: "Same day, back by midnight" },
  { id: "24h", label: "24 Hours", hours: 24,  rent: 1200,  deposit: 2000, controller: 250,  note: "₹1,200 / day" },
  { id: "3d",  label: "3 Days",   hours: 72,  rent: 2900,  deposit: 2000, controller: 450,  note: "≈ ₹967 / day" },
  { id: "1w",  label: "1 Week",   hours: 168, rent: 3900,  deposit: 2000, controller: 700,  note: "≈ ₹557 / day" },
  { id: "1m",  label: "1 Month",  hours: 720, rent: 12000, deposit: 2000, controller: 1000, note: "Just ₹400 / day" },
];

export const INCLUDED = "PS5 + 2 controllers + 1 game of your choice";

// Add-ons: charged once per booking. Extra controller price depends on the plan (Plan.controller):
// up to 1 day ₹250, 3 days ₹450, 1 week ₹700, 1 month ₹1,000.
export const ADDONS = {
  controller: { label: "Extra controller", max: 2 }, // PS5 takes 4 in total
};

// ---------------- Games (from "Paid Games Rental.xlsx", Dec 2026) ----------------
// Paid games: price per booking by plan length. One paid game is free with every plan.
export type GameTier = "short" | "week" | "month";
export interface PaidGame { id: string; name: string; price: Record<GameTier, number> }
const g = (id: string, name: string, short: number, week: number, month: number): PaidGame =>
  ({ id, name, price: { short, week, month } });
export const PAID_GAMES: PaidGame[] = [
  g("gta6", "GTA VI", 250, 700, 1000),
  g("fc27", "FC 27", 250, 700, 1000),
  g("wwe2k26", "WWE 2K26", 250, 700, 1000),
  g("tekken8", "Tekken 8", 150, 300, 700),
  g("rdr2", "Red Dead Redemption 2", 100, 250, 500),
  g("gt7", "Gran Turismo 7", 100, 250, 500),
  g("crew", "The Crew Motorfest", 150, 350, 700),
  g("yotei", "Ghost of Yotei", 250, 700, 1000),
  g("tlou1", "The Last of Us Remastered", 100, 250, 500),
  g("tlou2", "The Last of Us Part II", 100, 250, 500),
  g("bo6", "Call of Duty: Black Ops 6", 250, 700, 1000),
  g("f126", "F1 26", 250, 700, 1000),
  g("mk1", "Mortal Kombat 1", 100, 250, 500),
  g("wukong", "Black Myth: Wukong", 250, 700, 1000),
  g("gta5", "GTA V", 100, 250, 500),
  g("cricket26", "Cricket 26", 250, 700, 1000),
  g("gowr", "God of War Ragnarök", 150, 350, 700),
  g("spidey2", "Marvel's Spider-Man 2", 250, 700, 1000),
  g("milesm", "Spider-Man: Miles Morales", 150, 350, 700),
  g("acshadows", "Assassin's Creed Shadows", 100, 250, 500),
];
// Free-to-play games, by category.
export const FREE_GAMES: { group: string; games: { id: string; name: string }[] }[] = [
  { group: "Shooters", games: [["valorant", "Valorant"], ["fortnite", "Fortnite"], ["rivals", "Marvel Rivals"], ["warzone", "Call of Duty: Warzone"], ["apex", "Apex Legends"], ["overwatch", "Overwatch"], ["finals", "The Finals"], ["deltaforce", "Delta Force"], ["pubg", "PUBG: Battlegrounds"], ["warframe", "Warframe"]] },
  { group: "RPG and open world", games: [["genshin", "Genshin Impact"], ["wuwa", "Wuthering Waves"], ["wwm", "Where Winds Meet"], ["hsr", "Honkai: Star Rail"], ["zzz", "Zenless Zone Zero"], ["nikki", "Infinity Nikki"], ["poe", "Path of Exile"], ["dcuo", "DC Universe Online"], ["watchdogs", "Watch Dogs"]] },
  { group: "Racing and vehicles", games: [["asphalt", "Asphalt Legends"], ["speedstorm", "Disney Speedstorm"], ["pcars", "Project CARS"], ["warthunder", "War Thunder"], ["wot", "World of Tanks"]] },
  { group: "Sports and wrestling", games: [["rl", "Rocket League"], ["efootball", "eFootball"], ["fc25", "EA Sports FC 25"], ["nba2k15", "NBA 2K15"], ["wwe2k16", "WWE 2K16"], ["wwe2k20", "WWE 2K20"], ["wwe2k25", "WWE 2K25"]] },
  { group: "Fighting", games: [["tekken7", "Tekken 7"], ["brawlhalla", "Brawlhalla"]] },
  { group: "Casual and party", games: [["astro", "Astro's Playroom"], ["fallguys", "Fall Guys"], ["stumble", "Stumble Guys"], ["roblox", "Roblox"], ["sims4", "The Sims 4"], ["yugioh", "Yu-Gi-Oh! Master Duel"]] },
].map((c) => ({ group: c.group, games: (c.games as string[][]).map(([id, name]) => ({ id, name })) }));

export function gameTier(planHours: number): GameTier {
  return planHours >= 720 ? "month" : planHours >= 168 ? "week" : "short";
}
/** How many games each plan can take. 12 Hours: just the 1 free paid game.
 *  24 Hours / 3 Days: 1 free paid game + 1 more (paid or free-to-play).
 *  Week / month: 1 free paid game + 1 more paid game + up to 2 free-to-play games. */
export function gameRules(planHours: number) {
  if (planHours <= 12) return { maxTotal: 1, maxPaid: 1, maxF2P: 0 };
  return planHours >= 168
    ? { maxTotal: 4, maxPaid: 2, maxF2P: 2 }
    : { maxTotal: 2, maxPaid: 2, maxF2P: 1 };
}
export interface GamePick { free: string; extra?: string | null; f2p?: string[] }
export interface GameLine { id: string; name: string; kind: "included" | "paid" | "f2p"; price: number }

export function priceGames(planHours: number, pick: GamePick | undefined): { lines: GameLine[]; total: number } {
  if (!pick || !pick.free) throw new UserError("Choose your free game.");
  const tier = gameTier(planHours), rules = gameRules(planHours);
  const paid = (id: string) => PAID_GAMES.find((x) => x.id === id);
  const f2pName = (id: string) => FREE_GAMES.flatMap((c) => c.games).find((x) => x.id === id)?.name;
  const free = paid(pick.free);
  if (!free) throw new UserError("Choose your free game from the list.");
  const lines: GameLine[] = [{ id: free.id, name: free.name, kind: "included", price: 0 }];
  const f2p = [...new Set((pick.f2p ?? []).filter(Boolean))];
  if (pick.extra) {
    const x = paid(pick.extra);
    if (x) lines.push({ id: x.id, name: x.name, kind: "paid", price: x.price[tier] });
    else if (f2pName(pick.extra) && tier === "short") f2p.unshift(pick.extra); // short plans: 2nd game may be free-to-play
    else throw new UserError("Choose your extra game from the list.");
  }
  for (const id of f2p) {
    const name = f2pName(id);
    if (!name) throw new UserError("Choose free-to-play games from the list.");
    lines.push({ id, name, kind: "f2p", price: 0 });
  }
  const ids = lines.map((l) => l.id);
  if (new Set(ids).size !== ids.length) throw new UserError("Pick different games.");
  if (lines.length > rules.maxTotal) throw new UserError(rules.maxTotal === 1 ? "This plan includes 1 game." : `This plan includes up to ${rules.maxTotal} games.`);
  if (lines.filter((l) => l.kind !== "f2p").length > rules.maxPaid) throw new UserError(`Up to ${rules.maxPaid} paid games on this plan.`);
  if (lines.filter((l) => l.kind === "f2p").length > rules.maxF2P) throw new UserError(`Up to ${rules.maxF2P} free-to-play games on this plan.`);
  return { lines, total: lines.reduce((n, l) => n + l.price, 0) };
}

// Pick-up or delivery. Free for plans of a week or more.
export type HandoverId = "self" | "deliver" | "collect" | "both";
export const HANDOVER: { id: HandoverId; label: string; fee: number }[] = [
  { id: "self",    label: "I'll pick up and return at WAGMI",          fee: 0 },
  { id: "deliver", label: "Deliver to me, I'll return it to WAGMI",    fee: 200 },
  { id: "collect", label: "I'll pick up, you collect it from me",      fee: 200 },
  { id: "both",    label: "Deliver and collect from my place",         fee: 300 },
];
export const FREE_DELIVERY_FROM_HOURS = 168; // 1 week
export const SELF_PICKUP_ONLY_MAX_HOURS = 12;  // 12 Hours plan: self pick-up only, no delivery/collection
/** We deliver and collect every day in this window (India time). Outside it: self pick-up / self drop only. */
export const HANDOVER_WINDOW = { from: 11 * 60, to: 14 * 60, label: "11 AM to 2 PM" }; // minutes after midnight IST
export function inHandoverWindow(d: Date): boolean {
  const m = (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440; // IST = UTC+5:30
  return m >= HANDOVER_WINDOW.from && m <= HANDOVER_WINDOW.to;
}
/** 12 Hours is a same-day rental: pick up before 12 PM for the full 12 hours. Whatever the pick-up time,
 *  the PS5 comes back by 12 AM (midnight) that night, India time. Longer plans run their full hours. */
export const SAME_DAY_MAX_HOURS = 12;
export const SAME_DAY_NOTE = "12 Hours is a same-day rental. Pick up before 12 PM to get the full 12 hours. Whatever time you pick up, the PS5 must be returned by 12 AM (midnight) the same night.";
export function rentalEnd(planHours: number, start: Date): Date {
  const full = new Date(start.getTime() + planHours * 3600_000);
  if (planHours > SAME_DAY_MAX_HOURS) return full;
  const ist = start.getTime() + 330 * 60_000;                         // shift to IST
  const midnightIst = Math.floor(ist / 86_400_000 + 1) * 86_400_000;  // next 00:00 IST
  return new Date(Math.min(full.getTime(), midnightIst - 330 * 60_000));
}
export const PORTER_NOTE = "Can't come yourself? Book a Porter to pick up and drop the PS5 for you. You book and pay Porter directly.";

export function handoverFee(planHours: number, id: HandoverId): number {
  if (planHours >= FREE_DELIVERY_FROM_HOURS) return 0;
  return HANDOVER.find((h) => h.id === id)!.fee;
}

export function getPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

export interface Quote {
  plan: Plan;
  extraControllers: number;
  extraGames: number;
  handover: HandoverId;
  games: GameLine[];
  rent: number;
  addons: number;   // extra controllers + paid games
  delivery: number;
  deposit: number;
  total: number;
  totalPaise: number;
}

export function quote(planId: string, extraControllers: number, handover: string = "self", games?: GamePick): Quote {
  const plan = getPlan(planId);
  if (!plan) throw new UserError("Pick a plan.");
  const c = toCount(extraControllers, ADDONS.controller.max, "extra controllers");
  if (!HANDOVER.some((h) => h.id === handover)) throw new UserError("Choose pick-up or delivery.");
  const h = handover as HandoverId;
  if (plan.hours <= SELF_PICKUP_ONLY_MAX_HOURS && h !== "self") throw new UserError(`The ${plan.label} plan is self pick-up only.`);
  const gp = priceGames(plan.hours, games);
  const g = gp.lines.filter((l) => l.kind === "paid").length;
  const addons = c * plan.controller + gp.total;
  const delivery = handoverFee(plan.hours, h);
  const total = plan.rent + addons + delivery + plan.deposit;
  return {
    plan, extraControllers: c, extraGames: g, handover: h, games: gp.lines,
    rent: plan.rent, addons, delivery, deposit: plan.deposit, total, totalPaise: total * 100,
  };
}

function toCount(v: unknown, max: number, what: string): number {
  const n = Number(v ?? 0);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new UserError(`You can add 0 to ${max} ${what}.`);
  return n;
}

/** An error whose message is safe to show the customer. */
export class UserError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
