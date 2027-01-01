import { createHash } from "node:crypto";
import pricing from "../../assets/pricing.json" with { type: "json" };
import { estimateBooking } from "../../assets/booking-pricing.mjs";

declare const Netlify: {
  env: { get(name: string): string | undefined };
};

const requiredBaseFields = ["service_type", "full_name", "email", "contact", "contact_preference"];
const requiredAirportFields = ["datetime", "pickup", "dropoff"];
const requiredCharterFields = ["charter_date", "charter_time", "hours", "areas"];
const allowedServiceTypes = new Set(["dropoff", "pickup", "charter"]);
const allowedContactMethods = new Set(["line", "whatsapp", "wechat", "kakaotalk", "email", "phone"]);
const inFlight = new Map<string, { payload: string; result: Promise<Response> }>();

const json = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function validPhone(value: string) {
  return /^\+?[0-9][0-9 ().-]*$/.test(value) && /^\+?\d{7,15}$/.test(value.replace(/[ ().-]/g, ""));
}

// 擋廣告假單：只認「地址沒有內容」和「推銷用語＋外部連結」，客人寫飯店網址或地圖連結不受影響
const realText = (value: string) => (value.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2 && !/^(n\/?a|none|null|x+)$/i.test(value);
const linkOrEmail = /https?:\/\/|www\.|[^\s@]+@[^\s@]+\.[a-z]{2,}|\b[a-z0-9-]+\.(?:com|org|net|info|biz|online|site|shop|xyz|top|io|co)\b/i;
const salesPitch = /(?:add|list|feature|promote|advertis\w*|grow) your (?:business|company|website|hotel|service)|(?:business|free) listing|travel catalogue|no commission|reply ["“”']?yes|\bseo\b|backlinks?|guest post|web ?site (?:design|traffic|ranking)|rank(?:ing)? on google|免費刊登|網站優化|提升排名|代操廣告/i;

// GDA 後台（Supabase）的網站收單入口。成功後由後台的觸發器通知調度，這裡不另外通知。
const gdaHost = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const gdaOrderId = /^SLT?-[0-9a-f]{8}$/;

async function sendToGda(base: string, key: string, secret: string, order: Record<string, string>, requestId: string, debug = false) {
  try {
    const response = await fetch(base + "/rest/v1/rpc/web_booking_submit", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_secret: secret, p_order: order }),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status !== 200 ||
        response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      console.warn("gda_http_error", response.status);
      return json({ error: "delivery_unknown", ...(debug ? { gda: "http_" + response.status } : {}) }, 502);
    }
    const reply = await response.json();
    if (reply?.ok === true && typeof reply.orderId === "string" && gdaOrderId.test(reply.orderId)) {
      const code = reply.duplicate === true ? 200 : 201;
      return json({ code, status: "recorded", request_id: requestId, order_id: reply.orderId }, code);
    }
    if (reply?.ok === false && reply.error === "rate_limited") {
      return json({ error: "rate_limited", request_id: requestId }, 429);
    }
    if (reply?.ok === false && reply.error === "conflict") {
      return json({ code: 409, status: "conflict", request_id: requestId, order_id: "" }, 409);
    }
    const why = typeof reply?.error === "string" ? reply.error : "unknown";
    console.warn("gda_rejected", why);
    return json({ error: "delivery_unknown", ...(debug ? { gda: why } : {}) }, 502);
  } catch (e) {
    return json({ error: "delivery_unknown", ...(debug ? { gda: "fetch_" + (e as Error)?.name } : {}) }, 502);
  }
}

