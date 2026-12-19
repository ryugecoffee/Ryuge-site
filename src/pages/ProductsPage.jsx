import { useEffect, useMemo, useRef, useState } from "react";
// Draft inventory PR preview must never call the production payment API.
import { PAYMENT_API_BASE, classifyAvailability } from "../lib/paymentEnv";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import SiteFooter from "../components/SiteFooter";
import BeanConcierge from "../components/BeanConcierge";
import StoreStory from "../components/StoreStory";
import { PRODUCT_DATA, PRODUCT_SECTIONS, DETAIL_TEXT, ROAST_LEVEL, SUBSCRIPTIONS_PAUSED, SUBSCRIPTIONS_PAUSED_SHORT_TEXT, COFFEE_SUBSCRIPTION, loc } from "../productData";
import CoffeeSubscriptionDetail from "../components/CoffeeSubscriptionDetail";
import { useCart } from "../CartContext";
import { INVENTORY_MANAGED_SKUS, stockStatusOf, needsRecheck } from "../lib/saleState";
import { applyProductSettings, cleanProductSettings } from "../lib/productSettings";

import { updateProductJsonLd } from "../lib/seo";
import { trackViewItem, trackProductSelect, trackStoreCta } from "../lib/analytics";
import { homePath, productPath, productUrlId, resolveProduct } from "../lib/productRoutes";
import { HOME_TEXT, productName } from "../lib/productSeo";

// The top of the store page (/ and /products): the Enma photograph with the shop's heading (2026-12-16: half the
// former height, so the products show at once on a phone; "Another Day, Another Coffee" moved to the footer), then the
// products. The heading and sub-heading are the same words as the page title (src/lib/productSeo.js HOME_TEXT).
const PAGE_TEXT = {
  ja: {
    jumpLabel: "商品のご案内",
    jumpCoffee: "珈琲豆",
    buyCoffee: "珈琲豆を購入する",
    shippingNote: "珈琲豆1〜2袋は国内送料 全国一律 ¥250",
    purchaseDetail: "詳細・購入",
    startHere: "初めての一杯に",
    jumpTea: "日本茶",
    jumpOriori: "折々",
    jumpSubscription: "定期便",
    jumpShop: "店舗案内",
    bannerLead: "華やかさは、香りだけではない",
    bannerTitle: "余韻である",
  },
  en: {
    jumpLabel: "Shop by category",
    jumpCoffee: "Coffee",
    buyCoffee: "Shop coffee beans",
    shippingNote: "Shipping for 1–2 bags of coffee beans: ¥250 anywhere in Japan",
    purchaseDetail: "Details & purchase",
    startHere: "Start here",
    jumpTea: "Japanese Tea",
    jumpOriori: "Oriori",
    jumpSubscription: "Subscription",
    jumpShop: "Our Shop",
    bannerLead: "Brightness is not just aroma",
    bannerTitle: "It lingers",
  },
  es: {
    jumpLabel: "Categorías",
    jumpCoffee: "Café",
    buyCoffee: "Comprar café en grano",
    shippingNote: "Envío de 1–2 bolsas de café en grano: ¥250 a todo Japón",
    purchaseDetail: "Ver y comprar",
    startHere: "Para empezar",
    jumpTea: "Té japonés",
    jumpOriori: "Oriori",
    jumpSubscription: "Suscripción",
    jumpShop: "La tienda",
    bannerLead: "No es solo aroma",
    bannerTitle: "Permanece",
  },
};

// Which products are stock-counted, and the store state of each (販売中・売り切れ・COMING SOON・在庫確認中), come from
// src/lib/saleState.js: the same rules the structured data (SEO) and the AI bean concierge use.
// Promotional beans: at most 2 bags per customer (the payment server enforces it across orders).
const PROMO_MAX_BAGS = 2;

// Products under sale control (server/sale-status.js) say COMING SOON as the shop names the status (CEO 2026-11-30);
// other products keep their wording.
const comingSoonText = (item, lang) => (item?.saleControl ? "COMING SOON" : COMING_SOON_TEXT[lang]);

