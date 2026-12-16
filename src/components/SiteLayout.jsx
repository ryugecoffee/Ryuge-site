import { useEffect, useState } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import { useCart } from "../CartContext";
import { trackViewCart } from "../lib/analytics";
import { homePath } from "../lib/productRoutes";
import { SECTION_TEXT } from "../lib/productSeo";

// 卸売のご相談: by mail, as the footer's contact link (there is no wholesale page).
const WHOLESALE_MAIL = {
  ja: "mailto:ryugecoffee@gmail.com?subject=" + encodeURIComponent("卸売のご相談"),
  en: "mailto:ryugecoffee@gmail.com?subject=" + encodeURIComponent("Wholesale inquiry"),
  es: "mailto:ryugecoffee@gmail.com?subject=" + encodeURIComponent("Consulta mayorista"),
};
const MENU_TEXT = {
  ja: { menu: "メニュー", open: "メニューを開く", close: "メニューを閉じる", nav: "サイトのメニュー" },
  en: { menu: "Menu", open: "Open the menu", close: "Close the menu", nav: "Site menu" },
  es: { menu: "Menú", open: "Abrir el menú", close: "Cerrar el menú", nav: "Menú del sitio" },
};

export default function SiteLayout({ lang, setLang }) {
  const {
    cartItems,
    cartTotal,
    cartCount,
    removeFromCart,
    updateQuantity,
    isCartOpen,
    setIsCartOpen,
  } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  // The menu on a phone (hamburger): open on the page where it was opened, so it closes on every page change.
  const [menuOpenOn, setMenuOpenOn] = useState(null);
  const menuOpen = menuOpenOn === location.key;
  const setMenuOpen = (open) => setMenuOpenOn(open ? location.key : null);
  const s = SECTION_TEXT[lang] || SECTION_TEXT.ja;
  const m = MENU_TEXT[lang] || MENU_TEXT.ja;
  const home = homePath(lang);
  const section = (id) => `${home}#${id}`;

  useEffect(() => {
    document.body.style.overflow = isCartOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [isCartOpen]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setIsCartOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="site-shell">
      {/* White header (2026-12-16): the store's sections, the language switch and the cart; a hamburger menu on a phone. */}
      <header className={`site-header minimal-header storefront-header${menuOpen ? " is-menu-open" : ""}`}>
        <button
          type="button"
          className="header-menu-toggle"
          aria-expanded={menuOpen}
          aria-controls="site-menu"
          aria-label={menuOpen ? m.close : m.open}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <span className="header-menu-icon" aria-hidden="true"><span /><span /><span /></span>
        </button>
        <Link to={home} className="site-logo">
          Ryuge Coffee<span className="site-logo-ja" lang="ja">龍華珈琲</span>
        </Link>
        <nav id="site-menu" className="header-menu" aria-label={m.nav}>
          <Link to={section("enma")}>{s.coffee}</Link>
          <Link to={section("woodbox")}>{s.tea}</Link>
          <Link to={section("subscription")}>{s.subscription}</Link>
          <Link to="/access">{s.shop}</Link>
          <a href={WHOLESALE_MAIL[lang] || WHOLESALE_MAIL.ja}>{s.wholesale}</a>
        </nav>
        <div className="header-actions">
          <div className="lang-switch header-lang-switch">
            <button className={lang === "ja" ? "active" : ""} onClick={() => setLang("ja")} lang="ja" aria-label="日本語">JP</button>
            <button className={lang === "en" ? "active" : ""} onClick={() => setLang("en")} lang="en" aria-label="English">EN</button>
            <button className={lang === "es" ? "active" : ""} onClick={() => setLang("es")} lang="es" aria-label="Español">ES</button>
          </div>
          <nav className="site-nav store-nav" aria-label={lang === "ja" ? "ストアのメニュー" : "Store navigation"}>
            <button type="button" className="cart-indicator" onClick={() => { setIsCartOpen(true); trackViewCart(cartItems, cartTotal); }}>
              {lang === "ja" ? "カート" : lang === "es" ? "Carrito" : "Cart"}
              {cartCount > 0 && <span className="cart-count">{cartCount}</span>}
            </button>
          </nav>
        </div>
      </header>
      {menuOpen && <div className="header-menu-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />}

      {isCartOpen && (
        <div className="cart-modal-backdrop" onClick={() => setIsCartOpen(false)}>
          <div className="cart-modal" onClick={(e) => e.stopPropagation()}>
            <button className="cart-modal-close" onClick={() => setIsCartOpen(false)}>×</button>
            <p className="cart-modal-heading">
              {lang === "ja" ? "カート" : lang === "es" ? "Carrito" : "Cart"}
            </p>

            {cartItems.length === 0 ? (
              <p className="cart-empty">
                {lang === "ja" ? "カートは空です" : lang === "es" ? "El carrito está vacío" : "Your cart is empty"}
              </p>
            ) : (
              <>
                <div className="cart-dropdown-list">
                  {cartItems.map((item) => (
                    <div key={item.id} className="cart-dropdown-item">
                      <div className="cart-dropdown-info">
                        <div className="cart-item-meta">
                          <span className="cart-dropdown-title">{item.name}</span>
                          <span className="cart-dropdown-price">¥{(item.price || 0).toLocaleString()}</span>
                        </div>
                        <div className="cart-qty-controls">
                          <button type="button" className="cart-qty-button" onClick={() => updateQuantity(item.id, item.quantity - 1)}>−</button>
                          <span className="cart-dropdown-qty">{item.quantity}</span>
                          <button type="button" className="cart-qty-button" onClick={() => updateQuantity(item.id, item.quantity + 1)}>＋</button>
                        </div>
                      </div>
                      <button type="button" className="cart-remove-button" onClick={() => removeFromCart(item.id)}>×</button>
                    </div>
                  ))}
                </div>

                <div className="cart-modal-footer">
                  <div className="cart-total-row">
                    <span>{lang === "ja" ? "合計" : "Total"}</span>
                    <span className="cart-total-amount">¥{cartTotal.toLocaleString()}</span>
                  </div>
                  <p className="cart-total-note">
                    {lang === "ja" ? "税込価格。送料は決済画面で計算します（1回のご注文につき1回。コーヒー豆1〜2袋は全国一律250円、3袋以上は本州・四国250円／北海道・九州500円／沖縄550円）。" : lang === "es" ? "Precios con impuestos incluidos. El envío se calcula en el pago (una vez por pedido; 1–2 bolsas de café ¥250 a todo Japón; 3 o más: ¥250 / ¥500 Hokkaido y Kyushu / ¥550 Okinawa)." : "Prices include tax. Shipping is calculated at checkout (once per order; 1–2 bags of beans ¥250 anywhere in Japan; 3+: ¥250, Hokkaido/Kyushu ¥500, Okinawa ¥550)."}
                  </p>

                  <p className="cart-total-note">
                    {lang === "ja" ? "カートは最後の操作から30分保存されます（在庫の確保ではありません。在庫はお支払いの手続きの際に確認します）。" : lang === "es" ? "El carrito se guarda 30 minutos desde tu último cambio (no reserva existencias; se comprueban al pagar)." : "Your cart is kept for 30 minutes after your last change (this does not reserve stock; stock is checked when you pay)."}
                  </p>

                  <button className="cart-checkout-button" onClick={() => { setIsCartOpen(false); navigate("/checkout"); }}>
                    {lang === "ja" ? "決済へ進む" : lang === "es" ? "Ir al pago" : "Proceed to Checkout"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <Outlet />
    </div>
  );
}
