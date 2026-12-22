// The original Chinese names are stable booking values. These labels are for display.
export const locales = ["zh", "en", "ja", "ko"];
const names = (zh, en, ja, ko) => ({ zh, en, ja, ko });
export const airports = {
  TPE: names("桃園國際機場", "Taoyuan International Airport", "台湾桃園国際空港", "타오위안 국제공항"),
  TSA: names("松山機場", "Songshan Airport", "台北松山空港", "쑹산 공항"),
};
export const vehicles = {
  small: names("小車（5 人座）", "Sedan (5 seats)", "小型車（5人乗り）", "소형차(5인승)"),
  large: names("大車（9 人座）", "Van (9 seats)", "大型車（9人乗り）", "대형 밴(9인승)"),
  alphard35: names("35 阿法", "Alphard 35", "アルファード 35", "알파드 35"),
  alphard40: names("40 阿法", "Alphard 40", "アルファード 40", "알파드 40"),
  lmOld: names("舊 LM", "Lexus LM (previous generation)", "レクサス LM（旧型）", "렉서스 LM(이전 세대)"),
  lmNew: names("新 LM", "Lexus LM (new generation)", "レクサス LM（新型）", "렉서스 LM(신형)"),
};

const districtNames = {
  松山:["Songshan","松山","쑹산"], 信義:["Xinyi","信義","신이"], 大安:["Da’an","大安","다안"],
  中山:["Zhongshan","中山","중산"], 中正:["Zhongzheng","中正","중정"], 大同:["Datong","大同","다퉁"],
  萬華:["Wanhua","万華","완화"], 文山:["Wenshan","文山","원산"], 南港:["Nangang","南港","난강"],
  內湖:["Neihu","内湖","네이후"], 士林:["Shilin","士林","스린"], 北投:["Beitou","北投","베이터우"],
  板橋:["Banqiao","板橋","반차오"], 三重:["Sanchong","三重","싼충"], 中和:["Zhonghe","中和","중허"],
  永和:["Yonghe","永和","융허"], 新莊:["Xinzhuang","新荘","신좡"], 新店:["Xindian","新店","신뎬"],
  土城:["Tucheng","土城","투청"], 蘆洲:["Luzhou","蘆洲","루저우"], 樹林:["Shulin","樹林","수린"],
  鶯歌:["Yingge","鶯歌","잉거"], 三峽:["Sanxia","三峡","싼샤"], 淡水:["Tamsui","淡水","단수이"],
  汐止:["Xizhi","汐止","시즈"], 瑞芳:["Ruifang","瑞芳","루이팡"], 五股:["Wugu","五股","우구"],
  泰山:["Taishan","泰山","타이산"], 林口:["Linkou","林口","린커우"], 深坑:["Shenkeng","深坑","선컹"],
  石碇:["Shiding","石碇","스딩"], 坪林:["Pinglin","坪林","핑린"], 三芝:["Sanzhi","三芝","싼즈"],
  石門:["Shimen","石門","스먼"], 八里:["Bali","八里","바리"], 平溪:["Pingxi","平渓","핑시"],
  雙溪:["Shuangxi","双渓","솽시"], 貢寮:["Gongliao","貢寮","궁랴오"], 金山:["Jinshan","金山","진산"],
  萬里:["Wanli","万里","완리"], 烏來:["Wulai","烏来","우라이"],
};
const regionNames = {
  大台北:["Greater Taipei","台北・新北","타이베이·신베이"],
  基隆市:["Keelung City","基隆市","지룽시"],
  "桃園市-市區":["Taoyuan City (central)","桃園市（中心部）","타오위안시(도심)"],
  "桃園市-區外":["Taoyuan City (outlying)","桃園市（郊外）","타오위안시(외곽)"],
  新竹市區:["Hsinchu City (central)","新竹市（中心部）","신주시(도심)"],
  新竹香山竹東:["Hsinchu (Xiangshan / Zhudong)","新竹（香山・竹東）","신주(샹산·주둥)"],
  苗栗:["Miaoli","苗栗","먀오리"], 苗栗銅鑼:["Tongluo, Miaoli","苗栗・銅鑼","먀오리 퉁뤄"],
  台中:["Taichung","台中","타이중"], 台中烏日:["Wuri, Taichung","台中・烏日","타이중 우리"],
  台中霧峰:["Wufeng, Taichung","台中・霧峰","타이중 우펑"], 彰化:["Changhua","彰化","장화"],
  南投草屯:["Caotun, Nantou","南投・草屯","난터우 차오툰"], 雲林:["Yunlin","雲林","윈린"],
  嘉義:["Chiayi","嘉義","자이"], 台南:["Tainan","台南","타이난"], 高雄:["Kaohsiung","高雄","가오슝"],
  屏東:["Pingtung","屏東","핑둥"], 墾丁:["Kenting","墾丁","컨딩"], 台東:["Taitung","台東","타이둥"],
  宜蘭市:["Yilan City","宜蘭市","이란시"],
  "花蓮市-市區":["Hualien City (central)","花蓮市（中心部）","화롄시(도심)"],
  "花蓮市-山區":["Hualien City (mountain areas)","花蓮市（山間部）","화롄시(산간 지역)"],
};

