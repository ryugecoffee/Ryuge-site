import { useEffect, useState } from "react";
import { PAYMENT_API_BASE } from "./lib/paymentEnv";
import { Routes, Route, useLocation, useNavigate } from "react-router-dom";
import SiteLayout from "./components/SiteLayout";
import CartExpiryNotice from "./components/CartExpiryNotice";
import LegalNotice from "./pages/LegalNotice";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import Terms from "./pages/Terms";
import ProductsPage from "./pages/ProductsPage";
import CheckoutPage from "./pages/CheckoutPage";
import CheckoutCompletePage from "./pages/CheckoutCompletePage";
import ShippingPage from "./pages/ShippingPage";
import RefundPolicy from "./pages/RefundPolicy";
import { Analytics } from "@vercel/analytics/react";
import AccessSection from "./pages/AccessSection";
import SubscriptionApplyPage from "./pages/SubscriptionApplyPage";
import SubscriptionManagePage from "./pages/SubscriptionManagePage";
import SubscriptionShippingAdminPage from "./pages/SubscriptionShippingAdminPage";
import AdminConnectPage from "./pages/AdminConnectPage";
import { pageview } from "./lib/analytics";
import { updatePageMeta } from "./lib/seo";
import { prefixLang, isStorePath, localizedPath, BOT_PATTERN } from "./lib/productRoutes";

import ScrollToTop from "./components/ScrollToTop";

const BANNER_TEXT = {
  ja: "国内送料：コーヒー豆1〜2袋は全国一律 ¥250（レターパックライト）・3袋以上は本州・四国 ¥250／北海道・九州 ¥500／沖縄 ¥550 ・ 定期便は全国一律・送料込み",
  en: "Shipping in Japan: 1–2 bags of beans ¥250 anywhere (Letter Pack Light) · 3+ bags Honshu/Shikoku ¥250 / Hokkaido/Kyushu ¥500 / Okinawa ¥550 · Subscriptions: shipping included",
  es: "Envío en Japón: 1–2 bolsas de café ¥250 a todo Japón (Letter Pack Light) · 3+ bolsas Honshu/Shikoku ¥250 / Hokkaido/Kyushu ¥500 / Okinawa ¥550 · Suscripciones: envío incluido",
};

const BANNER_KEY = "shipping-banner-closed-at";
const BANNER_TTL = 24 * 60 * 60 * 1000;

// Render の無料プランはアイドル時にスリープするため、
// 訪問直後にウォームアップ ping を送り、決済時のコールドスタート待ちを防ぐ
const BACKEND_URL = PAYMENT_API_BASE; // live server only in production builds (see lib/paymentEnv)
let lastWarmupAt = 0;
function warmupBackend() {
  const now = Date.now();
  if (now - lastWarmupAt < 5 * 60 * 1000) return; // 5分以内の再送はスキップ
  lastWarmupAt = now;
  fetch(BACKEND_URL + "/", { method: "GET" }).catch(() => {});
}

