import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { runInThisContext } from "node:vm";

const source = stripTypeScriptTypes(await readFile(new URL("../netlify/functions/confirm.mts", import.meta.url), "utf8"));
const build = runInThisContext("(createHash, Netlify, fetch, AbortSignal) => {" +
  source.replace(/^import[^\n]+\n/gm, "").replace("export default", "return") + "}");
const gdaUrl = "https://abcdefghijklmnopqrst.supabase.co";
const env = { BOOKING_PRODUCTION_ENABLED: "true", GDA_SUPABASE_URL: gdaUrl, GDA_SUPABASE_KEY: "k", GDA_WEB_SECRET: "s" };
const token = "A".repeat(40) + "b_-";
function make(reply, values = env) {
  const calls = [];
  const fn = build(createHash, { env: { get: n => values[n] } }, async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return Response.json(reply);
  }, AbortSignal);
  const call = (body, ctx = { deploy: { context: "production" }, ip: "203.0.113.9" }) =>
    fn(new Request("http://x/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ctx);
  return { calls, call };
}
let passed = 0;
const t = async (name, f) => { await f(); passed++; console.log("PASS " + name); };
const ok = { ok: true, state: "pending", orderId: "SL-5cff8e44", lang: "ja", serviceCode: "pickup", service: "接機",
  pickupDate: "2026-12-24", pickupTime: "13:40", pickup: "桃園機場", dropoff: "台北市", passengers: 2, luggage: 2,
  vehicleCode: "small", vehicle: "小車", amount: 1100, paymentCode: "cash", payment: "現金", confirmedAt: null,
  phone: "0900000000", passengerName: "Secret" };

await t("view calls web_confirm_view and returns only whitelisted fields", async () => {
  const m = make(ok);
  const j = await (await m.call({ action: "view", token })).json();
  assert.equal(m.calls[0].url, gdaUrl + "/rest/v1/rpc/web_confirm_view");
  assert.equal(m.calls[0].body.p_token, token);
  assert.match(m.calls[0].body.p_client_key, /^W[0-9a-f]{32}$/);
  assert.equal(j.booking.state, "pending");
  assert.equal(JSON.stringify(j).includes("0900000000") || JSON.stringify(j).includes("Secret"), false);
});
await t("confirm calls web_confirm_booking", async () => {
  const m = make({ ...ok, state: "confirmed", confirmedAt: "2026-12-22T08:00:00Z" });
  const j = await (await m.call({ action: "confirm", token })).json();
  assert.equal(m.calls[0].url, gdaUrl + "/rest/v1/rpc/web_confirm_booking");
  assert.equal(j.booking.state, "confirmed");
});
await t("bad token never reaches the back office", async () => {
  const m = make(ok);
  const j = await (await m.call({ action: "confirm", token: "short" })).json();
  assert.equal(j.error, "invalid"); assert.equal(m.calls.length, 0);
});
await t("closed production and rate limit", async () => {
  const closed = make(ok, { ...env, BOOKING_PRODUCTION_ENABLED: "false" });
  assert.equal((await closed.call({ action: "view", token })).status, 503);
  const limited = make({ ok: false, error: "rate_limited" });
  assert.equal((await limited.call({ action: "view", token })).status, 429);
});
console.log(passed + " passed");