export function regionLabel(value, locale) {
  if (locale === "zh") return value;
  const index = locales.indexOf(locale) - 1;
  if (regionNames[value]) return regionNames[value][index];
  const district = /^(台北市|新北市)(.+?)區(.*)$/.exec(value);
  if (!district || !districtNames[district[2]]) return value;
  const city = district[1] === "台北市" ? ["Taipei","台北市","타이베이시"] : ["New Taipei","新北市","신베이시"];
  const name = districtNames[district[2]][index];
  const label = index === 0 ? name + ", " + city[index] : city[index] + " " + name + ["", "区", "구"][index];
  return district[3] ? label + [" (mountain routes)", "（山間ルート）", "(산간 구간)"][index] : label;
}

const fields = (airport, scope, region, vehicle, mountain, seat, sign, follow, followVehicle, followHours, stops,
  addresses, other, select, unlisted, arrival, rules) => ({
  airport, regionScope: scope, region, vehicleClass: vehicle, mountain, childSeats: seat, pickupSign: sign,
  pickupCharter: follow, charterVehicle: followVehicle, combinedHours: followHours, hasStops: stops,
  extraStops: addresses, other, select, unlisted, arrival, rules,
});
export const formCopy = {
  zh: fields("機場","區域","地區","車型","山區路段","兒童座椅","接機舉牌","接機接續包車","包車車型","接續包車時數","有停靠點（費用由客服確認）","停靠地址（多個請以「；」或換行分隔）","其他地區","請選擇","未列出","接機請填航班抵達時間（台灣時間）","費用規則"),
  en: fields("Airport","Area group","District or region","Vehicle","Mountain route","Child seats","Pickup sign","Charter after pickup","Charter vehicle","Charter hours after pickup","Additional stops (staff quote)","Stop addresses (separate with semicolons or new lines)","Other areas","Select","Not listed","Enter the flight arrival time in Taiwan time.","Fare rules"),
  ja: fields("空港","エリア区分","地区・地域","車種","山間ルート","チャイルドシート","出迎えネームボード","空港出迎え後の貸切","貸切車種","出迎え後の貸切時間","立ち寄り（要見積もり）","立ち寄り先住所（セミコロンまたは改行で区切り）","その他の地域","選択してください","一覧にない地域","到着便の到着時刻を台湾時間で入力してください。","料金規定"),
  ko: fields("공항","지역 분류","구·지역","차종","산간 구간","어린이 카시트","픽업 이름표","픽업 후 차량 대절","대절 차종","픽업 후 대절 시간","경유지 있음(별도 견적)","경유지 주소(세미콜론 또는 줄바꿈으로 구분)","기타 지역","선택","목록에 없음","항공편 도착 시각을 대만 현지 시간으로 입력해 주세요.","요금 규정"),
};

