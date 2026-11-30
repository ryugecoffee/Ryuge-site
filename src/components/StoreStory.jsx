// The store page's lower half (below the products): 珈琲の定期便, 龍華珈琲 (the story and photographs of the former
// top page), the shop in Kamakura, and a link to 株式会社龍華's corporate site. Display only: buying happens in the
// product panels of ProductsPage, and the subscription opens the same panel as its card (onOpenSubscription).
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { ACCESS_TEXT, MAP_URL, routes, hours } from "../lib/storeAccess";
import { COFFEE_SUBSCRIPTION, SUBSCRIPTIONS_PAUSED, SUBSCRIPTIONS_PAUSED_SHORT_TEXT, loc } from "../productData";
import { CORPORATE_SITE_URL, INSTAGRAM_URL } from "../lib/siteLinks";

const TEXT = {
  ja: {
    subscriptionLabel: "Subscription",
    subscriptionMore: "定期便について見る",
    subscriptionManage: "ご契約中の方：定期便の管理",
    aboutLabel: "About",
    storyLabel: "物語",
    storyTitle: "鎌倉・円応寺",
    storyText: "閻魔の前に立つときに生まれる静かな緊張と余白。その感覚を、一杯に",
    presenceLabel: "佇まい",
    presenceTitle: "静けさが、\n存在感になる",
    presenceText: "派手な演出ではなく、静かに視線を止める存在、\n商品だけでなくその周辺に漂う空気まで",
    dailyLead: "鎌倉から届く、一杯",
    dailyTitle: "静けさを、日常へ",
    verticalTitle: "桃李成蹊",
    verticalText: "静かに積み重ねたものは、\nやがて人を導く。",
    storeLabel: "Shop",
    storeTitle: "鎌倉・円応寺の龍華珈琲",
    storeAccessMore: "アクセスの詳細",
    instagram: "営業日は Instagram で",
    companyLabel: "運営会社",
    company: "株式会社龍華",
    companyLink: "コーポレートサイト",
  },
  en: {
    subscriptionLabel: "Subscription",
    subscriptionMore: "About the subscription",
    subscriptionManage: "Subscribers: manage your subscription",
    aboutLabel: "About",
    storyLabel: "Story",
    storyTitle: "Kamakura · Ennoji, temple",
    storyText: "A quiet tension and a pause that arise when standing before Enma. That sensation, within a cup.",
    presenceLabel: "Presence",
    presenceTitle: "Stillness becomes presence.",
    presenceText: "Not a striking performance, but a presence that quietly draws the gaze. Not only the product itself, but even the air surrounding it.",
    dailyLead: "A cup from Kamakura",
    dailyTitle: "From stillness into everyday life",
    verticalTitle: "桃李成蹊",
    verticalText: "What is quietly cultivated will, in time, guide others.",
    storeLabel: "Shop",
    storeTitle: "Ryuge Coffee at Ennoji, Kamakura",
    storeAccessMore: "Access details",
    instagram: "Opening days on Instagram",
    companyLabel: "Operated by",
    company: "Kabushikigaisha Ryuge",
    companyLink: "Corporate site",
  },
  es: {
    subscriptionLabel: "Suscripción",
    subscriptionMore: "Sobre la suscripción",
    subscriptionManage: "Suscriptores: gestionar la suscripción",
    aboutLabel: "Sobre Ryuge",
    storyLabel: "Historia",
    storyTitle: "Kamakura · Ennoji, templo",
    storyText: "Una tensión silenciosa y una pausa que nacen al estar frente a Enma. Esa sensación, dentro de una taza.",
    presenceLabel: "Presencia",
    presenceTitle: "La quietud se convierte en presencia.",
    presenceText: "No una actuación llamativa, sino una presencia que atrae la mirada en silencio. No solo el producto, sino incluso el aire que lo rodea.",
    dailyLead: "Una taza desde Kamakura",
    dailyTitle: "La quietud, hacia la vida cotidiana",
    verticalTitle: "桃李成蹊",
    verticalText: "Lo que se cultiva en silencio, con el tiempo, guía a los demás.",
    storeLabel: "Tienda",
    storeTitle: "Ryuge Coffee en Ennoji, Kamakura",
    storeAccessMore: "Cómo llegar",
    instagram: "Días de apertura en Instagram",
    companyLabel: "Empresa operadora",
    company: "Kabushikigaisha Ryuge",
    companyLink: "Sitio corporativo",
  },
};

// The fade-in of the former top page, for this part of the page only.
function useReveal(rootRef) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") {
      root?.querySelectorAll(".reveal").forEach((el) => el.classList.add("is-visible"));
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => entries.forEach((entry) => entry.isIntersecting && entry.target.classList.add("is-visible")),
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
    );
    root.querySelectorAll(".reveal").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [rootRef]);
}

