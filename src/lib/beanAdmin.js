// The bean tabs' shared load and error wording (src/components/admin/BeanPanels.jsx).
import { useCallback, useEffect, useState } from "react";
import { errorText } from "./subscriptionShippingAdmin";
import { BEAN_ERROR_TEXT, beanApi } from "./shopAdmin";

export const beanError = (code) => BEAN_ERROR_TEXT[code] || errorText(code);

// The overview (grams per bean, bags on sale with their reservations), loaded once for all bean tabs.
export function useBeanOverview(onSignedOut) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => beanApi.overview().then((r) => {
    if (r.status === 200) { setData(r.body); setMessage(""); return; }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setMessage(beanError(r.body.error));
  }), [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  return { data, message, load };
}

