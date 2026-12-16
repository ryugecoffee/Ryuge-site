import FEATURED_CONFIG from "../server/featured-coffee.json" with { type: "json" };
import ZEN_ROAST_CONFIG from "../server/zen-roast.json" with { type: "json" };
// A product field may be one string (same in every language) or { ja, en, es }.
export function loc(value, lang) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value[lang] ?? value.ja ?? value.en ?? "";
  return value ?? "";
}

// Wording of the product detail panel (src/pages/ProductsPage.jsx).
export const DETAIL_TEXT = {
  ja: {
    beanDetails: "豆の詳細", productDetails: "商品の詳細", flavor: "風味",
    flavorSource: "風味は仕入れ先の情報をもとにしています。焙煎や淹れ方によって感じ方は変わります。",
    roastScale: ["浅煎り", "中煎り", "中深煎り", "深煎り"],
    roastGuide: "浅煎りほど果実のような酸味や香りが、深煎りほど苦みやコクが感じられやすくなります。",
    flavorDirection: "風味は焙煎の方向性です。カッピングでの確認前のため、実際の味わいとは異なる場合があります。",
    teaDetails: "産地・原材料",
    teaFlavorSource: "風味は生産者の情報をもとにしています。淹れ方によって感じ方は変わります。",
    brewHot: "温かいお茶", brewCold: "水出し",
    range: (r) => r.join("〜"),
    hotAmounts: (leaf, ml, temp) => `茶葉 ${leaf}g・お湯 ${ml}ml（${temp}℃）`,
    steeps: (secs) => secs.map((sec, i) => `${i + 1}煎目 ${sec}秒`).join("・"),
    coldAmounts: (leaf, l) => `茶葉 ${leaf}g・水 ${l}L`,
    coldTime: (hours) => `冷蔵庫で${hours}時間`,
    howToBrew: "淹れ方", quantity: "数量", addToCart: "カートに入れる", back: "戻る", close: "閉じる",
    promoNote: "この豆は、お一人様2袋までのご購入となります（これまでのご注文を含みます）。",
  },
  en: {
    beanDetails: "About the beans", productDetails: "Product details", flavor: "Flavor notes",
    flavorSource: "Flavor notes are based on the supplier's information. Roast and brewing change how they come through.",
    roastScale: ["Light", "Medium", "Medium-Dark", "Dark"],
    roastGuide: "Lighter roasts tend to bring fruity acidity and aroma; darker roasts, bitterness and body.",
    flavorDirection: "These notes are the direction we roast toward; they have not been confirmed by cupping yet, so the cup may differ.",
    teaDetails: "Origin and ingredients",
    teaFlavorSource: "Flavor notes are based on the producer's information. Brewing changes how they come through.",
    brewHot: "Hot", brewCold: "Cold brew",
    range: (r) => r.join("–"),
    hotAmounts: (leaf, ml, temp) => `${leaf} g of tea, ${ml} ml of water at ${temp} °C`,
    steeps: (secs) => secs.map((sec, i) => `${["1st", "2nd", "3rd", "4th"][i]} infusion ${sec} s`).join(" · "),
    coldAmounts: (leaf, l) => `${leaf} g of tea, ${l} L of water`,
    coldTime: (hours) => `${hours} hours in the fridge`,
    howToBrew: "How to Brew", quantity: "Quantity", addToCart: "Add to cart", back: "Back", close: "Close",
    promoNote: "This coffee is limited to 2 bags per customer, including previous orders.",
  },
  es: {
    beanDetails: "Sobre el grano", productDetails: "Detalles del producto", flavor: "Notas de sabor",
    flavorSource: "Las notas de sabor se basan en la información del proveedor. El tueste y la preparación cambian cómo se perciben.",
    roastScale: ["Claro", "Medio", "Medio-oscuro", "Oscuro"],
    roastGuide: "Los tuestes claros suelen dar acidez frutal y aroma; los oscuros, amargor y cuerpo.",
    flavorDirection: "Estas notas son la dirección del tueste; aún no se han confirmado en cata, así que la taza puede variar.",
    teaDetails: "Origen e ingredientes",
    teaFlavorSource: "Las notas de sabor se basan en la información del productor. La preparación cambia cómo se perciben.",
    brewHot: "En caliente", brewCold: "En frío",
    range: (r) => r.join("–"),
    hotAmounts: (leaf, ml, temp) => `${leaf} g de té, ${ml} ml de agua a ${temp} °C`,
    steeps: (secs) => secs.map((sec, i) => `${i + 1}.ª infusión ${sec} s`).join(" · "),
    coldAmounts: (leaf, l) => `${leaf} g de té, ${l} L de agua`,
    coldTime: (hours) => `${hours} horas en la nevera`,
    howToBrew: "Preparación", quantity: "Cantidad", addToCart: "Añadir al carrito", back: "Volver", close: "Cerrar",
    promoNote: "Este café está limitado a 2 bolsas por cliente, incluidos pedidos anteriores.",
  },
};

// Position on the 4-step roast scale, from the product's English roast name.
export const ROAST_LEVEL = { "Light Roast": 0, "Medium Roast": 1, "Medium-Dark Roast": 2, "Dark Roast": 3 };

// Subscriptions: new sign-ups paused (CEO, 2026-11-17; kept for the new 珈琲の定期便, 2026-11-18). The store shows the
// notice and disables the buttons; api/create-subscription-checkout.js refuses every new subscription. Existing
// subscriptions are not touched. To resume, set this to false in a reviewed PR.
export const SUBSCRIPTIONS_PAUSED = false;
// The earlier subscription plans (Basic / Premium …, sold through api/create-subscription-checkout.js and the cart): closed
// for good (CEO, 2026-11-19: no active contract left). Separate from SUBSCRIPTIONS_PAUSED, so that reopening sign-ups for
// 珈琲の定期便 never reopens the earlier plans.
export const OLD_SUBSCRIPTION_PLANS_CLOSED = true;
export const SUBSCRIPTIONS_PAUSED_TEXT = {
  ja: "現在、新規受付を休止しています",
  en: "New sign-ups are currently paused",
  es: "Las nuevas suscripciones están en pausa por ahora",
};
// The short form for the 折々 card badge (the detail shows the full sentence).
export const SUBSCRIPTIONS_PAUSED_SHORT_TEXT = { ja: "受付休止中", en: "Paused", es: "En pausa" };

