import { createHash } from "node:crypto";
import pricing from "../../assets/pricing.json" with { type: "json" };
import { estimateBooking } from "../../assets/booking-pricing.mjs";

declare const Netlify: {
  env: { get(name: string): string | undefined };
};

const requiredBaseFields = ["service_type", "full_name", "email", "contact", "contact_preference"];
const requiredAirportFields = ["flight", "datetime", "pickup", "dropoff"];
const requiredCharterFields = ["charter_date", "hours", "areas"];
const allowedServiceTypes = new Set(["dropoff", "pickup", "charter"]);
const notificationServices = { dropoff: "airport_dropoff", pickup: "airport_pickup", charter: "charter" } as const;
const makeWebhook = /^https:\/\/hook\.[a-z0-9-]+\.make\.com\/[A-Za-z0-9]+$/;
const allowedContactMethods = new Set(["line", "whatsapp", "wechat", "kakaotalk", "email", "phone"]);
const inFlight = new Map<string, { payload: string; result: Promise<Response> }>();

const json = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function validPhone(value: string) {
  return /^\+?[0-9][0-9 ().-]*$/.test(value) && /^\+?\d{7,15}$/.test(value.replace(/[ ().-]/g, ""));
}

async function notifyRecordedOrder(form: URLSearchParams, orderId: string, bookingUrl: string, previewPin: string | undefined,
  priceQuote: Record<string, unknown>, messageId?: { channel: string; value: string }) {
  const url = Netlify.env.get("MAKE_ORDER_NOTIFICATION_WEBHOOK_URL")?.trim();
  const secret = Netlify.env.get("MAKE_ORDER_NOTIFICATION_SECRET");
  if (!url && !secret) return;
  if (!url || !secret || !makeWebhook.test(url) || url === bookingUrl ||
      createHash("sha256").update(url).digest("hex") === previewPin) {
    console.warn("booking_notification_invalid_config");
    return;
  }

  const service = notificationServices[form.get("service_type") as keyof typeof notificationServices];
  const pickup = form.get("pickup");
  const date = form.get("charter_date");
  const hours = form.get("hours");
  const datetime = form.get("datetime");
  const dropoff = form.get("dropoff");
  if (!pickup || (service === "charter"
    ? !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !hours || !/^[1-9]\d*$/.test(hours) || !Number.isSafeInteger(Number(hours))
    : !datetime || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(datetime) || !dropoff)) {
    console.warn("booking_notification_invalid_fields");
    return;
  }

  const optional = (name: string) => form.get(name) ?? undefined;
  const count = (name: string) => form.has(name) ? Number(form.get(name)) : undefined;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        secret, orderId, service, pickup,
        ...(service === "charter"
          ? { charterDate: date, charterHours: Number(hours) }
          : { datetime, dropoff, flight: optional("flight") }),
        customerName: form.get("full_name"), customerPhone: optional("contact"),
        whatsapp: optional("whatsapp"), email: optional("email"), contactPref: optional("contact_preference"),
        passengers: count("passengers"), luggage: count("luggage"), notes: optional("notes"), source: "website",
        ...priceQuote,
        ...(messageId && { [messageId.channel === "wechat" ? "wechatId" : "kakaoTalkId"]: messageId.value }),
      }),
    });
    if (response.status !== 200) {
      console.warn("booking_notification_http_error", response.status);
      return;
    }
    const reply = await response.json();
    if (reply?.ok !== true || (reply.orderId !== orderId &&
        !(reply.duplicate === true && reply.orderId === undefined))) {
      console.warn("booking_notification_invalid_receipt");
    }
  } catch {
    console.warn("booking_notification_delivery_unknown");
  }
}

