import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { runInThisContext } from "node:vm";

const source = stripTypeScriptTypes(await readFile(new URL("../netlify/functions/lookup.mts", import.meta.url), "utf8"));
const build = runInThisContext("(createHash, Netlify, fetch, AbortSignal) => {" +
  source.replace(/^import[^\n]+\n/gm, "").replace("export default", "return") + "}");
const gdaUrl = "https://abcdefghijklmnopqrst.supabase.co";
const env = { BOOKING_PRODUCTION_ENABLED: "true", GDA_SUPABASE_URL: gdaUrl, GDA_SUPABASE_KEY: "k", GDA_WEB_SECRET: "s" };
function make(reply, values = env) {
  const calls = [];
  const fn = build(createHash, { env: { get: n => values[n] } }, async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers });
    return typeof reply === "function" ? reply() : Response.json(reply);
  }, AbortSignal);
  const call = (body, ctx = { deploy: { context: "production" }, ip: "203.0.113.9" }, method = "POST") =>
    fn(new Request("http://x/lookup", { method, headers: { "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify(body) : undefined }), ctx);
  return { calls, call };
}
let passed = 0;
const t = async (name, f) => { await f(); passed++; console.log("PASS " + name); };

const ok = { ok: true, orderId: "SLT-64c448da", service: "接機", serviceCode: "pickup", date: "2027-01-20", time: "22:30",
  status: "assigned", statusText: "已派車", vehicle: "小車", vehicleCode: "small", isTest: true, linked: true,
  driver: { name: "王司機", plate: "ABC-1234", car: "Camry" }, phone: "0900000003", notes: "secret" };

await t("success passes only whitelisted fields and hashes the IP", async () => {
  const m = make(ok);
  const r = await m.call({ ref: "SLT-64c448da", last4: "0003" });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.order.orderId, "SLT-64c448da");
  assert.deepEqual(Object.keys(j.order).sort(), ["date","driver","isTest","orderId","service","serviceCode","status","statusText","time","vehicle","vehicleCode"]);
  assert.equal(JSON.stringify(j).includes("0900000003"), false);
  assert.equal(m.calls[0].url, gdaUrl + "/rest/v1/rpc/web_customer_order_lookup");
  const b = m.calls[0].body;
  assert.equal(b.p_secret, "s"); assert.equal(b.p_ref, "SLT-64c448da"); assert.equal(b.p_phone_last4, "0003");
  assert.match(b.p_client_key, /^W[0-9a-f]{32}$/);
  assert.equal(JSON.stringify(b).includes("203.0.113.9"), false);
  assert.equal(m.calls[0].headers.apikey, "k");
});
await t("not found, rate limited and upstream errors map cleanly", async () => {
  assert.deepEqual(await (await make({ ok: false, error: "not_found" }).call({ ref: "SL-12345678", last4: "1111" })).json(), { ok: false, error: "not_found" });
  const rl = await make({ ok: false, error: "rate_limited" }).call({ ref: "SL-12345678", last4: "1111" });
  assert.equal(rl.status, 429);
  for (const bad of [{ ok: false }, { ok: true, orderId: "x" }, () => new Response("no", { status: 500 }), () => { throw new Error("net"); }]) {
    const r = await make(bad).call({ ref: "SL-12345678", last4: "1111" });
    assert.equal(r.status, 502);
  }
});
await t("bad input never reaches the backend", async () => {
  const m = make(ok);
  for (const body of [{ ref: "12345678", last4: "1111" }, { ref: "SL-1234567", last4: "1111" }, { ref: "SL-12345678", last4: "111" }, { ref: "SL-12345678", last4: "abcd" }, {}]) {
    assert.equal((await m.call(body)).status, 400);
  }
  assert.equal((await m.call(null, undefined, "GET")).status, 405);
  assert.equal(m.calls.length, 0);
});
await t("production stays closed without the flag; other contexts closed; preview open", async () => {
  const closed = make(ok, { ...env, BOOKING_PRODUCTION_ENABLED: undefined });
  assert.equal((await closed.call({ ref: "SL-12345678", last4: "1111" })).status, 503);
  assert.equal((await closed.call({ ref: "SL-12345678", last4: "1111" }, { deploy: { context: "branch-deploy" } })).status, 503);
  assert.equal((await closed.call({ ref: "SL-12345678", last4: "1111" }, { deploy: { context: "deploy-preview" } })).status, 200);
  assert.equal(closed.calls.length, 1);
  assert.equal((await make(ok, { ...env, GDA_WEB_SECRET: "" }).call({ ref: "SL-12345678", last4: "1111" })).status, 503);
});
console.log(passed + " passed");