// 珈琲の定期便 (CEO, 2026-11-18): one subscription, the customer chooses how many deliveries a month. Every text shown
// for it is here, so wording can be changed without touching the page. Prices: tax and shipping included, one price
// nationwide (CEO, 2026-11-18). The conditions (first payment at sign-up, monthly payment in advance on the 1st, changes
// by the 25th, cancellation before 9:00 on the 1st) are the same as src/lib/coffeeSubscriptionTerms.js and the legal
// notice; wording restyled 2026-11-23 (ja, en and es state the same points).
export const COFFEE_SUBSCRIPTION = {
  id: "coffee-subscription",
  name: { ja: "珈琲の定期便", en: "Coffee Subscription", es: "Suscripción de café" },
  cardSummary: {
    ja: "当店おまかせの珈琲豆2種類を、季節に合わせてお届けいたします",
    en: "Two coffees of our choosing, delivered with the seasons",
    es: "Dos cafés elegidos por nosotros, al ritmo de las estaciones",
  },
  lead: {
    ja: "毎回、当店おまかせの珈琲豆を2種類、100gずつお届けいたします。",
    en: "Each delivery brings two coffees of our choosing, 100 g of each.",
    es: "Cada envío incluye dos cafés elegidos por nosotros, 100 g de cada uno.",
  },
  perDelivery: { ja: "100g × 2袋（1回 200g）", en: "100 g × 2 bags (200 g per delivery)", es: "100 g × 2 bolsas (200 g por envío)" },
  selectionNote: {
    ja: "銘柄は、季節や仕入れの状況に合わせて当店がお選びいたします。",
    en: "We choose the coffees according to the season and what we have sourced.",
    es: "Elegimos los cafés según la temporada y lo que hemos podido conseguir.",
  },
  // deliveriesPerMonth × 200 g. Prices: tax and shipping included, the same everywhere in Japan.
  frequencies: [
    { id: "monthly-1", deliveriesPerMonth: 1, priceNumber: 3000, gramsPerMonth: 200 },
    { id: "monthly-2", deliveriesPerMonth: 2, priceNumber: 5800, gramsPerMonth: 400 },
    { id: "monthly-3", deliveriesPerMonth: 3, priceNumber: 8550, gramsPerMonth: 600 },
    { id: "monthly-4", deliveriesPerMonth: 4, priceNumber: 11200, gramsPerMonth: 800 },
  ],
  defaultFrequency: "monthly-1",
  firstPrice: 3000, // the first 200 g, paid once at sign-up (server/coffee-subscription-plan.js FIRST_DELIVERY_PRICE)
  frequencyLabel: { ja: (n) => `月${n}回`, en: (n) => (n === 1 ? "Once a month" : n === 2 ? "Twice a month" : `${n} times a month`), es: (n) => (n === 1 ? "1 vez al mes" : `${n} veces al mes`) },
  labels: {
    ja: { frequency: "配送回数", monthly: "月額", amount: "月間の配送量", perDelivery: "1回のお届け", perMonth: "/月", priceNote: "税込・全国一律送料込み", first: "初回のお支払い", firstNote: "初回200g分・お申し込み時に一度だけ（月額料金とは別）" },
    en: { frequency: "Deliveries", monthly: "Monthly", amount: "Coffee per month", perDelivery: "Each delivery", perMonth: "/month", priceNote: "Tax and shipping included, same price nationwide", first: "First payment", firstNote: "For the first 200 g, paid once at sign-up (separate from the monthly price)" },
    es: { frequency: "Envíos", monthly: "Mensual", amount: "Café al mes", perDelivery: "Cada envío", perMonth: "/mes", priceNote: "Impuestos y envío incluidos, mismo precio en todo Japón", first: "Primer pago", firstNote: "Por los primeros 200 g, una sola vez al suscribirse (aparte de la cuota mensual)" },
  },
  terms: {
    ja: ["日本国内のみのお届けで、全国一律・送料込みです（追加の送料はかかりません）", "配送回数は月1〜4回からお選びいただけ、ご契約後も変更できます", "月単位でスキップできます", "解約は、管理ページからいつでもお手続きいただけます", "最低継続回数・解約手数料はございません", "食品のため、お客様のご都合による返品・交換はお受けしておりません（破損・不足・誤りは、到着後7日以内にご連絡ください）"],
    en: ["Delivery within Japan only, at one price throughout Japan with shipping included (no additional shipping charge)", "Choose 1–4 deliveries a month; you can change this after subscribing", "Skip a month when you wish", "Cancel at any time on your subscription page", "No minimum term and no cancellation fee", "As this is food, we cannot accept returns or exchanges for reasons of preference (please contact us within 7 days of arrival about damaged, missing or incorrect items)"],
    es: ["Solo envíos dentro de Japón, con precio único en todo el país y envío incluido (sin gastos de envío adicionales)", "Elige de 1 a 4 envíos al mes; puedes cambiarlo después de suscribirte", "Puedes omitir un mes cuando lo necesites", "Cancela cuando quieras desde tu página de suscripción", "Sin permanencia mínima ni cargo por cancelación", "Al tratarse de alimentos, no aceptamos devoluciones ni cambios por preferencia (contáctanos en los 7 días posteriores a la llegada si algo llega dañado, incompleto o equivocado)"],
  },
  // Payment, changes and cancellation (CEO, 2026-11-18; the facts of src/lib/coffeeSubscriptionTerms.js).
  billing: {
    ja: [
      "初回分 3,000円（税込・送料込み）は、初回のお届け200g分として、お申し込み時にお支払いいただきます（月額料金とは別のお支払いです）",
      "月額料金は、お申し込み日が1〜15日の場合は翌月から、16日以降の場合は翌々月から、毎月1日にその月のお届け分を先払いでお支払いいただきます（日本時間9時にご請求を確定し、その後カード決済）",
      "配送回数の変更・スキップは、前月25日までのお手続きで翌月分から、26日以降のお手続きは翌々月分から反映いたします",
      "毎月1日のご請求（日本時間9時）より前に解約された場合、その月以降のご請求はございません（お支払い済みの月の分は予定どおりお届けし、日割りでの返金はございません）",
    ],
    en: [
      "First payment: ¥3,000 (tax and shipping included) for the first 200 g delivery, paid at sign-up and separate from the monthly price",
      "The monthly price is paid in advance for that month’s deliveries on the 1st of each month (invoice issued at 9:00 JST, card charged after that), starting the following month for sign-ups on the 1st–15th, or the month after next for the 16th or later",
      "Changes to deliveries and skips made by the 25th apply from the following month; those made on the 26th or later, from the month after next",
      "Cancel before the invoice is issued at 9:00 JST on the 1st and that month and later months are not charged (months already paid are delivered as planned, with no pro-rated refunds)",
    ],
    es: [
      "Primer pago: ¥3,000 (impuestos y envío incluidos) por el primer envío de 200 g, al suscribirte y aparte del precio mensual",
      "El precio mensual se paga por adelantado el día 1 de cada mes (la factura se emite a las 9:00, hora de Japón, y el cargo a la tarjeta se realiza después) por los envíos de ese mes, a partir del mes siguiente si te suscribes del 1 al 15, o del mes subsiguiente si lo haces el 16 o más tarde",
      "Los cambios de envíos y las omisiones hechos hasta el día 25 se aplican desde el mes siguiente; los hechos a partir del día 26, desde el mes subsiguiente",
      "Si cancelas antes de la emisión de la factura a las 9:00 (hora de Japón) del día 1, ese mes y los siguientes no se cobran (los meses ya pagados se envían según lo previsto, sin reembolsos prorrateados)",
    ],
  },
  // Shown only while sign-ups are paused (SUBSCRIPTIONS_PAUSED); the confirmation screen states every condition.
  pendingNote: {
    ja: "受付の再開時には、お申し込みの確認画面で、お支払い・発送・解約の条件をあらためてご案内いたします。",
    en: "When sign-ups reopen, the confirmation screen will set out the payment, delivery and cancellation terms again before you subscribe.",
    es: "Al reabrir las suscripciones, la pantalla de confirmación volverá a indicar las condiciones de pago, envío y cancelación antes de suscribirte.",
  },
  preference: {
    maxLength: 300,
    label: { ja: "珈琲の好み・ご希望（任意）", en: "Your coffee preferences (optional)", es: "Tus preferencias de café (opcional)" },
    placeholder: {
      ja: "例：酸味が少なく、苦味のある珈琲が好きです。フルーティーな珈琲を試してみたいです。",
      en: "e.g. I like low-acidity, bitter coffee. I'd like to try something fruity.",
      es: "p. ej.: Me gusta el café poco ácido y amargo. Quiero probar algo afrutado.",
    },
    notes: {
      ja: [
        "ご記入の内容は、豆選びの参考にいたします。ご希望に沿えない場合もございます。",
        "お名前・ご住所・電話番号・メールアドレス・カード番号などの個人情報や決済情報は、ご記入にならないようお願いいたします。",
        "お申し込み後も、管理ページから変更できます。",
      ],
      en: [
        "We use this as a guide when choosing your coffee, though we cannot always follow it exactly.",
        "Please do not include personal or payment details (name, address, phone number, email address, card number).",
        "You can change it on your subscription page after signing up.",
      ],
      es: [
        "Lo tendremos en cuenta al elegir tu café, aunque no siempre podremos seguirlo con exactitud.",
        "No incluyas datos personales ni de pago (nombre, dirección, teléfono, correo electrónico, número de tarjeta).",
        "Puedes cambiarlo en tu página de suscripción después de suscribirte.",
      ],
    },
  },
  // For subscribers. Not available yet: shown as information only, never as working buttons.
  manage: {
    title: { ja: "ご契約後のお手続き", en: "After you subscribe", es: "Después de suscribirte" },
    items: {
      ja: ["配送回数の変更", "スキップ", "解約"],
      en: ["Change deliveries per month", "Skip a delivery", "Cancel"],
      es: ["Cambiar envíos al mes", "Omitir un envío", "Cancelar"],
    },
    unavailable: { ja: "受付再開時にご案内いたします（準備中）", en: "Available when sign-ups reopen (in preparation)", es: "Disponible al reabrir las suscripciones (en preparación)" },
    // While sign-ups are open: each item is done on the subscriber's own page (/subscription/manage).
    available: { ja: "管理ページから", en: "On your subscription page", es: "En tu página de suscripción" },
    link: { ja: "ご契約中の方：定期便の管理ページ", en: "Subscribers: your subscription page", es: "Suscriptores: tu página de suscripción" },
    apply: { ja: "お申し込み内容の確認へ進む", en: "Review and sign up", es: "Revisar y suscribirse" },
  },
};

