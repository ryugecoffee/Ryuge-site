import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { isStorePath } from "../lib/productRoutes";

export default function ScrollToTop() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);

  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    // Opening or closing a product panel, or switching the store page's language, stays where the customer is on the
    // store page (each product has its own address since 2026-12-16).
    if (from !== pathname && isStorePath(from) && isStorePath(pathname)) return;
    window.scrollTo({
      top: 0,
      left: 0,
      behavior: "auto",
    });
  }, [pathname]);

  return null;
}