export default async (request: Request, context?: {
  deploy?: { context?: string };
  waitUntil?: (work: Promise<void>) => void;
}) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const deployContext = context?.deploy?.context;
  const preview = deployContext === "deploy-preview";
  if (!preview && deployContext !== "production") return json({ error: "booking_unavailable" }, 503);

  if (!preview && Netlify.env.get("BOOKING_PRODUCTION_ENABLED") !== "true") {
    return json({ error: "booking_unavailable" }, 503);
  }

  let incoming: Record<string, unknown>;
  try {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "invalid_fields" }, 415);
    }
    const body = await request.text();
    if (Buffer.byteLength(body, "utf8") > 16_384) return json({ error: "payload_too_large" }, 413);
    incoming = JSON.parse(body);
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return json({ error: "invalid_fields" }, 400);
    }
  } catch {
    return json({ error: "invalid_fields" }, 400);
  }

  const requestId = incoming.request_id;
  const serviceType = typeof incoming.service_type === "string" ? incoming.service_type.trim() : "";
  if (typeof requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
      !allowedServiceTypes.has(serviceType)) {
    return json({ error: "invalid_fields" }, 400);
  }

  const required = [
    ...requiredBaseFields,
    ...(serviceType === "charter" ? requiredCharterFields : requiredAirportFields),
    ...(serviceType === "pickup" ? ["flight"] : []),
  ];
  const form = new URLSearchParams();
  const optional = ["whatsapp", "passengers", "luggage", "notes"];
  if (serviceType === "charter") optional.push("pickup");
  if (serviceType === "dropoff") optional.push("flight");
  for (const key of [...required, ...optional]) {
    const value = incoming[serviceType === "charter" && key === "pickup" ? "charter_pickup" : key];
    if (value === undefined) continue;
    if (typeof value !== "string") return json({ error: "invalid_fields" }, 400);
    const normalized = value.replace(/\r\n?/g, "\n").normalize("NFC").trim();
    if (normalized) form.set(key, normalized);
  }
  // 送機的航班可不填；客人填「-」就當沒填
  if (serviceType === "dropoff" && !/[\p{L}\p{N}]/u.test(form.get("flight") ?? "")) form.delete("flight");

  // 接機：上車地點就是機場，由所選機場帶入
  if (serviceType === "pickup" && !form.has("pickup")) {
    const airport = typeof incoming.airport === "string" ? incoming.airport.trim() : "";
    form.set("pickup", airport === "TSA" ? "松山機場（TSA）" : "桃園機場（TPE）");
  }
  const missing = required.filter((key) => !form.has(key));
  if (missing.length) return json({ error: "invalid_fields", missing }, 400);
  if (serviceType === "charter" && (!/^\d{4}-\d{2}-\d{2}$/.test(form.get("charter_date") ?? "") ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.get("charter_time") ?? "") || !["4", "8"].includes(form.get("hours") ?? ""))) {
    return json({ error: "invalid_fields" }, 400);
  }
  if (serviceType !== "charter" && !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(form.get("datetime") ?? "")) {
    return json({ error: "invalid_fields" }, 400);
  }

  if (!/[\p{L}\p{N}]/u.test(form.get("full_name") ?? "")) return json({ error: "invalid_fields", missing: ["full_name"] }, 400);
  if (serviceType !== "charter") {
    const vague = ["pickup", "dropoff"].filter((key) => !realText(form.get(key) ?? ""));
    if (vague.length) return json({ error: "unclear_address", missing: vague }, 400);
  }
  const written = ["full_name", "pickup", "dropoff", "areas", "notes"].map((key) => form.get(key) ?? "").join("\n");
  if (salesPitch.test(written) && linkOrEmail.test(written)) {
    console.warn("booking_looks_like_ad");
    return json({ error: "looks_like_ad" }, 400);
  }

  const whatsapp = form.get("whatsapp");
  const preference = form.get("contact_preference") ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.get("email") ?? "") ||
      !validPhone(form.get("contact") ?? "") ||
      (whatsapp && !validPhone(whatsapp)) ||
      !allowedContactMethods.has(preference)) {
    return json({ error: "invalid_fields" }, 400);
  }
  if (preference === "wechat" || preference === "kakaotalk") {
    const field = preference === "wechat" ? "wechat_id" : "kakaotalk_id";
    const input = incoming[field];
    const value = typeof input === "string" ? input.normalize("NFC").trim() : "";
    if (!value || value.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
      return json({ error: "invalid_fields", missing: [field] }, 400);
    }
    form.set(field, value);
  }
  for (const [key, min] of [["passengers", 1], ["luggage", 0]] as const) {
    const value = form.get(key);
    if (value && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min)) {
      return json({ error: "invalid_fields" }, 400);
    }
  }

  const gdaUrl = Netlify.env.get("GDA_SUPABASE_URL")?.trim() ?? "";
  const gdaKey = Netlify.env.get("GDA_SUPABASE_KEY")?.trim() ?? "";
  const gdaSecret = (Netlify.env.get("GDA_WEB_SECRET") ?? "").trim();
  if (!gdaHost.test(gdaUrl) || !gdaKey || !gdaSecret) return json({ error: "booking_unavailable" }, 503);

  form.sort();
  const requestFingerprint = createHash("sha256").update(form.toString(), "utf8").digest("hex");
  const payload = JSON.stringify({
    request_id: requestId,
    request_fingerprint: requestFingerprint,
    ...Object.fromEntries(form),
  });
  const pricingFields = new URLSearchParams(form);
  for (const name of ["airport", "vehicleClass", "region", "mountain", "childSeats", "pickupSign",
    "hasStops", "extraStops", "pickupCharter", "charterVehicle", "combinedHours", "charterDestination", "pet"]) {
    const value = incoming[name];
    if (typeof value === "string" && value.length <= 600) pricingFields.set(name, value.trim());
  }
  const priceQuote: Record<string, any> = pricingFields.has("vehicleClass")
    ? estimateBooking(pricing, Object.fromEntries(pricingFields)).quote
    : {};
  const order: Record<string, string> = {
    ...Object.fromEntries(form),
    request_id: requestId,
    request_fingerprint: requestFingerprint,
    is_test: preview ? "true" : "false",
  };
  if (priceQuote.vehicleClass === "small" || priceQuote.vehicleClass === "large") order.vehicle_class = priceQuote.vehicleClass;
  if (Number.isFinite(priceQuote.estimatedPrice)) order.estimated_price = String(priceQuote.estimatedPrice);
  if (typeof priceQuote.priceBreakdown === "string") order.price_breakdown = priceQuote.priceBreakdown;
  if (priceQuote.vehicleClass) order.pricing_version = String(pricing.version);
  const picked = [
    pricingFields.get("airport") && serviceType !== "charter" && "機場 " + pricingFields.get("airport"),
    typeof priceQuote.region === "string" && priceQuote.region && "地區 " + priceQuote.region,
    pricingFields.get("mountain") === "yes" && "山區路段",
    Number(priceQuote.childSeats) > 0 && "兒童座椅 " + priceQuote.childSeats + " 張",
    priceQuote.pickupSign === true && "舉牌",
    incoming.pet === "yes" && "寵物同行",
    incoming.bigLuggage === "yes" && "大型行李或輪椅（請確認車型）",
    incoming.driverLanguage === "en" && "指定英語司機（安排到加收 1,000）",
    incoming.driverLanguage === "ja" && "指定日語司機（安排到加收 1,000）",
    !Number.isFinite(priceQuote.estimatedPrice) && "需人工報價",
  ].filter(Boolean);
  // 客人下單時的網站語言，後台寄確認信時預帶
  if (typeof incoming.lang === "string" && ["zh", "en", "ja", "ko"].includes(incoming.lang)) order.lang = incoming.lang;
  // 客人的 AI 助理透過 /mcp 下單時帶 channel=mcp，後台會標成「AI 訂單」
  if (incoming.channel === "mcp") order.channel = "mcp";
  if (picked.length) order.notes = "【估價選項】" + picked.join("、") + (order.notes ? "\n" + order.notes : "");
  const inFlightKey = deployContext + ":" + requestId;
  let booking = inFlight.get(inFlightKey);
  if (booking && booking.payload !== payload) {
    return json({ code: 409, status: "conflict", request_id: requestId, order_id: "" }, 409);
  }
  if (!booking) {
    booking = {
      payload,
      result: sendToGda(gdaUrl, gdaKey, gdaSecret, order, requestId, preview).finally(() => inFlight.delete(inFlightKey)),
    };
    inFlight.set(inFlightKey, booking);
  }
  return (await booking.result).clone();
};
