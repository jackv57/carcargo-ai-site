import { createHash, randomUUID } from "node:crypto";
import pricing from "../../assets/pricing.json" with { type: "json" };
import { districts, estimateBooking, otherRegions } from "../../assets/booking-pricing.mjs";
import submit from "./submit.mts";
import lookup from "./lookup.mts";

declare const Netlify: {
  env: { get(name: string): string | undefined };
};

// 客人的 AI 助理用的 MCP 入口（不用登入）：查價、下單、查進度、用確認碼確認。
// 下單與查單都走網站原本的 submit／lookup，規則、限流與後台寫入完全相同；只多帶 channel=mcp。
export const config = { path: "/mcp" };

type Ctx = { deploy?: { context?: string }; ip?: string; waitUntil?: (work: Promise<void>) => void };
type Args = Record<string, unknown>;

const PROTOCOL = "2025-06-18";
const gdaHost = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const refPattern = /^SLT?-[0-9a-f]{8}$/i;
const regions = [...districts, ...otherRegions(pricing)];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
};
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...cors } });
const str = (v: unknown, max = 500) => typeof v === "string" ? v.replace(/\r\n?/g, "\n").normalize("NFC").trim().slice(0, max) : "";
const num = (v: unknown) => typeof v === "number" && Number.isInteger(v) ? v : typeof v === "string" && /^\d{1,3}$/.test(v.trim()) ? Number(v) : undefined;
const yes = (v: unknown) => v === true || v === "yes" || v === "true";

const tripProps = {
  service_type: { type: "string", enum: ["dropoff", "pickup", "charter"], description: "dropoff = to the airport (送機), pickup = from the airport (接機), charter = car with driver by the hour within Taipei / New Taipei (包車)" },
  airport: { type: "string", enum: ["TPE", "TSA"], description: "Airport trips only: TPE Taoyuan, TSA Songshan" },
  region: { type: "string", enum: regions, description: "The non-airport end of an airport trip, or the charter pickup area. Taipei / New Taipei districts are written like 台北市信義區. Any other place: use the closest listed area or ask the user." },
  vehicle_class: { type: "string", enum: ["small", "large"], description: "small = sedan, up to 4 passengers; large = 9-seat van, up to 8 passengers" },
  date: { type: "string", description: "Taiwan date, YYYY-MM-DD" },
  time: { type: "string", description: "Taiwan time HH:mm. Drop-off: when the driver should pick the passengers up (about 3 hours before an international flight). Pickup: the flight's scheduled arrival time. Charter: start time." },
  hours: { type: "integer", enum: [4, 8], description: "Charter only: 4 or 8 hours" },
  passengers: { type: "integer", minimum: 1, maximum: 8 },
  luggage: { type: "integer", minimum: 0, maximum: 20 },
  child_seats: { type: "integer", minimum: 0, maximum: 4, description: "Child seats, NT$200 each on airport trips" },
  pickup_sign: { type: "boolean", description: "Name sign at arrivals (pickup only)" },
  mountain: { type: "boolean", description: "True when the address is on a mountain road (e.g. 新店、士林、文山 hills)" },
  pet: { type: "boolean", description: "Travelling with a pet (NT$200 per trip)" },
};