// 加購：寵物、大型行李／輪椅、指定外語司機
const extras = {
  zh: { pet: "寵物同行（每趟 200 元）", bigLuggage: "大型行李或輪椅（免費，客服確認車型）", driverLanguage: "指定司機語言（安排到才加收 1,000 元，不保證）", langNone: "不指定", langEn: "英語", langJa: "日語" },
  en: { pet: "Travelling with a pet (NT$200 per trip)", bigLuggage: "Oversized luggage or wheelchair (free; we confirm the vehicle)", driverLanguage: "Driver language (NT$1,000 only if arranged; not guaranteed)", langNone: "No preference", langEn: "English", langJa: "Japanese" },
  ja: { pet: "ペット同伴（1回 NT$200）", bigLuggage: "大型荷物・車いす（無料、車種は担当者が確認）", driverLanguage: "運転手の言語指定（手配できた場合のみ NT$1,000、保証なし）", langNone: "指定なし", langEn: "英語", langJa: "日本語" },
  ko: { pet: "반려동물 동반(1회 NT$200)", bigLuggage: "대형 짐 또는 휠체어(무료, 차종은 고객센터 확인)", driverLanguage: "기사 언어 지정(배정 시에만 NT$1,000, 보장 안 됨)", langNone: "지정 안 함", langEn: "영어", langJa: "일본어" },
};
for (const locale of Object.keys(formCopy)) Object.assign(formCopy[locale], extras[locale]);

export const fareCopy = {
  zh: ["深夜不加價","每張","停靠點","超過 15 km 每公里","接機等候免費分鐘","之後每小時（不足一小時以一小時計）","最多乘客","台北市、新北市上車；外縣市一日遊依最遠目的地計價。山區或未列地區另行報價。","前 10 分鐘不收超時費，第 11 分鐘起每小時計費，不足一小時計一小時。","含旅客乘車保險、駕駛誤餐費、油資、停車費及 ETC 過路費。","不含 5% 發票稅金。司機可在合法地點等候；客人指定停車場時由客人付該筆停車費。外縣市過夜住宿補貼每晚 NT$1,000。","接機接續包車減免 {discount}，包車從航班實際抵達 60 分鐘後開始；提早出發則從出發時起算。"],
  en: ["No late-night surcharge","per seat","Additional stops","over 15 km, per km","Free airport pickup waiting (minutes)","then per hour (partial hours rounded up)","Maximum passengers","Pickup in Taipei or New Taipei. Out-of-area day trips are priced by the farthest destination; mountain or unlisted routes require a quote.","The first 10 minutes of overtime are free. From minute 11, partial hours are rounded up.","Includes passenger insurance, driver meal compensation, fuel, parking and ETC tolls.","Excludes the 5% invoice tax. Drivers may wait in any legal location. Customers pay for specifically requested parking lots. Overnight stays outside the area add NT$1,000 per night.","Airport pickup plus charter receives a {discount} discount. Charter time starts 60 minutes after actual flight arrival, or at departure if earlier."],
  ja: ["深夜割増なし","1台あたり","立ち寄り","15 km 超、1 km あたり","空港出迎え無料待機（分）","以後1時間ごと（端数切り上げ）","最大乗客数","台北市・新北市発。県市外への日帰りは最遠目的地で計算します。山間・未掲載エリアは要見積もり。","延長10分までは無料。11分目から1時間単位で端数切り上げ。","乗客保険、運転手の食事補償、燃料、駐車料、ETC通行料込み。","統一発票の税金5%は別途。運転手は合法な場所で待機し、駐車場の指定があれば駐車料はお客様負担です。他県市での宿泊は1泊 NT$1,000。","空港出迎えと貸切のセットは {discount} 割引。貸切は実際の航空便到着の60分後から。早く出発した場合は出発時から。"],
  ko: ["심야 할증 없음","1개당","경유지","15 km 초과 시 km당","공항 픽업 무료 대기(분)","이후 시간당(1시간 미만 올림)","최대 승객 수","타이베이시·신베이시 출발 기준입니다. 타 시·현 당일 일정은 최원거리 목적지로 산정하며 산간·미등록 지역은 별도 견적입니다.","10분까지 초과 요금 없음. 11분부터 시간 단위로 올림 청구합니다.","승객 보험, 기사 식사 보상비, 유류비, 주차비, ETC 통행료 포함.","인보이스 세금 5% 별도. 기사는 합법적인 장소에서 대기하며 고객이 지정한 주차장의 비용은 고객 부담입니다. 타 지역 숙박은 1박당 NT$1,000입니다.","픽업 후 차량 대절 시 {discount} 할인. 대절 시간은 항공편 실제 도착 60분 후부터입니다. 더 일찍 출발하면 출발 시각부터 계산합니다."],
};

