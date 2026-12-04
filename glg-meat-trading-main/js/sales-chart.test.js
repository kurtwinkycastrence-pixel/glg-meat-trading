import test from "node:test";
import assert from "node:assert/strict";
import { buildDailySalesSeries, buildSalesSeries, summarizeOrderItems } from "./sales-chart.js";

test("builds a seven-day order-value series and ignores older orders", () => {
    const today = new Date(2026, 11, 3, 12);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const olderThanWeek = new Date(today);
    olderThanWeek.setDate(today.getDate() - 7);
    const series = buildDailySalesSeries([
        { createdAt: today.toISOString(), totalAmount: 1200 },
        { createdAt: today.toISOString(), totalAmount: 300 },
        { createdAt: today.toISOString(), totalAmount: 9000, status: "Cancelled" },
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

test("builds weekly and monthly order-value series", () => {
    const today = new Date(2026, 11, 3, 12);
    const seriesFor = date => ({ createdAt: date.toISOString(), totalAmount: 100 });
    const weekly = buildSalesSeries([
        seriesFor(new Date(2026, 11, 3, 12)),
        seriesFor(new Date(2026, 11, 1, 12)),
        seriesFor(new Date(2026, 10, 25, 12)),
        seriesFor(new Date(2026, 10, 25, 12))
    ], "weekly", today);
    const monthly = buildSalesSeries([
        seriesFor(new Date(2026, 11, 3, 12)),
        seriesFor(new Date(2026, 10, 25, 12)),
        seriesFor(new Date(2026, 10, 25, 12)),
        seriesFor(new Date(2026, 4, 25, 12))
    ], "monthly", today);

    assert.equal(weekly.length, 7);
    assert.deepEqual(weekly.map(item => item.total), [0, 0, 0, 0, 0, 200, 200]);
    assert.equal(monthly.length, 6);
    assert.deepEqual(monthly.map(item => item.total), [0, 0, 0, 0, 200, 100]);
    assert.throws(() => buildSalesSeries([], "yearly", today), /daily, weekly, or monthly/);
});

test("summarizes ordered quantities by product name", () => {
    const summary = summarizeOrderItems([
        { items: [{ name: "Ribeye", qty: 2 }, { name: "Salmon", qty: 1 }] },
        { items: [{ name: "Ribeye", qty: 3 }] },
        { status: "Cancelled", items: [{ name: "Cancelled Ribeye", qty: 20 }] },
        { orderType: "Quick Inquiry", items: [{ name: "Inquiry: bulk price", qty: 1 }] }
    ]);

    assert.equal(summary.totalItems, 6);
    assert.deepEqual(summary.products, [
        { name: "Ribeye", quantity: 5 },
        { name: "Salmon", quantity: 1 }
    ]);
});

test("rejects item summaries with missing names or invalid quantities", () => {
    assert.throws(() => summarizeOrderItems([{ items: [{ name: "", qty: 1 }] }]), /name and positive quantity/);
    assert.throws(() => summarizeOrderItems([{ items: [{ name: "Ribeye", qty: 0 }] }]), /name and positive quantity/);
});
