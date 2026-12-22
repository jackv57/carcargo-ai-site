const taipei = {
  "台北市": "松山 信義 大安 中山 中正 大同 萬華 文山 南港 內湖 士林 北投",
  "新北市": "板橋 三重 中和 永和 新莊 新店 土城 蘆洲 樹林 鶯歌 三峽 淡水 汐止 瑞芳 五股 泰山 林口 深坑 石碇 坪林 三芝 石門 八里 平溪 雙溪 貢寮 金山 萬里 烏來",
};
export const districts = Object.entries(taipei).flatMap(([city, names]) =>
  names.split(" ").map(name => city + name + "區"));
export const mountainDistricts = ["新北市新店區", "台北市士林區", "台北市文山區"];
export const otherRegions = pricing => [...new Set(["TPE", "TSA"].flatMap(airport =>
  Object.keys(pricing.airportTransfer.otherRegions[airport])))];

export function charterTier(pricing, destination) {
  if (!/^tier-[0-9]+$/.test(destination ?? "")) return undefined;
  return pricing.charter.crossCountyDayTrip.tiers[Number(destination.slice(5))];
}

export function charterOptions(pricing, vehicle, destination) {
  if (destination && destination !== "local") {
    const tier = charterTier(pricing, destination);
    return Number.isFinite(tier?.[vehicle]) ? [tier.hours] : [];
  }
  const entry = pricing.charter.packages.find(pkg => pkg.vehicle === vehicle);
  return entry ? [3, 4, 8].filter(hours => Number.isFinite(entry["hours" + hours])) : [];
}

function integer(value) {
  return /^\d{1,5}$/.test(String(value ?? "")) ? Number(value) : 0;
}

const breakdownNames = {
  zh: ["基本", "偏遠", "座椅", "舉牌", "包車", "接續優惠", "寵物"],
  en: ["Base", "Remote area", "Child seats", "Pickup sign", "Charter", "Combination discount", "Pet"],
  ja: ["基本", "遠方加算", "チャイルドシート", "出迎えボード", "貸切", "セット割引", "ペット"],
  ko: ["기본", "외곽 할증", "카시트", "픽업 이름표", "대절", "결합 할인", "반려동물"],
};
const breakdownKeys = ["base", "remote", "seat", "sign", "charter", "discount", "pet"];
export function formatBreakdown(parts, locale = "zh") {
  const format = new Intl.NumberFormat("en-US");
  return parts.filter(([, price]) => price !== 0)
    .map(([key, price]) => breakdownNames[locale][breakdownKeys.indexOf(key)] + " " + format.format(price)).join("＋");
}

export function estimateBooking(pricing, data) {
  const service = data.service_type;
  const airport = ["TPE", "TSA"].includes(data.airport) ? data.airport : undefined;
  const region = districts.includes(data.region) || otherRegions(pricing).includes(data.region)
    ? data.region : undefined;
  const greaterTaipei = districts.includes(region);
  const mountain = data.mountain === "yes" && (service === "charter" ||
    data.pickupCharter === "yes" || mountainDistricts.includes(region));
  const bands = pricing.airportTransfer.greaterTaipei.remoteSurcharge;
  const remoteSurcharge = greaterTaipei && service !== "charter" ? bands.find(band =>
    band.areas.some(area => area === region || (mountain && area.startsWith(region + "山區"))))?.amount ?? 0 : 0;
  const charter = service === "charter";
  const combined = service === "pickup" && data.pickupCharter === "yes";
  const vehicleClass = data.vehicleClass;
  const entry = pricing.charter.packages.find(pkg => pkg.vehicle === (charter ? vehicleClass : data.charterVehicle));
  const charterHours = integer(charter ? data.hours : data.combinedHours);
  const transferClass = Object.hasOwn(pricing.vehicleClasses, vehicleClass);
  const allowedVehicle = charter ? Boolean(entry) : transferClass;
  const maxPassengers = pricing.vehicleClasses[vehicleClass]?.maxPassengers;
  const overCapacity = (maxPassengers !== undefined && integer(data.passengers) > maxPassengers) ||
    (combined && pricing.vehicleClasses[data.charterVehicle]?.maxPassengers !== undefined &&
      integer(data.passengers) > pricing.vehicleClasses[data.charterVehicle].maxPassengers);
  const childSeats = charter ? 0 : integer(data.childSeats);
  const pickupSign = service === "pickup" && data.pickupSign === "yes";
  const extraStops = !charter && data.hasStops === "yes" ? String(data.extraStops ?? "").trim() : "";
  const arrival = /^\d{4}-\d\d-\d\dT((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(data.datetime ?? "")?.[1];
  const sign = pickupSign && arrival ? pricing.addOns.pickupSign.rules.find(({from, to}) =>
    from <= arrival && arrival <= to)?.amount : undefined;

  const rates = greaterTaipei ? pricing.airportTransfer.greaterTaipei[airport] :
    Object.hasOwn(pricing.airportTransfer.otherRegions[airport] ?? {}, region)
      ? pricing.airportTransfer.otherRegions[airport][region] : undefined;
  const base = transferClass && ["pickup", "dropoff"].includes(service) ? rates?.[vehicleClass]?.[service] : undefined;
  const outsideCharter = charter && data.charterDestination && data.charterDestination !== "local";
  const tier = outsideCharter ? charterTier(pricing, data.charterDestination) : undefined;
  const charterRate = outsideCharter
    ? (tier?.hours === charterHours ? tier[vehicleClass] : undefined)
    : entry?.["hours" + charterHours];
  const pet = data.pet === "yes" ? pricing.addOns.pet?.perTrip ?? 0 : 0;
  const parts = charter ? [["charter", charterRate], ["pet", pet]] : [
    ["base", base], ["remote", remoteSurcharge], ["seat", childSeats * pricing.addOns.childSeat.perSeat],
    ["sign", pickupSign ? sign : 0],
    ...(combined ? [["charter", charterRate], ["discount", -pricing.charter.pickupThenCharter.discount]] : []),
    ["pet", pet],
  ];
  const quoted = allowedVehicle && !overCapacity && !!region &&
    (!(charter || combined) || (greaterTaipei && !mountain && remoteSurcharge === 0)) &&
    (charter || data.hasStops !== "yes") && parts.every(([, price]) => Number.isFinite(price));
  const pricedRegion = tier && region ? region + " → " + tier.areas :
    outsideCharter && greaterTaipei ? region + " → 外縣市另行報價" : region;
  const quote = {
    ...(charter ? {} : { airport }), vehicleClass: allowedVehicle ? vehicleClass : undefined, region: pricedRegion,
    remoteSurcharge, childSeats, pickupSign, extraStops: extraStops || undefined,
    charterHours: (charter || combined) && Number.isFinite(charterRate) ? charterHours : undefined,
    ...(quoted ? {
      estimatedPrice: parts.reduce((sum, [, price]) => sum + price, 0),
      priceBreakdown: formatBreakdown(parts),
    } : {}),
  };
  return { quote, overCapacity, breakdown: quoted ? parts : [] };
}
