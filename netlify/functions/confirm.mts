import { createHash } from "node:crypto";

declare const Netlify: {
  env: { get(name: string): string | undefined };
};

// 客人確認預約：信裡的一次性連結 → GDA 後台 web_confirm_view／web_confirm_booking。
// 打開頁面只查看，要再按一次「確認預約」才算確認（避免信箱防毒程式自動點連結）。
const gdaHost = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const states = new Set(["pending", "confirmed", "cancelled", "expired"]);
const json = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const text = (value: unknown, max = 120) => typeof value === "string" ? value.slice(0, max) : "";
const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < 1000 ? value : null;

export default async (request: Request, context?: { deploy?: { context?: string }; ip?: string }) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const deployContext = context?.deploy?.context;
  const preview = deployContext === "deploy-preview";
  if (!preview && deployContext !== "production") return json({ error: "unavailable" }, 503);
  if (!preview && Netlify.env.get("BOOKING_PRODUCTION_ENABLED") !== "true") return json({ error: "unavailable" }, 503);

  let action = "", token = "";
  try {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "invalid" }, 415);
    }
    const body = await request.text();
    if (body.length > 512) return json({ error: "invalid" }, 413);
    const data = JSON.parse(body);
    action = typeof data?.action === "string" ? data.action : "";
    token = typeof data?.token === "string" ? data.token.trim() : "";
  } catch {
    return json({ error: "invalid" }, 400);
  }
  if (!["view", "confirm"].includes(action) || !tokenPattern.test(token)) return json({ ok: false, error: "invalid" });

  const base = Netlify.env.get("GDA_SUPABASE_URL")?.trim() ?? "";
  const key = Netlify.env.get("GDA_SUPABASE_KEY")?.trim() ?? "";
  const secret = (Netlify.env.get("GDA_WEB_SECRET") ?? "").trim();
  if (!gdaHost.test(base) || !key || !secret) return json({ error: "unavailable" }, 503);

  // 與查單頁共用同一個匿名代碼與失敗上限；後台看不到 IP 本身。
  const ip = context?.ip || request.headers.get("x-nf-client-connection-ip") || "unknown";
  const clientKey = "W" + createHash("sha256").update(secret + "|lookup|" + ip, "utf8").digest("hex").slice(0, 32);
  const rpc = action === "confirm" ? "web_confirm_booking" : "web_confirm_view";

  try {
    const response = await fetch(base + "/rest/v1/rpc/" + rpc, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_secret: secret, p_client_key: clientKey, p_token: token }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) return json({ error: "unavailable" }, 502);
    const reply = await response.json();
    if (reply?.ok === true && states.has(reply.state) && /^SLT?-[0-9a-f]{8}$/i.test(reply.orderId ?? "")) {
      // 只轉出白名單欄位：不含電話、乘客姓名、備註與司機收現金額
      return json({ ok: true, booking: {
        state: reply.state, orderId: reply.orderId, lang: text(reply.lang, 5),
        serviceCode: text(reply.serviceCode, 20), service: text(reply.service, 20),
        date: text(reply.pickupDate, 10), time: text(reply.pickupTime, 5),
        pickup: text(reply.pickup, 200), dropoff: text(reply.dropoff, 200),
        passengers: count(reply.passengers), luggage: count(reply.luggage),
        vehicleCode: text(reply.vehicleCode, 20), vehicle: text(reply.vehicle, 40),
        amount: Number.isFinite(reply.amount) ? reply.amount : null,
        paymentCode: text(reply.paymentCode, 20), payment: text(reply.payment, 20),
        confirmedAt: text(reply.confirmedAt, 40) || null,
      } });
    }
    if (reply?.ok === false && reply.error === "rate_limited") return json({ ok: false, error: "rate_limited" }, 429);
    if (reply?.ok === false && reply.error === "invalid") return json({ ok: false, error: "invalid" });
    return json({ error: "unavailable" }, 502);
  } catch {
    return json({ error: "unavailable" }, 502);
  }
};