export default function StoreStory({ lang, onOpenSubscription }) {
  const t = TEXT[lang] || TEXT.ja;
  const a = ACCESS_TEXT[lang] || ACCESS_TEXT.ja;
  const rootRef = useRef(null);
  useReveal(rootRef);
  const firstFrequency = COFFEE_SUBSCRIPTION.frequencies[0];
  const frequencyLabel = COFFEE_SUBSCRIPTION.frequencyLabel[lang] || COFFEE_SUBSCRIPTION.frequencyLabel.ja;

  return (
    <div className="store-story" ref={rootRef}>
      {/* 珈琲の定期便: opens the same panel (and the same sign-up) as its card in 折々. */}
      <section className="store-subscription" id="subscription" aria-labelledby="store-subscription-title">
        <button type="button" className="store-subscription-photo reveal" onClick={onOpenSubscription} aria-label={loc(COFFEE_SUBSCRIPTION.name, lang)}>
          <img src="/images/oriori-1.jpg" alt="" loading="lazy" />
          {SUBSCRIPTIONS_PAUSED && <span className="product-soldout-badge">{loc(SUBSCRIPTIONS_PAUSED_SHORT_TEXT, lang)}</span>}
        </button>
        <div className="store-subscription-copy reveal delay-1">
          <p className="store-label">{t.subscriptionLabel}</p>
          <h2 id="store-subscription-title">{loc(COFFEE_SUBSCRIPTION.name, lang)}</h2>
          <p className="store-subscription-lead">{loc(COFFEE_SUBSCRIPTION.cardSummary, lang)}</p>
          <p className="store-subscription-meta">
            {loc(COFFEE_SUBSCRIPTION.perDelivery, lang)}
            <span>{frequencyLabel(1)} ¥{firstFrequency.priceNumber.toLocaleString("ja-JP")}〜</span>
          </p>
          <button type="button" className="store-button" onClick={onOpenSubscription}>{t.subscriptionMore}</button>
          <Link className="store-text-link" to="/subscription/manage">{t.subscriptionManage}</Link>
        </div>
      </section>

      {/* 龍華珈琲: the words and photographs of the former top page. */}
      <section className="store-about" id="about" aria-label={t.aboutLabel}>
        <div className="store-about-grid">
          <div className="store-about-main reveal">
            <img src="/images/atmosphere-1.jpg" alt="" loading="lazy" />
          </div>
          <div className="store-about-side">
            <div className="store-about-copy reveal delay-1">
              <p className="store-label">{t.storyLabel}</p>
              <h2>{t.storyTitle}</h2>
              <p>{t.storyText}</p>
            </div>
            <div className="store-about-copy reveal delay-2">
              <p className="store-label">{t.presenceLabel}</p>
              <h2 style={{ whiteSpace: "pre-line" }}>{t.presenceTitle}</h2>
              <p style={{ whiteSpace: "pre-line" }}>{t.presenceText}</p>
            </div>
            <div className="store-about-sub reveal delay-2">
              <img src="/images/atmosphere-2.jpg" alt="" loading="lazy" />
            </div>
          </div>
        </div>

        <div className="store-daily reveal">
          <img src="/images/products-hero.jpg" alt="" loading="lazy" />
          <div className="store-daily-copy">
            <p>{t.dailyLead}</p>
            <h2>{t.dailyTitle}</h2>
          </div>
        </div>

        <div className="store-vertical">
          <div className="store-vertical-image reveal">
            <img src="/images/vertical-test.jpg" alt="" loading="lazy" />
          </div>
          <div className="vertical-space">
            <div className="vertical-copy reveal delay-1">
              <h2 className="vertical-title" aria-label={t.verticalTitle}>
                {t.verticalTitle.split("").map((char, index) => (
                  <span key={`${char}-${index}`} className={`vertical-char vertical-char-${index + 1}`}>{char}</span>
                ))}
              </h2>
              <p className="vertical-text">{t.verticalText}</p>
            </div>
          </div>
        </div>
      </section>

      {/* The shop at Ennoji. The full directions stay on /access. */}
      <section className="store-shop" id="shop" aria-labelledby="store-shop-title">
        <div className="store-shop-photo reveal">
          <img src="/images/atmosphere-3.jpg" alt="" loading="lazy" />
        </div>
        <div className="store-shop-info reveal delay-1">
          <p className="store-label">{t.storeLabel}</p>
          <h2 id="store-shop-title">{t.storeTitle}</h2>
          <dl className="store-shop-list">
            <div>
              <dt>{a.addrLabel}</dt>
              <dd>{a.addr.join(" ")}</dd>
            </div>
            <div>
              <dt>{a.hoursLabel}</dt>
              <dd>
                {hours(a).map((h) => (
                  <span key={h.season}>{h.season} <b>{h.time}</b></span>
                ))}
                <small>{a.irregular}</small>
              </dd>
            </div>
            <div>
              <dt>{a.accessLabel}</dt>
              <dd>
                {routes(a).map((r) => (
                  <span key={r.name}>{r.name} <i>{r.time}</i></span>
                ))}
              </dd>
            </div>
          </dl>
          <div className="store-shop-links">
            <Link className="store-text-link" to="/access">{t.storeAccessMore}</Link>
            <a className="store-text-link" href={MAP_URL} target="_blank" rel="noreferrer">{a.mapLink.replace(/\s*→$/, "")}</a>
            <a className="store-text-link" href={INSTAGRAM_URL} target="_blank" rel="noreferrer">{t.instagram}</a>
          </div>
        </div>
      </section>

      {/* 株式会社龍華: the corporate site has its own address; the shop only links to it. */}
      <section className="store-company" aria-label={t.companyLabel}>
        <p className="store-label">{t.companyLabel}</p>
        <p className="store-company-name">{t.company}</p>
        <a className="store-text-link" href={CORPORATE_SITE_URL} target="_blank" rel="noopener">{t.companyLink}</a>
      </section>
    </div>
  );
}
