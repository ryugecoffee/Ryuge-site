"use strict";

// 自然言語の在庫報告 → 焙煎記録・店舗使用記録 (2026-12-02), for Factory (ChatGPT) through the signed Factory API.
// Example: 「ジンマを240g焙煎して200gになった。全量店舗用」 → roast of エチオピア ジンマ, green 240 g, roasted 200 g, all for the shop.
//
// The parser is deterministic and conservative: it never guesses. It answers either a plan (what would be recorded) or
// NEEDS_CONFIRMATION with the reasons, and nothing is written in that case:
//   UNKNOWN_BEAN / AMBIGUOUS_BEAN     no bean, or more than one, is named
//   UNKNOWN_ACTION / AMBIGUOUS_ACTION neither or both of roasting and shop usage
//   NEEDS_WEIGHTS                     a roast needs exactly the green and the roasted weight; a usage exactly one weight
//   NEEDS_ALLOCATION                  a roast must say where it goes (全量店舗用 / 全量オンライン用 / 店舗用◯g・オンライン用◯g)
//   UNSUPPORTED                       transfers, packing, green-bean arrivals and corrections are done on the admin page
//   INVALID_DATE                      a date that cannot be read
//   NEEDS_BATCH_NUMBER                「もう1回」「追加で」 without a number: a second roast or use of the same weights the same day
//                                     is written 「2回目」, so that resending the same report can never record it twice
// The plan is then checked again by server/bean-stock.js (loss rate, allocation, stock, duplicates) when it is applied.
const { aliasIndex, BEANS } = require("./bean-registry");
const { jstDay, addDays } = require("./bean-stock");

const MAX_TEXT = 300;
const STORE_WORDS = /(店舗|カフェ|お店|店)/;
const ONLINE_WORDS = /(オンライン|通販|ネット|\bec\b|\bweb\b|ウェブ)/i;
// A weight is an allocation only when written right next to 店舗 / オンライン: 「店舗用200g」「オンラインに640g」「200gを店舗用」.
const POOL_WORD = "(店舗|カフェ|お店|オンライン|通販|ネット|ec|web|ウェブ)";
const STORE_RE = /(店舗|カフェ|お店)/;
function poolNear(plain, w) {
  const before = plain.slice(Math.max(0, w.index - 12), w.index);
  const after = plain.slice(w.end, w.end + 12);
  const b = new RegExp(`${POOL_WORD}(販売)?(用|向け)?(に|へ|は|が|:)?\\s*$`, "i").exec(before);
  const a = new RegExp(`^\\s*(を|は|が)?\\s*${POOL_WORD}`, "i").exec(after);
  const word = (b || a)?.[1];
  if (!word) return null;
  return STORE_RE.test(word) ? "store" : "online";
}
const WEIGHT_RE = /(\d+(?:\.\d+)?)\s*(kg|キロ|g|グラム)/gi;

function normalize(text) {
  // 1,000g / 10,250g: a comma between thousands is part of the number (never read as two weights).
  return String(text || "").normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(/[，、]/g, "、").replace(/\s+/g, " ").trim();
}

function findBeans(text) {
  const flat = text.toLowerCase().replace(/\s+/g, "");
  const found = new Set();
  let rest = flat;
  for (const { alias, id } of aliasIndex()) {
    if (rest.includes(alias)) { found.add(id); rest = rest.split(alias).join("\u0000"); }
  }
  return [...found];
}

function weights(text) {
  const out = [];
  for (const m of text.matchAll(WEIGHT_RE)) {
    const unit = m[2].toLowerCase();
    const raw = Number(m[1]) * (unit === "kg" || unit === "キロ" ? 1000 : 1);
    // 1.1 kg is 1100 g (not 1100.0000000000002); a fraction of a gram stays refused.
    const value = Math.abs(raw - Math.round(raw)) < 1e-6 ? Math.round(raw) : raw;
    out.push({ value, index: m.index, end: m.index + m[0].length, integer: Number.isSafeInteger(value) });
  }
  return out;
}

// The date of the report: 今日 / 昨日 / 一昨日 / 2026-12-02 / 2026年12月2日 / 12月2日 / 12/2; none → today (Japan).
function dateOf(text, now) {
  const today = jstDay(now);
  if (/一昨日|おととい/.test(text)) return addDays(today, -2);
  if (/昨日|きのう/.test(text)) return addDays(today, -1);
  let m = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/.exec(text);
  let y; let mo; let d;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /(\d{1,2})月(\d{1,2})日/.exec(text)) || (m = /(?<![\d.])(\d{1,2})\/(\d{1,2})(?![\d/])/.exec(text))) {
    [mo, d] = [Number(m[1]), Number(m[2])];
    y = Number(today.slice(0, 4));
    // 12/30 reported on 1/2 is last year's.
    const candidate = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (candidate > today) y -= 1;
  } else return today;
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ? null : day;
}

// Strips dates so that 12/2 or 2026-12-02 is never read as a weight (weights always carry g or kg anyway).
const withoutDates = (text) => text.replace(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/g, " ").replace(/(\d{1,2})月(\d{1,2})日/g, " ");

function usageKind(text) {
  if (/廃棄|捨て|処分|ダメに/.test(text)) return "waste";
  if (/試飲|テイスティング|カッピング|味見/.test(text)) return "tasting";
  if (/使用|使った|使いました|抽出|淹れ|提供|ドリップ/.test(text)) return "brew";
  return null;
}

