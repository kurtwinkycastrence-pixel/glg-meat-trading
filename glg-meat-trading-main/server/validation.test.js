import test from "node:test";
import assert from "node:assert/strict";
import { defaultSiteContent } from "../js/site-content.js";
import {
    validateInquiry,
    validateIdempotencyKey,
    validateFulfillmentHandoff,
    validateLalamoveBookingUrl,
    validateOrder,
    validatePaymentRejection,
    validatePaymentSubmission,
    validateProducts,
    validateSiteContent
} from "./validation.js";

test("validates and normalizes storefront products", () => {
    const [product] = validateProducts([defaultSiteContent.products[0]]);
    assert.equal(product.name, "Saikoro Wagyu");
    assert.equal(product.category, "wagyu");
    assert.equal(product.price, 850);
    assert.equal(product.wholesalePrice, 775);
    assert.equal(product.desc, defaultSiteContent.products[0].desc);
    assert.equal(product.stockQuantity, null);
    assert.equal(validateProducts([{ ...defaultSiteContent.products[0], stockQuantity: 12 }])[0].stockQuantity, 12);
    assert.throws(() => validateProducts([
        { ...defaultSiteContent.products[0], stockQuantity: 12.5 }
    ]), /invalid fields/);
    assert.equal(validateProducts([defaultSiteContent.products[2]])[0].wholesalePrice, 300);
    assert.throws(() => validateProducts([{
        ...defaultSiteContent.products[2],
        wholesalePrice: -1
    }]), /price/);
});

test("includes the updated catalog with separate cut-count options and sausage pricing", () => {
    const products = defaultSiteContent.products;
    assert.equal(products.length, 35);
    assert.ok(products.some(product => product.price === 0));
    assert.deepEqual(
        products.filter(product => ["Hungarian Cheese", "Hungarian Spicy"].includes(product.name))
            .map(product => [product.price, product.wholesalePrice, product.unit]),
        [[350, 300, "1 kg"], [350, 300, "1 kg"]]
    );
    assert.deepEqual(
        products.filter(product => ["German Paprika", "Breakfast Sausage", "Chessy Schublig"].includes(product.name))
            .map(product => [product.name, product.price, product.wholesalePrice]),
        [
            ["German Paprika", 325, 275],
            ["Breakfast Sausage", 325, 275],
            ["Chessy Schublig", 325, 275]
        ]
    );
    assert.deepEqual(
        products.filter(product => product.name === "Japanese Sausage").map(product => [product.price, product.wholesalePrice]),
        [[300, 250]]
    );
    assert.deepEqual(
        products.filter(product => ["Saikoro Wagyu", "Kuchidoke"].includes(product.name))
            .map(product => [product.name, product.price, product.wholesalePrice]),
        [["Saikoro Wagyu", 850, 775], ["Kuchidoke", 825, 750]]
    );
    assert.deepEqual(
            products.filter(product => product.name.startsWith("Porterhouse")).map(product => [product.price, product.wholesalePrice]),
            [[600, 550], [600, 550], [600, 550], [600, 550]]
    );
    assert.deepEqual(
            products.filter(product => product.name.startsWith("T-Bone")).map(product => [product.price, product.wholesalePrice]),
            [[525, 575], [525, 575], [525, 575], [525, 575]]
    );
    assert.deepEqual(
            products.filter(product => ["Shortloin", "Beef Scrap", "Tuna Belly", "Tuna Panga", "Salmon Fillet", "Salmon Belly", "Salmon Crazycut"].includes(product.name))
                .map(product => [product.name, product.price, product.wholesalePrice]),
            [
                ["Shortloin", 0, 550],
                ["Beef Scrap", 300, 350],
                ["Tuna Belly", 650, 550],
                ["Tuna Panga", 550, 450],
                ["Salmon Fillet", 1100, 980],
                ["Salmon Belly", 550, 450],
                ["Salmon Crazycut", 550, 450]
            ]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Mondelli Ribeye")).map(product => product.unit),
        ["2 cuts", "3 cuts", "4 cuts", "5 cuts"]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Mondelli Ribeye")).map(product => [product.price, product.wholesalePrice]),
        [[1050, 980], [1050, 980], [1050, 980], [1050, 980]]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Butteraged Ribeye")).map(product => [product.price, product.wholesalePrice]),
        [[1150, 1080], [1150, 1080], [1150, 1080], [1150, 1080]]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Meltique Ribeye")).map(product => [product.price, product.wholesalePrice]),
        [[1000, 900], [1000, 900], [1000, 900]]
    );
    assert.deepEqual(
        products.filter(product => product.name === "Flatiron").map(product => [product.price, product.wholesalePrice]),
        [[975, 875]]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Meltique Ribeye")).map(product => product.unit),
        ["2 cuts", "3 cuts", "4 cuts"]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("T-Bone")).map(product => product.unit),
        ["2 cuts", "3 cuts", "4 cuts", "5 cuts"]
    );
    assert.deepEqual(
        products.filter(product => product.name.startsWith("Porterhouse")).map(product => product.unit),
        ["2 cuts", "3 cuts", "4 cuts", "5 cuts"]
    );
});

