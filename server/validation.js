import { defaultSiteContent } from "../js/site-content.js";

const categories = new Set(["beef", "wagyu", "sausages", "imported-steaks", "local-steaks", "seafood"]);
const orderTypes = new Set(["Retail", "Wholesale", "Bulk Ton Order"]);
const deliveryMethods = new Set(["Lalamove", "Pickup"]);
const paymentMethods = new Set(["Cash", "GCash", "PayMaya"]);
const contentKeys = Object.keys(defaultSiteContent).filter(key => key !== "products");

function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateProducts(products) {
    if (!Array.isArray(products) || products.length === 0 || products.length > 200) {
        throw new Error("Add between 1 and 200 products.");
    }

    const ids = new Set();
    return products.map((product, index) => {
        if (!isPlainObject(product)
            || !Number.isInteger(product.id)
            || product.id < 1
            || ids.has(product.id)
            || !categories.has(product.category)
            || typeof product.name !== "string"
            || !product.name.trim()
            || product.name.length > 180
            || typeof product.desc !== "string"
            || product.desc.length > 2000
            || typeof product.unit !== "string"
            || !product.unit.trim()
            || product.unit.length > 100
            || typeof product.image !== "string"
            || !product.image.trim()
            || product.image.length > 500
            || typeof product.price !== "number"
            || !Number.isFinite(product.price)
            || product.price < 0
            || product.price > 9999999999
            || (product.wholesalePrice !== undefined
                && product.wholesalePrice !== null
                && (typeof product.wholesalePrice !== "number"
                    || !Number.isFinite(product.wholesalePrice)
                    || product.wholesalePrice < 0
                    || product.wholesalePrice > 9999999999))
            || (product.stockQuantity !== undefined
                && product.stockQuantity !== null
                && (typeof product.stockQuantity !== "number"
                    || !Number.isSafeInteger(product.stockQuantity)
                    || product.stockQuantity < 0
                    || product.stockQuantity > 999999999))) {
            throw new Error(`Product ${index + 1} has invalid fields, category, ID, or price.`);
        }

        ids.add(product.id);
        return {
            id: product.id,
            name: product.name.trim(),
            category: product.category,
            price: product.price,
            wholesalePrice: product.wholesalePrice ?? null,
            unit: product.unit.trim(),
            image: product.image.trim(),
            desc: product.desc.trim(),
            stockQuantity: product.stockQuantity ?? null
        };
    });
}

export function validateSiteContent(input) {
    if (!isPlainObject(input)) {
        throw new Error("Storefront content must be an object.");
    }

    const content = {};
    for (const key of contentKeys) {
        const value = input[key];
        if (typeof value !== "string" || value.length > 4000) {
            throw new Error(`Storefront field "${key}" must be text under 4000 characters.`);
        }
        content[key] = value.trim();
    }

    if (!/^\d{8,15}$/.test(content.whatsAppNumber)) {
        throw new Error("WhatsApp number must contain 8 to 15 digits, including the country code.");
    }

    return {
        content,
        products: validateProducts(input.products)
    };
}

export function validateOrder(input) {
    if (!isPlainObject(input)
        || typeof input.customerName !== "string"
        || !input.customerName.trim()
        || input.customerName.trim().length > 180
        || typeof input.customerPhone !== "string"
        || !input.customerPhone.trim()
        || input.customerPhone.trim().length > 80
        || !orderTypes.has(input.orderType)
        || (input.deliveryMethod !== undefined && !deliveryMethods.has(input.deliveryMethod))
        || (input.paymentMethod !== undefined && !paymentMethods.has(input.paymentMethod))
        || !Array.isArray(input.items)
        || input.items.length === 0
        || input.items.length > 50) {
        throw new Error("Enter your name, contact number, order type, and at least one valid item.");
    }

    if (input.paymentMethod === "Cash" && input.deliveryMethod === "Lalamove") {
        throw new Error("Lalamove orders must use GCash or PayMaya so payment can be verified before rider booking.");
    }

    const pickupSchedule = input.deliveryMethod === "Pickup" && typeof input.pickupSchedule === "string"
        ? input.pickupSchedule.trim()
        : "";
    if (pickupSchedule.length > 180) {
        throw new Error("Preferred pickup schedule must be under 180 characters.");
    }

    const items = input.items.map(item => {
        if (!isPlainObject(item)
            || !Number.isInteger(item.id)
            || item.id < 1
            || !Number.isInteger(item.quantity)
            || item.quantity < 1
            || item.quantity > 999) {
            throw new Error("Order items must include a valid product ID and quantity.");
        }
        return { id: item.id, quantity: item.quantity };
    });

    return {
        customerName: input.customerName.trim(),
        customerPhone: input.customerPhone.trim(),
        orderType: input.orderType,
        deliveryMethod: input.deliveryMethod || "Pickup",
        paymentMethod: input.paymentMethod || "Cash",
        pickupSchedule: pickupSchedule || null,
        items
    };
}

