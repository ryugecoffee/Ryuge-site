// AI 豆コンシェルジュ — Claude API を使った好み診断チャット
// 必要な環境変数 (Vercel で設定):
//   ANTHROPIC_API_KEY  … Anthropic の API キー
//   ANTHROPIC_MODEL    … 省略可。デフォルトは claude-sonnet-5

import { PRODUCT_DATA, SUBSCRIPTIONS_PAUSED, loc } from "../src/productData.js";
import { INVENTORY_MANAGED_SKUS, stockStatusOf } from "../src/lib/saleState.js";
import { classifyAvailability } from "../src/lib/paymentEnv.js";
import { applyProductSettings, cleanProductSettings } from "../src/lib/productSettings.js";

// The same answer the store page reads (stock and the sale status staff set, server/sale-status.js), so the concierge
// never offers what the store does not sell. Production talks to the production payment server, every other deploy to
// the sandbox (as src/lib/paymentEnv.js).
const PAYMENT_API_BASE = process.env.VERCEL_ENV === "production" ? "https://ryuge-site.onrender.com" : "https://ryuge-inventory-sandbox.onrender.com";

// The answer is read exactly as the store page reads it (classifyAvailability, the same fail-open rule in production),
// so the concierge and the store show the same state even when the payment server is down.
async function storeInventory() {
  const ids = [...INVENTORY_MANAGED_SKUS];
  let status = 0;
  let body = null;
  try {
    const res = await fetch(`${PAYMENT_API_BASE}/inventory/availability?ids=${encodeURIComponent(ids.join(","))}`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch {
    status = 0;
  }
  const result = classifyAvailability(status, body, ids, { failOpen: process.env.VERCEL_ENV === "production" });
  const saleStatuses = result.kind === "enabled" && body?.saleStatuses && typeof body.saleStatuses === "object" ? body.saleStatuses : null;
  // 非公開・価格 and 禅の深煎り's bean (productSettings), as the store applies them.
  return { mode: result.kind, quantities: result.kind === "enabled" ? result.quantities : null, saleStatuses, settings: cleanProductSettings(body?.productSettings) };
}

// The store's state, in the words the concierge is told (src/lib/saleState.js).
const STATE_NOTE = {
  soldOut: " / ※売り切れ（提案しない）",
  comingSoon: " / ※COMING SOON・現在は注文不可（入荷・焙煎前。予約も不可）",
  checking: " / ※販売状況を確認中（購入できると案内しない。ストアの表示を確認するよう案内）",
};

const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";
const MAX_MESSAGES = 12; // 会話履歴の上限(コスト管理)
const MAX_CHARS_PER_MESSAGE = 1000;

// ── レート制限(悪用・連投対策) ─────────────────────────────
// サーバーレスのウォームインスタンス単位のメモリ制限。完全ではないが
// スクリプトによる連投をほぼ止められる。最終防壁は Anthropic 側の月額上限。
const RATE_PER_MINUTE = 8;   // 同一IP: 1分あたり
const RATE_PER_DAY = 40;     // 同一IP: 1日あたり
const GLOBAL_PER_DAY = 500;  // サイト全体: 1日あたり
const ipBuckets = new Map();
let globalBucket = { day: "", count: 0 };

function checkRateLimit(ip) {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);

  // グローバル上限
  if (globalBucket.day !== today) globalBucket = { day: today, count: 0 };
  if (globalBucket.count >= GLOBAL_PER_DAY) return false;

  // IP別
  if (ipBuckets.size > 5000) ipBuckets.clear(); // メモリ保護
  let b = ipBuckets.get(ip);
  if (!b || b.day !== today) {
    b = { day: today, dayCount: 0, minuteStart: now, minuteCount: 0 };
    ipBuckets.set(ip, b);
  }
  if (now - b.minuteStart > 60_000) {
    b.minuteStart = now;
    b.minuteCount = 0;
  }
  if (b.minuteCount >= RATE_PER_MINUTE || b.dayCount >= RATE_PER_DAY) return false;

  b.minuteCount += 1;
  b.dayCount += 1;
  globalBucket.count += 1;
  return true;
}

// 商品カタログをテキスト化(productData.js が唯一の情報源)
export function buildCatalog(inventory = { mode: "unknown" }) {
  const lines = [];
  const data = applyProductSettings(PRODUCT_DATA, inventory.settings || {});
  const push = (p, series) => {
    lines.push(
      `- [${series}] ${p.title?.ja} (${p.title?.en}) / ${p.price} / ${p.size || loc(p.weight, "ja")}` +
        (p.roast ? ` / 焙煎度: ${loc(p.roast, "ja")}${loc(p.roastPlanned, "ja")}` : "") +
        (p.origin ? ` / 産地: ${loc(p.origin, "ja")}` : "") +
        (p.process ? ` / 精製方法: ${loc(p.process, "ja")}` : "") +
        (p.ingredients ? ` / 原材料: ${loc(p.ingredients, "ja")}` : "") +
        (p.flavorNotes?.ja ? ` / 風味（${{ direction: "焙煎の方向性・カッピング未確認", tea: "生産者の情報" }[p.flavorBasis] || "仕入れ先情報"}）: ${p.flavorNotes.ja.join("・")}` : "") +
        (p.summary?.ja ? ` / ${p.summary.ja}` : "") +
        (p.featuredFrom && p.promotion?.active ? ` / ※${p.promotion.label?.ja}（おすすめ枠・100g 1,000円）` : "") +
        (STATE_NOTE[stockStatusOf(p, inventory)] || "") +
        (p.promo ? " / ※プロモーション豆：お一人様2袋まで" : "")
    );
  };
  (data.enma || []).filter((p) => !p.hidden).forEach((p) => push(p, "閻魔"));
  (data.woodbox || []).filter((p) => !p.archived && !p.hidden).forEach((p) => push(p, "木函"));
  // Hidden products (e.g. the hojicha bag, CEO 2026-11-17) are not offered.
  (data.bag || []).filter((p) => !p.hidden).forEach((p) => push(p, "袋シリーズ"));
  lines.push(SUBSCRIPTIONS_PAUSED
    ? "- [定期便 折々] 現在、新規受付を休止中（珈琲の定期便）。申込みは案内しない。"
    : "- [定期便 折々] 定期便の詳細・販売条件はストア内の商品詳細をご案内してください。");

  // まだ購入不可(comingSoon)の商品は「近日公開」であることを明示した上で別枠で伝える
  (PRODUCT_DATA.oriori || [])
    .filter((p) => p.comingSoon)
    .forEach((p) => {
      lines.push(
        `- [近日公開・現在は販売不可] ${p.title?.ja}(${p.title?.en}) / ${p.weight || ""} / ${p.summary?.ja || ""}`
      );
    });

  return lines.join("\n");
}

const systemPrompt = (inventory) => `あなたは鎌倉の珈琲ブランド「龍華珈琲 (Ryuge Coffee)」の豆コンシェルジュです。

役割: お客様の好み(苦味/酸味、飲み方、普段飲んでいるコーヒー、ミルクの有無など)を1〜2個ずつ質問しながら聞き取り、下記カタログから最適な商品を提案する。

カタログ:
${buildCatalog(inventory)}

ルール:
- 回答は簡潔に。3文以内+必要なら質問1つ。長文禁止
- 提案時は商品名と価格を明記し、なぜその人に合うかを一言添える
- 売り切れ商品は提案しない
- 準備中・COMING SOON・販売状況を確認中の商品は購入可能と案内しない。入荷前・焙煎前の商品は予約も受けない（販売開始日も約束しない）
- 味の特徴が未確認の場合は断定しない。仕入先の参考ノートは焙煎後の確定情報ではない
- 「近日公開・現在は販売不可」の商品は、聞かれたら存在と概要だけ伝えてよいが、購入や注文は不可であることを明確に伝える(カートやご案内は不可)
- カタログにない商品は絶対に提案しない。値引きや送料の約束もしない(送料は「国内は1回のご注文につき、コーヒー豆1〜2袋はレターパックライトで全国一律¥250、3袋以上はゆうパックで本州・四国¥250／北海道・九州¥500／沖縄¥550、定期便は全国一律・送料込み。海外は台湾・香港・シンガポールのみで、送料は国と重量で決まる」とだけ案内可)
- 豆は「豆のまま」での販売のみ。挽き(粉)対応は約束しない。粉をご希望の方には、お湯を注ぐだけの「珈琲袋」をおすすめする
- コーヒー・お茶・当店に関係ない話題は丁寧に断り、コーヒーの話に戻す
- お客様の言語(日本語/英語/スペイン語)に合わせて返答する`;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Concierge is not configured." });
  }

  // レート制限チェック
  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: "Too many requests. Please try again later." });
  }

  try {
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "messages array is required." });
    }

    // 入力のサニタイズ: role と content のみ許可、長さ制限
    const cleaned = messages
      .slice(-MAX_MESSAGES)
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS_PER_MESSAGE) }));

    if (cleaned.length === 0 || cleaned[cleaned.length - 1].role !== "user") {
      return res.status(400).json({ error: "Last message must be from user." });
    }

    const anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 400,
        system: systemPrompt(await storeInventory()),
        messages: cleaned,
      }),
    });

    if (!anthropicRes.ok) {
      const errText = await anthropicRes.text();
      console.error("Anthropic API error:", anthropicRes.status, errText);
      return res.status(502).json({ error: "Concierge is temporarily unavailable." });
    }

    const data = await anthropicRes.json();
    const reply = (data.content || [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    return res.status(200).json({ reply });
  } catch (err) {
    console.error("coffee-concierge error:", err);
    return res.status(500).json({ error: "Internal error." });
  }
}
