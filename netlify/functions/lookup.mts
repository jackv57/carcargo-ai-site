import { createHash } from "node:crypto";

declare const Netlify: {
  env: { get(name: string): string | undefined };
};

// 客人用網頁查訂單進度：訂單編號＋電話末 4 碼 → GDA 後台 web_customer_order_lookup。
const gdaHost = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const refPattern = /^SLT?-[0-9a-f]{8}$/i;
const json = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const text = (value: unknown, max = 80) => typeof value === "string" ? value.slice(0, max) : "";

export default async (request: Request, context?: { deploy?: { context?: string }; ip?: string }) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const deployContext = context?.deploy?.context;
  const preview = deployContext === "deploy-preview";
  if (!preview && deployContext !== "production") return json({ error: "unavailable" }, 503);
  if (!preview && Netlify.env.get("BOOKING_PRODUCTION_ENABLED") !== "true") return json({ error: "unavailable" }, 503);

  let ref = "", last4 = "";
  try {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "invalid" }, 415);
    }
    const body = await request.text();
    if (body.length > 512) return json({ error: "invalid" }, 413);
    const data = JSON.parse(body);
    ref = typeof data?.ref === "string" ? data.ref.trim() : "";
    last4 = typeof data?.last4 === "string" ? data.last4.trim() : "";
  } catch {
    return json({ error: "invalid" }, 400);
  }
  if (!refPattern.test(ref) || !/^\d{4}$/.test(last4)) return json({ error: "invalid" }, 400);

  const base = Netlify.env.get("GDA_SUPABASE_URL")?.trim() ?? "";
  const key = Netlify.env.get("GDA_SUPABASE_KEY")?.trim() ?? "";
  const secret = (Netlify.env.get("GDA_WEB_SECRET") ?? "").trim();
  if (!gdaHost.test(base) || !key || !secret) return json({ error: "unavailable" }, 503);

  // 限流用的匿名代碼：IP 加上密碼做雜湊，後台看不到 IP 本身。
  const ip = context?.ip || request.headers.get("x-nf-client-connection-ip") || "unknown";
  const clientKey = "W" + createHash("sha256").update(secret + "|lookup|" + ip, "utf8").digest("hex").slice(0, 32);

  try {
    const response = await fetch(base + "/rest/v1/rpc/web_customer_order_lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_secret: secret, p_client_key: clientKey, p_ref: ref, p_phone_last4: last4 }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) return json({ error: "unavailable" }, 502);
    const reply = await response.json();
    if (reply?.ok === true && typeof reply.orderId === "string" && refPattern.test(reply.orderId)) {
      const driver = reply.driver && typeof reply.driver === "object"
        ? { name: text(reply.driver.name), plate: text(reply.driver.plate, 20), car: text(reply.driver.car) }
        : null;
      return json({ ok: true, order: {
        orderId: reply.orderId, isTest: reply.isTest === true,
        serviceCode: text(reply.serviceCode, 20), service: text(reply.service, 20),
        date: text(reply.date, 10), time: text(reply.time, 5),
        status: text(reply.status, 20), statusText: text(reply.statusText),
        vehicleCode: text(reply.vehicleCode, 20), vehicle: text(reply.vehicle, 40),
        driver: driver && (driver.name || driver.plate) ? driver : null,
      } });
    }
    if (reply?.ok === false && reply.error === "not_found") return json({ ok: false, error: "not_found" });
    if (reply?.ok === false && reply.error === "rate_limited") return json({ ok: false, error: "rate_limited" }, 429);
    return json({ error: "unavailable" }, 502);
  } catch {
    return json({ error: "unavailable" }, 502);
  }
};