// Allocation of a roast: all to the shop, all online, or grams named next to 店舗 / オンライン.
function allocation(text, list, roastedG) {
  const store = list.filter((w) => poolNear(text, w) === "store");
  const online = list.filter((w) => poolNear(text, w) === "online");
  const allWord = /(全量|全部|すべて|全て|ぜんぶ)/;
  if (store.length === 0 && online.length === 0) {
    const s = STORE_WORDS.test(text); const o = ONLINE_WORDS.test(text);
    if (allWord.test(text) || (s !== o)) {
      if (s && !o) return { storeG: roastedG, onlineG: 0, used: [] };
      if (o && !s) return { storeG: 0, onlineG: roastedG, used: [] };
    }
    return null;
  }
  if (store.length > 1 || online.length > 1) return null;
  const sg = store[0]?.value; const og = online[0]?.value;
  if (sg !== undefined && og !== undefined) return { storeG: sg, onlineG: og, used: [store[0], online[0]] };
  // One side named, the other is the rest ("店舗用150g、残りはオンライン").
  if (!/(残り|のこり|あと)/.test(text)) return null;
  if (sg !== undefined) return { storeG: sg, onlineG: roastedG - sg, used: [store[0]] };
  return { storeG: roastedG - og, onlineG: og, used: [online[0]] };
}

// → { status: "OK", action: "roast"|"usage", plan } or { status: "NEEDS_CONFIRMATION", reasons, partial }.
function interpret(rawText, { now = Date.now() } = {}) {
  const text = normalize(rawText);
  const reasons = [];
  if (!text || text.length > MAX_TEXT) return { status: "NEEDS_CONFIRMATION", reasons: ["INVALID_TEXT"], partial: {} };
  if (/移動|移す|移し|袋詰|パック詰|入荷|仕入|棚卸|訂正|間違|取り消|取消/.test(text)) {
    return { status: "NEEDS_CONFIRMATION", reasons: ["UNSUPPORTED"], partial: {} };
  }
  const beans = findBeans(text);
  if (beans.length === 0) reasons.push("UNKNOWN_BEAN");
  if (beans.length > 1) reasons.push("AMBIGUOUS_BEAN");
  const date = dateOf(text, now);
  // 「2回目」「3バッチ目」: a legitimate repeat with the same weights the same day (server/bean-stock.js allowRepeat).
  const numbered = /(\d{1,2})\s*(回目|バッチ目|釜目|ロット目|本目)/.exec(text);
  const batch = numbered ? Number(numbered[1]) : null;
  if (batch !== null && (batch < 1 || batch > 20)) reasons.push("NEEDS_BATCH_NUMBER");
  if (batch === null && /(もう\s*(1|一)\s*回|追加で|再度|同じく|おかわり)/.test(text)) reasons.push("NEEDS_BATCH_NUMBER");
  if (!date) reasons.push("INVALID_DATE");
  const roasting = /焙煎|ロースト|焼いた|煎った/.test(text);
  const kind = usageKind(text.replace(/焙煎.*?(になった|になりました|に)/, ""));
  const list = weights(withoutDates(text).replace(/(\d{1,2})\s*(回目|バッチ目|釜目|ロット目|本目)/g, " "));
  if (list.some((w) => !w.integer || w.value <= 0)) reasons.push("NEEDS_WEIGHTS");
  const partial = { beanId: beans.length === 1 ? beans[0] : null, beanName: beans.length === 1 ? BEANS[beans[0]].name : null, date };
  if (!roasting && !kind) return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "UNKNOWN_ACTION"], partial };
  if (roasting && kind && kind !== "brew") return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "AMBIGUOUS_ACTION"], partial };

  if (roasting) {
    // Weights written next to 店舗/オンライン are the allocation; the other two are green then roasted, in that order.
    const plain = withoutDates(text).replace(/(\d{1,2})\s*(回目|バッチ目|釜目|ロット目|本目)/g, " ");
    const core = list.filter((w) => !poolNear(plain, w));
    if (core.length !== 2) return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "NEEDS_WEIGHTS"], partial };
    const [greenG, roastedG] = [core[0].value, core[1].value];
    const alloc = allocation(plain, list.filter((w) => !core.includes(w)), roastedG);
    if (!alloc) return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "NEEDS_ALLOCATION"], partial: { ...partial, greenG, roastedG } };
    if (reasons.length) return { status: "NEEDS_CONFIRMATION", reasons, partial: { ...partial, greenG, roastedG, storeG: alloc.storeG, onlineG: alloc.onlineG } };
    return { status: "OK", action: "roast", plan: { beanId: beans[0], beanName: BEANS[beans[0]].name, date, greenG, roastedG, storeG: alloc.storeG, onlineG: alloc.onlineG,
      ...(batch ? { batch } : {}) } };
  }

  // Shop usage: brew, tasting or waste, from the shop's roasted beans only. A usage that names the online stock is refused.
  if (ONLINE_WORDS.test(text)) return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "ONLINE_POOL_NOT_ALLOWED"], partial };
  if (list.length !== 1) return { status: "NEEDS_CONFIRMATION", reasons: [...reasons, "NEEDS_WEIGHTS"], partial };
  if (reasons.length) return { status: "NEEDS_CONFIRMATION", reasons, partial: { ...partial, kind, grams: list[0].value } };
  return { status: "OK", action: "usage", plan: { beanId: beans[0], beanName: BEANS[beans[0]].name, date, kind, grams: list[0].value, pool: "store", ...(batch ? { batch } : {}) } };
}

module.exports = { interpret, normalize, MAX_TEXT };
