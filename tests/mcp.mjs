// 執行：node --experimental-strip-types --no-warnings tests/mcp.mjs
import assert from "node:assert/strict";

const env = { BOOKING_PRODUCTION_ENABLED: "true", GDA_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", GDA_SUPABASE_KEY: "k", GDA_WEB_SECRET: "s" };
globalThis.Netlify = { env: { get: n => env[n] } };
const calls = [];
let gda = () => ({ ok: true, orderId: "SL-1a2b3c4d" });
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  calls.push({ rpc: url.split("/rpc/")[1], body });
  const r = typeof gda === "function" ? gda(url, body) : gda;
  return Response.json(r);
};
const { default: mcp, config } = await import("../netlify/functions/mcp.mts");
const ctx = { deploy: { context: "production" }, ip: "203.0.113.9" };
let id = 0;
const rpc = async (method, params) => {
  const r = await mcp(new Request("http://x/mcp", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }), ctx);
  return { status: r.status, body: await r.json() };
};
const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).body.result;
let passed = 0;
const t = async (name, f) => { calls.length = 0; await f(); passed++; console.log("PASS " + name); };

const trip = { service_type: "dropoff", airport: "TPE", region: "台北市信義區", vehicle_class: "small", date: "2027-01-10", time: "07:00", passengers: 2 };

await t("path and initialize", async () => {
  assert.equal(config.path, "/mcp");
  const r = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(r.body.result.protocolVersion, "2025-03-26");
  assert.ok(r.body.result.capabilities.tools);
  const n = await mcp(new Request("http://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), ctx);
  assert.equal(n.status, 202);
  assert.equal((await mcp(new Request("http://x/mcp"), ctx)).status, 405);
});

await t("tools/list has the six tools", async () => {
  const r = await rpc("tools/list");
  assert.deepEqual(r.body.result.tools.map(x => x.name), ["quote_trip", "book_trip", "get_booking_status", "confirm_booking", "request_cancellation", "cancel_booking"]);
});

await t("quote matches the website price and books nothing", async () => {
  const r = await call("quote_trip", trip);
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.quoted, true);
  assert.equal(r.structuredContent.estimatedPrice, 1100);
  assert.equal(calls.length, 0);
  const big = await call("quote_trip", { ...trip, vehicle_class: "small", passengers: 6 });
  assert.equal(big.isError, true);
  const manual = await call("quote_trip", { ...trip, region: "台北市信義區", mountain: true, service_type: "charter", hours: 4 });
  assert.equal(manual.structuredContent.quoted, false);
});

await t("book goes through submit with channel mcp and the estimate", async () => {
  gda = () => ({ ok: true, orderId: "SL-1a2b3c4d" });
  const r = await call("book_trip", { ...trip, full_name: "Taro", email: "taro@example.jp", phone: "+81 90 1234 5678", flight: "JL96", address: "Grand Hyatt Taipei", lang: "ja" });
  assert.equal(r.isError, false, JSON.stringify(r));
  assert.equal(r.structuredContent.orderId, "SL-1a2b3c4d");
  assert.equal(calls[0].rpc, "web_booking_submit");
  const o = calls[0].body.p_order;
  assert.equal(o.channel, "mcp"); assert.equal(o.estimated_price, "1100"); assert.equal(o.lang, "ja");
  assert.equal(o.pickup, "Grand Hyatt Taipei"); assert.equal(o.dropoff, "桃園機場（TPE）");
  assert.equal(o.datetime, "2027-01-10T07:00"); assert.equal(o.vehicle_class, "small");
  assert.match(o.notes, /AI 助理下單/);
});

await t("pickup puts the airport first; charter uses charter fields", async () => {
  await call("book_trip", { ...trip, service_type: "pickup", full_name: "A", email: "a@b.co", phone: "+886912345678", flight: "BR198", address: "台北市信義區松高路1號" });
  assert.equal(calls[0].body.p_order.pickup, "桃園機場（TPE）");
  calls.length = 0;
  await call("book_trip", { ...trip, service_type: "charter", hours: 8, full_name: "A", email: "a@b.co", phone: "+886912345678", address: "Hotel" });
  const o = calls[0].body.p_order;
  assert.equal(o.hours, "8"); assert.equal(o.charter_date, "2027-01-10"); assert.equal(o.pickup, "Hotel");
});

await t("book errors are explained", async () => {
  gda = () => ({ ok: false, error: "rate_limited" });
  const r = await call("book_trip", { ...trip, full_name: "A", email: "a@b.co", phone: "+886912345678", flight: "BR198", address: "Hotel" });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /Too many bookings/);
  const sent = calls.length;
  const dash = await call("book_trip", { ...trip, full_name: "A", email: "a@b.co", phone: "+886912345678", flight: "BR198", address: "-" });
  assert.match(dash.content[0].text, /address is missing or unclear/); assert.equal(calls.length, sent);
  const nf = await call("book_trip", { ...trip, service_type: "pickup", full_name: "A", email: "a@b.co", phone: "+886912345678", address: "Hotel" });
  assert.match(nf.content[0].text, /flight is required for airport pickups/);
  assert.equal((await call("book_trip", { ...trip, full_name: "A", email: "bad", phone: "+886912345678", flight: "BR1", address: "Hotel" })).isError, true);
});

