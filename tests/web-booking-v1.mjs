import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPublic, renderPublicPage } from "../scripts/build-public.mjs";
import { stripTypeScriptTypes } from "node:module";
import { createContext, runInContext, runInThisContext } from "node:vm";
import { districts, estimateBooking, formatBreakdown, otherRegions } from "../assets/booking-pricing.mjs";
import pricing from "../assets/pricing.json" with { type: "json" };
import { airports, formCopy, locales, regionLabel, vehicles } from "../assets/pricing-locales.mjs";

const id = "b02f5770-057f-4d31-8b73-a2a3d2ece8e8";
const sample = {
  request_id: id, service_type: "pickup", full_name: "Café Rider",
  contact: "+886 912 345 678", email: "mock@example.test", whatsapp: "+1 202 555 0100",
  contact_preference: "whatsapp", flight: "ZZ123", datetime: "2030-01-01T10:00",
  pickup: "Mock Airport", dropoff: "Mock Hotel", passengers: "2", luggage: "0", notes: "A\nB",
};
const previewUrl = "https://" + "hook.us2.make.com" + "/" + "mockPreview";
const order = "TCCG-" + id;
const url = "https://" + "hook.us2.make.com" + "/" + "mockOnly";
const notificationUrl = "https://hook.us2.make.com/mockNotification";
const receipt = (code, status, orderId = "", requestId = id) =>
  Response.json({ code, status, order_id: orderId, request_id: requestId }, { status: code });

