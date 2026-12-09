import assert from "node:assert/strict";
import test from "node:test";
import { togglePasswordVisibility } from "./password-toggle.js";

test("toggles password visibility and accessible state", () => {
    const input = { type: "password" };
    const attributes = new Map();
    const button = {
        textContent: "Show",
        setAttribute(name, value) {
            attributes.set(name, value);
        }
    };

    togglePasswordVisibility(input, button);
    assert.equal(input.type, "text");
    assert.equal(button.textContent, "Hide");
    assert.equal(attributes.get("aria-label"), "Hide password");
    assert.equal(attributes.get("aria-pressed"), "true");

    togglePasswordVisibility(input, button);
    assert.equal(input.type, "password");
    assert.equal(button.textContent, "Show");
    assert.equal(attributes.get("aria-label"), "Show password");
    assert.equal(attributes.get("aria-pressed"), "false");
});