const tools = [
  {
    name: "quote_trip",
    title: "Get a price",
    description: "Get the price of an airport transfer or charter in Taiwan from CAR CAR GO. Nothing is booked. Show the price and breakdown to the user. If quoted is false, the trip needs a staff quote: tell the user the team will email a price before anything is confirmed.",
    inputSchema: { type: "object", properties: tripProps, required: ["service_type", "region", "vehicle_class", "date", "time"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "book_trip",
    title: "Book a trip",
    description: "Send a booking request to CAR CAR GO. Call quote_trip first, show the user the price, and call this only after the user has agreed to that price and to the cancellation terms (airport trips: free until 24 hours before pickup, 50% within 24 hours; charters: deposit of one third, refundable until 5 days before). Payment is cash to the driver after the trip. The booking is not final yet: CAR CAR GO emails the user a confirmation request (with a 6-character confirmation code) two days before pickup, or right away if pickup is sooner, and arranges a driver only after the user confirms. Keep the returned order ID and remind the user to confirm.",
    inputSchema: {
      type: "object",
      properties: {
        ...tripProps,
        full_name: { type: "string", description: "Passenger name" },
        email: { type: "string", description: "Passenger email: the confirmation request and driver details are sent here" },
        phone: { type: "string", description: "Passenger phone with country code, e.g. +81 90 1234 5678" },
        flight: { type: "string", description: "Flight number. Required for airport pickups. Optional for drop-offs: ask for it once, because it helps the driver plan the timing, but book without it if the user has none." },
        address: { type: "string", description: "Hotel or full street address: where to pick up (drop-off and charter) or where to drop off (pickup)" },
        charter_plan: { type: "string", description: "Charter only: places the user wants to visit" },
        notes: { type: "string", description: "Anything else the driver should know" },
        lang: { type: "string", enum: ["en", "zh", "ja", "ko"], description: "Language for the emails" },
      },
      required: ["service_type", "region", "vehicle_class", "date", "time", "passengers", "full_name", "email", "phone", "address"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "get_booking_status",
    title: "Check a booking",
    description: "Check a CAR CAR GO booking with its order ID (e.g. SL-1a2b3c4d) and the last 4 digits of the passenger's phone. Shows the status, and the driver's name and plate once a driver is assigned.",
    inputSchema: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "Order ID, e.g. SL-1a2b3c4d" },
        phone_last4: { type: "string", description: "Last 4 digits of the phone used for the booking" },
      },
      required: ["order_id", "phone_last4"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "confirm_booking",
    title: "Confirm a booking",
    description: "Confirm a CAR CAR GO booking on the user's behalf, using the 6-character confirmation code from the confirmation email. Only call this after the user has seen the trip details and price in that email (or from you) and explicitly asked you to confirm. Five wrong codes lock code confirmation; the user can still use the button in the email.",
    inputSchema: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "Order ID, e.g. SL-1a2b3c4d" },
        phone_last4: { type: "string", description: "Last 4 digits of the phone used for the booking" },
        confirmation_code: { type: "string", description: "6-character code from the confirmation email" },
      },
      required: ["order_id", "phone_last4", "confirmation_code"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "request_cancellation",
    title: "Request a cancellation code",
    description: "Start cancelling a CAR CAR GO booking: emails the passenger a 6-character cancellation code, valid for 30 minutes. Nothing is cancelled yet. Only call this when the user has asked to cancel. Online cancellation is free and only possible more than 24 hours before pickup for airport transfers, and more than 5 days before for charters; later than that, the user must contact support@carcargo-ai.com (a fee may apply). At most 3 codes per hour.",
    inputSchema: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "Order ID, e.g. SL-1a2b3c4d" },
        phone_last4: { type: "string", description: "Last 4 digits of the phone used for the booking" },
      },
      required: ["order_id", "phone_last4"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "cancel_booking",
    title: "Cancel a booking",
    description: "Cancel a CAR CAR GO booking with the 6-character code from the cancellation email (see request_cancellation). This cannot be undone: before calling, repeat the order ID, date and route to the user and get an explicit yes. Five wrong codes lock the code; request a new one.",
    inputSchema: {
      type: "object",
      properties: {
        order_id: { type: "string", description: "Order ID, e.g. SL-1a2b3c4d" },
        phone_last4: { type: "string", description: "Last 4 digits of the phone used for the booking" },
        cancellation_code: { type: "string", description: "6-character code from the cancellation email" },
      },
      required: ["order_id", "phone_last4", "cancellation_code"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

const instructions = "CAR CAR GO (carcargo-ai.com) books airport transfers (Taoyuan TPE, Songshan TSA) and hourly charters in Taipei. " +
  "Flow: quote_trip → user agrees → book_trip → the user receives a confirmation email two days before pickup → the user confirms (button in the email, or you call confirm_booking with the code when they ask) → a driver is assigned → driver details by email the day before. " +
  "To cancel (free; airport transfers more than 24 hours before pickup, charters more than 5 days before): request_cancellation → the user reads the code from their email → cancel_booking after the user explicitly agrees. Later than that, send the user to support@carcargo-ai.com. " +
  "Prices are in TWD, include tolls, exclude 5% invoice tax; pay cash to the driver. Support: support@carcargo-ai.com.";

function tripFields(a: Args) {
  const service = str(a.service_type, 10);
  const date = str(a.date, 10), time = str(a.time, 5);
  if (!["dropoff", "pickup", "charter"].includes(service)) return { error: "service_type must be dropoff, pickup or charter" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: "date must be YYYY-MM-DD and time HH:mm (Taiwan time)" };
  const airport = service === "charter" ? "" : (str(a.airport, 3) || "TPE");
  if (service !== "charter" && !["TPE", "TSA"].includes(airport)) return { error: "airport must be TPE or TSA" };
  const hours = num(a.hours);
  if (service === "charter" && hours !== 4 && hours !== 8) return { error: "charters are 4 or 8 hours" };
  const priced: Record<string, string> = {
    service_type: service, region: str(a.region, 40), vehicleClass: str(a.vehicle_class, 10),
    passengers: String(num(a.passengers) ?? 1), childSeats: String(num(a.child_seats) ?? 0),
    pickupSign: yes(a.pickup_sign) ? "yes" : "no", mountain: yes(a.mountain) ? "yes" : "no", pet: yes(a.pet) ? "yes" : "no",
  };
  if (service === "charter") Object.assign(priced, { hours: String(hours), charterDestination: "local" });
  else Object.assign(priced, { airport, datetime: date + "T" + time });
  return { service, date, time, airport, hours, priced };
}

function quote(a: Args) {
  const t = tripFields(a);
  if ("error" in t) return fail(t.error);
  const { quote: q, overCapacity } = estimateBooking(pricing, t.priced);
  if (overCapacity) return fail("Too many passengers for this vehicle: small takes up to 4, large up to 8.");
  const quoted = Number.isFinite(q.estimatedPrice);
  return done({
    quoted, currency: "TWD",
    estimatedPrice: quoted ? q.estimatedPrice : null,
    priceBreakdown: quoted ? q.priceBreakdown : null,
    notes: quoted
      ? "Includes tolls and airport parking; excludes 5% invoice tax. Pay cash to the driver after the trip."
      : "No fixed price for this trip: the team will email a price before anything is confirmed.",
  });
}

async function book(a: Args, ctx: Ctx, ip: string) {
  const t = tripFields(a);
  if ("error" in t) return fail(t.error);
  const address = str(a.address, 300), flight = str(a.flight, 20);
  if (!address) return fail("address is required");
  if (t.service === "pickup" && !flight) return fail("flight is required for airport pickups");
  const airportName = t.airport === "TSA" ? "松山機場（TSA）" : "桃園機場（TPE）";
  const lang = ["en", "zh", "ja", "ko"].includes(str(a.lang, 2)) ? str(a.lang, 2) : "en";
  const body: Record<string, string> = {
    request_id: randomUUID(), service_type: t.service, channel: "mcp", lang,
    full_name: str(a.full_name, 100), email: str(a.email, 200), contact: str(a.phone, 40),
    contact_preference: "email", passengers: String(num(a.passengers) ?? 1), luggage: String(num(a.luggage) ?? 0),
    notes: ["【AI 助理下單】", str(a.notes, 1000)].filter(Boolean).join("\n"),
    airport: t.airport, vehicleClass: t.priced.vehicleClass, region: t.priced.region,
    mountain: t.priced.mountain, childSeats: t.priced.childSeats, pickupSign: t.priced.pickupSign, pet: t.priced.pet,
  };
  if (t.service === "charter") {
    Object.assign(body, { charter_date: t.date, charter_time: t.time, hours: String(t.hours),
      areas: str(a.charter_plan, 300) || "Taipei", charter_pickup: address });
  } else {
    Object.assign(body, { flight, datetime: t.date + "T" + t.time,
      pickup: t.service === "pickup" ? airportName : address, dropoff: t.service === "pickup" ? address : airportName });
  }
  const r = await submit(new Request("http://internal/submit", {
    method: "POST", headers: { "Content-Type": "application/json", "x-nf-client-connection-ip": ip },
    body: JSON.stringify(body),
  }), ctx);
  const j: any = await r.json().catch(() => ({}));
  if ((r.status === 200 || r.status === 201) && typeof j.order_id === "string" && refPattern.test(j.order_id)) {
    return done({
      orderId: j.order_id, status: "received",
      next: "Not final yet. CAR CAR GO emails " + body.email + " a confirmation request with a 6-character code two days before pickup (right away if pickup is sooner). A driver is arranged only after the user confirms. Keep the order ID; check it any time with get_booking_status.",
    });
  }
  if (r.status === 429 || j.error === "rate_limited") return fail("Too many bookings from this email or phone in the last hour. Please try again later or email support@carcargo-ai.com.");
  if (j.error === "invalid_fields") return fail("Some details are missing or invalid" + (Array.isArray(j.missing) ? ": " + j.missing.join(", ") : "") + ". Check the email, the phone (with country code) and the date.");
  if (j.error === "unclear_address") return fail("The address is missing or unclear. Ask the user for the hotel name or full street address.");
  if (j.error === "looks_like_ad") return fail("This form is only for ride bookings, so messages that promote a service are not accepted. For anything else, email support@carcargo-ai.com.");
  if (j.error === "booking_unavailable") return fail("Online booking is not available right now. Please email support@carcargo-ai.com.");
  return fail("The booking could not be confirmed as received. Do not book again yet; check with get_booking_status later or email support@carcargo-ai.com.");
}

async function status(a: Args, ctx: Ctx, ip: string) {
  const ref = str(a.order_id, 20), last4 = str(a.phone_last4, 4);
  const r = await lookup(new Request("http://internal/lookup", {
    method: "POST", headers: { "Content-Type": "application/json", "x-nf-client-connection-ip": ip },
    body: JSON.stringify({ ref, last4 }),
  }), ctx);
  const j: any = await r.json().catch(() => ({}));
  if (j.ok === true && j.order) return done(j.order);
  if (j.error === "not_found" || j.error === "invalid") return fail("No booking matches that order ID and phone digits.");
  if (j.error === "rate_limited") return fail("Too many lookups. Please try again later.");
  return fail("Booking lookup is not available right now.");
}

const UNAVAILABLE = Symbol("unavailable");
// 呼叫 GDA 的匿名 RPC。與查單、確認頁共用同一個匿名代碼與失敗上限；後台看不到 IP 本身。
async function gdaRpc(ctx: Ctx, ip: string, fn: string, args: Record<string, string>): Promise<any> {
  const deployContext = ctx.deploy?.context;
  const preview = deployContext === "deploy-preview";
  if ((!preview && deployContext !== "production") || (!preview && Netlify.env.get("BOOKING_PRODUCTION_ENABLED") !== "true")) return UNAVAILABLE;
  const base = Netlify.env.get("GDA_SUPABASE_URL")?.trim() ?? "";
  const key = Netlify.env.get("GDA_SUPABASE_KEY")?.trim() ?? "";
  const secret = (Netlify.env.get("GDA_WEB_SECRET") ?? "").trim();
  if (!gdaHost.test(base) || !key || !secret) return UNAVAILABLE;
  const clientKey = "W" + createHash("sha256").update(secret + "|lookup|" + ip, "utf8").digest("hex").slice(0, 32);
  try {
    const response = await fetch(base + "/rest/v1/rpc/" + fn, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_secret: secret, p_client_key: clientKey, ...args }),
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    return response.status === 200 ? await response.json() : {};
  } catch {
    return UNAVAILABLE;
  }
}

const cancelHelp = "Please email support@carcargo-ai.com or message LINE @tsn7214q.";

async function requestCancel(a: Args, ctx: Ctx, ip: string) {
  const ref = str(a.order_id, 20), last4 = str(a.phone_last4, 4);
  if (!refPattern.test(ref) || !/^\d{4}$/.test(last4)) return fail("order_id and phone_last4 (4 digits) are required.");
  const j = await gdaRpc(ctx, ip, "web_cancel_request", { p_ref: ref, p_phone_last4: last4 });
  if (j === UNAVAILABLE) return fail("Online cancellation is not available right now. " + cancelHelp);
  if (j.ok === true) return done({
    orderId: j.orderId ?? ref, codeSentTo: j.email, expiresInMinutes: j.expiresInMinutes ?? 30, freeCancelUntil: j.freeCancelUntil,
    next: "A cancellation code was emailed to " + j.email + ". Ask the user for it, repeat the trip to them, and call cancel_booking only after they say yes. Nothing is cancelled yet.",
  });
  if (j.error === "too_late") return fail("It is too close to pickup to cancel online (airport transfers: 24 hours before; charters: 5 days before). A fee may apply. " + cancelHelp);
  if (j.error === "closed") return fail(j.state === "completed" ? "This trip is already completed." : "This booking is already cancelled.");
  if (j.error === "needs_staff") return fail("This booking needs our staff to cancel it. " + cancelHelp);
  if (j.error === "not_found") return fail("No booking matches that order ID and phone digits. Bookings made with a CAR CAR GO account are cancelled from the account page.");
  if (j.error === "rate_limited") return fail("Too many cancellation codes or attempts. Please wait an hour, or contact support. " + cancelHelp);
  return fail("Online cancellation is not available right now. " + cancelHelp);
}

async function cancelBooking(a: Args, ctx: Ctx, ip: string) {
  const ref = str(a.order_id, 20), last4 = str(a.phone_last4, 4), code = str(a.cancellation_code, 10).toUpperCase();
  if (!refPattern.test(ref) || !/^\d{4}$/.test(last4) || !/^[A-Z0-9]{6}$/.test(code)) return fail("order_id, phone_last4 (4 digits) and the 6-character cancellation_code are required.");
  const j = await gdaRpc(ctx, ip, "web_cancel_confirm", { p_ref: ref, p_phone_last4: last4, p_code: code });
  if (j === UNAVAILABLE) return fail("Online cancellation is not available right now. " + cancelHelp);
  if (j.ok === true && j.state === "cancelled") return done({ orderId: j.orderId ?? ref, state: "cancelled", cancelledAt: j.cancelledAt, next: "Cancelled, free of charge. Nothing to pay." + (j.hadDriver ? " The driver has been told." : "") });
  if (j.error === "invalid") return fail("The order ID, phone digits or cancellation code do not match, or the code has expired. Codes last 30 minutes; only the newest one works.");
  if (j.error === "locked") return fail("Too many wrong codes. Call request_cancellation for a new code.");
  if (j.error === "too_late") return fail("It is now too close to pickup to cancel online (airport transfers: 24 hours before; charters: 5 days before). " + cancelHelp);
  if (j.error === "closed") return fail(j.state === "completed" ? "This trip is already completed." : "This booking is already cancelled.");
  if (j.error === "needs_staff") return fail("This booking needs our staff to cancel it. " + cancelHelp);
  if (j.error === "not_found") return fail("No booking matches that order ID and phone digits.");
  if (j.error === "rate_limited") return fail("Too many attempts. Please try again later. " + cancelHelp);
  return fail("Online cancellation is not available right now. " + cancelHelp);
}

async function confirm(a: Args, ctx: Ctx, ip: string) {
  const ref = str(a.order_id, 20), last4 = str(a.phone_last4, 4), code = str(a.confirmation_code, 10).toUpperCase();
  if (!refPattern.test(ref) || !/^\d{4}$/.test(last4) || !/^[A-Z0-9]{6}$/.test(code)) return fail("order_id, phone_last4 (4 digits) and the 6-character confirmation_code are required.");
  const deployContext = ctx.deploy?.context;
  const preview = deployContext === "deploy-preview";
  if ((!preview && deployContext !== "production") || (!preview && Netlify.env.get("BOOKING_PRODUCTION_ENABLED") !== "true")) {
    return fail("Confirmation is not available right now. Please use the button in the email.");
  }
  const base = Netlify.env.get("GDA_SUPABASE_URL")?.trim() ?? "";
  const key = Netlify.env.get("GDA_SUPABASE_KEY")?.trim() ?? "";
  const secret = (Netlify.env.get("GDA_WEB_SECRET") ?? "").trim();
  if (!gdaHost.test(base) || !key || !secret) return fail("Confirmation is not available right now. Please use the button in the email.");
  // 與查單、確認頁共用同一個匿名代碼與失敗上限；後台看不到 IP 本身。
  const clientKey = "W" + createHash("sha256").update(secret + "|lookup|" + ip, "utf8").digest("hex").slice(0, 32);
  try {
    const response = await fetch(base + "/rest/v1/rpc/web_confirm_by_code", {
      method: "POST", headers: { "Content-Type": "application/json", apikey: key },
      body: JSON.stringify({ p_secret: secret, p_client_key: clientKey, p_ref: ref, p_phone_last4: last4, p_code: code }),
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const j: any = response.status === 200 ? await response.json() : {};
    if (j.ok === true && j.state === "confirmed") return done({ orderId: j.orderId ?? ref, state: "confirmed", next: "Confirmed. A driver will be arranged; driver details are emailed the day before pickup." });
    if (j.ok === true && j.state === "expired") return fail("This confirmation code is no longer valid (a newer email was sent, or the trip has passed). Use the newest email.");
    if (j.ok === true && j.state === "cancelled") return fail("This booking was cancelled.");
    if (j.error === "locked") return fail("Too many wrong codes. Please use the button in the confirmation email, or email support@carcargo-ai.com.");
    if (j.error === "invalid") return fail("The order ID, phone digits or confirmation code do not match.");
    if (j.error === "rate_limited") return fail("Too many attempts. Please try again later.");
    return fail("Confirmation is not available right now. Please use the button in the email.");
  } catch {
    return fail("Confirmation is not available right now. Please use the button in the email.");
  }
}

function done(data: Record<string, unknown>) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false };
}
function fail(message: string) {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function handle(msg: any, ctx: Ctx, ip: string) {
  const id = msg?.id;
  const isRequest = id !== undefined && id !== null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: isRequest ? id : null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(-32600, "Invalid request");
  if (!isRequest) return null; // notifications
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return ok({
        protocolVersion: typeof asked === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "carcargo", title: "CAR CAR GO airport transfers", version: "1.0.0" },
        instructions,
      });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools });
    case "tools/call": {
      const name = msg.params?.name;
      const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};
      if (name === "quote_trip") return ok(quote(args));
      if (name === "book_trip") return ok(await book(args, ctx, ip));
      if (name === "get_booking_status") return ok(await status(args, ctx, ip));
      if (name === "confirm_booking") return ok(await confirm(args, ctx, ip));
      if (name === "request_cancellation") return ok(await requestCancel(args, ctx, ip));
      if (name === "cancel_booking") return ok(await cancelBooking(args, ctx, ip));
      return err(-32602, "Unknown tool: " + String(name));
    }
    default: return err(-32601, "Method not found");
  }
}

export default async (request: Request, context?: Ctx) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST, OPTIONS", ...cors } });
  const ctx = context ?? {};
  const ip = ctx.ip || request.headers.get("x-nf-client-connection-ip") || "unknown";
  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 32_768) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
    body = JSON.parse(raw);
  } catch {
    return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(body)) {
    if (!body.length || body.length > 10) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid batch" } }, 400);
    const out = (await Promise.all(body.map(m => handle(m, ctx, ip)))).filter(Boolean);
    return out.length ? reply(out) : new Response(null, { status: 202, headers: cors });
  }
  const out = await handle(body, ctx, ip);
  return out ? reply(out) : new Response(null, { status: 202, headers: cors });
};