test("uses the supplied WhatsApp number in international format", () => {
    assert.equal(defaultSiteContent.whatsAppNumber, "63931331813");
    assert.match(defaultSiteContent.phoneValue, /\+63 931331813/);
    assert.doesNotThrow(() => validateSiteContent(defaultSiteContent));
});

test("rejects categories outside the updated product groups", () => {
    assert.throws(() => validateProducts([
        { ...defaultSiteContent.products[0], category: "other" }
    ]), /invalid fields/);
});

test("rejects invalid stock quantities", () => {
    assert.throws(() => validateProducts([
        { ...defaultSiteContent.products[0], stockQuantity: -1 }
    ]), /invalid fields/);
});

test("rejects duplicated product IDs", () => {
    assert.throws(() => validateProducts([
        defaultSiteContent.products[0],
        defaultSiteContent.products[0]
    ]), /invalid fields/);
});

test("validates required storefront copy and WhatsApp number", () => {
    const result = validateSiteContent(defaultSiteContent);
    assert.equal(result.content.brandName, defaultSiteContent.brandName);
    assert.equal(result.products.length, defaultSiteContent.products.length);
    assert.throws(() => validateSiteContent({
        ...defaultSiteContent,
        whatsAppNumber: "not-a-phone"
    }), /WhatsApp number/);
});

test("normalizes valid orders and rejects invalid quantities", () => {
    const order = validateOrder({
        customerName: "  Customer  ",
        customerPhone: " 09123456789 ",
        orderType: "Retail",
        deliveryMethod: "Lalamove",
        paymentMethod: "GCash",
        items: [{ id: 1, quantity: 2 }]
    });
    assert.equal(order.customerName, "Customer");
    assert.equal(order.deliveryMethod, "Lalamove");
    assert.equal(order.paymentMethod, "GCash");
    assert.deepEqual(order.items, [{ id: 1, quantity: 2 }]);
    assert.equal(validateOrder({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        items: [{ id: 1, quantity: 1 }]
    }).deliveryMethod, "Pickup");
    assert.throws(() => validateOrder({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        items: [{ id: 1, quantity: 0 }]
    }), /valid product ID and quantity/);
    assert.throws(() => validateOrder({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        paymentMethod: "Crypto",
        items: [{ id: 1, quantity: 1 }]
    }), /valid item/);
    assert.throws(() => validateOrder({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        deliveryMethod: "Courier",
        items: [{ id: 1, quantity: 1 }]
    }), /valid item/);
    assert.throws(() => validateOrder({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        deliveryMethod: "Lalamove",
        paymentMethod: "Cash",
        items: [{ id: 1, quantity: 1 }]
    }), /Lalamove orders must use GCash or PayMaya/);
});

