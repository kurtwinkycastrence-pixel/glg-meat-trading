import test from "node:test";
import assert from "node:assert/strict";
import { buildDailySalesSeries } from "./sales-chart.js";

test("builds a seven-day order-value series and ignores older orders", () => {
    const today = new Date(2026, 11, 3, 12);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const olderThanWeek = new Date(today);
    olderThanWeek.setDate(today.getDate() - 7);
    const series = buildDailySalesSeries([
        { createdAt: today.toISOString(), totalAmount: 1200 },
        { createdAt: today.toISOString(), totalAmount: 300 },
        { createdAt: yesterday.toISOString(), totalAmount: 450 },
        { createdAt: olderThanWeek.toISOString(), totalAmount: 9999 }
    ], today);

    assert.equal(series.length, 7);
    assert.equal(series[5].total, 450);
    assert.equal(series[6].total, 1500);
    assert.equal(series.slice(0, 5).reduce((sum, day) => sum + day.total, 0), 0);
});

test("rejects orders without valid dates or totals", () => {
    assert.throws(() => buildDailySalesSeries([{ createdAt: "invalid", totalAmount: 20 }]), /valid date/);
    assert.throws(() => buildDailySalesSeries([{ createdAt: "2026-12-03", totalAmount: -1 }]), /valid date/);
});
