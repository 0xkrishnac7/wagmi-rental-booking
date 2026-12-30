import { ok as assert, deepStrictEqual as assertEquals, throws as assertThrows } from "node:assert";
import { classifyDm } from "../supabase/functions/_shared/igIntent.ts";

const cases: [string, string, boolean?][] = [
  // rental
  ["Hi, I want to rent a PS5 for 3 days", "rental"],
  ["ps5 rent pe milega kya?", "rental"],
  ["PS5 kiraye pe chahiye weekend ke liye", "rental"],
  ["Can I take the PS5 home for a week?", "rental"],
  ["What's the monthly rental price?", "rental"],
  ["Do you deliver to Kondhwa?", "rental"],
  ["Is deposit refundable?", "rental"],
  ["ps5 ghar pe chahiye 2 din ke liye", "rental"],
  ["Rental details please", "rental"],
  ["mala ps5 bhadyane pahije", "rental"],
  ["PS5 किराए पर मिलेगा?", "rental"],
  ["Hi 24 hours ka kitna?", "rental"],
  ["Need ps5 for home this saturday", "rental"],
  // cafe
  ["What are your timings?", "cafe"],
  ["Is the cafe open today?", "cafe"],
  ["PC per hour rate?", "cafe"],
  ["Can we book a slot for 4 people at 7pm", "cafe"],
  ["Birthday party booking for 10 kids", "cafe"],
  ["Is there a FC tournament this week?", "cafe"],
  ["Do you have VR and sim racing?", "cafe"],
  ["Happy hours kab hai?", "cafe"],
  // mixed
  ["What are your cafe timings and do you also rent PS5?", "mixed"],
  // unclear
  ["Hi", "unclear"],
  ["Price?", "unclear"],
  ["Details pls", "unclear"],
  ["🔥🔥", "unclear"],
  // from the rental ad: general questions count as rental
  ["Hi", "rental", true],
  ["Price?", "rental", true],
  ["Details pls", "rental", true],
  ["Interested", "rental", true],
  ["What are your timings?", "cafe", true],   // from the ad but a café question: left for a person
  ["Birthday party for 10 people", "cafe", true],
];

Deno.test("DM intent: rental vs café vs unclear", () => {
  const bad: string[] = [];
  for (const [text, want, ad] of cases) {
    const got = classifyDm(text, { fromRentalAd: !!ad }).intent;
    if (got !== want) bad.push(`${JSON.stringify(text)}${ad ? " [ad]" : ""}: got ${got}, want ${want}`);
  }
  assertEquals(bad, []);
});