function ShippingBanner({ lang }) {
  const [visible, setVisible] = useState(() => {
    const ts = localStorage.getItem(BANNER_KEY);
    if (!ts) return true;
    return Date.now() - Number(ts) > BANNER_TTL;
  });
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => setFading(true), 5000);
    return () => clearTimeout(t);
  }, [visible]);

  useEffect(() => {
    if (!fading) return;
    const t = setTimeout(() => {
      setVisible(false);
      localStorage.setItem(BANNER_KEY, String(Date.now()));
    }, 600);
    return () => clearTimeout(t);
  }, [fading]);

  const close = () => setFading(true);

  if (!visible) return null;

  return (
    <div className={`shipping-banner${fading ? " shipping-banner--fading" : ""}`}>
      <span className="shipping-banner-text">{BANNER_TEXT[lang] || BANNER_TEXT.ja}</span>
      <button className="shipping-banner-close" onClick={close} aria-label="close">×</button>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const isAdmin = location.pathname === "/admin" || location.pathname.startsWith("/admin/");

  const navigate = useNavigate();
  const [lang, setLangState] = useState(() => {
    // /en/… and /es/… name their language (product pages and the store page, 2026-12-16).
    const fromPath = prefixLang(location.pathname);
    if (fromPath) return fromPath;
    // Crawlers read the Japanese addresses in Japanese (the address's language), whatever their browser says.
    if (BOT_PATTERN.test(navigator.userAgent || "")) return "ja";
    const saved = localStorage.getItem("site-lang");
    if (saved) return saved;
    // 初回訪問時はブラウザ言語で自動判定(お土産で豆を受け取った海外の方向け)
    const nav = (navigator.language || "").toLowerCase();
    if (nav.startsWith("es")) return "es";
    if (nav.startsWith("en")) return "en";
    return "ja";
  });

  // An address with a language (/en, /es/products/…) shows that language, also when reached by the back button.
  const pathLang = prefixLang(location.pathname);
  useEffect(() => {
    if (pathLang) setLangState(pathLang);
  }, [pathLang]);

  // The language switch: on the store page and product pages, the same page's address in that language; elsewhere,
  // the same address.
  const setLang = (next) => {
    setLangState(next);
    if (isStorePath(location.pathname)) {
      const target = localizedPath(location.pathname, next);
      if (target !== location.pathname) navigate(target + location.search + location.hash, { replace: true, state: location.state });
    }
  };

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // location.key: a new page view; the head (title, canonical, structured data) follows the address.
  useEffect(() => {
    pageview(location.pathname + location.search);
    updatePageMeta(location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, location.pathname]);

  // サイト訪問時 + チェックアウト突入時にバックエンドを起こしておく
  useEffect(() => {
    warmupBackend();
  }, []);
  useEffect(() => {
    if (location.pathname.startsWith("/checkout") || isStorePath(location.pathname)) {
      warmupBackend();
    }
  }, [location.pathname]);

  useEffect(() => {
    localStorage.setItem("site-lang", lang);
  }, [lang]);

  return (
    <>
      <ScrollToTop />
        {!isAdmin && <ShippingBanner lang={lang} />}
        {!isAdmin && <CartExpiryNotice lang={lang} />}

        <Routes>
          <Route element={<SiteLayout lang={lang} setLang={setLang} />}>
            {/* The top page is the store: / and /products show the same page (/products stays for links, QR codes
                (/qr, /visit) and #enma / #oriori anchors). */}
            <Route path="/" element={<ProductsPage lang={lang} />} />
            <Route path="/products" element={<ProductsPage lang={lang} />} />
            {/* Each product's own address (its panel opened over the store page), and the store page in English and
                Spanish (2026-12-16, src/lib/productRoutes.js). */}
            <Route path="/products/:slug" element={<ProductsPage lang={lang} />} />
            <Route path="/en" element={<ProductsPage lang={lang} />} />
            <Route path="/es" element={<ProductsPage lang={lang} />} />
            <Route path="/en/products" element={<ProductsPage lang={lang} />} />
            <Route path="/es/products" element={<ProductsPage lang={lang} />} />
            <Route path="/en/products/:slug" element={<ProductsPage lang={lang} />} />
            <Route path="/es/products/:slug" element={<ProductsPage lang={lang} />} />
            <Route path="/privacy" element={<PrivacyPolicy lang={lang} />} />
            <Route path="/terms" element={<Terms lang={lang} />} />
            <Route path="/shipping" element={<ShippingPage lang={lang} />} />
            <Route path="/legal" element={<LegalNotice lang={lang} />} />
            <Route path="/refund" element={<RefundPolicy lang={lang} />} />
            <Route path="/access" element={<AccessSection lang={lang} />} />
            {/* 珈琲の定期便 (Japanese only, not linked while sign-ups are paused; noindex) */}
            <Route path="/subscription/apply" element={<SubscriptionApplyPage />} />
            <Route path="/subscription/manage" element={<SubscriptionManagePage />} />
          </Route>
          {/* 管理画面（店舗スタッフのログインで保護、検索対象外）: its own full-width page without the shop's header and
              banners (2026-12-04). /admin is the address; the earlier ones keep working (sign-in links, bookmarks). */}
          <Route path="/admin" element={<SubscriptionShippingAdminPage />} />
          {/* ChatGPT との接続の許可 (server/mcp-oauth.js, 2026-12-04). */}
          <Route path="/admin/connect" element={<AdminConnectPage />} />
          <Route path="/admin/shipping" element={<SubscriptionShippingAdminPage />} />
          <Route path="/admin/subscription-shipping" element={<SubscriptionShippingAdminPage />} />

          <Route path="/checkout" element={<CheckoutPage lang={lang} />} />
          <Route path="/checkout/complete" element={<CheckoutCompletePage />} />
        </Routes>

        <Analytics />
    </>
  );
}
