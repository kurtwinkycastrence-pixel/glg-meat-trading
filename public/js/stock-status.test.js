import assert from "node:assert/strict";
import test from "node:test";
import { getStockStatus } from "./stock-status.js";

test("classifies stock at the requested quantity boundaries", () => {
    assert.deepEqual(getStockStatus(40), { label: "Low stocks", status: "low-stock" });
    assert.deepEqual(getStockStatus(41), { label: "Moderate stocks", status: "moderate-stock" });
    assert.deepEqual(getStockStatus(74), { label: "Moderate stocks", status: "moderate-stock" });
    assert.deepEqual(getStockStatus(75), { label: "Good stocks", status: "good-stock" });
});

test("keeps zero, invalid, and untracked stock distinct", () => {
    assert.deepEqual(getStockStatus(0), { label: "Out of stock", status: "out-of-stock" });
    assert.deepEqual(getStockStatus(-1), { label: "Stock unavailable", status: "out-of-stock" });
    assert.deepEqual(getStockStatus(null), { label: "Untracked", status: "untracked" });
});