export const tripPolicy = {
  zh: ["機場接送：用車前 24 小時前取消免費；24 小時內收車資 50%。","包車：用車日 5 天前取消，訂金全退。5 天內取消，訂金不退，可在原包車日起一年內改期一次。","機場接送含過路費與機場停車費，不含 5% 發票稅金。服務結束後現金付司機。","包車先付三分之一訂金（洽客服），尾款於行程結束時現金付司機。","雙北出發外縣市一日遊","最遠目的地","雙北市內","其他未列或山區行程"],
  en: ["Airport transfers: Free cancellation at least 24 hours before service. Within 24 hours, 50% of the fare applies.","Charters: Full deposit refund at least five days before service. Within five days the deposit is non-refundable; reschedule once within one year of the original date.","Airport fares include tolls and airport parking and exclude the 5% invoice tax. Pay cash to the driver after service.","Charters require a one-third deposit through customer service. Pay the balance in cash to the driver at the end.","Day trips from Taipei and New Taipei","Farthest destination","Within Taipei and New Taipei","Unlisted or mountain itinerary"],
  ja: ["空港送迎：24時間前までのキャンセルは無料。24時間以内は運賃の50%。","貸切：利用日の5日前まで予約金全額返金。5日以内は返金せず、元の利用日から1年以内に1回変更可能。","空港送迎は通行料・空港駐車料込み、統一発票の税金5%は別途。終了時に運転手へ現金払い。","貸切は3分の1を予約金としてお支払いください（要問い合わせ）。残金は終了時に運転手へ現金払い。","台北・新北発の県市外日帰り","最遠目的地","台北・新北市内","未掲載・山間ルート"],
  ko: ["공항 이동: 이용 24시간 전까지 무료 취소, 24시간 이내 운임의 50% 청구.","대절: 이용일 5일 전까지 계약금 전액 환불. 5일 이내는 환불되지 않으며 원래 날짜로부터 1년 이내 1회 변경 가능.","공항 이동은 통행료와 공항 주차비 포함, 인보이스 세금 5% 별도. 종료 후 기사에게 현금 결제.","대절은 고객센터를 통해 3분의 1을 계약금으로 납부하고 종료 후 잔액을 기사에게 현금 결제.","타이베이·신베이 출발 타 시·현 당일 여행","가장 먼 목적지","타이베이·신베이 시내","미등록 또는 산간 일정"],
};
export const dayTripAreas = {
  zh: ["桃園、新竹","宜蘭","新竹以南至台中、彰化","花蓮、南投（含日月潭）","南部（雲林、嘉義、台南、高雄、屏東）","台東"],
  en: ["Taoyuan and Hsinchu","Yilan","South of Hsinchu through Taichung and Changhua","Hualien and Nantou (including Sun Moon Lake)","South (Yunlin, Chiayi, Tainan, Kaohsiung, Pingtung)","Taitung"],
  ja: ["桃園・新竹","宜蘭","新竹以南から台中・彰化","花蓮・南投（日月潭を含む）","南部（雲林・嘉義・台南・高雄・屏東）","台東"],
  ko: ["타오위안·신주","이란","신주 남쪽부터 타이중·장화까지","화롄·난터우(르웨탄 포함)","남부(윈린·자이·타이난·가오슝·핑둥)","타이둥"],
};