export function subscriptionFrequency(id) {
  return COFFEE_SUBSCRIPTION.frequencies.find((f) => f.id === id) || COFFEE_SUBSCRIPTION.frequencies[0];
}

export const PRODUCT_SECTIONS = {
  ja: {
    enmaLabel: "Enma",
    enmaTitle: "閻魔",
    woodboxLabel: "Mokkan",
    woodboxTitle: "木函",
    bagLabel: "Bag Series",
    bagTitle: "袋シリーズ",
    orioriLabel: "Oriori",
    orioriTitle: "折々",
    orioriIntro: "折々の時間に寄り添う、三つの静かなサービス",
    buyButton: "購入する",
    specLabels: {
      origin: "生産地",
      producer: "生産者",
      process: "精製方法",
      variety: "品種",
      grade: "等級",
      altitude: "標高",
      drying: "乾燥方法",
      harvest: "収穫時期",
      arrival: "入港時期",
      weight: "内容量",
      price: "価格",
      flavor: "風味",
      roast: "焙煎度",
      ingredients: "原材料",
    },
  },

  en: {
    enmaLabel: "Enma",
    enmaTitle: "閻魔",
    woodboxLabel: "Mokkan",
    woodboxTitle: "木函",
    bagLabel: "Bag Series",
    bagTitle: "Bag Series",
    orioriLabel: "Oriori",
    orioriTitle: "折々",
    orioriIntro: "Three quiet services shaped for changing seasons",
    buyButton: "Buy",
    specLabels: {
      origin: "Origin",
      producer: "Producer",
      process: "Process",
      variety: "Variety",
      grade: "Grade",
      altitude: "Altitude",
      drying: "Drying",
      harvest: "Harvest",
      arrival: "Arrival",
      weight: "Weight",
      price: "Price",
      flavor: "Flavor Notes",
      roast: "Roast",
      ingredients: "Ingredients",
    },
  },

  es: {
    enmaLabel: "Enma",
    enmaTitle: "閻魔",
    woodboxLabel: "Mokkan",
    woodboxTitle: "木函",
    bagLabel: "Bag Series",
    bagTitle: "Bag Series",
    orioriLabel: "Oriori",
    orioriTitle: "折々",
    orioriIntro: "Tres servicios silenciosos para distintos momentos",
    buyButton: "Comprar",
    specLabels: {
      origin: "Origen",
      producer: "Productor",
      process: "Proceso",
      variety: "Variedad",
      grade: "Grado",
      altitude: "Altitud",
      drying: "Secado",
      harvest: "Cosecha",
      arrival: "Llegada",
      weight: "Contenido",
      price: "Precio",
      flavor: "Notas de sabor",
      roast: "Tueste",
      ingredients: "Ingredientes",
    },
  },
};

// 受注後焙煎 (CEO 2026-12-16): every coffee is roasted after the order, so no product carries its own note about it any more;
// the lead time is stated once for the whole shop (src/pages/ShippingPage.jsx, the legal notice).

// Shown on a COMING SOON coffee (server/sale-status.js): no launch date (not decided), no cart button.
const COMING_SOON_NOTICE = {
  ja: "生豆は入荷済みです。焙煎後に販売を開始します。",
  en: "The green beans have arrived. Sales will open once they are roasted.",
  es: "El café verde ya ha llegado. La venta se abrirá cuando esté tostado.",
};

