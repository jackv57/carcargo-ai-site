import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderTerms } from "./render-terms.mjs";

const files = [
  "index.html", "confirm.html", "robots.txt", "sitemap.xml", "llms.txt",
  "assets/hero-airport-transfer.jpg", "assets/carcargo-logo-original.png",
  "assets/carcargo-logo.png", "assets/apple-touch-icon.png", "assets/favicon.png",
  "assets/whatsapp-qr.jpg", "assets/wechat-qr.jpg",
  "assets/carcargo-share.png", "assets/pricing.json", "assets/booking-pricing.mjs", "assets/pricing-page.mjs", "assets/pricing-locales.mjs",
];

async function verifyDirectory(directory, allowed) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.name === "assets" && allowed === files && entry.isDirectory()) {
      await verifyDirectory(entryPath, files.filter(file => file.startsWith("assets/")).map(file => basename(file)));
    } else if (!entry.isFile() || !allowed.includes(entry.name)) {
      throw new Error("Unexpected item in public-site output. Use an empty output directory.");
    }
  }
}

const openSwaps = [
  ['<span data-i18n="announcement_title">線上預約尚未開放</span>', '<span data-i18n="badge_open">線上預約開放中</span>'],
  ['href="#support" class="btn" data-i18n="btn_contact">客服諮詢</a>', 'href="#booking-section" class="btn" data-i18n="btn_book_online">線上預約</a>'],
  ['<h2 class="section-title" data-i18n="announcement_title">線上預約尚未開放</h2>', '<h2 class="section-title" data-i18n="support_title">客服聯繫</h2>'],
  ['<p data-i18n="announcement_body">目前網站提供機場送機、接機及包車旅遊資訊。線上預約尚未開放；一般服務問題請聯繫客服。</p>', '<p data-i18n="support_body">線上預約送出後，須經客服人工確認才成立。一般服務問題也歡迎聯繫客服。</p>'],
  ['data-i18n="form_title">預覽測試表單', 'data-i18n="form_title_live">線上預約', 2],
  ['<p data-i18n="privacy_status">正式個資告知與隱私權政策仍待核定，正式收單尚未開放。個資相關問題請來信客服。</p>', '<p data-i18n="privacy_status_open">個資相關問題請來信客服。</p><details class="terms-content"><summary data-i18n="privacy_full">查看隱私權政策全文</summary><!-- ONLINE_PRIVACY --></details>'],
  ['線上預約尚未開放，可透過客服諮詢。', '可線上預約，經客服人工確認後成立。', 2],
];

function swap(html, from, to, times = 1) {
  const found = html.split(from).length - 1;
  if (found !== times) throw new Error(`Expected ${times} of: ${from.slice(0, 60)}`);
  return html.split(from).join(to);
}

// live = 正式站已打開收單（建置時 BOOKING_PRODUCTION_ENABLED=true）。Deploy Preview 一律顯示表單並保留測試提醒。
export function renderPublicPage(html, context, live = false) {
  const preview = context === "deploy-preview";
  const open = preview || (context === "production" && live === true);
  let rendered = html;
  for (const id of ["preview-booking-markup", "preview-booking-script"]) {
    const section = new RegExp(`<template id="${id}">([\\s\\S]*?)</template>`);
    if (!section.test(rendered)) throw new Error("Missing Preview booking template.");
    rendered = rendered.replace(section, open ? "$1" : "");
  }
  if (!open) return rendered;
  for (const [from, to, times] of openSwaps) rendered = swap(rendered, from, to, times);
  if (!preview) rendered = swap(rendered, '<p class="policy-links" data-i18n="intake_status">這是測試預覽，請勿輸入真實旅客資料。</p>', "");
  return rendered;
}

export async function buildPublic(root, output = join(root, "public-site"), context, live = false) {
  await mkdir(join(output, "assets"), { recursive: true });
  await verifyDirectory(output, files);
  const terms = await renderTerms(root);
  const privacy = await renderTerms(root, "privacy");
  for (const file of files) {
    const target = join(output, file);
    if (file === "index.html") {
      await writeFile(target, renderPublicPage(await readFile(join(root, file), "utf8"), context, live).replace("<!-- ONLINE_TERMS -->", () => terms).replace("<!-- ONLINE_PRIVACY -->", () => privacy));
    } else {
      await copyFile(join(root, file), target);
    }
  }
}

if (typeof process !== "undefined" && process.argv[1]?.endsWith("/build-public.mjs")) {
  await buildPublic(dirname(dirname(fileURLToPath(import.meta.url))), undefined, process.env.CONTEXT, process.env.BOOKING_PRODUCTION_ENABLED === "true");
}