await t("status goes through lookup", async () => {
  gda = () => ({ ok: true, orderId: "SL-1a2b3c4d", status: "assigned", statusText: "已派車", service: "送機", serviceCode: "dropoff", date: "2027-01-10", time: "07:00", vehicle: "小車", vehicleCode: "small", driver: { name: "王", plate: "RAB-1234", car: "Camry" } });
  const r = await call("get_booking_status", { order_id: "SL-1a2b3c4d", phone_last4: "5678" });
  assert.equal(r.structuredContent.driver.plate, "RAB-1234");
  assert.equal(calls[0].rpc, "web_customer_order_lookup");
});

await t("confirm by code", async () => {
  gda = () => ({ ok: true, state: "confirmed", orderId: "SL-1a2b3c4d" });
  const r = await call("confirm_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", confirmation_code: "hfnbks" });
  assert.equal(r.structuredContent.state, "confirmed");
  assert.equal(calls[0].rpc, "web_confirm_by_code");
  assert.equal(calls[0].body.p_code, "HFNBKS");
  assert.match(calls[0].body.p_client_key, /^W[0-9a-f]{32}$/);
  gda = () => ({ ok: false, error: "locked" });
  assert.match((await call("confirm_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", confirmation_code: "AAAAAA" })).content[0].text, /Too many wrong codes/);
  assert.equal((await call("confirm_booking", { order_id: "x", phone_last4: "5678", confirmation_code: "AAAAAA" })).isError, true);
});

await t("request cancellation emails a code and cancels nothing", async () => {
  gda = () => ({ ok: true, orderId: "SL-1a2b3c4d", email: "t***@e***.jp", expiresInMinutes: 30, freeCancelUntil: "2027-01-08T23:00:00Z" });
  const r = await call("request_cancellation", { order_id: "SL-1a2b3c4d", phone_last4: "5678" });
  assert.equal(r.isError, false, JSON.stringify(r));
  assert.equal(r.structuredContent.codeSentTo, "t***@e***.jp");
  assert.match(r.structuredContent.next, /Nothing is cancelled yet/);
  assert.equal(calls.length, 1); assert.equal(calls[0].rpc, "web_cancel_request");
  assert.match(calls[0].body.p_client_key, /^W[0-9a-f]{32}$/); assert.equal(calls[0].body.p_secret, "s");
  for (const [error, re] of [["too_late", /too close to pickup/], ["needs_staff", /staff/], ["not_found", /No booking/], ["rate_limited", /Too many/], ["closed", /already cancelled/]]) {
    gda = () => ({ ok: false, error });
    const x = await call("request_cancellation", { order_id: "SL-1a2b3c4d", phone_last4: "5678" });
    assert.equal(x.isError, true); assert.match(x.content[0].text, re);
  }
  gda = () => ({ ok: false });
  assert.match((await call("request_cancellation", { order_id: "SL-1a2b3c4d", phone_last4: "5678" })).content[0].text, /not available/);
  calls.length = 0;
  assert.equal((await call("request_cancellation", { order_id: "nope", phone_last4: "5678" })).isError, true);
  assert.equal(calls.length, 0);
});

await t("cancel booking with the code", async () => {
  gda = () => ({ ok: true, state: "cancelled", orderId: "SL-1a2b3c4d", cancelledAt: "2027-01-01T00:00:00Z", hadDriver: true });
  const r = await call("cancel_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", cancellation_code: "hfnbks" });
  assert.equal(r.structuredContent.state, "cancelled"); assert.match(r.structuredContent.next, /driver has been told/);
  assert.equal(calls[0].rpc, "web_cancel_confirm"); assert.equal(calls[0].body.p_code, "HFNBKS");
  for (const [error, re] of [["invalid", /do not match/], ["locked", /request_cancellation/], ["too_late", /5 days/]]) {
    gda = () => ({ ok: false, error });
    assert.match((await call("cancel_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", cancellation_code: "AAAAAA" })).content[0].text, re);
  }
  calls.length = 0;
  assert.equal((await call("cancel_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", cancellation_code: "AB" })).isError, true);
  assert.equal(calls.length, 0);
  const tool = (await rpc("tools/list")).body.result.tools.find(x => x.name === "cancel_booking");
  assert.equal(tool.annotations.destructiveHint, true);
});

await t("production switch off blocks booking and confirmation", async () => {
  env.BOOKING_PRODUCTION_ENABLED = "false";
  assert.match((await call("book_trip", { ...trip, full_name: "A", email: "a@b.co", phone: "+886912345678", flight: "BR1", address: "Hotel" })).content[0].text, /not available/);
  assert.match((await call("confirm_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", confirmation_code: "AAAAAA" })).content[0].text, /not available/);
  assert.match((await call("request_cancellation", { order_id: "SL-1a2b3c4d", phone_last4: "5678" })).content[0].text, /not available/);
  assert.match((await call("cancel_booking", { order_id: "SL-1a2b3c4d", phone_last4: "5678", cancellation_code: "AAAAAA" })).content[0].text, /not available/);
  assert.equal(calls.length, 0);
  env.BOOKING_PRODUCTION_ENABLED = "true";
});

console.log(passed + " tests passed");
