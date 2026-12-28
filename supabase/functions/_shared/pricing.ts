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
  note: string;
}

export const PLANS: Plan[] = [
  { id: "12h", label: "12 Hours", hours: 12,  rent: 800,   deposit: 2000, note: "Same-day play" },
  { id: "24h", label: "24 Hours", hours: 24,  rent: 1200,  deposit: 2000, note: "₹1,200 / day" },
  { id: "3d",  label: "3 Days",   hours: 72,  rent: 2900,  deposit: 2000, note: "≈ ₹967 / day" },
  { id: "1w",  label: "1 Week",   hours: 168, rent: 3900,  deposit: 2000, note: "≈ ₹557 / day" },
  { id: "1m",  label: "1 Month",  hours: 720, rent: 12000, deposit: 5000, note: "Just ₹400 / day" },
];

export const INCLUDED = "PS5 + FC + 2 controllers";

// Add-ons: charged once per booking.
export const ADDONS = {
  controller: { label: "Extra controller", price: 250, max: 2 }, // PS5 takes 4 in total
  game:       { label: "Extra game",       price: 250, max: 3 },
};

export function getPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

export interface Quote {
  plan: Plan;
  extraControllers: number;
  extraGames: number;
  rent: number;
  addons: number;
  deposit: number;
  total: number;
  totalPaise: number;
}

export function quote(planId: string, extraControllers: number, extraGames: number): Quote {
  const plan = getPlan(planId);
  if (!plan) throw new UserError("Pick a plan.");
  const c = toCount(extraControllers, ADDONS.controller.max, "extra controllers");
  const g = toCount(extraGames, ADDONS.game.max, "extra games");
  const addons = c * ADDONS.controller.price + g * ADDONS.game.price;
  const total = plan.rent + addons + plan.deposit;
  return {
    plan, extraControllers: c, extraGames: g,
    rent: plan.rent, addons, deposit: plan.deposit, total, totalPaise: total * 100,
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