export async function runTests(root = new URL("../", import.meta.url)) {
  const file = name => readFile(new URL(name, root), "utf8");
  const source = stripTypeScriptTypes(await file("netlify/functions/submit.mts"));
  const build = runInThisContext("(createHash, Netlify, fetch, AbortSignal, pricing, estimateBooking) => {" +
    source.replace(/^import[^\n]+\n/gm, "").replace("export default", "return") + "}");
  const markup = await file("index.html");
  const scripts = html => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, body]) => body).join("\n");
  const client = scripts(renderPublicPage(markup, "deploy-preview"));
  const tests = [];
  const test = (name, fn) => tests.push([name, fn]);

  function server(upstream = () => receipt(201, "recorded", order), pin = true, notify) {
    const calls = [];
    const targets = [];
    const envReads = [];
    const notifications = [];
    const background = [];
    const timeouts = [];
    const values = { MAKE_WEBHOOK_URL: url, BOOKING_PRODUCTION_ENABLED: "true" };
    if (pin) values.MAKE_4066738_WEBHOOK_SHA256 = createHash("sha256").update(url).digest("hex");
    const submit = build(createHash, { env: { get: name => { envReads.push(name); return values[name]; } } }, (target, options) => {
      assert.ok([url, previewUrl, notificationUrl].includes(target));
      assert.equal(options.headers["Content-Type"], "application/json");
      assert.equal(options.redirect, "error");
      const data = JSON.parse(options.body);
      if (target === notificationUrl) {
        notifications.push(data);
        return notify(data);
      }
      calls.push(data);
      targets.push(target);
      return upstream(data, options);
    }, { timeout: ms => { timeouts.push(ms); return AbortSignal.timeout(10); } }, pricing, estimateBooking);
    if (notify) Object.assign(values, {
      MAKE_ORDER_NOTIFICATION_WEBHOOK_URL: notificationUrl, MAKE_ORDER_NOTIFICATION_SECRET: "mock-secret",
    });
    return { calls, targets, notifications, values, envReads, background, timeouts, submit, send: (data = sample, context = {
      deploy: { context: "production" }, waitUntil: work => { background.push(work); },
    }) => submit(new Request("http://localhost/submit", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }), context) };
  }

  test("booking receipt returns while the eight-second notification is pending", async () => {
    const confirmed = "CCG-" + id;
    const { promise, resolve } = Promise.withResolvers();
    const s = server(() => receipt(201, "recorded", confirmed), true, () => promise);
    try {
      const booking = await Promise.race([
        s.send(),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 100, null).unref()),
      ]);
      assert.equal(booking?.status, 201);
      assert.deepEqual(s.timeouts, [12_000, 8_000]);
      assert.equal(s.background.length, 1);
    } finally {
      resolve(Response.json({ ok: true, orderId: confirmed }));
      await Promise.all(s.background);
    }
  });

  test("approved fare examples and surcharge boundaries", () => {
    const base = { airport: "TPE", region: "台北市中正區", vehicleClass: "small", service_type: "dropoff" };
    const examples = [
      [{}, 1100],
      [{ service_type: "pickup", vehicleClass: "large" }, 1600],
      [{ region: "新北市金山區" }, 1600],
      [{ airport: "TSA", region: "新北市烏來區", vehicleClass: "large" }, 1400],
      [{ airport: "TSA", service_type: "pickup", vehicleClass: "large" }, 1100],
      [{ region: "台中" }, 2200],
      [{ region: "高雄", service_type: "pickup", vehicleClass: "large" }, 6300],
      [{ service_type: "pickup", datetime: "2026-12-15T02:00", pickupSign: "yes", childSeats: "2" }, 1800],
      [{ service_type: "charter", vehicleClass: "large", hours: "8" }, 5500],
      [{ service_type: "pickup", vehicleClass: "large", pickupCharter: "yes", charterVehicle: "large", combinedHours: "8" }, 6500],
      [{ region: "新北市新店區" }, 1100],
      [{ region: "新北市新店區", mountain: "yes" }, 1400],
      [{ service_type: "pickup", datetime: "2026-12-15T08:00", pickupSign: "yes" }, 1400],
      [{ service_type: "pickup", datetime: "2026-12-15T08:01", pickupSign: "yes" }, 1300],
      [{ service_type: "charter", vehicleClass: "lmNew", hours: "3" }, 7000],
    ];
    for (const [details, expected] of examples) {
      assert.equal(estimateBooking(pricing, { ...base, ...details }).quote.estimatedPrice, expected, JSON.stringify(details));
    }
    for (const details of [{ region: "unlisted" }, { vehicleClass: "importedLarge" }, { hasStops: "yes" }, { passengers: "5" },
      { service_type: "charter", hours: "4", mountain: "yes" }, { service_type: "charter", vehicleClass: "lmNew", hours: "4" }]) {
      assert.equal(estimateBooking(pricing, { ...base, ...details }).quote.estimatedPrice, undefined);
    }
  });

  test("the two transfer classes and four-language pricing labels cover all published areas", () => {
    assert.deepEqual(Object.keys(pricing.vehicleClasses), ["small", "large"]);
    for (const airport of ["TPE", "TSA"]) {
      const rows = [pricing.airportTransfer.greaterTaipei[airport], ...Object.values(pricing.airportTransfer.otherRegions[airport])];
      for (const row of rows) assert.ok(Object.keys(row).every(key => ["small", "large"].includes(key)));
    }
    const areas = ["大台北", ...districts, ...otherRegions(pricing),
      ...pricing.airportTransfer.greaterTaipei.remoteSurcharge.flatMap(({ areas }) => areas)];
    for (const locale of locales) {
      for (const area of areas) assert.ok(regionLabel(area, locale));
      for (const airport of Object.values(airports)) assert.ok(airport[locale]);
      for (const vehicle of Object.values(vehicles)) assert.ok(vehicle[locale]);
      assert.ok(formCopy[locale].pickupSign);
    }
    for (const area of areas) assert.doesNotMatch(regionLabel(area, "en"), /\p{Script=Han}/u);
    assert.equal(vehicles.small.en, "Sedan (5 seats)");
    assert.equal(vehicles.large.en, "Van (9 seats)");
    assert.equal(formatBreakdown([["base", 1100], ["remote", 500]], "en"), "Base 1,100＋Remote area 500");
  });

  test("v2 charter destinations quote the farthest tier and leave custom routes unpriced", () => {
    const base = { service_type: "charter", region: "台北市中正區", vehicleClass: "small" };
    for (const [index, tier] of pricing.charter.crossCountyDayTrip.tiers.entries()) {
      for (const vehicleClass of ["small", "large"]) {
        const data = { ...base, vehicleClass, charterDestination: "tier-" + index, hours: String(tier.hours) };
        const { quote } = estimateBooking(pricing, data);
        assert.equal(quote.estimatedPrice, tier[vehicleClass]);
        assert.equal(quote.charterHours, tier.hours);
        assert.match(quote.region, /→/);
        assert.equal(estimateBooking(pricing, { ...data, mountain: "yes" }).quote.estimatedPrice, undefined);
      }
    }
    for (const change of [{ charterDestination: "custom" }, { region: "基隆市" }, { vehicleClass: "lmNew" }, { hours: "4" }]) {
      const result = estimateBooking(pricing, { ...base, hours: "8", charterDestination: "tier-0", ...change });
      assert.equal(result.quote.estimatedPrice, undefined);
    }
  });

  test("pricing is recomputed for notification and never changes the Sheets request", async () => {
    const confirmed = "CCG-" + id;
    const s = server(() => receipt(201, "recorded", confirmed), true,
      () => Response.json({ ok: true, orderId: confirmed }));
    const fields = { airport: "TPE", region: "新北市金山區", vehicleClass: "small", childSeats: "2",
      estimatedPrice: 1, priceBreakdown: "client supplied" };
    assert.equal((await s.send({ ...sample, ...fields })).status, 201);
    await Promise.all(s.background);
    assert.equal(s.notifications[0].estimatedPrice, 2100);
    assert.equal(s.notifications[0].remoteSurcharge, 500);
    assert.equal(s.notifications[0].priceBreakdown, "基本 1,200＋偏遠 500＋座椅 400");
    assert.equal(s.calls[0].request_fingerprint, "ebbbaa4c1299c07934a7f261e7f20024a93dafa740fb167beb366ddb288dd79b");
    for (const name of Object.keys(fields)) assert.equal(name in s.calls[0], false);
  });

  test("sends the confirmed Sheets order with the agreed field names and Taiwan local time", async () => {
    const confirmed = "CCG-" + id;
    let upstreamReady = false;
    const s = server(() => {
      upstreamReady = true;
      return receipt(201, "recorded", confirmed);
    }, true, () => {
      assert.equal(upstreamReady, true);
      return Response.json({ ok: true, orderId: confirmed });
    });
    assert.equal((await s.send()).status, 201);
    assert.deepEqual(s.notifications, [{
      secret: "mock-secret", orderId: confirmed, service: "airport_pickup",
      datetime: sample.datetime, flight: sample.flight, pickup: sample.pickup, dropoff: sample.dropoff,
      customerName: sample.full_name, customerPhone: sample.contact, whatsapp: sample.whatsapp,
      email: sample.email, contactPref: "whatsapp", passengers: 2, luggage: 0, notes: sample.notes, source: "website",
    }]);
  });
  test("recovered Sheets orders and charter bookings notify with the original number", async () => {
    const confirmed = "CCG-" + id;
    const s = server(() => receipt(200, "recorded", confirmed), true,
      () => Response.json({ ok: true, duplicate: true }));
    assert.equal((await s.send({ ...sample, service_type: "charter", charter_date: "2030-01-01", hours: "4",
      areas: "Mock City", charter_pickup: "Mock Meeting Point" })).status, 200);
    assert.equal(s.calls[0].pickup, "Mock Meeting Point");
    assert.equal(s.notifications[0].orderId, confirmed);
    assert.equal(s.notifications[0].service, "charter");
    assert.equal(s.notifications[0].pickup, "Mock Meeting Point");
    assert.equal(s.notifications[0].charterDate, "2030-01-01");
    assert.equal(s.notifications[0].charterHours, 4);
    assert.equal("datetime" in s.notifications[0], false);
  });
  test("notification failure preserves the booking receipt and logs only a status", async () => {
    const confirmed = "CCG-" + id;
    const logs = [];
    const warn = console.warn;
    console.warn = (...args) => logs.push(args);
    try {
      for (const status of [400, 401]) {
        const s = server(() => receipt(201, "recorded", confirmed), true,
          () => Response.json({ errors: ["mock private details"] }, { status }));
        const result = await s.send();
        await Promise.all(s.background);
        assert.equal(result.status, 201);
        assert.equal((await result.json()).order_id, confirmed);
        assert.equal(s.notifications.length, 1);
      }
      const s = server(() => receipt(201, "recorded", confirmed), true, () => { throw Error("mock private details"); });
      assert.equal((await s.send()).status, 201);
      await Promise.all(s.background);
      assert.deepEqual(logs, [["booking_notification_http_error", 400], ["booking_notification_http_error", 401],
        ["booking_notification_delivery_unknown"]]);
    } finally {
      console.warn = warn;
    }
  });
  test("no notification before a verified Sheets receipt or from preview", async () => {
    for (const response of [receipt(202, "processing"), receipt(409, "conflict"), receipt(201, "recorded", "unverified")]) {
      const s = server(() => response, true, () => assert.fail("unexpected notification"));
      await s.send();
      assert.equal(s.notifications.length, 0);
    }
    const s = server(() => receipt(201, "recorded", "CCG-" + id), true, () => assert.fail("preview notification"));
    s.values.MAKE_PREVIEW_WEBHOOK_URL = previewUrl;
    s.values.MAKE_PREVIEW_WEBHOOK_SHA256 = createHash("sha256").update(previewUrl).digest("hex");
    assert.equal((await s.send(sample, { deploy: { context: "deploy-preview" } })).status, 201);
    assert.equal(s.envReads.includes("MAKE_ORDER_NOTIFICATION_SECRET"), false);
  });

  test("pin is required and mismatches fail closed", async () => {
    const s = server(undefined, false);
    assert.equal((await s.send()).status, 503);
    s.values.MAKE_4066738_WEBHOOK_SHA256 = "invalid";
    assert.equal((await s.send()).status, 503);
    assert.equal(s.calls.length, 0);
  });
  test("preview without isolated configuration never forwards to production", async () => {
    const s = server();
    const preview = { deploy: { context: "deploy-preview" } };
    assert.equal((await s.send(sample, preview)).status, 503);
    s.values.MAKE_PREVIEW_WEBHOOK_URL = url;
    s.values.MAKE_PREVIEW_WEBHOOK_SHA256 = s.values.MAKE_4066738_WEBHOOK_SHA256;
    assert.equal((await s.send(sample, preview)).status, 503);
    assert.equal(s.calls.length, 0);
    assert.equal(s.envReads.includes("MAKE_WEBHOOK_URL"), false);
  });
  test("preview uses only its verified test receiver", async () => {
    const s = server();
    s.values.MAKE_PREVIEW_WEBHOOK_URL = previewUrl;
    s.values.MAKE_PREVIEW_WEBHOOK_SHA256 = createHash("sha256").update(previewUrl).digest("hex");
    assert.equal((await s.send(sample, { deploy: { context: "deploy-preview" } })).status, 201);
    assert.equal(s.calls.length, 1);
    assert.equal(s.targets[0], previewUrl);
    assert.equal(s.envReads.includes("MAKE_WEBHOOK_URL"), false);
  });
  test("preview rejects missing or mismatched pins and same receiver without a production URL", async () => {
    const preview = { deploy: { context: "deploy-preview" } };
    const s = server();
    delete s.values.MAKE_WEBHOOK_URL;
    s.values.MAKE_PREVIEW_WEBHOOK_URL = previewUrl;
    assert.equal((await s.send(sample, preview)).status, 503);
    s.values.MAKE_PREVIEW_WEBHOOK_SHA256 = s.values.MAKE_4066738_WEBHOOK_SHA256;
    assert.equal((await s.send(sample, preview)).status, 503);
    s.values.MAKE_PREVIEW_WEBHOOK_URL = url;
    assert.equal((await s.send(sample, preview)).status, 503);
    delete s.values.MAKE_4066738_WEBHOOK_SHA256;
    assert.equal((await s.send(sample, preview)).status, 503);
    assert.equal(s.targets.length, 0);
    assert.equal(s.envReads.includes("MAKE_WEBHOOK_URL"), false);
  });
  test("production only routes to production and rejects an observable crossed receiver", async () => {
    const s = server();
    const previewPin = createHash("sha256").update(previewUrl).digest("hex");
    s.values.MAKE_PREVIEW_WEBHOOK_URL = previewUrl;
    s.values.MAKE_PREVIEW_WEBHOOK_SHA256 = previewPin;
    assert.equal((await s.send()).status, 201);
    delete s.values.MAKE_WEBHOOK_URL;
    assert.equal((await s.send()).status, 503);
    s.values.MAKE_WEBHOOK_URL = previewUrl;
    assert.equal((await s.send()).status, 503);
    s.values.MAKE_4066738_WEBHOOK_SHA256 = previewPin;
    assert.equal((await s.send()).status, 503);
    assert.deepEqual(s.targets, [url]);
    assert.equal(s.envReads.includes("MAKE_PREVIEW_WEBHOOK_URL"), false);
  });
  test("unknown, branch and local deploy contexts stop before sending", async () => {
    const s = server();
    s.values.CONTEXT = "production";
    for (const context of [{}, { deploy: { context: "branch-deploy" } }, { deploy: { context: "dev" } }]) {
      assert.equal((await s.send(sample, context)).status, 503);
    }
    assert.equal(s.calls.length, 0);
  });
  test("production stays closed until explicitly enabled", async () => {
    const s = server();
    delete s.values.BOOKING_PRODUCTION_ENABLED;
    assert.equal((await s.send()).status, 503);
    assert.equal(s.targets.length, 0);
    assert.equal(s.envReads.includes("MAKE_WEBHOOK_URL"), false);
  });
  test("closed production and unknown contexts reject POST before reading its body", async () => {
    const s = server();
    let reads = 0;
    const request = { method: "POST", async text() { reads++; throw Error("Unexpected body read"); } };
    for (const flag of [undefined, "false", "TRUE"]) {
      s.values.BOOKING_PRODUCTION_ENABLED = flag;
      assert.equal((await s.submit(request, { deploy: { context: "production" } })).status, 503);
    }
    s.values.BOOKING_PRODUCTION_ENABLED = "true";
    assert.equal((await s.submit(request, { deploy: { context: "unknown" } })).status, 503);
    assert.equal(reads, 0);
    assert.ok(s.envReads.every(key => key === "BOOKING_PRODUCTION_ENABLED"));
    assert.equal(s.targets.length, 0);
  });
  test("validates required fields, enums and string types", async () => {
    const s = server();
    for (const patch of [{ whatsapp: 123 }, { email: "bad" }, { contact: "123" }, { luggage: "-1" },
      { contact_preference: "" }, { notes: [] }, { passengers: 2 }, { flight: "" }, { service_type: "invalid" }]) {
      assert.equal((await s.send({ ...sample, ...patch })).status, 400);
    }
    assert.equal(s.calls.length, 0);
  });
  test("JSON mapping and canonical SHA-256 vector", async () => {
    const s = server();
    await s.send({ ...sample, request_fingerprint: "ignored", extra: "ignored" });
    await s.send({ ...Object.fromEntries(Object.entries(sample).reverse()), full_name: " Cafe\u0301 Rider ", notes: " A\r\nB " });
    const canonical = "contact=%2B886+912+345+678&contact_preference=whatsapp&datetime=2030-01-01T10%3A00&dropoff=Mock+Hotel&email=mock%40example.test&flight=ZZ123&full_name=Caf%C3%A9+Rider&luggage=0&notes=A%0AB&passengers=2&pickup=Mock+Airport&service_type=pickup&whatsapp=%2B1+202+555+0100";
    const expected = createHash("sha256").update(canonical).digest("hex");
    assert.equal(expected, "ebbbaa4c1299c07934a7f261e7f20024a93dafa740fb167beb366ddb288dd79b");
    assert.equal(s.calls[0].request_fingerprint, expected);
    assert.equal(s.calls[1].request_fingerprint, expected);
    assert.equal(Object.keys(s.calls[0]).length, 15);
    assert.equal("extra" in s.calls[0], false);
    await s.send({ ...sample, notes: "Changed" });
    assert.notEqual(s.calls[2].request_fingerprint, expected);
  });
  test("airport variants and charter preserve their own fields", async () => {
    const s = server();
    await s.send({ ...sample, service_type: "dropoff" });
    await s.send({ ...sample, service_type: "charter", charter_date: "2030-01-01", hours: "4", areas: "Mock City", whatsapp: "" });
    assert.equal(s.calls[0].service_type, "dropoff");
    assert.equal(s.calls[1].notes, "Planned areas: Mock City\n\nA\nB");
    for (const key of ["areas", "flight", "whatsapp"]) assert.equal(key in s.calls[1], false);
  });
  for (const [code, status, number] of [[201, "recorded", order], [200, "recorded", order],
    [202, "processing", ""], [409, "conflict", ""]]) {
    test(`preserves Make receipt ${code} ${status}`, async () => {
      const result = await server(() => receipt(code, status, number)).send();
      assert.equal(result.status, code);
      assert.equal(JSON.stringify(await result.json()), JSON.stringify({ code, status, request_id: id, order_id: number }));
    });
  }
  test("rejects malformed, mismatched and unconfirmed receipts", async () => {
    for (const result of [
      () => new Response("Accepted"),
      () => new Response("{", { headers: { "Content-Type": "application/json" } }),
      () => receipt(201, "recorded", order, "wrong"),
      () => receipt(202, "processing", order),
      () => receipt(409, "conflict", "", "wrong"),
      () => receipt(201, "recorded", "TCCG-wrong"),
      () => Response.json({ code: 200, status: "recorded", order_id: order, request_id: id }, { status: 201 }),
      () => new Response(null, { status: 500 }),
    ]) assert.equal((await server(result).send()).status, 502);
  });
  test("timeout is uncertain and retry keeps the same fingerprint and ID", async () => {
    let first = true;
    const s = server((data, { signal }) => {
      if (!first) return receipt(200, "recorded", order);
      first = false;
      return new Promise((resolve, reject) => {
        const keepAlive = setTimeout(() => reject(new Error("signal did not abort")), 500);
        signal.addEventListener("abort", () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
      });
    });
    const pending = await s.send();
    assert.equal(pending.status, 502);
    assert.equal((await pending.json()).error, "delivery_unknown");
    assert.equal((await s.send()).status, 200);
    assert.equal(JSON.stringify(s.calls[0]), JSON.stringify(s.calls[1]));
  });
  test("parallel duplicate merges and conflicting payload never forwards", async () => {
    const s = server(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
      return receipt(201, "recorded", order);
    });
    const results = await Promise.all([s.send(), s.send({ ...sample, notes: "changed" }), s.send()]);
    assert.equal(s.calls.length, 1);
    assert.equal(results[0].status, 201);
    assert.equal(results[1].status, 409);
    assert.equal((await results[1].json()).status, "conflict");
    assert.equal(results[2].status, 201);
  });

  function page(storage = new Map(), reply, draft = sample) {
    function element() {
      return { dataset: {}, style: {}, listeners: {}, classList: { add() {}, remove() {} },
        addEventListener(name, fn) { this.listeners[name] = fn; }, querySelectorAll() { return []; }, focus() {} };
    }
    const elements = new Map();
    const get = name => {
      if (!elements.has(name)) elements.set(name, element());
      return elements.get(name);
    };
    get("service_type_hidden").value = draft.service_type;
    get("charter-fields").querySelector = () => element();
    get("booking-form").querySelector = () => get("button");
    get("booking-number").querySelector = () => get("number");
    get("booking-mail").href = "mailto:mock@example.test";
    get("success-message").hidden = true;
    const calls = [];
    const { request_id, ...formData } = draft;
    const clipboard = [];
    const context = createContext({
      document: { getElementById: get, querySelector: () => element(), querySelectorAll: () => [], documentElement: {} },
      navigator: { clipboard: { async writeText(value) { clipboard.push(value); } } },
      window: element(), crypto: webcrypto, TextEncoder, Uint8Array, URLSearchParams, AbortSignal,
      FormData: class { constructor() { return Object.entries(formData); } },
      sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
      fetch: (target, options) => {
        assert.equal(target, "/.netlify/functions/submit");
        assert.equal(options.headers["Content-Type"], "application/json");
        calls.push(JSON.parse(options.body));
        return reply(calls.at(-1));
      },
    });
    runInContext(client, context);
    return { get, calls, clipboard, submit: () => get("booking-form").listeners.submit({ preventDefault() {} }), context };
  }

  test("native form fallback cannot put booking details in a URL", () => {
    assert.match(markup, /<form id="booking-form" method="post" action="\/\.netlify\/functions\/submit">/);
    assert.match(markup, /<meta name="referrer" content="no-referrer"/);
    assert.match(renderPublicPage(markup, "deploy-preview"), /<form[^>]+>\s*<fieldset id="booking-fields" disabled>/);
    assert.match(client, /document\.getElementById\("booking-fields"\)\.disabled = false/);
  });
  test("front end supports four locale strings and phone copy", () => {
    const p = page();
    for (const [lang, tag] of Object.entries({ zh: "zh-TW", en: "en", jp: "ja", kr: "ko" })) {
      assert.equal(runInContext(`setLang("${lang}"); document.documentElement.lang`, p.context), tag);
      assert.ok(runInContext(`T.${lang}.request_conflict && T.${lang}.succ_retry && T.${lang}.retry_blocked && T.${lang}.succ_pending_title !== T.${lang}.succ_title`, p.context));
    }
    p.get("booking-contact").value = sample.contact;
    p.get("same-contact").checked = true;
    p.get("same-contact").listeners.change();
    assert.equal(p.get("booking-whatsapp").value, sample.contact);
  });
  test("front end shows the same confirmed number for 201 and 200 after reload", async () => {
    const storage = new Map();
    let number;
    for (const code of [201, 200]) {
      const p = page(storage, data => receipt(code, "recorded", "CCG-" + data.request_id, data.request_id));
      await p.submit();
      number ||= p.get("number").textContent;
      assert.equal(p.get("number").textContent, number);
      assert.equal(p.get("booking-processing").hidden, true);
      assert.equal(p.get("booking-result-title").dataset.i18n, "succ_title");
    }
  });
  test("front end 202 allows same-data retry and hides the order number", async () => {
    const p = page(new Map(), data => receipt(202, "processing", "", data.request_id));
    await p.submit();
    assert.equal(p.get("booking-number").hidden, true);
    assert.equal(p.get("booking-processing").hidden, false);
    assert.equal(p.get("booking-result-title").dataset.i18n, "succ_pending_title");
    assert.equal(p.get("reference-value").textContent, p.calls[0].request_id);
    assert.equal(p.get("booking-reference").hidden, false);
    p.get("booking-retry").listeners.click();
    await p.submit();
    assert.equal(p.calls[0].request_id, p.calls[1].request_id);
  });
  test("front end conflict is explicit and changed draft does not create a new request", async () => {
    const storage = new Map();
    const p = page(storage, data => receipt(409, "conflict", "", data.request_id));
    await p.submit();
    assert.equal(p.get("booking-error").dataset.i18n, "request_conflict");
    assert.equal(p.get("reference-value").textContent, p.calls[0].request_id);
    const changed = page(storage, null, { ...sample, notes: "changed" });
    await changed.submit();
    assert.equal(changed.get("booking-error").dataset.i18n, "retry_blocked");
    assert.equal(changed.calls.length, 0);
  });
  test("front end survives a timeout and reload without a second UUID", async () => {
    const storage = new Map();
    const first = page(storage, () => { throw Error("mock network failure"); });
    await first.submit();
    assert.equal(first.get("booking-error").dataset.i18n, "delivery_unknown");
    assert.equal(first.get("reference-value").textContent, first.calls[0].request_id);
    const next = page(storage, data => receipt(200, "recorded", "CCG-" + data.request_id, data.request_id));
    assert.equal(next.get("reference-value").textContent, first.calls[0].request_id);
    await next.submit();
    assert.equal(first.calls[0].request_id, next.calls[0].request_id);
  });
  test("front end rejects a mismatched receipt and does not send if storage fails", async () => {
    const p = page(new Map(), () => receipt(201, "recorded", order, "wrong"));
    await p.submit();
    assert.equal(p.get("success-message").hidden, true);
    assert.equal(p.get("booking-error").dataset.i18n, "delivery_unknown");
    const blocked = page({ get() { throw Error("storage disabled"); } }, null);
    await blocked.submit();
    assert.equal(blocked.calls.length, 0);
    assert.equal(blocked.get("booking-error").dataset.i18n, "retry_storage");
  });

  test("exception reference can be copied without adding booking details to contact URLs", async () => {
    const p = page(new Map(), data => receipt(409, "conflict", "", data.request_id));
    await p.submit();
    await p.get("copy-reference").listeners.click();
    assert.deepEqual(p.clipboard, [p.calls[0].request_id]);
    assert.match(markup, /href="mailto:support@carcargo-ai\.com"/);
    const contactLinks = [...markup.matchAll(/href="((?:mailto:|https:\/\/lin\.ee)[^"]+)"/g)];
    assert.ok(contactLinks.every(([, url]) => !url.includes("?")));
    assert.notEqual(p.get("booking-line").hidden, false);
    assert.equal(p.get("booking-line").href, undefined);
  });

  test("receipt selects official support links and only a verified LINE order number in four languages", async () => {
    const expected = {
      line: ["line"], whatsapp: ["whatsapp"], wechat: ["wechat"], kakaotalk: ["line", "whatsapp"],
      email: ["line", "whatsapp", "wechat"], phone: ["line", "whatsapp", "wechat"],
    };
    for (const lang of ["zh", "en", "jp", "kr"]) {
      for (const [preference, visible] of Object.entries(expected)) {
        const p = page(new Map(), data => receipt(201, "recorded", "TCCG-" + data.request_id, data.request_id),
          { ...sample, contact_preference: preference });
        runInContext(`setLang("${lang}")`, p.context);
        await p.submit();
        for (const channel of ["line", "whatsapp", "wechat"]) {
          assert.equal(p.get("booking-" + channel + "-channel").hidden, !visible.includes(channel));
        }
        const line = p.get("booking-line");
        assert.equal(line.hidden, !visible.includes("line"));
        if (!line.hidden) assert.equal(new URL(line.href).searchParams.get("text"), "訂單 TCCG-" + p.calls[0].request_id);
        if (preference === "kakaotalk") assert.equal(p.get("booking-contact-note").dataset.i18n, "succ_kakaotalk_note");
        if (["email", "phone"].includes(preference)) assert.equal(p.get("booking-contact-note").dataset.i18n, "succ_contact_soon");
        assert.ok(runInContext(`T.${lang}.succ_confirmation_required && T.${lang}.succ_whatsapp_qr && T.${lang}.succ_wechat_qr`, p.context));
      }
    }
    const pending = page(new Map(), data => receipt(202, "processing", "", data.request_id),
      { ...sample, contact_preference: "line" });
    await pending.submit();
    assert.equal(pending.get("booking-line-channel").hidden, false);
    assert.equal(pending.get("booking-line").hidden, true);
    assert.equal(pending.get("booking-line").href, "");
  });

  test("messaging IDs are required for the selected channel and retained through the existing Sheet notes mapping", async () => {
    const confirmed = "CCG-" + id;
    for (const [method, label, name] of [["wechat", "WeChat", "wechatId"], ["kakaotalk", "KakaoTalk", "kakaoTalkId"]]) {
      const s = server(() => receipt(201, "recorded", confirmed), true,
        () => Response.json({ ok: true, orderId: confirmed }));
      assert.equal((await s.send({ ...sample, contact_preference: method })).status, 400);
      assert.equal(s.calls.length, 0);
      assert.equal((await s.send({ ...sample, contact_preference: method, [method + "_id"]: " mock-ID " })).status, 201);
      await Promise.all(s.background);
      assert.equal(s.calls[0].notes, label + " ID: mock-ID\n\n" + sample.notes);
      assert.equal(s.notifications[0][name], "mock-ID");
    }
  });

  test("only explicit Deploy Preview renders booking inputs and submission script", () => {
    for (const context of [undefined, "production", "branch-deploy", "dev", "deploy-preview ", "unknown"]) {
      const html = renderPublicPage(markup, context);
      assert.doesNotMatch(html, /<form\b|<input\b|<textarea\b|\/\.netlify\/functions\/submit|preview-booking-markup/);
      assert.match(html, /data-i18n="announcement_title">線上預約尚未開放/);
      for (const key of ["support", "services"]) assert.match(html, new RegExp(`id="${key}"`));
    }
    const preview = renderPublicPage(markup, "deploy-preview");
    assert.match(preview, /id="booking-form"/);
    assert.match(preview, /data-i18n="intake_status">這是測試預覽，請勿輸入真實旅客資料/);
    assert.doesNotMatch(preview, /<template|MAKE_(?:PREVIEW_|4066738_)?WEBHOOK|https:\/\/hook\./);
  });
  test("display and Preview have consistent closed notices and all supported translations", () => {
    const display = renderPublicPage(markup, "production");
    const preview = renderPublicPage(markup, "deploy-preview");
    const dictionary = runInThisContext(scripts(display).match(/const T = ([\s\S]*?);\s*let currentLang/)[1].replace(/^\{/, "({") + ")");
    const closed = { zh: "線上預約尚未開放", en: "Online booking is not open yet", jp: "オンライン予約はまだ開始していません", kr: "온라인 예약은 아직 열리지 않았습니다" };
    const warnings = { zh: "真實旅客資料", en: "real traveler data", jp: "実際の旅行者情報", kr: "실제 여행자 정보" };
    for (const [lang, message] of Object.entries(closed)) {
      assert.equal(dictionary[lang].announcement_title, message);
      assert.ok(dictionary[lang].intake_status.includes(warnings[lang]));
      for (const html of [display, preview]) {
        for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) assert.ok(dictionary[lang][key], `${lang}: ${key}`);
      }
    }
  });
  test("static build publishes only public paths and rejects stray output", async () => {
    const target = await mkdtemp(join(tmpdir(), "ccg-public-test-"));
    try {
      await buildPublic(fileURLToPath(root), target);
      assert.equal((await readdir(target)).sort().join(","), "assets,index.html,llms.txt,robots.txt,sitemap.xml");
      const html = await readFile(join(target, "index.html"), "utf8");
      for (const locale of ["zh-TW", "en", "ja", "ko"]) assert.ok(html.includes('class="terms-language" lang="' + locale + '"'));
      assert.equal((html.match(/class="terms-language"/g) ?? []).length, 4);
      assert.doesNotMatch(html, /ONLINE_TERMS|terms_status/);
      await writeFile(join(target, "unexpected.private"), "");
      await assert.rejects(buildPublic(fileURLToPath(root), target), /Unexpected item/);
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });
  test("brand assets keep the entire 4:3 source and valid icon dimensions", async () => {
    for (const [name, width, height] of [["carcargo-logo-original", 1448, 1086],
      ["carcargo-logo", 256, 192], ["favicon", 48, 48], ["apple-touch-icon", 180, 180], ["carcargo-share", 1200, 630]]) {
      const png = await readFile(new URL("assets/" + name + ".png", root));
      assert.equal(png.toString("ascii", 12, 16), "IHDR");
      assert.equal(png.readUInt32BE(16), width);
      assert.equal(png.readUInt32BE(20), height);
    }
    assert.equal((markup.match(/src="assets\/carcargo-logo.png" width="256" height="192" alt="CAR CAR GO"/g) ?? []).length, 1);
    assert.match(markup, /\.brand-image \{[^}]*height: auto/);
    assert.match(markup, /class="footer-logo" aria-label="CAR CAR GO"/);
    assert.match(markup, /class="footer-brand-symbol" src="assets\/carcargo-logo.png"/);
    assert.match(markup, /class="footer-brand-wordmark" src="assets\/carcargo-logo.png"/);
  });
  const results = [];
  for (const [name, run] of tests) {
    await run();
    results.push(name);
  }
  return results;
}

if (typeof process !== "undefined" && process.argv[1]?.endsWith("/web-booking-v1.mjs")) {
  const passed = await runTests();
  console.log(passed.map(name => "PASS " + name).join("\n"));
  console.log(`${passed.length} passed`);
}