export const PRODUCT_DATA = {
  enma: [
    {
      // 閻魔 禅の深煎り (CEO 2026-12-16: a fixed product). Always 100 g at ¥1,000 in the featured slot; the bean it is
      // roasted from is chosen on the admin page or from ChatGPT (server/zen-roast.js), so a change of beans needs no code
      // change. Its name, origin facts and description come from that bean (zenRoastFacts below); the defaults here are the
      // bean in server/zen-roast.json. The SKU keeps its first id (its stock record, orders and sales history stay one record).
      id: "enma-zen-andes-blue",
      urlId: "enma-zen", // its address: /products/enma-zen (the earlier /products/enma-zen-andes-blue still opens it)
      zenRoast: true,
      image: "/images/enma-brazil.jpg", // 以前の禅の深煎りの写真を再利用（実商品写真に要差替え）
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　禅の深煎り", en: "ENMA Zen Dark Roast", es: "ENMA Tueste oscuro Zen" },
      price: "¥1,000",
      priceNumber: 1000,
      roast: { ja: "深煎り", en: "Dark Roast", es: "Tueste oscuro" },
      // No flavour notes: a dark roast is not described by the light roast's cupping notes.
      // Sold only through the featured slot (server/catalog.js featuredOnly): no regular price.
      featuredOnly: true,
      comingSoon: false,
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      isSoldOut: false,
    },
    {
      // Promotional product (CEO 2026-11-17): the Brazil Amarelo Bourbon roasted dark. A separate SKU from the regular
      // Amarelo Bourbon below; both are roasted from the same green beans and share one lot (server/catalog.js lot).
      id: "enma-zen-dark-roast",
      image: "/images/enma-brazil.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　禅の深煎り（ブラジル）", en: "ENMA Zen Dark Roast (Brazil)", es: "ENMA Tueste oscuro Zen (Brasil)" },
      summary: {
        ja: "通常版と同じブラジル アマレロブルボンを深煎りに。ナッツやチョコレートを思わせる香ばしさと、ハチミツのような甘みを方向性に、深煎りらしいコクと甘みを目指して焙煎します。",
        en: "Our Brazil Amarelo Bourbon, roasted dark. We roast toward body and sweetness, in the direction of nuts, chocolate and honey.",
        es: "Nuestro Brasil Amarelo Bourbon, con tueste oscuro. Lo tostamos buscando cuerpo y dulzor, en la línea de frutos secos, chocolate y miel.",
      },
      origin: { ja: "ブラジル サンパウロ州 ヴァレ・ダ・グラマ／ミナスジェライス州 カンポス・アルトス", en: "Vale da Grama (São Paulo) / Campos Altos (Minas Gerais), Brazil", es: "Vale da Grama (São Paulo) / Campos Altos (Minas Gerais), Brasil" },
      producer: { ja: "ヴァレ・ダ・グラマとカンポス・アルトスの小規模生産者", en: "Smallholder farmers in Vale da Grama and Campos Altos", es: "Pequeños productores de Vale da Grama y Campos Altos" },
      process: { ja: "ナチュラル", en: "Natural", es: "Natural" },
      variety: { ja: "イエローブルボン（ピーベリー）", en: "Yellow Bourbon (Peaberry)", es: "Bourbon amarillo (caracolillo)" },
      altitude: { ja: "1,000〜1,300m", en: "1,000–1,300 m", es: "1.000–1.300 m" },
      grade: { ja: "NY2/3", en: "NY2/3", es: "NY2/3" },
      arrival: { ja: "2026年3月", en: "March 2026", es: "marzo de 2026" },
      drying: { ja: "天日乾燥", en: "Sun-dried", es: "Secado al sol" },
      price: "¥1,000",
      priceNumber: 1000,
      roast: { ja: "深煎り", en: "Dark Roast", es: "Tueste oscuro" },
      // The roasting direction (CEO 2026-11-17), not yet confirmed by cupping: shown as such (flavorBasis).
      flavorNotes: { ja: ["ナッツ", "ハチミツ", "チョコレート"], en: ["Nuts", "Honey", "Chocolate"], es: ["Frutos secos", "Miel", "Chocolate"] },
      flavorBasis: "direction",
      comingSoon: false, // on sale with inventory on (sales cap per product + the shared Brazil lot)
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      promo: true, // promotional bean: at most 2 bags per customer (server/catalog.js promo)
      isSoldOut: true,
      // CEO 2026-11-22: removed from the list and from the featured slot. Kept here (hidden) for past orders' names;
      // the server keeps refusing it (server/catalog.js availableForSale: false), stock and order history stay.
      hidden: true,
    },
    {
      // Regular product (CEO 2026-11-17): the same Brazil beans, medium-dark roast.
      id: "enma-amarelo-bourbon",
      image: "/images/enma.jpg", // 既存の閻魔写真を再利用（実商品写真に要差替え）
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　ブラジル アマレロブルボン", en: "ENMA Brazil Amarelo Bourbon", es: "ENMA Brasil Amarelo Bourbon" },
      summary: { ja: "ナッツやチョコレートのような香ばしさに、ハチミツのようなやさしい甘さ。", en: "Nutty and chocolatey, with a gentle honey-like sweetness.", es: "Frutos secos y chocolate, con un dulzor suave como la miel." },
      origin: { ja: "ブラジル サンパウロ州 ヴァレ・ダ・グラマ／ミナスジェライス州 カンポス・アルトス", en: "Vale da Grama (São Paulo) / Campos Altos (Minas Gerais), Brazil", es: "Vale da Grama (São Paulo) / Campos Altos (Minas Gerais), Brasil" },
      producer: { ja: "ヴァレ・ダ・グラマとカンポス・アルトスの小規模生産者", en: "Smallholder farmers in Vale da Grama and Campos Altos", es: "Pequeños productores de Vale da Grama y Campos Altos" },
      process: { ja: "ナチュラル", en: "Natural", es: "Natural" },
      variety: { ja: "イエローブルボン（ピーベリー）", en: "Yellow Bourbon (Peaberry)", es: "Bourbon amarillo (caracolillo)" },
      altitude: { ja: "1,000〜1,300m", en: "1,000–1,300 m", es: "1.000–1.300 m" },
      grade: { ja: "NY2/3", en: "NY2/3", es: "NY2/3" },
      arrival: { ja: "2026年3月", en: "March 2026", es: "marzo de 2026" },
      drying: { ja: "天日乾燥", en: "Sun-dried", es: "Secado al sol" },
      price: "¥1,300",
      priceNumber: 1300,
      roast: { ja: "中深煎り", en: "Medium-Dark Roast", es: "Tueste medio-oscuro" },
      flavorNotes: { ja: ["ナッツ","ハチミツ","チョコレート"], en: ["Nuts","Honey","Chocolate"], es: ["Frutos secos","Miel","Chocolate"] },
      comingSoon: false, // on sale with inventory on (sales cap per product + the shared Brazil lot)
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      isSoldOut: true,
    },
    {
      id: "enma-jimma",
      image: "/images/enma-3.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　エチオピア ジンマ", en: "ENMA Ethiopia Jimma", es: "ENMA Etiopía Jimma" },
      summary: { ja: "柑橘やオレンジのような明るい酸味と、ハチミツのような甘さ。", en: "Bright citrus and orange, with a honey-like sweetness.", es: "Cítricos y naranja luminosos, con un dulzor como la miel." },
      origin: { ja: "エチオピア オロミア州 ジンマ ゲラ村", en: "Gera Village, Jimma, Oromia, Ethiopia", es: "Aldea de Gera, Jimma, Oromía, Etiopía" },
      producer: { ja: "地域の小規模生産者 約500世帯", en: "Approximately 500 local smallholder families", es: "Unas 500 familias de pequeños productores locales" },
      process: { ja: "ウォッシュド", en: "Washed", es: "Lavado" },
      variety: { ja: "エチオピア在来種（エアルーム）", en: "Ethiopian Heirloom", es: "Variedades nativas etíopes (heirloom)" },
      altitude: { ja: "1,900〜2,100m", en: "1,900–2,100 m", es: "1.900–2.100 m" },
      grade: { ja: "G1", en: "G1", es: "G1" },
      arrival: { ja: "2025年5月", en: "May 2025", es: "mayo de 2025" },
      drying: { ja: "アフリカンベッド（高床式の棚）で乾燥", en: "African raised beds", es: "Camas africanas elevadas" },
      price: "¥1,500",
      priceNumber: 1500,
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      flavorNotes: { ja: ["シトラス","オレンジ","ハチミツ"], en: ["Citrus","Orange","Honey"], es: ["Cítricos","Naranja","Miel"] },
      comingSoon: false, // on sale with inventory on (sales cap per product)
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      isSoldOut: false,
    },
    {
      id: "enma-quequesques",
      image: "/images/enma-kenya.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　グアテマラ ケケスケス", en: "ENMA Guatemala Quequesques", es: "ENMA Guatemala Quequesques" },
      summary: { ja: "青りんごや柑橘のような爽やかさに、ブラウンシュガーのような甘さ。", en: "Fresh green apple and citrus, with brown-sugar sweetness.", es: "Manzana verde y cítricos frescos, con dulzor de azúcar moreno." },
      origin: { ja: "グアテマラ サン・フアン・サカテペケス", en: "San Juan Sacatepéquez, Guatemala", es: "San Juan Sacatepéquez, Guatemala" },
      producer: { ja: "ケケスケス農園の生産者", en: "Quequesques Farm growers", es: "Productores de la finca Quequesques" },
      process: { ja: "ウォッシュド", en: "Washed", es: "Lavado" },
      variety: { ja: "ブルボン、カトゥーラ、カトゥアイ", en: "Bourbon, Caturra, Catuai", es: "Bourbon, Caturra, Catuai" },
      altitude: { ja: "1,500m", en: "1,500 m", es: "1.500 m" },
      grade: { ja: "SHB", en: "SHB", es: "SHB" },
      arrival: { ja: "2026年7月", en: "July 2026", es: "julio de 2026" },
      drying: { ja: "天日乾燥", en: "Sun-dried", es: "Secado al sol" },
      price: "¥1,500",
      priceNumber: 1500, // regular price (CEO 2026-11-30); the featured slot moved to 禅の深煎り
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      flavorNotes: { ja: ["グリーンアップル","シトラス","ブラウンシュガー"], en: ["Green Apple","Citrus","Brown Sugar"], es: ["Manzana verde","Cítricos","Azúcar moreno"] },
      comingSoon: false, // on sale with inventory on (sales cap per product)
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      isSoldOut: false,
    },
    {
      id: "enma-andes-blue",
      image: "/images/enma-1.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　ペルー アンデスブルー", en: "ENMA Peru Andes Blue", es: "ENMA Perú Andes Blue" },
      summary: { ja: "柑橘の軽やかさに、ナッツやキャラメルのような香ばしい甘さ。", en: "Light citrus, with a nutty, caramel-like sweetness.", es: "Cítricos ligeros, con un dulzor de frutos secos y caramelo." },
      origin: { ja: "ペルー カハマルカ県 クテルボ ラ・カピージャ", en: "La Capilla, Cutervo, Cajamarca, Peru", es: "La Capilla, Cutervo, Cajamarca, Perú" },
      producer: { ja: "ラ・カピージャの小規模生産者", en: "Smallholder farmers in La Capilla", es: "Pequeños productores de La Capilla" },
      process: { ja: "ウォッシュド", en: "Washed", es: "Lavado" },
      variety: { ja: "カトゥーラ、ティピカ、カティモール、パチェ ほか", en: "Caturra, Typica, Catimor, Pache and others", es: "Caturra, Typica, Catimor, Pache y otras" },
      altitude: { ja: "1,500〜2,000m", en: "1,500–2,000 m", es: "1.500–2.000 m" },
      grade: { ja: "G1", en: "G1", es: "G1" },
      arrival: { ja: "2025年11月", en: "November 2025", es: "noviembre de 2025" },
      drying: { ja: "パティオで天日乾燥", en: "Patio sun-dried", es: "Secado al sol en patio" },
      price: "¥1,500",
      priceNumber: 1500,
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      flavorNotes: { ja: ["シトラス","ナッツ","キャラメル"], en: ["Citrus","Nuts","Caramel"], es: ["Cítricos","Frutos secos","Caramelo"] },
      comingSoon: false,
      requiresInventory: true, // = server/catalog.js requiresInventory: "近日公開" until inventory is on
      // CEO 2026-11-30: sold out; its 15 bags moved to 閻魔 禅の深煎り（ペルー） (server/product-transfers.js). Still listed.
      isSoldOut: true,
    },
    {
      id: "enma-karamo",
      image: "/images/enma-2.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　エチオピア カラモ", en: "ENMA Ethiopia Karamo", es: "ENMA Etiopía Karamo" },
      summary: { ja: "赤ぶどうや白桃、ダークチェリーを思わせる、華やかな果実の風味。", en: "A vivid fruit character reminiscent of red grape, white peach and dark cherry.", es: "Un carácter frutal vivo que recuerda a uva roja, melocotón blanco y cereza oscura." },
      origin: { ja: "エチオピア シダマ州 ブラ カラモ", en: "Karamo, Bura, Sidama, Ethiopia", es: "Karamo, Bura, Sidama, Etiopía" },
      producer: { ja: "ニグセ・ゲメダ氏と地域の小規模生産者", en: "Nigusse Gemeda and local smallholder producers", es: "Nigusse Gemeda y pequeños productores locales" },
      process: { ja: "ナチュラル", en: "Natural", es: "Natural" },
      variety: { ja: "74158", en: "74158", es: "74158" },
      altitude: { ja: "2,320〜2,400m", en: "2,320–2,400 m", es: "2.320–2.400 m" },
      grade: { ja: "G1", en: "G1", es: "G1" },
      harvest: { ja: "2025年12月〜2026年2月（2025/26年クロップ）", en: "Dec 2025 – Feb 2026 (2025/26 crop)", es: "dic. 2025 – feb. 2026 (cosecha 2025/26)" },
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      flavorNotes: { ja: ["赤ぶどう", "白桃", "ダークチェリー"], en: ["Red Grape", "White Peach", "Dark Cherry"], es: ["Uva roja", "Melocotón blanco", "Cereza oscura"] },
      price: "¥1,800",
      priceNumber: 1800,
      comingSoon: false,
      isSoldOut: false,
    },
    {
      id: "enma-kindiio",
      image: "/images/enma-colombia.jpg", // 既存の閻魔写真を再利用
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      title: { ja: "閻魔　コロンビア キンディオ", en: "ENMA Colombia Kindiio", es: "ENMA Colombia Kindiio" },
      summary: { ja: "桃のような果実感と、ココナッツの心地よい甘さ。", en: "Peach-like fruit with a pleasant coconut sweetness.", es: "Fruta como el melocotón, con un agradable dulzor de coco." },
      origin: { ja: "コロンビア キンディオ県", en: "Quindío, Colombia", es: "Quindío, Colombia" },
      process: { ja: "インフューズドハニー", en: "Infused Honey", es: "Honey infusionado" },
      variety: { ja: "カスティージョ", en: "Castillo", es: "Castillo" },
      altitude: { ja: "1,400〜1,450m", en: "1,400–1,450 m", es: "1.400–1.450 m" },
      arrival: { ja: "2026年1月（仕入れ先への入港）", en: "January 2026 (supplier arrival)", es: "enero de 2026 (llegada al proveedor)" },
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      flavorNotes: { ja: ["桃", "ココナッツ", "ハチミツ"], en: ["Peach", "Coconut", "Honey"], es: ["Melocotón", "Coco", "Miel"] },
      price: "¥2,050",
      priceNumber: 2050,
      comingSoon: false,
      isSoldOut: false,
    },
    {
      // COMING SOON (CEO 2026-11-30): green beans bought (2 kg), not roasted yet. Only confirmed facts: origin, farm,
      // variety, process and grade. No flavour notes until it is roasted and cupped. Photo: an existing Enma photo.
      id: "enma-panama-talamancas-geisha",
      image: "/images/enma.jpg", // 既存の閻魔写真を再利用（実商品写真に要差替え）
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      // English: "Talamancas Farm", as the green-coffee listings spell it ("Panama Talamancas Farm Geisha Washed").
      title: { ja: "閻魔　パナマ タラマンカス農園 ゲイシャ", en: "ENMA Panama Talamancas Farm Geisha", es: "ENMA Panamá Finca Talamancas Geisha" },
      summary: {
        ja: "パナマ タラマンカス農園のゲイシャ種。ウォッシュドで精製された、SHB規格の豆です。",
        en: "Geisha from Talamancas Farm in Panama: washed, SHB grade.",
        es: "Geisha de la finca Talamancas, en Panamá: lavado, grado SHB.",
      },
      origin: { ja: "パナマ", en: "Panama", es: "Panamá" },
      producer: { ja: "タラマンカス農園", en: "Talamancas Farm", es: "Finca Talamancas" },
      process: { ja: "ウォッシュド", en: "Washed", es: "Lavado" },
      variety: { ja: "ゲイシャ", en: "Geisha", es: "Geisha" },
      grade: { ja: "SHB", en: "SHB", es: "SHB" },
      price: "¥3,500",
      priceNumber: 3500,
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      saleControl: true, // COMING SOON until staff register the roasted bags and switch it on sale (server/sale-status.js)
      comingSoon: true, // the default status (= server/catalog.js saleControl.defaultStatus)
      requiresInventory: true,
      comingSoonNotice: COMING_SOON_NOTICE,
      isSoldOut: false,
    },
    {
      // COMING SOON (CEO 2026-11-30): green beans bought (2 kg), not roasted yet. Only confirmed facts (see above).
      id: "enma-kenya-kirinyaga-markia",
      image: "/images/enma-kenya.jpg", // 既存の閻魔写真を再利用（実商品写真に要差替え）
      category: "beans",
      size: "100g",
      weight: "100g",
      weightG: 120, // 焙煎豆100g + 袋・梱包の概算値
      // マルキア: the supplier lists it in Japanese only (ケニア キリニャガ マルキア ウォッシュ AA); no official Latin spelling
      // could be confirmed, so the English and Spanish names do not guess one (CEO 2026-11-30: confirm from the supplier).
      title: { ja: "閻魔　ケニア キリニャガ マルキア", en: "ENMA Kenya Kirinyaga AA", es: "ENMA Kenia Kirinyaga AA" },
      summary: {
        ja: "ケニア キリニャガのマルキア。ウォッシュドで精製された、AA規格の豆です。",
        en: "From Kirinyaga, Kenya: washed, AA grade.",
        es: "De Kirinyaga, Kenia: lavado, grado AA.",
      },
      origin: { ja: "ケニア キリニャガ", en: "Kirinyaga, Kenya", es: "Kirinyaga, Kenia" },
      process: { ja: "ウォッシュド", en: "Washed", es: "Lavado" },
      grade: { ja: "AA", en: "AA", es: "AA" },
      price: "¥1,800",
      priceNumber: 1800,
      roast: { ja: "浅煎り", en: "Light Roast", es: "Tueste claro" },
      saleControl: true,
      comingSoon: true,
      requiresInventory: true,
      comingSoonNotice: COMING_SOON_NOTICE,
      isSoldOut: false,
    },
    {
      // Listed with the Enma beans (CEO 2026-11-17).
      id: "enma-coffee-bag",
      image: "/images/enma-coffeebag.jpg",
      category: "bag",
      size: "8個入り",
      weightG: 100, // ドリップバッグ8個入り
      title: {
        ja: "閻魔 珈琲袋",
        en: "ENMA Coffee Bag",
        es: "ENMA Coffee Bag",
      },
      modalTitle: {
        ja: "閻魔 珈琲袋",
        en: "ENMA Coffee Bag",
        es: "ENMA Coffee Bag",
      },
      summary: {
        ja: "急須も、ミルも、必要ない。お湯を注ぐだけで、閻魔が整う。",
        en: "No grinder. No fuss. Just hot water, and Enma is ready.",
        es: "Sin molinillo. Sin complicaciones. Solo agua caliente, y Enma está listo.",
      },
      weight: { ja: "8個入り", en: "8 bags", es: "8 bolsitas" },
      price: "¥2,400",
      priceNumber: 2400,
      brew: {
        ja: [
          "160mlのお湯をゆっくりと注ぎ、約2分。",
          "香りが立ち上がるのを、静かに待つ。",
          "味が薄い場合は、スプーンで数回押すと深みが増します。",
        ],
        en: [
          "Slowly pour 160ml of hot water. Wait about 2 minutes.",
          "Let the aroma rise in silence.",
          "If the flavor is light, press gently with a spoon a few times.",
        ],
        es: [
          "Vierte despacio 160ml de agua caliente. Espera unos 2 minutos.",
          "Deja que el aroma se eleve en silencio.",
          "Si el sabor es suave, presiona suavemente con una cuchara.",
        ],
      },
      isSoldOut: false,
    }
  ],

  woodbox: [
    {
      id: "woodbox-geisha",
      archived: true, // 茶の木函へ切り替えるまで販売・AI案内から除外
      image: "/images/woodbox-2.jpg",
      category: "woodbox",
      size: "100g",
      weightG: 170, // 内容量100g + 木函・包装で約170g
      title: {
        ja: "木函　ホンジュラス　ゲイシャ",
        en: "WOOD BOX Honduras Geisha",
        es: "WOOD BOX Honduras Geisha",
      },
      modalTitle: {
        ja: "木函　ホンジュラス\nゲイシャ",
        en: "WOOD BOX Honduras\nGeisha",
        es: "WOOD BOX Honduras\nGeisha",
      },
      weight: "100g",
      price: "¥2,600",
      priceNumber: 2600,
      flavor:
        "Floral, Earl Grey, Stone Fruit, Pear, Honey, Bright Acidity, Round Mouthfeel, Elegant",
      isSoldOut: false,
    },
    {
      id: "woodbox-ecuador",
      archived: true, // 木函の珈琲販売を一時停止
      image: "/images/woodbox-ecuador.jpg",
      category: "woodbox",
      size: "100g",
      weightG: 170,
      title: {
        ja: "木函　エクアドル　シドラ",
        en: "WOOD BOX Ecuador Sidra",
        es: "WOOD BOX Ecuador Sidra",
      },
      modalTitle: {
        ja: "木函　エクアドル\nシドラ",
        en: "WOOD BOX Ecuador\nSidra",
        es: "WOOD BOX Ecuador\nSidra",
      },
      summary: {
        ja: "希少品種シドラの複雑で豊かな風味",
        en: "Complex and rich flavors of the rare Sidra variety",
        es: "Sabores complejos y ricos de la variedad rara Sidra",
      },
      origin: "Loja, Ecuador",
      producer: "Vinka Farm",
      process: "Anaerobic Natural",
      variety: "Sidra",
      altitude: "1,660m",
      weight: "100g",
      price: "¥3,000",
      priceNumber: 3000,
      flavor: "Raisin, Red Wine, Grape, Cacao",
      isSoldOut: false,
    },
    {
      id: "mokkan-oku-yame-hojicha",
      image: "/images/mokkan-oku-yame-hojicha.jpg", // 実写（CEO 撮影 IMG_5480、無加工。HEIC→JPEG の形式変換と位置情報の削除のみ）
      category: "woodbox",
      size: "30g",
      weight: { ja: "30g", en: "30 g", es: "30 g" },
      weightG: 120, // 木函81.2g＋お茶30g＋予備5g＝116.2g → 暫定120g（梱包材は実測待ち）
      title: {
        ja: "木函　奥八女ほうじ茶",
        en: "Mokkan Oku-Yame Hojicha",
        es: "Mokkan Hojicha de Oku-Yame",
      },
      summary: {
        ja: "八女産の一番茶（やぶきた）を浅く焙じたほうじ茶。カシスやカカオを思わせる香りと、フルーティーな甘み。浅焙煎ならではの心地よい余韻が続きます。",
        en: "Hojicha of first-flush Yame tea (Yabukita), lightly roasted: an aroma reminiscent of cassis and cacao, a fruity sweetness and the gentle finish of a light roast.",
        es: "Hojicha de primera cosecha de Yame (Yabukita), con tostado ligero: aroma que recuerda a la grosella negra y el cacao, dulzor afrutado y el final suave de un tostado ligero.",
      },
      roast: { ja: "浅焙煎", en: "Light roast", es: "Tostado ligero" },
      flavorNotes: { ja: ["カシス", "カカオ", "フルーティーな甘み"], en: ["Cassis", "Cacao", "Fruity sweetness"], es: ["Grosella negra", "Cacao", "Dulzor afrutado"] },
      flavorBasis: "tea",
      ingredients: { ja: "ほうじ茶", en: "Hojicha (roasted green tea)", es: "Hojicha (té verde tostado)" },
      // CEO 2026-11-17: until it is confirmed which farm's leaves these teas use, show the region only (no producer
      // or farm). Not published either: a founding year, trading relationships, certification or award claims.
      origin: { ja: "福岡県八女市", en: "Yame, Fukuoka, Japan", es: "Yame, Fukuoka, Japón" },
      variety: { ja: "やぶきた", en: "Yabukita", es: "Yabukita" },
      brewing: {
        hot: { leafG: [3, 5], waterMl: 200, tempC: [80], steepsSec: [30, 10, 60] },
        cold: { leafG: [10], waterL: 1, hours: [4, 8] },
      },
      price: "¥2,800",
      priceNumber: 2800,
      comingSoon: false, // CEO 2026-11-20: 販売再開（各5個まで。inventory/{sku} で上限を管理）
      isSoldOut: false,
    },
    {
      id: "mokkan-oku-yame-genmaicha",
      image: "/images/mokkan-oku-yame-genmaicha.jpg", // 実写（CEO 撮影 IMG_5479、無加工。HEIC→JPEG の形式変換と位置情報の削除のみ）
      category: "woodbox",
      size: "30g",
      weight: { ja: "30g", en: "30 g", es: "30 g" },
      weightG: 120, // 木函81.2g＋お茶30g＋予備5g＝116.2g → 暫定120g（梱包材は実測待ち）
      title: {
        ja: "木函　奥八女玄米茶",
        en: "Mokkan Oku-Yame Genmaicha",
        es: "Mokkan Genmaicha de Oku-Yame",
      },
      summary: {
        ja: "やぶきたの煎茶に、抹茶と炒り玄米を合わせた玄米茶。炒り玄米の香ばしさと若草のような爽やかさ、煎茶の軽やかさに抹茶の旨味が重なります。",
        en: "Genmaicha of Yabukita sencha with matcha and roasted brown rice: toasty rice, a fresh young-grass note, light sencha and the umami of matcha.",
        es: "Genmaicha de sencha Yabukita con matcha y arroz integral tostado: arroz tostado, un frescor de hierba joven, la ligereza del sencha y el umami del matcha.",
      },
      flavorNotes: { ja: ["炒り玄米の香ばしさ", "若草の爽やかさ", "抹茶の旨味"], en: ["Toasted rice", "Fresh young grass", "Matcha umami"], es: ["Arroz tostado", "Hierba joven", "Umami del matcha"] },
      flavorBasis: "tea",
      ingredients: { ja: "煎茶・抹茶・炒り玄米", en: "Sencha, matcha, roasted brown rice", es: "Sencha, matcha, arroz integral tostado" },
      // CEO 2026-11-17: until it is confirmed which farm's leaves these teas use, show the region only (no producer
      // or farm). Not published either: a founding year, trading relationships, certification or award claims.
      origin: { ja: "福岡県八女市", en: "Yame, Fukuoka, Japan", es: "Yame, Fukuoka, Japón" },
      variety: { ja: "やぶきた", en: "Yabukita", es: "Yabukita" },
      brewing: {
        hot: { leafG: [3, 5], waterMl: 200, tempC: [70, 80], steepsSec: [40, 10, 60] },
        cold: { leafG: [15], waterL: 1, hours: [3, 4] },
      },
      price: "¥2,800",
      priceNumber: 2800,
      comingSoon: false, // CEO 2026-11-20: 販売再開（各5個まで。inventory/{sku} で上限を管理）
      isSoldOut: false,
    },
  ],

  // Hidden from the product list for now (CEO 2026-11-17); the data stays.
  bag: [
    {
      id: "woodbox-tea-bag",
      hidden: true,
      image: "/images/woodbox-hojicha.jpg",
      category: "tea-bag",
      size: "8個入り",
      weightG: 120, // 木函ほうじ茶袋8個入り
      title: {
        ja: "木函 ほうじ茶袋",
        en: "WOOD BOX Hojicha Bag",
        es: "WOOD BOX Hojicha Bag",
      },
      modalTitle: {
        ja: "木函 ほうじ茶袋",
        en: "WOOD BOX Hojicha Bag",
        es: "WOOD BOX Hojicha Bag",
      },
      summary: {
        ja: "珈琲の余韻の中に、ふと茶を。木函に収めた、静かな一服。",
        en: "Between coffees, a quiet moment of tea. Housed in wood.",
        es: "Entre cafés, un momento tranquilo de té. Guardado en madera.",
      },
      weight: { ja: "8個入り", en: "8 bags", es: "8 bolsitas" },
      price: "¥2,800",
      priceNumber: 2800,
      brew: {
        ja: [
          "200mlのお湯を注ぎ、約1分。",
          "二煎目は同じお湯で約10秒。香りが変わる。",
          "三煎目もまた、10秒ほど。最後の一滴まで。",
        ],
        en: [
          "Pour 200ml of hot water and steep for about 1 minute.",
          "Second brew: same water, about 10 seconds. The aroma shifts.",
          "Third brew: another 10 seconds. Until the last drop.",
        ],
        es: [
          "Vierte 200ml de agua caliente e infusiona durante 1 minuto.",
          "Segunda infusión: misma agua, unos 10 segundos. El aroma cambia.",
          "Tercera infusión: otros 10 segundos. Hasta la última gota.",
        ],
      },
      isSoldOut: false,
    },
  ],

  oriori: [
    {
      id: "enma-cookie",
      image: "/images/enma-cookie.jpg",
      category: "cookie",
      comingSoon: true,
      weight: "1袋（2枚入り）",
      title: {
        ja: "閻魔クッキー",
        en: "Enma Cookie",
        es: "Enma Cookie",
      },
      modalTitle: {
        ja: "閻魔クッキー",
        en: "Enma Cookie",
        es: "Enma Cookie",
      },
      summary: {
        ja: "円応寺と歩む、静かな甘さのひととき",
        en: "A quiet sweetness, shaped alongside Ennoji Temple",
        es: "Un dulce silencioso, junto al templo Ennoji",
      },
    },
    {
      id: "oriori-subscription",
      category: "subscription",
      image: "/images/oriori-1.jpg",
      // The wording lives in COFFEE_SUBSCRIPTION below (one place to edit).
      title: COFFEE_SUBSCRIPTION.name,
      modalTitle: COFFEE_SUBSCRIPTION.name,
      summary: COFFEE_SUBSCRIPTION.cardSummary,
      subscription: COFFEE_SUBSCRIPTION,
    },
    {
  id: "oriori-apps",
  image: "/images/oriori.wheel.jpg",
  title: {
    ja: "Ryuge Apps",
    en: "Ryuge Apps",
    es: "Ryuge Apps",
  },
  modalTitle: {
    ja: "Ryuge Apps",
    en: "Ryuge Apps",
    es: "Ryuge Apps",
  },
  summary: {
    ja: "味わいを記録し、遊ぶための小さなウェブアプリ",
    en: "Small web apps for tasting, recording, and playing with coffee",
    es: "Pequeñas aplicaciones web para saborear, registrar y jugar con el café",
  },
  description: {
    ja: "フレーバーホイール、珈琲品種診断など、コーヒーを少し違う角度から楽しむための小さなアプリをまとめています。",
    en: "A small collection of coffee apps, including the Flavor Coffee Wheel and What Coffee Are You?",
    es: "Una pequeña colección de apps de café, incluyendo Flavor Coffee Wheel y What Coffee Are You?",
  },
  apps: [
  {
    title: {
      ja: "Flavor Coffee Wheel",
      en: "Flavor Coffee Wheel",
      es: "Flavor Coffee Wheel",
    },
    text: {
      ja: "味わいを記録し、コメントとともに保存できるテイスティングアプリ。",
      en: "A tasting app for selecting coffee flavors and saving them with your notes.",
      es: "Una aplicación de cata para seleccionar sabores del café y guardarlos con tus notas.",
    },
    buttonLabel: {
      ja: "アプリを開く",
      en: "Open App",
      es: "Abrir app",
    },
    url: "https://flavorcoffeewheel.com",
  },
  {
    title: {
      ja: "珈琲品種性格診断",
      en: "What Coffee Are You?",
      es: "¿Qué café eres?",
    },
    text: {
      ja: "あなたの性格をコーヒー品種にたとえる小さな診断アプリ。",
      en: "A small personality quiz that matches you with a coffee variety.",
      es: "Un pequeño test de personalidad que te compara con una variedad de café.",
    },
    buttonLabel: {
      ja: "診断する",
      en: "Take the Quiz",
      es: "Hacer el test",
    },
    url: "https://whatcoffeeareyou.com",
  },
  {
    title: {
      ja: "珈琲おみくじ",
      en: "Coffee Fortune",
      es: "Fortuna del Café",
    },
    text: {
      ja: "今日の気分にそっと寄り添う、龍華珈琲の小さなおみくじアプリ。",
      en: "A small coffee fortune app from Ryuge Coffee, made for your day.",
      es: "Una pequeña app de fortuna del café de Ryuge Coffee para acompañar tu día.",
    },
    buttonLabel: {
      ja: "おみくじを引く",
      en: "Draw a Fortune",
      es: "Sacar la fortuna",
    },
    url: "https://coffeeomikuji.com",
  },
],
},
  ],
};