export function validateIdempotencyKey(value) {
    if (typeof value !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new Error("A valid Idempotency-Key UUID is required to place an order.");
    }
    return value.toLowerCase();
}

export function validatePaymentSubmission(input) {
    if (!isPlainObject(input)
        || typeof input.transactionReference !== "string"
        || !input.transactionReference.trim()
        || input.transactionReference.trim().length > 180
        || typeof input.amountPaid !== "number"
        || !Number.isFinite(input.amountPaid)
        || input.amountPaid <= 0
        || input.amountPaid > 9999999999999) {
        throw new Error("Enter the full amount paid and a valid transaction reference.");
    }
    return {
        amountPaid: input.amountPaid,
        transactionReference: input.transactionReference.trim()
    };
}

export function validateLalamoveBookingUrl(input) {
    if (!isPlainObject(input)
        || typeof input.bookingUrl !== "string"
        || !input.bookingUrl.trim()
        || input.bookingUrl.trim().length > 2000) {
        throw new Error("Paste a valid Lalamove booking or tracking link.");
    }
    let url;
    try {
        url = new URL(input.bookingUrl.trim());
    } catch {
        throw new Error("Paste a valid Lalamove booking or tracking link.");
    }
    if (url.protocol !== "https:" || !/lalamove/i.test(url.hostname)) {
        throw new Error("The booking link must be a valid HTTPS Lalamove link.");
    }
    return url.toString();
}

export function validateFulfillmentHandoff(input, order) {
    if (!isPlainObject(input) || input.verified !== true) {
        throw new Error("Confirm that the rider or collector and order number were verified before handoff.");
    }

    if (String(input.orderNumber || "").trim() !== String(order.id)) {
        throw new Error("The confirmed order number must match this order.");
    }

    const text = (value, label, maxLength) => {
        if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
            throw new Error(`Enter a valid ${label} under ${maxLength} characters.`);
        }
        return value.trim();
    };

    if (order.delivery_method === "Lalamove") {
        const riderName = text(input.riderName, "rider name", 180);
        const riderPhone = text(input.riderPhone, "rider contact number", 80);
        const vehicleType = text(input.vehicleType, "vehicle type", 80);
        const plateNumber = text(input.plateNumber, "vehicle plate number", 40);
        const bookingReference = text(input.bookingReference, "Lalamove booking reference", 180);
        const trackingUrl = input.trackingUrl
            ? validateLalamoveBookingUrl({ bookingUrl: input.trackingUrl })
            : null;
        return {
            riderName,
            riderPhone,
            vehicleType,
            plateNumber,
            bookingReference,
            trackingUrl,
            pickupSchedule: null,
            authorizedCollector: null,
            collectorPhone: null
        };
    }

    if (order.delivery_method === "Pickup") {
        return {
            riderName: null,
            riderPhone: null,
            vehicleType: null,
            plateNumber: null,
            bookingReference: null,
            trackingUrl: null,
            pickupSchedule: text(input.pickupSchedule, "pickup schedule", 180),
            authorizedCollector: text(input.authorizedCollector, "authorized collector", 180),
            collectorPhone: typeof input.collectorPhone === "string" && input.collectorPhone.trim()
                ? text(input.collectorPhone, "collector contact number", 80)
                : null
        };
    }

    throw new Error("This order does not have a supported fulfillment method.");
}

export function validatePaymentRejection(input) {
    if (!isPlainObject(input)
        || typeof input.reason !== "string"
        || !input.reason.trim()
        || input.reason.trim().length > 500) {
        throw new Error("Enter a rejection reason under 500 characters.");
    }
    return input.reason.trim();
}

export function validateInquiry(input) {
    if (!isPlainObject(input)
        || typeof input.customerName !== "string"
        || !input.customerName.trim()
        || input.customerName.trim().length > 180
        || typeof input.customerPhone !== "string"
        || !input.customerPhone.trim()
        || input.customerPhone.trim().length > 80
        || typeof input.message !== "string"
        || !input.message.trim()
        || input.message.trim().length > 2000) {
        throw new Error("Enter your name, contact number, and a message under 2000 characters.");
    }

    return {
        customerName: input.customerName.trim(),
        customerPhone: input.customerPhone.trim(),
        message: input.message.trim()
    };
}
