import { charterOptions, districts, estimateBooking, mountainDistricts, otherRegions } from "./booking-pricing.mjs";

const labels = {
  "zh-TW": ["價目表","機場接送","包車","地區","車型","送機","接機","時數","超時／小時","預估費用","此地區或行程請洽客服報價","以上為預估費用，實際金額以客服確認為準。","乘客人數超過車型容量，請改選較大車型。","取消規則"],
  en: ["Rates","Airport transfers","Charter","Area","Vehicle","Drop-off","Pickup","Hours","Overtime/hour","Estimated fare","Contact customer service for a quote","Actual fare is subject to confirmation by customer service.","Passenger count exceeds this vehicle’s capacity. Select a larger vehicle.","Cancellation"],
  ja: ["料金表","空港送迎","貸切","地域","車種","空港へ","空港から","時間","超過／時間","概算料金","料金はお問い合わせください","実際の料金はスタッフが確認します。","定員を超えています。より大きい車種を選択してください。","キャンセル"],
  ko: ["요금표","공항 이동","차량 대절","지역","차종","공항행","공항 픽업","시간","초과／시간","예상 요금","요금은 고객센터에 문의해 주세요.","실제 요금은 고객센터 확인 후 확정됩니다.","정원을 초과했습니다. 더 큰 차량을 선택해 주세요.","취소"],
};
const language = () => labels[document.documentElement.lang] ?? labels.en;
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
  const cancellation = pricing.cancellation.note + "，" + pricing.cancellation.within24Hours + "。";
  const transfer = make("details");
  transfer.append(make("summary", t[1]));
  for (const airport of ["TPE", "TSA"]) {
    const { greaterTaipei, otherRegions: outside } = pricing.airportTransfer;
    const rows = [["大台北", greaterTaipei[airport]], ...Object.entries(outside[airport])]
      .flatMap(([area, rates]) => Object.entries(pricing.vehicleClasses).map(([vehicle, info]) => [
        area, info.label, money(rates[vehicle]?.dropoff), money(rates[vehicle]?.pickup),
      ]));
    transfer.append(make("h3", airport), table([t[3], t[4], t[5], t[6]], rows));
  }
  const { addOns } = pricing;
  for (const band of pricing.airportTransfer.greaterTaipei.remoteSurcharge) {
    transfer.append(make("p", money(band.amount) + " · " + band.areas.join("、")));
  }
  const wait = "接機等候前 " + addOns.pickupWait.freeMinutes + " 分鐘免費；之後每小時 " + money(addOns.pickupWait.perHour) + "。" + addOns.pickupWait.rule;
  transfer.append(make("p", addOns.lateNight.note + "。兒童座椅每張 " + money(addOns.childSeat.perSeat)),
    make("p", "接機舉牌：" + addOns.pickupSign.rules.map(rule => rule.from + "–" + rule.to + " " + money(rule.amount)).join("；")),
    make("p", "停靠點：" + addOns.extraStop.perStopByDetourKm.map(rule => "≤" + rule.maxKm + " km " + money(rule.amount)).join("；") +
      "；超過 15 km 每公里 " + money(addOns.extraStop.over15KmPerKm)),
    make("p", wait));
  for (const info of Object.values(pricing.vehicleClasses)) {
    transfer.append(make("p", info.label + " · 最多 " + info.maxPassengers + " 人" + (info.note ? "。" + info.note : "")));
  }
  const charter = make("details");
  charter.append(make("summary", t[2]), make("p", pricing.charter.scope),
    table([t[4], t[7], t[9], t[8]], pricing.charter.packages.flatMap(pkg =>
      charterOptions(pricing, pkg.vehicle).map(hours => [
        pkg.label, hours, money(pkg["hours" + hours]), money(pkg["hours" + hours + "OvertimePerHour"] ?? pkg.overtimePerHour),
      ]))), make("p", pricing.charter.overtimeRule), make("p", pricing.charter.included),
    ...pricing.charter.notIncluded.map(rule => make("p", rule)),
    make("p", pricing.charter.pickupThenCharter.rule), make("p", pricing.charter.pickupThenCharter.example));
  view.replaceChildren(transfer, charter, make("p", t[13] + " · " + cancellation), make("p", t[11]));
  const bookingRules = document.querySelector("#pricing-booking-rules");
  bookingRules?.replaceChildren(make("summary", "費用規則 / Fare rules"), make("p", wait),
    make("p", pricing.charter.overtimeRule), ...pricing.charter.notIncluded.map(rule => make("p", rule)));
  for (const notice of document.querySelectorAll("[data-price-cancellation]")) {
    notice.textContent = t[13] + " · " + cancellation;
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
  const packages = pricing.charter.packages.map(pkg => [pkg.vehicle, pkg.label]);
  const transfers = Object.entries(pricing.vehicleClasses).map(([key, { label }]) => [key, label]);
  const refresh = () => {
    const t = language();
    const charter = field("service_type").value === "charter";
    const pickup = field("service_type").value === "pickup";
    document.querySelector("#flight-arrival-hint").hidden = !pickup;
    fill("region", list(field("regionScope").value === "other" ? otherRegions(pricing) : districts),
      field("regionScope").value === "other" ? "未列出／Other" : "請選擇／Select");
    fill("vehicleClass", charter ? packages : transfers);
    fill("charterVehicle", packages);
    if (charter) fill("hours", list(charterOptions(pricing, field("vehicleClass").value).map(String)));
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
    const { quote, overCapacity } = estimateBooking(pricing, Object.fromEntries(new FormData(form)));
    document.querySelector("#booking-estimate").textContent = overCapacity ? t[12] :
      Number.isFinite(quote.estimatedPrice) ? t[9] + " " + money(quote.estimatedPrice) + " · " + quote.priceBreakdown : t[10];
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
