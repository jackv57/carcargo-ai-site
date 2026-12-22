import { charterOptions, districts, estimateBooking, formatBreakdown, mountainDistricts, otherRegions } from "./booking-pricing.mjs";

import { airports, dayTripAreas, fareCopy, formCopy, regionLabel, tripPolicy, vehicles } from "./pricing-locales.mjs";

const labels = {
  "zh-TW": ["價目表","機場接送","包車","地區","車型","送機","接機","時數","超時／小時","預估費用","此地區或行程請洽客服報價","以上為預估費用，實際金額以客服確認為準。","乘客人數超過車型容量，請改選較大車型。","取消規則"],
  en: ["Rates","Airport transfers","Charter","Area","Vehicle","Drop-off","Pickup","Hours","Overtime/hour","Estimated fare","Contact customer service for a quote","Actual fare is subject to confirmation by customer service.","Passenger count exceeds this vehicle’s capacity. Select a larger vehicle.","Cancellation"],
  ja: ["料金表","空港送迎","貸切","地域","車種","空港へ","空港から","時間","超過／時間","概算料金","料金はお問い合わせください","実際の料金はスタッフが確認します。","定員を超えています。より大きい車種を選択してください。","キャンセル"],
  ko: ["요금표","공항 이동","차량 대절","지역","차종","공항행","공항 픽업","시간","초과／시간","예상 요금","요금은 고객센터에 문의해 주세요.","실제 요금은 고객센터 확인 후 확정됩니다.","정원을 초과했습니다. 더 큰 차량을 선택해 주세요.","취소"],
};
const language = () => labels[document.documentElement.lang] ?? labels.en;
const locale = () => document.documentElement.lang === "zh-TW" ? "zh" : document.documentElement.lang;
const airportLabel = key => key + " · " + airports[key][locale()];
const vehicleLabel = key => vehicles[key][locale()];
const areaLabel = value => regionLabel(value, locale());
const money = value => Number.isFinite(value) ? "NT$" + value.toLocaleString("en-US") : "—";
const pricing = await fetch(new URL("./pricing.json", import.meta.url)).then(response => {
  if (!response.ok) throw Error("Pricing unavailable");
  return response.json();
});
const make = (tag, text) => Object.assign(document.createElement(tag), text === undefined ? {} : { textContent: text });

function table(headers, rows) {
  const result = make("table");
  const header = result.createTHead().insertRow();
  for (const title of headers) header.append(Object.assign(make("th", title), { scope: "col" }));
  const body = result.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const value of row) line.insertCell().textContent = value;
  }
  const wrapper = make("div");
  wrapper.className = "price-table";
  wrapper.append(result);
  return wrapper;
}

function renderRates() {
  const t = language();
  const view = document.querySelector("#pricing-content");
  document.querySelector("#pricing-title").textContent = t[0];
  const [lateNight, perSeat, stops, perKm, freeWait, perHour, maxPassengers,
    scope, overtime, fuel, exclusions, combined] = fareCopy[locale()];
  const [airportCancel, charterCancel, airportPayment, charterPayment, dayTrips, farthest] = tripPolicy[locale()];
  const cross = pricing.charter.crossCountyDayTrip;
  const fields = formCopy[locale()];
  const transfer = make("details");
  transfer.append(make("summary", t[1]), make("p", airportPayment));
  for (const airport of ["TPE", "TSA"]) {
    const { greaterTaipei, otherRegions: outside } = pricing.airportTransfer;
    const rows = [["大台北", greaterTaipei[airport]], ...Object.entries(outside[airport])]
      .flatMap(([area, rates]) => Object.keys(pricing.vehicleClasses).map(vehicle => [
        areaLabel(area), vehicleLabel(vehicle), money(rates[vehicle]?.dropoff), money(rates[vehicle]?.pickup),
      ]));
    transfer.append(make("h3", airportLabel(airport)), table([t[3], t[4], t[5], t[6]], rows));
  }
  const { addOns } = pricing;
  for (const band of pricing.airportTransfer.greaterTaipei.remoteSurcharge) {
    transfer.append(make("p", money(band.amount) + " · " + band.areas.map(areaLabel).join(" · ")));
  }
  const wait = freeWait + " · " + addOns.pickupWait.freeMinutes + " · " + perHour + " " + money(addOns.pickupWait.perHour);
  transfer.append(make("p", lateNight + " · " + fields.childSeats + " " + money(addOns.childSeat.perSeat) + " " + perSeat),
    make("p", fields.pickupSign + " · " + addOns.pickupSign.rules.map(rule => rule.from + "–" + rule.to + " " + money(rule.amount)).join(" · ")),
    make("p", stops + " · " + addOns.extraStop.perStopByDetourKm.map(rule => "≤" + rule.maxKm + " km " + money(rule.amount)).join(" · ") +
      " · " + perKm + " " + money(addOns.extraStop.over15KmPerKm)), make("p", wait));
  for (const [vehicle, info] of Object.entries(pricing.vehicleClasses)) {
    const modelNote = locale() === "zh" && info.note ? " · " + info.note : "";
    transfer.append(make("p", vehicleLabel(vehicle) + " · " + maxPassengers + " " + info.maxPassengers + modelNote));
  }
  const charter = make("details");
  charter.append(make("summary", t[2]), make("p", scope),
    table([t[4], t[7], t[9], t[8]], pricing.charter.packages.flatMap(pkg =>
      charterOptions(pricing, pkg.vehicle).map(hours => [
        vehicleLabel(pkg.vehicle), hours, money(pkg["hours" + hours]), money(pkg["hours" + hours + "OvertimePerHour"] ?? pkg.overtimePerHour),
      ]))), make("p", overtime), make("p", fuel), make("p", exclusions),
    make("p", combined.replace("{discount}", money(pricing.charter.pickupThenCharter.discount))),
    make("p", charterPayment), make("h3", dayTrips),
    table([farthest, t[7], vehicleLabel("small"), vehicleLabel("large")],
      cross.tiers.map((tier, index) => [dayTripAreas[locale()][index], tier.hours, money(tier.small), money(tier.large)])),
    make("p", t[8] + " · " + vehicleLabel("small") + " " + money(cross.overtimePerHour.small) +
      " · " + vehicleLabel("large") + " " + money(cross.overtimePerHour.large)));
  view.replaceChildren(transfer, charter, make("p", airportCancel), make("p", charterCancel), make("p", t[11]));
  const bookingRules = document.querySelector("#pricing-booking-rules");
  bookingRules?.replaceChildren(make("summary", fields.rules), make("p", wait),
    make("p", overtime), make("p", exclusions), make("p", airportPayment), make("p", charterPayment));
  for (const notice of document.querySelectorAll("[data-price-cancellation]")) {
    notice.replaceChildren(make("span", airportCancel), make("br"), make("span", charterCancel));
  }
}