test("accepts a UUID idempotency key and rejects missing or malformed keys", () => {
    assert.equal(
        validateIdempotencyKey("A0B1C2D3-E4F5-4678-9ABC-0123456789AB"),
        "a0b1c2d3-e4f5-4678-9abc-0123456789ab"
    );
    assert.throws(() => validateIdempotencyKey(undefined), /Idempotency-Key UUID/);
    assert.throws(() => validateIdempotencyKey("not-a-uuid"), /Idempotency-Key UUID/);
});

test("validates complete payment details and required rejection reasons", () => {
    assert.deepEqual(validatePaymentSubmission({
        amountPaid: 950,
        transactionReference: " TXN-123 "
    }), {
        amountPaid: 950,
        transactionReference: "TXN-123"
    });
    assert.throws(() => validatePaymentSubmission({
        amountPaid: 949,
        transactionReference: " "
    }), /full amount paid/);
    assert.equal(validatePaymentRejection({ reason: "Amount mismatch" }), "Amount mismatch");
    assert.throws(() => validatePaymentRejection({ reason: " " }), /rejection reason/);
});

test("requires an HTTPS Lalamove booking or tracking link", () => {
    assert.equal(
        validateLalamoveBookingUrl({ bookingUrl: "https://www.lalamove.com/en-ph/order/test" }),
        "https://www.lalamove.com/en-ph/order/test"
    );
    assert.throws(() => validateLalamoveBookingUrl({ bookingUrl: "http://example.com/order" }), /valid HTTPS Lalamove/);
});

test("requires verified, order-matched fulfillment handoff details", () => {
    const pickupOrder = { id: 82, delivery_method: "Pickup" };
    const pickup = validateFulfillmentHandoff({
        orderNumber: "82",
        verified: true,
        pickupSchedule: "Dec 12, 2026 10:00 AM",
        authorizedCollector: "Jamie Customer"
    }, pickupOrder);
    assert.equal(pickup.authorizedCollector, "Jamie Customer");
    assert.equal(pickup.riderName, null);
    assert.throws(() => validateFulfillmentHandoff({
        orderNumber: "83",
        verified: true,
        pickupSchedule: "Saturday",
        authorizedCollector: "Jamie Customer"
    }, pickupOrder), /order number must match/);
    assert.throws(() => validateFulfillmentHandoff({
        orderNumber: "82",
        verified: false,
        pickupSchedule: "Saturday",
        authorizedCollector: "Jamie Customer"
    }, pickupOrder), /Confirm that the rider or collector/);

    const rider = validateFulfillmentHandoff({
        orderNumber: "83",
        verified: true,
        riderName: "Rider One",
        riderPhone: "09123456789",
        vehicleType: "Motorcycle",
        plateNumber: "ABC123",
        bookingReference: "LM-123",
        trackingUrl: "https://www.lalamove.com/en-ph/track/123"
    }, { id: 83, delivery_method: "Lalamove" });
    assert.equal(rider.bookingReference, "LM-123");
    assert.throws(() => validateFulfillmentHandoff({
        orderNumber: "83",
        verified: true,
        riderName: "Rider One",
        riderPhone: "09123456789",
        vehicleType: "Motorcycle",
        plateNumber: "ABC123",
        bookingReference: "LM-123",
        trackingUrl: "https://example.com/track"
    }, { id: 83, delivery_method: "Lalamove" }), /HTTPS Lalamove/);
});

test("requires contact details and a non-empty inquiry message", () => {
    assert.deepEqual(validateInquiry({
        customerName: " Customer ",
        customerPhone: " 09123456789 ",
        message: " Ribeye availability? "
    }), {
        customerName: "Customer",
        customerPhone: "09123456789",
        message: "Ribeye availability?"
    });
    assert.throws(() => validateInquiry({
        customerName: "Customer",
        customerPhone: "09123456789",
        message: " "
    }), /message/);
});
