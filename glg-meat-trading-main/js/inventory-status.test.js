import test from "node:test";
import assert from "node:assert/strict";
import { getInventoryStatus } from "./inventory-status.js";

test("classifies stock levels and untracked products", () => {
    assert.equal(getInventoryStatus(null).label, "Not tracked");
    assert.equal(getInventoryStatus(0).label, "No Stock");
    assert.equal(getInventoryStatus(0.5).label, "Low Stock");
    assert.equal(getInventoryStatus(5).label, "Low Stock");
    assert.equal(getInventoryStatus(5.1).label, "Moderate Stock");
    assert.equal(getInventoryStatus(15).label, "Moderate Stock");
    assert.equal(getInventoryStatus(15.1).label, "Good Stock");
});

test("rejects invalid stock quantities", () => {
    assert.throws(() => getInventoryStatus(-1), /non-negative number/);
    assert.throws(() => getInventoryStatus("5"), /non-negative number/);
    assert.throws(() => getInventoryStatus(Number.NaN), /non-negative number/);
});
