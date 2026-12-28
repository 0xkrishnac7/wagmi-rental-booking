import { Deps, markPaid } from "./app.ts";

export async function handleWebhook(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const raw = await req.text();
  const sig = req.headers.get("x-razorpay-signature") ?? "";
  if (!(await deps.razorpay.webhookSignatureOk(raw, sig))) return new Response("bad signature", { status: 401 });

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  if (!["payment.captured", "order.paid"].includes(evt?.event)) return new Response("ignored", { status: 200 });

  const pay = evt?.payload?.payment?.entity;
  if (!pay?.id || !pay?.order_id) return new Response("no payment", { status: 200 });
  const row = await deps.db.getByOrder(pay.order_id);
  if (!row) return new Response("unknown order", { status: 200 });
  try {
    await markPaid(row, pay.id, deps);
  } catch (e) {
    console.error("webhook markPaid failed", row.ref, e);
    return new Response("retry", { status: 500 }); // Razorpay will retry
  }
  return new Response("ok", { status: 200 });
}