// ---- 閻魔 禅の深煎り: the bean it is roasted from (CEO 2026-12-16) ----------------------------------------------------------
// Names in every language for the product (generic) and in orders and mails (never a bean name: the bean can change after an
// order). ZEN_FACT_FIELDS: copied from the bean's own product (the same green beans), so nothing is written twice.
export const ZEN_ROAST_NAME = { ja: "閻魔　禅の深煎り", en: "ENMA Zen Dark Roast", es: "ENMA Tueste oscuro Zen" };
export const ZEN_FACT_FIELDS = ["origin", "producer", "process", "variety", "altitude", "grade", "harvest", "arrival", "drying"];
export const ZEN_DEFAULT_BEAN = ZEN_ROAST_CONFIG.defaultBeanProduct;
const beanNameOf = (product) => ({
  ja: String(product.title?.ja || "").replace(/^閻魔[\u3000 ]*/, ""),
  en: String(product.title?.en || "").replace(/^ENMA\s*/, ""),
  es: String(product.title?.es || "").replace(/^ENMA\s*/, ""),
});
const zenSummary = (name) => ({
  ja: `${name.ja}を深煎りに。浅煎りと同じ生豆を、深煎りらしいコクと苦みを目指して焙煎します。`,
  en: `Our ${name.en}, roasted dark: the same green beans as the light roast, roasted toward body and bitterness.`,
  es: `Nuestro ${name.es}, con tueste oscuro: el mismo café verde que el tueste claro, tostado buscando cuerpo y amargor.`,
});
// The beans 禅の深煎り may be roasted from: the shop's regular single-origin coffees (not the slot, not 禅の深煎り itself).
export function zenBeanChoices(data = PRODUCT_DATA) {
  return (data.enma || []).filter((p) => p.category === "beans" && !p.zenRoast && !p.featuredFrom && /^enma-/.test(p.id) && p.origin && p.id !== "enma-zen-dark-roast");
}
// The product as roasted from beanSku, with the CEO's description when one is set ({ ja, en, es }, any of them).
export function zenRoastFacts(item, { bean = ZEN_DEFAULT_BEAN, description = null } = {}, data = PRODUCT_DATA) {
  const source = zenBeanChoices(data).find((p) => p.id === bean);
  if (!source) return item;
  const name = beanNameOf(source);
  const summary = zenSummary(name);
  const own = description && typeof description === "object" ? description : {};
  const out = { ...item, zenBean: bean, zenBeanName: name,
    title: { ja: `${ZEN_ROAST_NAME.ja}（${name.ja}）`, en: `${ZEN_ROAST_NAME.en} (${name.en})`, es: `${ZEN_ROAST_NAME.es} (${name.es})` },
    summary: Object.fromEntries(["ja", "en", "es"].map((l) => [l, typeof own[l] === "string" && own[l].trim() ? own[l].trim() : summary[l]])) };
  for (const f of ZEN_FACT_FIELDS) {
    if (source[f]) out[f] = source[f];
    else delete out[f];
  }
  return out;
}
{
  const i = PRODUCT_DATA.enma.findIndex((p) => p.zenRoast);
  if (i < 0 || !zenBeanChoices().some((p) => p.id === ZEN_DEFAULT_BEAN)) throw new Error(`禅の深煎り: unknown default bean ${ZEN_DEFAULT_BEAN}`);
  PRODUCT_DATA.enma[i] = zenRoastFacts(PRODUCT_DATA.enma[i]);
}

