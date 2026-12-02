"use strict";

// Roasts the CEO reported before the ledger existed, approved in the pull request that adds the ledger and applied once by
// the payment server after the deploy (the same pattern as the approved stock moves, server/product-transfers.js).
// Each entry goes through the normal roast record (server/bean-stock.js recordRoast): one transaction, a fixed request id
// (a restart, a second instance or a later deploy changes nothing: answered "already applied"), and the duplicate check
// (if the same roast was already recorded another way, e.g. reported through ChatGPT first, it is refused and skipped).
// Nothing here touches the bags on sale: all of it is roasted beans for the shop.
const beans = require("./bean-stock");

const APPROVED_ROASTS = Object.freeze([
  Object.freeze({
    id: "2026-12-02-ethiopia-jimma-240-200",
    roast: Object.freeze({ beanId: "ethiopia-jimma", date: "2026-12-02", greenG: 240, roastedG: 200, storeG: 200, onlineG: 0,
      note: "CEO報告 2026-12-02：エチオピア ジンマ 生豆240g→焙煎後200g（減量40g・16.67%）、全量店舗用、オンライン販売用への追加0g" }),
  }),
]);

// beanApprovedRecords/{id}: the entry is settled (recorded, or skipped because it was already recorded another way) and is
// never looked at again, even if that other record is voided later (voiding it is the CEO's own correction).
const DONE = "beanApprovedRecords";

async function applyApprovedRoasts(db, { entries = APPROVED_ROASTS, now = Date.now() } = {}) {
  const results = [];
  for (const e of entries) {
    const doneRef = db.collection(DONE).doc(e.id);
    if ((await doneRef.get()).exists) { results.push({ id: e.id, applied: false, reason: "SETTLED" }); continue; }
    let result;
    try {
      const r = await beans.recordRoast(db, e.roast, { requestId: `approved-roast-${e.id}`, actor: `approved:${e.id}`.slice(0, 69), channel: "approved-record",
        now, maxAgeDays: 3660 });
      result = { id: e.id, applied: r.applied, roastId: r.roastId };
    } catch (error) {
      if (!(error instanceof beans.BeanStockError && error.code === "DUPLICATE_SUSPECTED")) throw error;
      result = { id: e.id, applied: false, reason: "ALREADY_RECORDED", roastId: error.detail?.roastId || null };
    }
    await doneRef.set({ ...result, at: new Date(now) });
    results.push(result);
  }
  return results;
}

module.exports = { APPROVED_ROASTS, DONE, applyApprovedRoasts };