async function sendToMake(url: string, payload: string, requestId: string, afterRecorded: (orderId: string) => void) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });

    if (![200, 201, 202, 409].includes(response.status) ||
        response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "delivery_unknown" }, 502);
    }
    const receipt = await response.json();
    const code = response.status;
    if (receipt?.request_id !== requestId || receipt.code !== code) {
      return json({ error: "delivery_unknown" }, 502);
    }
    if ((code === 200 || code === 201) && receipt.status === "recorded" &&
        (receipt.order_id === `CCG-${requestId}` || receipt.order_id === `TCCG-${requestId}`)) {
      try {
        afterRecorded(receipt.order_id);
      } catch {
        console.warn("booking_notification_failed");
      }
      return json({ code, status: "recorded", request_id: requestId, order_id: receipt.order_id }, code);
    }
    if (receipt.order_id === "" && ((code === 202 && receipt.status === "processing") ||
        (code === 409 && receipt.status === "conflict"))) {
      return json({ code, status: receipt.status, request_id: requestId, order_id: "" }, code);
    }
    return json({ error: "delivery_unknown" }, 502);
  } catch {
    return json({ error: "delivery_unknown" }, 502);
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
  ];
  const form = new URLSearchParams();
  const optional = ["whatsapp", "passengers", "luggage", "notes"];
  if (serviceType === "charter") optional.push("pickup");
  for (const key of [...required, ...optional]) {
    const value = incoming[serviceType === "charter" && key === "pickup" ? "charter_pickup" : key];
    if (value === undefined) continue;
    if (typeof value !== "string") return json({ error: "invalid_fields" }, 400);
    const normalized = value.replace(/\r\n?/g, "\n").normalize("NFC").trim();
    if (normalized) form.set(key, normalized);
  }

  const missing = required.filter((key) => !form.has(key));
  if (missing.length) return json({ error: "invalid_fields", missing }, 400);
  if (serviceType === "charter") {
    const areas = form.get("areas");
    const notes = form.get("notes");
    form.set("notes", "Planned areas: " + areas + (notes ? "\n\n" + notes : ""));
    form.delete("areas");
  }

  const whatsapp = form.get("whatsapp");
  const preference = form.get("contact_preference") ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.get("email") ?? "") ||
      !validPhone(form.get("contact") ?? "") ||
      (whatsapp && !validPhone(whatsapp)) ||
      !allowedContactMethods.has(preference)) {
    return json({ error: "invalid_fields" }, 400);
  }
  let messageId: { channel: string; value: string } | undefined;
  if (preference === "wechat" || preference === "kakaotalk") {
    const field = preference === "wechat" ? "wechat_id" : "kakaotalk_id";
    const input = incoming[field];
    const value = typeof input === "string" ? input.normalize("NFC").trim() : "";
    if (!value || value.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
      return json({ error: "invalid_fields", missing: [field] }, 400);
    }
    messageId = { channel: preference, value };
    // Preserve the ID in the existing Sheets notes mapping.
    const notes = form.get("notes");
    const label = preference === "wechat" ? "WeChat ID" : "KakaoTalk ID";
    form.set("notes", label + ": " + value + (notes ? "\n\n" + notes : ""));
  }
  for (const [key, min] of [["passengers", 1], ["luggage", 0]] as const) {
    const value = form.get(key);
    if (value && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min)) {
      return json({ error: "invalid_fields" }, 400);
    }
  }

  const url = Netlify.env.get(preview ? "MAKE_PREVIEW_WEBHOOK_URL" : "MAKE_WEBHOOK_URL")?.trim();
  const pin = Netlify.env.get(preview ? "MAKE_PREVIEW_WEBHOOK_SHA256" : "MAKE_4066738_WEBHOOK_SHA256");
  // Require canonical Make host casing so the same receiver cannot have two URL digests.
  if (!url || !makeWebhook.test(url) ||
      createHash("sha256").update(url).digest("hex") !== pin) {
    return json({ error: "booking_unavailable" }, 503);
  }

  // The production digest is only a deny reference in Preview. Never read the production URL there.
  const otherPin = Netlify.env.get(preview ? "MAKE_4066738_WEBHOOK_SHA256" : "MAKE_PREVIEW_WEBHOOK_SHA256");
  if ((preview && !/^[a-f0-9]{64}$/.test(otherPin ?? "")) || pin === otherPin) {
    return json({ error: "booking_unavailable" }, 503);
  }

  form.sort();
  const requestFingerprint = createHash("sha256").update(form.toString(), "utf8").digest("hex");
  const payload = JSON.stringify({
    request_id: requestId,
    request_fingerprint: requestFingerprint,
    ...Object.fromEntries(form),
  });
  const pricingFields = new URLSearchParams(form);
  for (const name of ["airport", "vehicleClass", "region", "mountain", "childSeats", "pickupSign",
    "hasStops", "extraStops", "pickupCharter", "charterVehicle", "combinedHours", "charterDestination"]) {
    const value = incoming[name];
    if (typeof value === "string" && value.length <= 600) pricingFields.set(name, value.trim());
  }
  const priceQuote = pricingFields.has("vehicleClass")
    ? estimateBooking(pricing, Object.fromEntries(pricingFields)).quote
    : {};
  const inFlightKey = deployContext + ":" + requestId;
  let booking = inFlight.get(inFlightKey);
  if (booking && booking.payload !== payload) {
    return json({ code: 409, status: "conflict", request_id: requestId, order_id: "" }, 409);
  }
  if (!booking) {
    booking = {
      payload,
      result: sendToMake(url, payload, requestId, (orderId) => {
        if (!preview && orderId.startsWith("CCG-")) {
          if (!context?.waitUntil) {
            console.warn("booking_notification_background_unavailable");
            return;
          }
          context.waitUntil(Promise.resolve().then(() => notifyRecordedOrder(form, orderId, url, otherPin, priceQuote, messageId))
            .catch(() => console.warn("booking_notification_failed")));
        }
      }).finally(() => inFlight.delete(inFlightKey)),
    };
    inFlight.set(inFlightKey, booking);
  }
  return (await booking.result).clone();
};