// The featured slot (CEO, 2026-11-22; its label is in server/featured-coffee.json): permanent, first in the coffee list (where 禅の深煎り was).
// Always 100 g at ¥1,000 incl. tax; the coffee in it is `product` in server/featured-coffee.json (the one setting, shared
// with the payment server: server/featured.js, docs/featured-coffee.md). The featured coffee is its own product (SKU
// "enma-featured-…", own price, stock and orders); its regular product stays in this data for past orders' names but is
// hidden and not sold while it is featured.
const FEATURED_SKU = `enma-featured-${FEATURED_CONFIG.product.replace(/^enma-/, "")}`;
export const FEATURED_COFFEE = Object.freeze({
  product: FEATURED_CONFIG.product,
  sku: FEATURED_SKU,
  priceNumber: FEATURED_CONFIG.priceYen,
  label: FEATURED_CONFIG.label,
});
{
  const source = PRODUCT_DATA.enma.find((p) => p.id === FEATURED_CONFIG.product);
  if (!source) throw new Error(`Featured coffee ${FEATURED_CONFIG.product} is not in PRODUCT_DATA.enma`);
  const featured = {
    ...source,
    id: FEATURED_SKU,
    featuredFrom: source.id,
    price: `¥${FEATURED_CONFIG.priceYen.toLocaleString("en-US")}`,
    priceNumber: FEATURED_CONFIG.priceYen,
    size: `${FEATURED_CONFIG.contentG}g`,
    weight: `${FEATURED_CONFIG.contentG}g`,
    promo: true, // 2 bags per customer in total, every featured coffee (past ones included) counted together (server/featured.js)
    promotion: { active: true, label: FEATURED_CONFIG.label },
    comingSoon: false,
    isSoldOut: false,
  };
  delete featured.regularPriceNumber;
  source.hidden = true;
  source.featuredAs = FEATURED_SKU;
  PRODUCT_DATA.enma.unshift(featured);
}
// A coffee sold only through the slot (featuredOnly) is not sold while another coffee is featured (= server/featured.js).
for (const product of PRODUCT_DATA.enma) {
  if (product.featuredOnly && !product.featuredFrom && product.id !== FEATURED_CONFIG.product) product.isSoldOut = true;
}
// One special price (CEO 2026-11-30, permanent): 100 g of beans at ¥1,000 is the featured coffee only; any other listed bean
// offered at ¥1,000 fails here (= server/featured.js assertOneSpecialPrice).
{
  const special = PRODUCT_DATA.enma.filter((p) => p.category === "beans" && !p.hidden && !p.isSoldOut && p.priceNumber === FEATURED_CONFIG.priceYen);
  if (special.length !== 1 || special[0].id !== FEATURED_SKU) throw new Error(`Only the featured coffee is 100 g at ¥${FEATURED_CONFIG.priceYen}: ${special.map((p) => p.id).join(", ")}`);
}
// One recommendation only (CEO 2026-11-30, permanent): the featured slot's label (server/featured-coffee.json) is the single label,
// on the single featured product. No other product carries a recommendation label or ribbon (the earlier seasonal label
// is abolished for good). A product data change that adds one fails here, so the store and CI refuse it.
for (const product of Object.values(PRODUCT_DATA).flat()) {
  if (product && product.promotion !== undefined && product.id !== FEATURED_SKU) {
    throw new Error(`Only the featured coffee (${FEATURED_SKU}) carries a recommendation label; remove promotion from ${product.id}`);
  }
}