function configureForm(form) {
  const field = name => form.elements.namedItem(name);
  const fill = (name, entries, empty) => {
    const select = field(name);
    const prior = select.value;
    const options = empty ? [["", empty], ...entries] : entries;
    const signature = JSON.stringify(options);
    if (select.dataset.options === signature) return;
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    if (options.some(([value]) => value === prior)) select.value = prior;
    select.dataset.options = signature;
  };
  const setVisible = (name, visible) => {
    const input = field(name);
    input.disabled = !visible;
    input.closest("label").hidden = !visible;
  };
  const list = entries => entries.map(value => [value, value]);
  const refresh = () => {
    const t = language();
    const fields = formCopy[locale()];
    const charter = field("service_type").value === "charter";
    const pickup = field("service_type").value === "pickup";
    const flightHint = document.querySelector("#flight-arrival-hint");
    if (flightHint) {
      flightHint.hidden = !pickup;
      flightHint.textContent = fields.arrival;
    }
    const [, , , , , farthest, local, custom] = tripPolicy[locale()];
    for (const label of form.querySelectorAll("[data-price-label]")) {
      label.textContent = label.dataset.priceLabel === "charterDestination" ? farthest : fields[label.dataset.priceLabel];
    }
    for (const option of form.querySelectorAll("[data-price-option]")) option.textContent = fields[option.dataset.priceOption];
    const packages = pricing.charter.packages.map(pkg => [pkg.vehicle, vehicleLabel(pkg.vehicle)]);
    const transfers = Object.keys(pricing.vehicleClasses).map(key => [key, vehicleLabel(key)]);
    fill("airport", Object.keys(airports).map(key => [key, airportLabel(key)]));
    fill("regionScope", [["taipei", areaLabel("大台北")], ["other", fields.other]]);
    const other = field("regionScope").value === "other";
    fill("region", (other ? otherRegions(pricing) : districts).map(key => [key, areaLabel(key)]),
      other ? fields.unlisted : fields.select);
    fill("vehicleClass", charter ? packages : transfers);
    fill("charterVehicle", packages);
    setVisible("charterDestination", charter);
    fill("charterDestination", [["local", local],
      ...dayTripAreas[locale()].map((label, index) => ["tier-" + index, label]), ["custom", custom]]);
    if (charter) {
      const vehicle = field("vehicleClass").value;
      const hours = charterOptions(pricing, vehicle, field("charterDestination").value);
      fill("hours", list((hours.length ? hours : charterOptions(pricing, vehicle)).map(String)));
    }
    fill("combinedHours", list(charterOptions(pricing, field("charterVehicle").value).map(String)));
    const combo = pickup && field("pickupCharter").checked;
    setVisible("airport", !charter);
    setVisible("childSeats", !charter);
    setVisible("pickupSign", pickup);
    setVisible("pickupCharter", pickup);
    setVisible("charterVehicle", combo);
    setVisible("combinedHours", combo);
    setVisible("mountain", charter || combo || mountainDistricts.includes(field("region").value));
    setVisible("hasStops", !charter);
    const stops = !charter && field("hasStops").checked;
    setVisible("extraStops", stops);
    field("extraStops").required = stops;
    const { quote, overCapacity, breakdown } = estimateBooking(pricing, Object.fromEntries(new FormData(form)));
    document.querySelector("#booking-estimate").textContent = overCapacity ? t[12] :
      Number.isFinite(quote.estimatedPrice) ? t[9] + " " + money(quote.estimatedPrice) + " · " + formatBreakdown(breakdown, locale()) : t[10];
    document.querySelector("#pricing-disclaimer").textContent = t[11];
  };
  form.addEventListener("input", refresh);
  form.addEventListener("click", event => { if (event.target.closest(".form-toggle-btn")) refresh(); });
  new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  refresh();
}

renderRates();
new MutationObserver(renderRates).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
const form = document.querySelector("#booking-form");
if (form) configureForm(form);