const STOCK_CHECK_TEXT = {
  ja: "在庫確認中",
  en: "Checking Stock",
  es: "Comprobando stock",
};

const SOLD_OUT_TEXT = {
  ja: "売り切れ",
  en: "Sold Out",
  es: "Agotado",
};

const COMING_SOON_TEXT = {
  ja: "近日公開",
  en: "Coming Soon",
  es: "Próximamente",
};

export default function ProductsPage({ lang }) {
  const location = useLocation();
  const { setItem, isCartOpen } = useCart();
  const page = PAGE_TEXT[lang] || PAGE_TEXT.ja;
  const sectionText = PRODUCT_SECTIONS[lang] || PRODUCT_SECTIONS.ja;
  const labels = sectionText.specLabels;
  const detailText = DETAIL_TEXT[lang] || DETAIL_TEXT.ja;
  // 価格・非公開 set by the CEO (server/product-settings.js), sent with the stock; until then (or if not sent) productData's own.
  const [productSettings, setProductSettings] = useState({});
  const products = useMemo(() => applyProductSettings(PRODUCT_DATA, productSettings), [productSettings]);
  const activeWoodbox = products.woodbox.filter((item) => !item.archived && !item.hidden);
  // Coffee: the featured slot first; a coffee's regular product is hidden while it is featured (productData.js).
  const listedEnma = products.enma.filter((item) => !item.hidden);
  // Bag series items still listed on their own (the coffee bag moved to Enma; the tea bag is hidden for now).
  const listedBags = (products.bag || []).filter((item) => !item.hidden);
  // 折々: a product the CEO hid (productSettings) is not listed, as in the other sections.
  const listedOriori = products.oriori.filter((item) => !item.hidden);

  // The product panel follows the address (/products/<id>, /en/products/<id>, /es/products/<id>; src/lib/productRoutes.js):
  // a card is a link to its product's address, and closing the panel goes back to the list.
  const { slug } = useParams();
  const navigate = useNavigate();
  const [showEnmaHeading, setShowEnmaHeading] = useState(false);
  const [simpleQuantity, setSimpleQuantity] = useState(1);
  const [showWoodboxHeading, setShowWoodboxHeading] = useState(false);
  const [inventoryAvailability, setInventoryAvailability] = useState(null);
  // "checking" until the first answer; "disabled" = no inventory gating (legacy behaviour);
  // "enabled" = server-reported counts; "unknown" = fail closed for managed items.
  const [inventoryMode, setInventoryMode] = useState("checking");
  // 販売中 / 売り切れ / COMING SOON of the products under sale control (saleControl), as staff set it on the payment
  // server (server/sale-status.js). Until it answers, productData's own default is shown.
  const [saleStatuses, setSaleStatuses] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const refreshInventory = async () => {
      let status = 0;
      let body = null;
      try {
        const ids = [...INVENTORY_MANAGED_SKUS].join(",");
        const response = await fetch(
          `${PAYMENT_API_BASE}/inventory/availability?ids=${encodeURIComponent(ids)}`,
          { signal: controller.signal, cache: "no-store" }
        );
        status = response.status;
        body = await response.json().catch(() => null);
      } catch {
        status = 0;
      }
      if (!active) return;
      const settings = cleanProductSettings(body?.productSettings);
      // Kept as is while nothing changes (the lists keep their identity between the 30-second checks).
      setProductSettings((before) => (JSON.stringify(before) === JSON.stringify(settings) ? before : settings));
      const result = classifyAvailability(status, body, [...INVENTORY_MANAGED_SKUS]);
      // Never sell past zero: anything but a complete, enabled answer keeps managed items closed.
      setInventoryMode(result.kind);
      setInventoryAvailability(result.kind === "enabled" ? result.quantities : null);
      const statuses = result.kind === "enabled" && body?.saleStatuses && typeof body.saleStatuses === "object" ? body.saleStatuses : null;
      setSaleStatuses(statuses);
      // 在庫確認中 never stays: an incomplete answer, or a sale status the server could not read, is asked again in 5 s
      // (then every 30 s as usual).
      window.clearTimeout(retryId);
      if (needsRecheck({ mode: result.kind, saleStatuses: statuses })) retryId = window.setTimeout(refreshInventory, 5000);
    };
    let retryId = 0;
    refreshInventory();
    const onFocus = () => refreshInventory();
    const intervalId = window.setInterval(refreshInventory, 30000);
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(intervalId);
      window.clearTimeout(retryId);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const inventoryState = { mode: inventoryMode, quantities: inventoryAvailability, saleStatuses };
  const stockStatus = (item) => stockStatusOf(item, inventoryState);
  // The structured data (SEO) says what the store says: in stock, sold out or not yet on sale.
  useEffect(() => {
    updateProductJsonLd((item) => stockStatusOf(item, { mode: inventoryMode, quantities: inventoryAvailability, saleStatuses }), productSettings);
  }, [inventoryMode, inventoryAvailability, saleStatuses, productSettings]);



  // Most a customer can put in the cart: the stock left, and 2 for promotional beans.
  const maxQuantity = (item) => Math.min(item?.promo ? PROMO_MAX_BAGS : 50, inventoryAvailability?.[item?.id] ?? 50);

  const enmaSectionRef = useRef(null);
  const woodboxSectionRef = useRef(null);

  const activeItem = slug ? resolveProduct(slug, products) : null;
  const itemPath = (item) => productPath(productUrlId(item), lang);
  // The "start here" link only for a 禅の深煎り that can be bought now (the live stock, not only the product data).
  const canBuy = (item) => ["available", "unmanaged"].includes(stockStatus(item));
  const zenEntry = listedEnma.find((item) => item.zenRoast && canBuy(item));
  // Back to the list: the way the customer came (the list stays where it was), or the store page when the product's
  // address was opened directly.
  const closeItem = () => {
    if (location.state?.fromList && window.history.length > 1) navigate(-1);
    else navigate(homePath(lang));
  };
  const openItem = (item) => navigate(itemPath(item), { state: { fromList: true } });

  // GA4 view_item: every product panel shown, from a card or from its own address.
  const viewedId = activeItem?.id;
  useEffect(() => {
    if (activeItem) trackViewItem(activeItem);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewedId]);

  useEffect(() => {
    if (activeItem && activeItem.id !== "oriori-bag") {
      setSimpleQuantity(1);
    }
  }, [activeItem]);

  // #enma, #woodbox… (the header menu, old links and QR codes): scroll to the section. Opening and closing a product
  // panel keeps the list where it is (src/components/ScrollToTop.jsx).
  useEffect(() => {
    const hash = location.hash;
    if (!hash || slug) return;
    const target = document.getElementById(hash.replace("#", ""));
    if (target) {
      setTimeout(() => {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 50);
    }
  }, [location.key, location.hash, slug]);

  useEffect(() => {
    const onKeyDown = (e) => {
      // The cart drawer, when open over the panel, closes first (SiteLayout).
      if (e.key === "Escape" && activeItem && !isCartOpen) closeItem();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  useEffect(() => {
    document.body.style.overflow = activeItem ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [activeItem]);

  useEffect(() => {
    const enmaNode = enmaSectionRef.current;
    const woodboxNode = woodboxSectionRef.current;

    if (!enmaNode) return;

    let enmaTriggered = false;
    let woodboxTriggered = false;

    const handleScroll = () => {
      const triggerLine = window.innerHeight * 0.6;

      if (!enmaTriggered) {
        const enmaTop = enmaNode.getBoundingClientRect().top;
        if (enmaTop <= triggerLine) {
          enmaTriggered = true;
          setTimeout(() => {
            setShowEnmaHeading(true);
          }, 2000);
        }
      }

      if (!woodboxTriggered) {
        if (!woodboxNode) return;
        const woodboxTop = woodboxNode.getBoundingClientRect().top;
        if (woodboxTop <= triggerLine) {
          woodboxTriggered = true;
          setTimeout(() => {
            setShowWoodboxHeading(true);
          }, 2000);
        }
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const renderSpecRow = (label, value) => {
    const text = loc(value, lang);
    if (!text) return null;
    return (
      <div className="product-spec-row" key={label}>
        <dt>{label}</dt>
        <dd>{text}</dd>
      </div>
    );
  };

  // Detail rows, grouped: where it comes from, then how it was grown and processed. Only facts in productData.js.
  const DETAIL_FIELDS = ["origin", "producer", "ingredients", "altitude", "variety", "process", "drying", "grade", "harvest", "arrival"];

  return (
    <>
      <main className="products-showcase-page">
        {/* The former top page's photograph, kept short so the coffee shows after a little scrolling. */}
        <section className="store-hero">
          <img src="/images/hero.jpg" alt={lang === "ja" ? "鎌倉・円応寺の閻魔像" : lang === "es" ? "La estatua de Enma del templo Ennoji, Kamakura" : "The Enma statue of Ennoji Temple, Kamakura"} className="store-hero-image" fetchPriority="high" />
          <div className="store-hero-overlay" />
          <div className="store-hero-copy">
            <h1 className="store-hero-title">{(HOME_TEXT[lang] || HOME_TEXT.ja).heading}</h1>
            <p className="store-hero-text">{(HOME_TEXT[lang] || HOME_TEXT.ja).subheading}</p>
            <nav className="store-jump" aria-label={page.jumpLabel}>
              <a className="store-jump-primary" href="#enma" onClick={() => trackStoreCta("hero_coffee")}>{page.buyCoffee}</a>
              {activeWoodbox.length > 0 && <a href="#woodbox">{page.jumpTea}</a>}
              <a href="#oriori">{page.jumpOriori}</a>
              <a href="#subscription">{page.jumpSubscription}</a>
              <a href="#shop">{page.jumpShop}</a>
            </nav>
          </div>
        </section>

        <div className="store-purchase-guide">
          {zenEntry && (
            <Link className="store-entry-link" to={itemPath(zenEntry)} state={{ fromList: true }} onClick={() => trackStoreCta("zen_entry")}>
              <span>{page.startHere}</span>
              <strong>{productName(zenEntry, lang)} · {zenEntry.price} / {loc(zenEntry.weight, lang)} <span aria-hidden="true">→</span></strong>
            </Link>
          )}
          <Link className="store-shipping-link" to="/shipping" onClick={() => trackStoreCta("shipping_info")}>{page.shippingNote} <span aria-hidden="true">→</span></Link>
        </div>

        <section className="products-showcase-section products-enma-section" id="enma">
          <div
            ref={enmaSectionRef}
            className={`products-section-heading products-heading-animate ${
              showEnmaHeading ? "is-hidden" : ""
            }`}
          >
            <p className="products-section-label">{sectionText.enmaLabel}</p>
            <h2>{sectionText.enmaTitle}</h2>
          </div>

          <div className="products-enma-grid">
            {listedEnma.map((item) => (
              <Link
                key={item.id}
                to={itemPath(item)}
                state={{ fromList: true }}
                className="products-enma-static-card enma-product-card"
                onClick={() => trackProductSelect(item)}
              >
                <div className="enma-card-photo">
                  <img src={item.image} alt={productName(item, lang)} loading="lazy" />
                  {/* The one recommendation: 「今、飲んでほしい珈琲」, on the featured product only (productData.js). */}
                  {item.featuredFrom && item.promotion?.active && (
                    <span className="enma-promotion-ribbon">{item.promotion.label?.[lang] || item.promotion.label?.ja}</span>
                  )}
                  {stockStatus(item) === "comingSoon" && (
                    <span className="enma-coming-soon-badge">{comingSoonText(item, lang)}</span>
                  )}
                  {stockStatus(item) === "soldOut" && !item.isSoldOut && (
                    <span className="enma-coming-soon-badge">{SOLD_OUT_TEXT[lang]}</span>
                  )}
                  {stockStatus(item) === "checking" && (
                    <span className="enma-coming-soon-badge">{STOCK_CHECK_TEXT[lang]}</span>
                  )}
                </div>

                {item.isSoldOut && (
                  <span className="product-soldout-badge">
                    {SOLD_OUT_TEXT[lang]}
                  </span>
                )}

                <div className="products-enma-card-text">
                  <h3 className="enma-card-title">
                    {lang === "ja" && item.title?.ja?.startsWith("閻魔") ? (
                      <>
                        <span className="enma-title-series">閻魔</span>
                        <span className="enma-title-origin">{item.title.ja.replace(/^閻魔[　 ]*/, "")}</span>
                      </>
                    ) : item.title?.[lang]}
                  </h3>
                  <div className="enma-price-row">
                    {item.regularPriceNumber && item.promotion?.active && <span className="enma-original-price">¥{item.regularPriceNumber.toLocaleString()}</span>}
                    <span className="enma-current-price">{item.price} <small>/ {loc(item.weight, lang)}</small></span>
                  </div>
                  <p className="enma-card-origin">{loc(item.process, lang)}</p>
                  {item.roast?.[lang] && <p className="enma-card-roast">{item.roast[lang]}{loc(item.roastPlanned, lang)}</p>}
                  {item.flavorNotes?.[lang] && <p className="enma-card-flavors">{item.flavorNotes[lang].join(" · ")}</p>}
                  {canBuy(item) && <span className="enma-card-purchase">{page.purchaseDetail} <span aria-hidden="true">→</span></span>}
                </div>
              </Link>
            ))}
          </div>
        </section>

        <section className="products-banner-section">
          <div className="products-banner-image-wrap">
            <img
              src="/images/products-banner.jpg"
              alt=""
              className="products-banner-image"
            />
            <div className="products-banner-overlay">
              <p>{page.bannerLead}</p>
              <h2>{page.bannerTitle}</h2>
            </div>
          </div>
        </section>

        {activeWoodbox.length > 0 && (
        <section className="products-showcase-section products-woodbox-section" id="woodbox">
          <div
            ref={woodboxSectionRef}
            className={`products-section-heading products-heading-animate ${
              showWoodboxHeading ? "is-hidden" : ""
            }`}
          >
            <p className="products-section-label">{sectionText.woodboxLabel}</p>
            <h2>{sectionText.woodboxTitle}</h2>
          </div>

          {/* Tea: the photo, then the information below it (as the coffee cards), so nothing sits on the photo. */}
          <div className="products-woodbox-grid">
            {activeWoodbox.map((item) => (
              <Link
                key={item.id}
                to={itemPath(item)}
                state={{ fromList: true }}
                className="woodbox-product-card"
              >
                <div className="woodbox-card-photo">
                  <img src={item.image} alt={productName(item, lang)} loading="lazy" />
                  {item.isSoldOut && (
                    <span className="product-soldout-badge">
                      {SOLD_OUT_TEXT[lang]}
                    </span>
                  )}
                  {item.comingSoon && !item.isSoldOut && (
                    <span className="product-soldout-badge">
                      {COMING_SOON_TEXT[lang]}
                    </span>
                  )}
                </div>

                <div className="woodbox-card-info">
                  <h3>{item.title?.[lang]}</h3>
                  {item.price && <p className="woodbox-card-price">{item.price}</p>}
                  <p className="woodbox-card-summary">{item.summary?.[lang]}</p>
                </div>
              </Link>
            ))}
          </div>
        </section>

        )}

        <section className="oriori-services-section" id="oriori">
          <div className="oriori-heading">
            <h2>{sectionText.orioriTitle}</h2>
            <p>{sectionText.orioriIntro}</p>
          </div>

          <div className="oriori-services-grid">
            {[...listedBags, ...listedOriori].map((item) => (
              <Link
                key={item.id}
                to={itemPath(item)}
                state={{ fromList: true }}
                className={`oriori-service-card ${item.subscription ? "is-featured" : ""}`}
              >
                <img src={item.image} alt={productName(item, lang)} loading="lazy" />
                {item.comingSoon && (
                  <span className="product-soldout-badge">
                    {COMING_SOON_TEXT[lang]}
                  </span>
                )}
                {item.category === "subscription" && SUBSCRIPTIONS_PAUSED && (
                  <span className="product-soldout-badge">{loc(SUBSCRIPTIONS_PAUSED_SHORT_TEXT, lang)}</span>
                )}
                <div className="oriori-service-copy">
                  <h3>{item.title?.[lang]}</h3>
                  <p className="oriori-service-summary">{item.summary?.[lang]}</p>
                  {item.weight && <p className="product-card-weight">{loc(item.weight, lang)}</p>}
                  {item.price && <p className="product-card-price">{item.price}</p>}
                  {item.subscription && (
                    <p className="product-card-price">
                      {(COFFEE_SUBSCRIPTION.frequencyLabel[lang] || COFFEE_SUBSCRIPTION.frequencyLabel.ja)(1)} ¥{COFFEE_SUBSCRIPTION.frequencies[0].priceNumber.toLocaleString("ja-JP")}〜
                    </p>
                  )}
                </div>
              </Link>
            ))}
          </div>
        </section>

        <StoreStory lang={lang} onOpenSubscription={() => {
          const subscription = products.oriori.find((item) => item.id === "oriori-subscription");
          if (!subscription) return;
          openItem(subscription);
        }} />
      </main>

      {activeItem && (
        <div className="modal-backdrop" onClick={closeItem}>
          <div
            className="modal modal-premium"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="modal-close-safe"
              aria-label={detailText.close}
              onClick={closeItem}
            >
              {detailText.back}
            </button>

            <div className="modal-image modal-image-premium">
              {activeItem?.image && (
  <img src={activeItem.image} alt={productName(activeItem, lang)} />
)}
            </div>

            <div className="modal-copy modal-copy-premium">
              {activeItem.id === "oriori-subscription" ? (
                <CoffeeSubscriptionDetail lang={lang} />
              ) : (
                <div className="modal-copy-inner modal-copy-classic">
                  {activeItem.id === "oriori-apps" ? (
                  <>
                  <h3
                    className="modal-product-title modal-title-animate"
                    style={{ whiteSpace: "pre-line" }}
                  >
                    {loc(activeItem.modalTitle, lang) || loc(activeItem.title, lang)}
                  </h3>

                  <p className="modal-summary modal-product-summary modal-fade-up">
                    {loc(activeItem.summary, lang)}
                  </p>
                    <>
  <p className="modal-summary modal-product-summary modal-fade-up">
    {activeItem.description?.[lang] ||
      activeItem.description?.en ||
      activeItem.summary?.[lang] ||
      activeItem.summary?.en}
  </p>

  <div
    className="apps-link-list modal-fade-up"
    style={{
      marginTop: "22px",
      display: "grid",
      gap: "18px",
    }}
  >
    {(activeItem.apps || []).map((app) => (
      <div
        key={app.url}
        className="apps-link-item"
        style={{
          padding: "18px 0",
          borderTop: "1px solid rgba(255,255,255,0.12)",
        }}
      >
        <h4
          style={{
            margin: "0 0 8px",
            fontSize: "18px",
            letterSpacing: "0.02em",
            color: "rgba(255,255,255,0.9)",
          }}
        >
          {app.title?.[lang] || app.title?.en}
        </h4>

        <p
          style={{
            margin: "0 0 14px",
            fontSize: "14px",
            lineHeight: 1.8,
            color: "rgba(255,255,255,0.62)",
          }}
        >
          {app.text?.[lang] || app.text?.en}
        </p>

        <a
          href={app.url}
          target="_blank"
          rel="noreferrer"
          className="modal-cta-link"
          style={{
            display: "inline-block",
            textAlign: "center",
          }}
        >
          {app.buttonLabel?.[lang] || app.buttonLabel?.en || "Open App"}
        </a>
      </div>
    ))}
  </div>
</>
                  </>
                  ) : (
                    <div className="product-detail modal-fade-up">
                      {/* 1. What it is: name, size, price, roast and a short description of the taste. */}
                      <header className="product-detail-head">
                        {activeItem.featuredFrom && activeItem.promotion?.active && (
                          <span className="product-detail-promo">{loc(activeItem.promotion.label, lang)}</span>
                        )}
                        <h2 className="modal-product-title modal-title-animate" style={{ whiteSpace: "pre-line" }}>
                          {loc(activeItem.modalTitle, lang) || loc(activeItem.title, lang)}
                        </h2>
                        <p className="product-detail-meta">
                          {activeItem.weight && <span>{loc(activeItem.weight, lang)}</span>}
                          {activeItem.price && <span className="product-detail-price">{activeItem.price}</span>}
                          {activeItem.roast && <span className="product-detail-roast">{loc(activeItem.roast, lang)}{loc(activeItem.roastPlanned, lang)}</span>}
                        </p>
                        {loc(activeItem.summary, lang) && <p className="product-detail-lead">{loc(activeItem.summary, lang)}</p>}
                        {activeItem.flavorNotes?.[lang]?.length > 0 && (
                          <ul className="product-detail-notes" aria-label={detailText.flavor}>
                            {activeItem.flavorNotes[lang].map((note) => <li key={note}>{note}</li>)}
                          </ul>
                        )}
                        {/* 受注後焙煎 is how every coffee is made (CEO 2026-12-16): no product carries its own note about it. */}
                        {stockStatus(activeItem) === "comingSoon" && activeItem.comingSoonNotice
                          && <p className="product-detail-notice">{loc(activeItem.comingSoonNotice, lang)}</p>}
                      </header>

                      {(activeItem.category === "bag" || activeItem.category === "tea-bag") && (
                        <section className="product-detail-section">
                          <h4>{detailText.howToBrew}</h4>
                          <ol className="product-detail-steps">
                            {(activeItem.brew?.[lang] || []).map((step, i) => <li key={i}>{step}</li>)}
                          </ol>
                        </section>
                      )}

                      {/* 2. Buying. */}
                      <div className="product-detail-buy">
                      {stockStatus(activeItem) !== "comingSoon" && (
                        <div className="simple-quantity-block">
                          <p className="simple-quantity-label">
                            {detailText.quantity}
                          </p>

                          <div className="simple-quantity-control">
                            <button
                              type="button"
                              onClick={() =>
                                setSimpleQuantity((prev) => Math.max(0, prev - 1))
                              }
                            >
                              −
                            </button>

                            <input
                              type="number"
                              min="0"
                              value={simpleQuantity}
                              onChange={(e) => {
                                const value = e.target.value;

                                if (value === "") {
                                  setSimpleQuantity(0);
                                  return;
                                }

                                const next = Number(value);

                                if (Number.isNaN(next)) return;

                                setSimpleQuantity(Math.min(Math.max(0, next), maxQuantity(activeItem)));
                              }}
                            />

                            <button
                              type="button"
                              onClick={() => setSimpleQuantity((prev) => Math.min(prev + 1, maxQuantity(activeItem)))}
                            >
                              ＋
                            </button>
                          </div>
                        </div>
                      )}

                      {activeItem.promo && stockStatus(activeItem) !== "comingSoon" && (
                        <p className="product-detail-promo-note">
                          {detailText.promoNote}
                        </p>
                      )}
                      {stockStatus(activeItem) === "comingSoon" ? (
                        <button className="modal-cta-link is-disabled" disabled>
                          {comingSoonText(activeItem, lang)}
                        </button>
                      ) : stockStatus(activeItem) === "soldOut" ? (
                        <button className="modal-cta-link is-disabled" disabled>
                          {SOLD_OUT_TEXT[lang]}
                        </button>
                      ) : stockStatus(activeItem) === "checking" ? (
                        <button className="modal-cta-link is-disabled" disabled>
                          {STOCK_CHECK_TEXT[lang]}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="modal-cta-link modal-fade-up"
                          onClick={() => {
                            if (stockStatus(activeItem) === "soldOut" || stockStatus(activeItem) === "checking") return;
                            if (INVENTORY_MANAGED_SKUS.has(activeItem.id) && inventoryMode === "enabled" && (inventoryAvailability?.[activeItem.id] ?? 0) < simpleQuantity) return;
                            if (!Number.isInteger(simpleQuantity) || simpleQuantity < 1) return;
                            setItem(
                              {
                                id: activeItem.id,
                                name: activeItem.title?.[lang] || activeItem.title?.en || activeItem.title,
                                price: activeItem.priceNumber ?? 0,
                                category: activeItem.category,
                                size: activeItem.size,
                                promo: activeItem.promo === true,
                              },
                              Math.min(simpleQuantity, maxQuantity(activeItem))
                            );

                            closeItem();
                          }}
                        >
                          {detailText.addToCart}
                        </button>
                      )}
                      </div>

                      {activeItem.brewing && (
                        <section className="product-detail-section">
                          <h4>{detailText.howToBrew}</h4>
                          <div className="product-brew-grid">
                            {activeItem.brewing.hot && (
                              <div className="product-brew-card">
                                <h5>{detailText.brewHot}</h5>
                                <p>{detailText.hotAmounts(detailText.range(activeItem.brewing.hot.leafG), activeItem.brewing.hot.waterMl, detailText.range(activeItem.brewing.hot.tempC))}</p>
                                <p>{detailText.steeps(activeItem.brewing.hot.steepsSec)}</p>
                              </div>
                            )}
                            {activeItem.brewing.cold && (
                              <div className="product-brew-card">
                                <h5>{detailText.brewCold}</h5>
                                <p>{detailText.coldAmounts(detailText.range(activeItem.brewing.cold.leafG), activeItem.brewing.cold.waterL)}</p>
                                <p>{detailText.coldTime(detailText.range(activeItem.brewing.cold.hours))}</p>
                              </div>
                            )}
                          </div>
                        </section>
                      )}

                      {/* 3. The details, for those who want them. */}
                      {activeItem.category === "beans" && activeItem.roast && ROAST_LEVEL[activeItem.roast.en] !== undefined && (
                        <section className="product-detail-section">
                          <h4>{labels.roast}</h4>
                          <ol className="product-roast-scale" aria-label={labels.roast}>
                            {detailText.roastScale.map((step, i) => (
                              <li key={step} className={i === ROAST_LEVEL[activeItem.roast.en] ? "is-current" : ""} aria-current={i === ROAST_LEVEL[activeItem.roast.en] ? "true" : undefined}>{step}</li>
                            ))}
                          </ol>
                          <p className="product-detail-small">{detailText.roastGuide}</p>
                        </section>
                      )}
                      {DETAIL_FIELDS.some((field) => loc(activeItem[field], lang)) && (
                        <section className="product-detail-section">
                          <h4>{activeItem.category === "beans" ? detailText.beanDetails : activeItem.flavorBasis === "tea" ? detailText.teaDetails : detailText.productDetails}</h4>
                          {activeItem.farm && <p className="product-detail-story">{loc(activeItem.farm, lang)}</p>}
                          <dl className="product-specs product-specs-classic">
                            {DETAIL_FIELDS.map((field) => renderSpecRow(labels[field], activeItem[field]))}
                          </dl>
                          {activeItem.flavorNotes && (
                            <p className="product-detail-small">
                              {activeItem.flavorBasis === "direction" ? detailText.flavorDirection
                                : activeItem.flavorBasis === "tea" ? detailText.teaFlavorSource : detailText.flavorSource}
                            </p>
                          )}
                        </section>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <SiteFooter lang={lang} />
      <BeanConcierge lang={lang} />
    </>
  );
}