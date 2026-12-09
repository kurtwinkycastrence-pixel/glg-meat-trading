import bcrypt from "bcrypt";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import session from "express-session";
import { rateLimit } from "express-rate-limit";
import { defaultSiteContent } from "../js/site-content.js";
import {
    validateInquiry,
    validateIdempotencyKey,
    validateOrder,
    validateLalamoveBookingUrl,
    validatePaymentRejection,
    validatePaymentSubmission,
    validateFulfillmentHandoff,
    validateSiteContent
} from "./validation.js";
import { sendResendNotification } from "./notifications.js";
import { createProofStorage } from "./proof-storage.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sessionCookieName = "glg_admin_session";
const customerSessionCookieName = "glg_customer_session";
const maxStockQuantity = 999999999;
const maxRestockQuantity = 999999999;
const adminRoles = new Set(["administrator", "payment_verifier", "preparation_staff", "fulfillment_staff"]);
const latestPaymentJoin = `
    LEFT JOIN (
        SELECT order_id, MAX(id) AS payment_id
        FROM payments
        GROUP BY order_id
    ) AS latest_payment_ids ON latest_payment_ids.order_id = orders.id
    LEFT JOIN payments AS latest_payment ON latest_payment.id = latest_payment_ids.payment_id
`;
const paymentProofUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024, fieldSize: 1024, fields: 2, fieldNameSize: 100, files: 1 }
});
const dummyPasswordHash = bcrypt.hashSync("invalid-admin-password", 12);
const publicOrderLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many submissions. Please try again later." }
});
const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Please try again later." }
});

function regenerateSession(request) {
    return new Promise((resolve, reject) => {
        request.session.regenerate(error => error ? reject(error) : resolve());
    });
}

function saveSession(request) {
    return new Promise((resolve, reject) => {
        request.session.save(error => error ? reject(error) : resolve());
    });
}

function destroySession(request) {
    return new Promise((resolve, reject) => {
        request.session.destroy(error => error ? reject(error) : resolve());
    });
}

function clearSessionCookie(response, secure, cookieName) {
    response.clearCookie(cookieName, {
        path: "/",
        httpOnly: true,
        sameSite: "strict",
        secure
    });
}

function normalizeProduct(row) {
    const namedImages = {
        "Mondelli Ribeye (2 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Mondelli Ribeye (3 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Mondelli Ribeye (4 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Mondelli Ribeye (5 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Brazilian Ribeye (2 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Brazilian Ribeye (3 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Brazilian Ribeye (4 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "Brazilian Ribeye (5 Cuts)": "assets/images/mondelli-ribeye-2-cuts.png",
        "T-Bone (2 Cuts)": "assets/images/t-bone-2-cuts.png",
        "T-Bone (3 Cuts)": "assets/images/t-bone-3-cuts.png",
        "T-Bone (4 Cuts)": "assets/images/t-bone-4-cuts.png",
        "T-Bone (5 Cuts)": "assets/images/t-bone-5-cuts.png"
    };
    return {
        id: Number(row.id),
        name: row.name,
        category: row.category,
        price: Number(row.price),
        wholesalePrice: row.wholesale_price === null || row.wholesale_price === undefined
            ? null
            : Number(row.wholesale_price),
        unit: row.unit,
        image: namedImages[row.name] || row.image,
        desc: row.description,
        stockQuantity: row.stock_quantity === null || row.stock_quantity === undefined
            ? null
            : Number(row.stock_quantity)
    };
}

function normalizeOrder(row) {
    return {
        id: Number(row.id),
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        orderType: row.order_type,
        deliveryMethod: row.delivery_method || "Pickup",
        paymentMethod: row.payment_method || "Cash",
        totalAmount: Number(row.total_amount),
        status: row.status,
        paymentStatus: row.latest_payment_status || row.payment_status || "Unpaid",
        paymentReference: row.latest_payment_reference || row.payment_reference || null,
        paymentSubmittedAt: row.latest_payment_submitted_at || row.payment_submitted_at || null,
        paymentRejectionReason: row.latest_payment_rejection_reason || row.payment_rejection_reason || null,
        paymentVerifiedAt: row.latest_payment_verified_at || row.payment_verified_at || null,
        paymentVerifiedBy: row.latest_payment_verified_by_email || row.payment_verified_by_email || null,
        paymentProofAvailable: Boolean(row.latest_payment_proof_key),
        fulfillmentStatus: row.fulfillment_status || row.status || "Pending",
        lalamoveBookingUrl: row.lalamove_booking_url || null,
        lalamoveBookingSubmittedAt: row.lalamove_booking_submitted_at || null,
        preparationStatus: row.preparation_status || null,
        preparationStartedAt: row.preparation_started_at || null,
        preparationReadyAt: row.preparation_ready_at || null,
        riderName: row.rider_name || null,
        riderPhone: row.rider_phone || null,
        vehicleType: row.vehicle_type || null,
        plateNumber: row.plate_number || null,
        bookingReference: row.booking_reference || null,
        trackingUrl: row.tracking_url || null,
        pickupSchedule: row.pickup_schedule || null,
        authorizedCollector: row.authorized_collector || null,
        collectorPhone: row.collector_phone || null,
        handoffAt: row.handoff_at || null,
        handedOffBy: row.handed_off_by_email || null,
        createdAt: row.created_at,
        items: row.items || []
    };
}

function handleError(response, error) {
    if (error.status) {
        response.status(error.status).json({ error: error.message });
        return;
    }
    console.error(error);
    response.status(500).json({ error: "The request could not be completed. Please try again." });
}

function validatePaymentProofFile(file) {
    if (!file) return null;
    const signatures = {
        "application/pdf": buffer => buffer.subarray(0, 5).toString("ascii") === "%PDF-",
        "image/jpeg": buffer => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
        "image/png": buffer => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
        "image/webp": buffer => buffer.subarray(0, 4).toString("ascii") === "RIFF"
            && buffer.subarray(8, 12).toString("ascii") === "WEBP"
    };
    const matchesSignature = signatures[file.mimetype];
    if (!matchesSignature || !matchesSignature(file.buffer)) {
        const error = new Error("Upload a valid JPEG, PNG, WebP, or PDF payment proof.");
        error.status = 400;
        throw error;
    }
    return file.mimetype;
}

function paymentReferenceFingerprint(paymentMethod, transactionReference) {
    return createHash("sha256")
        .update(`${paymentMethod.toLowerCase()}:${transactionReference.trim().toLowerCase()}`)
        .digest("hex");
}

function requireSameOriginJson(request, response, next, allowMultipart = false) {
    const origin = request.get("origin");
    if (origin) {
        try {
            if (new URL(origin).host !== request.get("host")) {
                response.status(403).json({ error: "This request is not allowed." });
                return;
            }
        } catch {
            response.status(403).json({ error: "This request is not allowed." });
            return;
        }
    }
    const validContentType = request.is("application/json")
        || (allowMultipart && request.is("multipart/form-data"));
    if (request.get("x-requested-with") !== "XMLHttpRequest" || !validContentType) {
        response.status(403).json({ error: "This request is not allowed." });
        return;
    }
    next();
}

function canAccessAdminRoute(role, method, pathname) {
    if (role === "administrator" || pathname === "/session" || pathname === "/logout") return true;
    if (method === "GET" || method === "HEAD") {
        if (role === "payment_verifier") {
            return pathname === "/payments"
                || /^\/orders\/\d+\/(?:payment-proof|payment-events)$/.test(pathname);
        }
        if (role === "preparation_staff") {
            return pathname === "/preparation"
                || pathname === "/staff"
                || /^\/orders\/\d+\/preparation(?:\/(?:assignment|notes|checklist|quality))?$/.test(pathname);
        }
        if (role === "fulfillment_staff") {
            return pathname === "/fulfillment"
                || /^\/orders\/\d+\/fulfillment-events$/.test(pathname);
        }
    }
    if (method === "PATCH") {
        if (role === "payment_verifier") {
            return /^\/orders\/\d+\/(?:payment\/(?:review|approve|reject)|cash-payment)$/.test(pathname);
        }
        if (role === "preparation_staff") {
            return /^\/orders\/\d+\/preparation(?:\/(?:assignment|notes|checklist|quality|ready))?$/.test(pathname)
                || /^\/orders\/\d+\/ready$/.test(pathname);
        }
        if (role === "fulfillment_staff") {
            return /^\/orders\/\d+\/delivered$/.test(pathname);
        }
    }
    if (method === "POST" && role === "administrator") return true;
    return false;
}

export function createApp({
    pool,
    sessionStore,
    app = express(),
    env = process.env,
    passwordCompare = bcrypt.compare,
    passwordHash = bcrypt.hash,
    sendNotification = sendResendNotification,
    proofStorage = createProofStorage(env)
}) {
    if (!sessionStore) {
        throw new Error("A MySQL-backed session store is required.");
    }
    const secureCookie = env.NODE_ENV === "production";
    const sessionHours = Number(env.SESSION_HOURS || 8);
    const reservationExpiryHours = Number(env.INVENTORY_RESERVATION_HOURS || 24);
    const sessionSecret = env.SESSION_SECRET;
    if (typeof sessionSecret !== "string" || sessionSecret.length < 32) {
        throw new Error("SESSION_SECRET must contain at least 32 characters.");
    }
    if (!Number.isFinite(sessionHours) || sessionHours <= 0) {
        throw new Error("SESSION_HOURS must be a positive number.");
    }
    if (!Number.isInteger(reservationExpiryHours) || reservationExpiryHours < 1 || reservationExpiryHours > 720) {
        throw new Error("INVENTORY_RESERVATION_HOURS must be a whole number between 1 and 720.");
    }
    const createSessionMiddleware = name => session({
        name,
        store: sessionStore,
        secret: sessionSecret,
        resave: false,
        saveUninitialized: false,
        proxy: secureCookie,
        cookie: {
            httpOnly: true,
            sameSite: "strict",
            secure: secureCookie,
            maxAge: sessionHours * 60 * 60 * 1000
        }
    });
    const customerSessionMiddleware = createSessionMiddleware(customerSessionCookieName);
    const adminSessionMiddleware = createSessionMiddleware(sessionCookieName);
    const preventPrivateApiCaching = (request, response, next) => {
        response.setHeader("Cache-Control", "no-store");
        next();
    };
    async function notifyCustomer(email, orderId, event, details = {}) {
        if (!email) {
            console.warn(`No customer email is available for order #${orderId}; ${event} notification was not sent.`);
            return;
        }
        try {
            await sendNotification({
                email,
                orderId,
                event,
                ...details
            }, env);
        } catch (error) {
            console.error(`Could not send ${event} notification for order #${orderId}.`, error);
        }
    }

    async function recordInventoryMovement(connection, {
        productId,
        orderId,
        productName,
        movementType,
        quantity,
        movementKey,
        actorAdminId = null,
        details = null
    }) {
        const [result] = await connection.execute(
            "INSERT INTO inventory_movements (product_id, order_id, product_name, movement_type, quantity, movement_key, actor_admin_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [productId, orderId, productName, movementType, quantity, movementKey, actorAdminId, details]
        );
        if (!result.insertId) {
            throw new Error(`Could not record ${movementType} inventory movement for ${productName}.`);
        }
    }

    async function recordPreparationEvent(connection, {
        orderId,
        eventType,
        fromStatus = null,
        toStatus = null,
        actorAdminId = null,
        details = null
    }) {
        const [result] = await connection.execute(
            "INSERT INTO order_preparation_events (order_id, event_type, from_status, to_status, actor_admin_id, details) VALUES (?, ?, ?, ?, ?, ?)",
            [orderId, eventType, fromStatus, toStatus, actorAdminId, details]
        );
        if (!result.insertId) {
            throw new Error(`Could not record preparation activity for order #${orderId}.`);
        }
    }

    async function releaseOrderReservations(connection, orderId, actorAdminId = null, details = null) {
        const [items] = await connection.execute(
            "SELECT id, product_id, product_name, stock_reserved_quantity, stock_deducted_quantity FROM order_items WHERE order_id = ? ORDER BY product_id, id FOR UPDATE",
            [orderId]
        );
        for (const item of items) {
            const quantity = Number(item.stock_reserved_quantity);
            if (!Number.isSafeInteger(quantity) || quantity < 0) {
                throw new Error(`Order #${orderId} contains an invalid stock reservation.`);
            }
            if (quantity === 0) continue;
            if (Number(item.stock_deducted_quantity) > 0) {
                throw new Error(`Order #${orderId} has stock both reserved and deducted for ${item.product_name}.`);
            }
            if (item.product_id !== null) {
                const [result] = await connection.execute(
                    "UPDATE products SET stock_reserved_quantity = stock_reserved_quantity - ? WHERE id = ? AND stock_reserved_quantity >= ?",
                    [quantity, item.product_id, quantity]
                );
                if (!result.affectedRows) {
                    throw new Error(`Reserved inventory for ${item.product_name} is inconsistent.`);
                }
            }
            await recordInventoryMovement(connection, {
                productId: item.product_id === null ? null : Number(item.product_id),
                orderId,
                productName: item.product_name,
                movementType: "release",
                quantity,
                movementKey: `order-${orderId}-item-${item.id}-release`,
                actorAdminId,
                details
            });
            const [itemResult] = await connection.execute(
                "UPDATE order_items SET stock_reserved_quantity = 0 WHERE id = ? AND stock_reserved_quantity = ? AND stock_deducted_quantity = 0",
                [item.id, quantity]
            );
            if (!itemResult.affectedRows) {
                throw new Error(`Could not release the stock reservation for order #${orderId}.`);
            }
        }
    }

    async function deductOrderReservations(connection, orderId, actorAdminId) {
        const [items] = await connection.execute(
            "SELECT id, product_id, product_name, stock_reserved_quantity, stock_deducted_quantity FROM order_items WHERE order_id = ? ORDER BY product_id, id FOR UPDATE",
            [orderId]
        );
        for (const item of items) {
            const quantity = Number(item.stock_reserved_quantity);
            if (!Number.isSafeInteger(quantity) || quantity < 0) {
                throw new Error(`Order #${orderId} contains an invalid stock reservation.`);
            }
            if (quantity === 0) continue;
            if (item.product_id === null || Number(item.stock_deducted_quantity) !== 0) {
                throw new Error(`Stock reservation for ${item.product_name} cannot be deducted safely.`);
            }
            const [result] = await connection.execute(
                "UPDATE products SET stock_quantity = stock_quantity - ?, stock_reserved_quantity = stock_reserved_quantity - ? WHERE id = ? AND stock_quantity >= ? AND stock_reserved_quantity >= ?",
                [quantity, quantity, item.product_id, quantity, quantity]
            );
            if (!result.affectedRows) {
                throw new Error(`On-hand or reserved inventory for ${item.product_name} is inconsistent.`);
            }
            await recordInventoryMovement(connection, {
                productId: Number(item.product_id),
                orderId,
                productName: item.product_name,
                movementType: "deduct",
                quantity,
                movementKey: `order-${orderId}-item-${item.id}-deduct`,
                actorAdminId,
                details: "Deducted once after payment verification."
            });
            const [itemResult] = await connection.execute(
                "UPDATE order_items SET stock_reserved_quantity = 0, stock_deducted_quantity = ? WHERE id = ? AND stock_reserved_quantity = ? AND stock_deducted_quantity = 0",
                [quantity, item.id, quantity]
            );
            if (!itemResult.affectedRows) {
                throw new Error(`Could not finalize the stock reservation for order #${orderId}.`);
            }
        }
    }

    let lastReservationExpiryScanAt = 0;
    let reservationExpiryScan = null;
    async function expireStaleReservations(force = false) {
        if (reservationExpiryScan) await reservationExpiryScan;
        if (!force && Date.now() - lastReservationExpiryScanAt < 60_000) return;
        reservationExpiryScan = (async () => {
            const connection = await pool.getConnection();
            try {
                await connection.beginTransaction();
                const [expiredOrders] = await connection.execute(
                    "SELECT id FROM orders WHERE reservation_expires_at IS NOT NULL AND reservation_expires_at <= CURRENT_TIMESTAMP AND payment_status = ? AND status IN (?, ?, ?) ORDER BY id FOR UPDATE",
                    ["Unpaid", "Pending", "Confirmed", "Preparing"]
                );
                for (const order of expiredOrders) {
                    const orderId = Number(order.id);
                    await releaseOrderReservations(connection, orderId, null, "Released after the unpaid reservation expired.");
                    const [result] = await connection.execute(
                        "UPDATE orders SET status = ?, fulfillment_status = ?, reservation_expires_at = NULL WHERE id = ? AND payment_status = ? AND reservation_expires_at <= CURRENT_TIMESTAMP AND status IN (?, ?, ?)",
                        ["Expired", "Expired", orderId, "Unpaid", "Pending", "Confirmed", "Preparing"]
                    );
                    if (!result.affectedRows) {
                        throw new Error(`Could not expire unpaid order #${orderId} consistently.`);
                    }
                }
                await connection.commit();
                lastReservationExpiryScanAt = Date.now();
            } catch (error) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Could not roll back expired inventory reservations.", rollbackError);
                }
                throw error;
            } finally {
                connection.release();
            }
        })();
        try {
            await reservationExpiryScan;
        } finally {
            reservationExpiryScan = null;
        }
    }

    app.disable("x-powered-by");
    app.use(express.json({ limit: "100kb", strict: true }));
    app.use((request, response, next) => {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Referrer-Policy", "same-origin");
        response.setHeader("X-Frame-Options", "DENY");
        next();
    });
    app.use("/api/customer", preventPrivateApiCaching, customerSessionMiddleware);
    app.use("/api/orders", preventPrivateApiCaching, customerSessionMiddleware);
    app.use("/api/inquiries", preventPrivateApiCaching, customerSessionMiddleware);
    app.use("/api/admin", preventPrivateApiCaching, adminSessionMiddleware);
    app.use("/admin.html", adminSessionMiddleware);

    app.get("/api/health", async (request, response) => {
        try {
            await pool.query("SELECT 1");
            response.json({ status: "ok" });
        } catch (error) {
            handleError(response, error);
        }
    });

    app.get("/api/storefront", async (request, response) => {
        try {
            await expireStaleReservations();
            const [contentRows] = await pool.execute(
                "SELECT content_key, content_value FROM site_content"
            );
            const [productRows] = await pool.execute(
                "SELECT id, name, category, price, wholesale_price, unit, image, description, CASE WHEN stock_quantity IS NULL THEN NULL ELSE stock_quantity - stock_reserved_quantity END AS stock_quantity FROM products ORDER BY id"
            );
            const content = { ...defaultSiteContent, products: productRows.map(normalizeProduct) };
            for (const row of contentRows) content[row.content_key] = row.content_value;
            response.setHeader("Cache-Control", "no-store");
            response.json(content);
        } catch (error) {
            handleError(response, error);
        }
    });

    class StockUnavailableError extends Error {
        constructor(productId, productName, availableQuantity) {
            super(`Only ${availableQuantity.toLocaleString("en-PH")} ${productName} available. Please update your cart.`);
            this.productId = productId;
            this.availableQuantity = availableQuantity;
        }
    }

    class ProductUnavailableError extends Error {
        constructor(productId) {
            super("One or more selected products are no longer available.");
            this.productId = productId;
        }
    }

    async function saveOrder(order, items, totalAmount, customerId = null, reserveInventory = false, idempotencyKey = null) {
        if (reserveInventory && order.orderType !== "Quick Inquiry") {
            await expireStaleReservations(true);
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const reservedProductIds = new Set();
            const requestedByProduct = new Map();
            if (reserveInventory && order.orderType !== "Quick Inquiry") {
                for (const item of items) {
                    const existing = requestedByProduct.get(item.productId);
                    if (existing) existing.quantity += item.quantity;
                    else requestedByProduct.set(item.productId, {
                        quantity: item.quantity,
                        name: item.name
                    });
                }

                const productIds = [...requestedByProduct.keys()].sort((first, second) => first - second);
                const placeholders = productIds.map(() => "?").join(", ");
                const [stockRows] = await connection.execute(
                    `SELECT id, stock_quantity, stock_reserved_quantity FROM products WHERE id IN (${placeholders}) ORDER BY id FOR UPDATE`,
                    productIds
                );
                const stockById = new Map(stockRows.map(row => [Number(row.id), row]));
                const reservationUpdates = [];
                for (const productId of productIds) {
                    const stock = stockById.get(productId);
                    if (!stock) throw new ProductUnavailableError(productId);
                    if (stock.stock_quantity === null) continue;

                    const onHand = Number(stock.stock_quantity);
                    const reserved = Number(stock.stock_reserved_quantity);
                    const available = onHand - reserved;
                    const requested = requestedByProduct.get(productId).quantity;
                    if (!Number.isSafeInteger(onHand) || !Number.isSafeInteger(reserved)
                        || reserved < 0 || available < requested) {
                        throw new StockUnavailableError(
                            productId,
                            requestedByProduct.get(productId).name,
                            Number.isSafeInteger(available) ? Math.max(0, available) : 0
                        );
                    }
                    reservationUpdates.push([requested, productId]);
                    reservedProductIds.add(productId);
                }
                for (const [requested, productId] of reservationUpdates) {
                    const [result] = await connection.execute(
                        "UPDATE products SET stock_reserved_quantity = stock_reserved_quantity + ? WHERE id = ? AND stock_quantity IS NOT NULL AND stock_quantity - stock_reserved_quantity >= ?",
                        [requested, productId, requested]
                    );
                    if (!result.affectedRows) {
                        const stock = stockById.get(productId);
                        throw new StockUnavailableError(
                            productId,
                            requestedByProduct.get(productId).name,
                            Number(stock.stock_quantity) - Number(stock.stock_reserved_quantity)
                        );
                    }
                }
            }

            const reservationExpiresAt = reservedProductIds.size > 0
                ? new Date(Date.now() + reservationExpiryHours * 60 * 60 * 1000)
                : null;
            const [insertResult] = await connection.execute(
                "INSERT INTO orders (customer_id, customer_name, customer_phone, order_type, delivery_method, payment_method, total_amount, status, reservation_expires_at, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [customerId, order.customerName, order.customerPhone, order.orderType, order.deliveryMethod || "Pickup", order.paymentMethod || "Cash", totalAmount, order.orderType === "Quick Inquiry" ? "Pending Inquiry" : "Pending", reservationExpiresAt, idempotencyKey]
            );
            for (const item of items) {
                const [itemResult] = await connection.execute(
                    "INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, stock_reserved_quantity) VALUES (?, ?, ?, ?, ?, ?)",
                    [
                        insertResult.insertId,
                        item.productId,
                        item.name,
                        item.quantity,
                        item.price,
                        reservedProductIds.has(item.productId) ? item.quantity : 0
                    ]
                );
                if (reservedProductIds.has(item.productId)) {
                    await recordInventoryMovement(connection, {
                        productId: item.productId,
                        orderId: Number(insertResult.insertId),
                        productName: item.name,
                        movementType: "reserve",
                        quantity: item.quantity,
                        movementKey: `order-${insertResult.insertId}-item-${itemResult.insertId}-reserve`
                    });
                }
            }
            if (order.orderType !== "Quick Inquiry") {
                await connection.execute(
                    "INSERT INTO order_preparations (order_id, status) VALUES (?, ?)",
                    [insertResult.insertId, "Waiting for Preparation"]
                );
                await recordPreparationEvent(connection, {
                    orderId: Number(insertResult.insertId),
                    eventType: "Queued",
                    toStatus: "Waiting for Preparation",
                    details: "Order added to the preparation queue."
                });
                if (order.deliveryMethod === "Pickup" && order.pickupSchedule) {
                    await connection.execute(
                        "INSERT INTO order_fulfillments (order_id, pickup_schedule) VALUES (?, ?)",
                        [insertResult.insertId, order.pickupSchedule]
                    );
                }
            }
            await connection.commit();
            return { id: Number(insertResult.insertId) };
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    async function attachOptionalCustomer(request, response, next) {
        const customerId = request.session?.customerId;
        if (!customerId) {
            next();
            return;
        }
        try {
            const [rows] = await pool.execute(
                "SELECT id, full_name, phone, email FROM customers WHERE id = ? LIMIT 1",
                [customerId]
            );
            if (!rows.length) {
                await destroySession(request);
                clearSessionCookie(response, secureCookie, customerSessionCookieName);
                response.status(401).json({ error: "Your customer session has expired. Please sign in again." });
                return;
            }
            request.customer = rows[0];
            next();
        } catch (error) {
            next(error);
        }
    }

    function requireCustomerAccount(request, response, next) {
        if (!request.session?.customerId) {
            response.status(401).json({ error: "Please create or sign in to a customer account before placing an order." });
            return;
        }
        attachOptionalCustomer(request, response, next);
    }

    app.post("/api/orders", requireCustomerAccount, publicOrderLimit, async (request, response) => {
        let order;
        let idempotencyKey;
        try {
            idempotencyKey = validateIdempotencyKey(request.get("Idempotency-Key"));
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }
        try {
            const [existingOrders] = await pool.execute(
                "SELECT id FROM orders WHERE customer_id = ? AND idempotency_key = ? LIMIT 1",
                [request.customer.id, idempotencyKey]
            );
            if (existingOrders.length) {
                response.status(200).json({ id: Number(existingOrders[0].id) });
                return;
            }
        } catch (error) {
            handleError(response, error);
            return;
        }
        try {
            order = validateOrder(request.body);
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }
        try {
            const productIds = [...new Set(order.items.map(item => item.id))];
            const placeholders = productIds.map(() => "?").join(", ");
            const [rows] = await pool.execute(
                `SELECT id, name, price, wholesale_price FROM products WHERE id IN (${placeholders})`,
                productIds
            );
            const products = new Map(rows.map(row => [Number(row.id), row]));
            if (products.size !== productIds.length) {
                response.status(400).json({ error: "One or more selected products are no longer available." });
                return;
            }
            const items = order.items.map(item => {
                const product = products.get(item.id);
                const wholesaleAvailable = product.wholesale_price !== null
                    && item.quantity >= 10;
                const qualifiesForWholesale = wholesaleAvailable
                    && (order.orderType === "Wholesale" || item.quantity >= 10);
                return {
                    productId: item.id,
                    name: product.name,
                    quantity: item.quantity,
                    price: qualifiesForWholesale
                        ? Number(product.wholesale_price)
                        : Number(product.price)
                };
            });
            const totalCents = items.reduce(
                (total, item) => total + Math.round(item.price * 100) * item.quantity,
                0
            );
            if (totalCents > 999999999999) {
                response.status(400).json({ error: "The order total is too large to process." });
                return;
            }
            const totalAmount = totalCents / 100;
            const savedOrder = await saveOrder({
                ...order,
                customerName: request.customer?.full_name || order.customerName,
                customerPhone: request.customer?.phone || order.customerPhone
            }, items, totalAmount, request.customer?.id ?? null, true, idempotencyKey);
            response.status(201).json({ id: savedOrder.id });
        } catch (error) {
            if (error.code === "ER_DUP_ENTRY") {
                try {
                    const [existingOrders] = await pool.execute(
                        "SELECT id FROM orders WHERE customer_id = ? AND idempotency_key = ? LIMIT 1",
                        [request.customer.id, idempotencyKey]
                    );
                    if (existingOrders.length) {
                        response.status(200).json({ id: Number(existingOrders[0].id) });
                    } else {
                        response.status(409).json({ error: "This idempotency key has already been used." });
                    }
                } catch (lookupError) {
                    handleError(response, lookupError);
                }
                return;
            }
            if (error instanceof StockUnavailableError) {
                response.status(409).json({
                    error: error.message,
                    stock: {
                        productId: error.productId,
                        availableQuantity: error.availableQuantity
                    }
                });
                return;
            }
            if (error instanceof ProductUnavailableError) {
                response.status(409).json({
                    error: error.message,
                    productId: error.productId
                });
                return;
            }
            handleError(response, error);
        }
    });

    app.post("/api/inquiries", attachOptionalCustomer, publicOrderLimit, async (request, response) => {
        let inquiry;
        try {
            inquiry = validateInquiry(request.body);
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }
        try {
            const savedOrder = await saveOrder({
                ...inquiry,
                customerName: request.customer?.full_name || inquiry.customerName,
                customerPhone: request.customer?.phone || inquiry.customerPhone,
                orderType: "Quick Inquiry"
            }, [{
                productId: null,
                name: `Inquiry: ${inquiry.message}`,
                quantity: 1,
                price: 0
            }], 0, request.customer?.id ?? null);
            response.status(201).json({ id: savedOrder.id });
        } catch (error) {
            handleError(response, error);
        }
    });

    const customerAuthLimit = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { error: "Too many account attempts. Please try again later." }
    });

    app.post("/api/customer/register", requireSameOriginJson, customerAuthLimit, async (request, response) => {
        const fullName = typeof request.body?.fullName === "string" ? request.body.fullName.trim() : "";
        const phone = typeof request.body?.phone === "string" ? request.body.phone.trim() : "";
        const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
        const password = typeof request.body?.password === "string" ? request.body.password : "";
        if (!fullName || fullName.length > 180
            || !phone || phone.length > 80
            || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            || email.length > 254
            || password.length < 12
            || password.length > 200) {
            response.status(400).json({ error: "Enter your name, phone, a valid email address, and a password with at least 12 characters." });
            return;
        }
        try {
            const hashedPassword = await passwordHash(password, 12);
            const [result] = await pool.execute(
                "INSERT INTO customers (full_name, phone, email, password_hash) VALUES (?, ?, ?, ?)",
                [fullName, phone, email, hashedPassword]
            );
            const customer = { id: result.insertId, full_name: fullName, phone, email };
            await regenerateSession(request);
            request.session.customerId = customer.id;
            await saveSession(request);
            response.status(201).json({ id: Number(customer.id), fullName, phone, email });
        } catch (error) {
            if (error.code === "ER_DUP_ENTRY") {
                response.status(409).json({ error: "An account with this email already exists." });
                return;
            }
            handleError(response, error);
        }
    });

    app.post("/api/customer/login", requireSameOriginJson, customerAuthLimit, async (request, response) => {
        const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
        const password = typeof request.body?.password === "string" ? request.body.password : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            || email.length > 254
            || !password
            || password.length > 200) {
            response.status(400).json({ error: "Enter a valid email address and password." });
            return;
        }
        try {
            const [customers] = await pool.execute(
                "SELECT id, full_name, phone, email, password_hash FROM customers WHERE email = ? LIMIT 1",
                [email]
            );
            const customer = customers[0];
            const passwordMatches = await passwordCompare(password, customer?.password_hash || dummyPasswordHash);
            if (!passwordMatches || !customer) {
                response.status(401).json({ error: "Incorrect email or password." });
                return;
            }
            await regenerateSession(request);
            request.session.customerId = customer.id;
            await saveSession(request);
            response.json({
                id: Number(customer.id),
                fullName: customer.full_name,
                phone: customer.phone,
                email: customer.email
            });
        } catch (error) {
            handleError(response, error);
        }
    });

    const customer = express.Router();
    customer.use((request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
            requireSameOriginJson(
                request,
                response,
                next,
                /^\/orders\/[^/]+\/payment$/.test(request.path)
            );
            return;
        }
        next();
    });
    customer.use(async (request, response, next) => {
        const customerId = request.session?.customerId;
        if (!customerId) {
            response.status(401).json({ error: "Please sign in to your customer account." });
            return;
        }
        try {
            const [rows] = await pool.execute(
                "SELECT id, full_name, phone, email FROM customers WHERE id = ? LIMIT 1",
                [customerId]
            );
            if (!rows.length) {
                await destroySession(request);
                clearSessionCookie(response, secureCookie, customerSessionCookieName);
                response.status(401).json({ error: "Your customer session has expired. Please sign in again." });
                return;
            }
            request.customer = rows[0];
            next();
        } catch (error) {
            next(error);
        }
    });

    customer.get("/session", (request, response) => {
        response.json({
            id: Number(request.customer.id),
            fullName: request.customer.full_name,
            phone: request.customer.phone,
            email: request.customer.email
        });
    });

    customer.post("/logout", async (request, response) => {
        try {
            await destroySession(request);
            clearSessionCookie(response, secureCookie, customerSessionCookieName);
            response.json({ success: true });
        } catch (error) {
            handleError(response, error);
        }
    });

    customer.get("/orders", async (request, response) => {
        try {
            await expireStaleReservations();
            const [rows] = await pool.execute(
                `SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type,
                    orders.delivery_method, orders.payment_method, orders.total_amount, orders.status,
                    orders.payment_status, orders.payment_submitted_at, orders.payment_rejection_reason,
                    orders.payment_verified_at, orders.fulfillment_status, orders.lalamove_booking_url,
                    orders.lalamove_booking_submitted_at, orders.created_at,
                    latest_payment.status AS latest_payment_status,
                    latest_payment.transaction_reference AS latest_payment_reference,
                    latest_payment.submitted_at AS latest_payment_submitted_at,
                    latest_payment.rejection_reason AS latest_payment_rejection_reason,
                    latest_payment.verified_at AS latest_payment_verified_at,
                    preparation.status AS preparation_status, preparation.started_at AS preparation_started_at,
                    preparation.ready_at AS preparation_ready_at, fulfillment.rider_name,
                    fulfillment.rider_phone, fulfillment.vehicle_type, fulfillment.plate_number,
                    fulfillment.booking_reference, fulfillment.tracking_url, fulfillment.pickup_schedule,
                    fulfillment.authorized_collector, fulfillment.collector_phone, fulfillment.handoff_at,
                    fulfillment.handed_off_by, order_items.product_id, order_items.product_name,
                    order_items.quantity, order_items.unit_price
                FROM orders
                LEFT JOIN order_items ON order_items.order_id = orders.id
                ${latestPaymentJoin}
                LEFT JOIN order_preparations AS preparation ON preparation.order_id = orders.id
                LEFT JOIN order_fulfillments AS fulfillment ON fulfillment.order_id = orders.id
                WHERE orders.customer_id = ?
                ORDER BY orders.created_at DESC, orders.id DESC`,
                [request.customer.id]
            );
            const orders = new Map();
            for (const row of rows) {
                let order = orders.get(Number(row.id));
                if (!order) {
                    order = normalizeOrder({ ...row, items: [] });
                    orders.set(order.id, order);
                }
                if (row.product_name !== null) {
                    order.items.push({
                        productId: row.product_id === null ? null : Number(row.product_id),
                        name: row.product_name,
                        qty: Number(row.quantity),
                        price: Number(row.unit_price)
                    });
                }
            }
            response.json([...orders.values()]);
        } catch (error) {
            handleError(response, error);
        }
    });

    customer.post(
        "/orders/:id/payment",
        publicOrderLimit,
        paymentProofUpload.single("proof"),
        async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        let payment;
        let proofContentType;
        try {
            const amountPaid = typeof request.body?.amountPaid === "string"
                ? Number(request.body.amountPaid)
                : request.body?.amountPaid;
            payment = validatePaymentSubmission({ ...request.body, amountPaid });
            proofContentType = validatePaymentProofFile(request.file);
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }
        if (request.file && !proofStorage.isConfigured) {
            response.status(503).json({ error: "Payment proof uploads are temporarily unavailable." });
            return;
        }

        let connection;
        let proofObjectKey = null;
        let commitAttempted = false;
        try {
            await expireStaleReservations(true);
            connection = await pool.getConnection();
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                "SELECT id, order_type, payment_method, status, payment_status, total_amount FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE",
                [orderId, request.customer.id]
            );
            if (!rows.length) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const order = rows[0];
            if (order.order_type === "Quick Inquiry"
                || !["GCash", "PayMaya"].includes(order.payment_method)) {
                await connection.rollback();
                response.status(409).json({ error: "Payment details can only be submitted for GCash or PayMaya orders." });
                return;
            }
            if (!["Unpaid", "Rejected"].includes(order.payment_status)
                || !["Pending", "Confirmed", "Payment Rejected"].includes(order.status)) {
                await connection.rollback();
                response.status(409).json({ error: "This order is not waiting for payment details." });
                return;
            }
            if (Math.round(Number(order.total_amount) * 100) !== Math.round(payment.amountPaid * 100)) {
                await connection.rollback();
                response.status(400).json({ error: "The amount paid must match the full product order total." });
                return;
            }
            if (request.file) {
                proofObjectKey = `payment-proofs/${orderId}/${randomUUID()}`;
                await proofStorage.put(proofObjectKey, request.file.buffer, proofContentType);
            }
            const referenceFingerprint = paymentReferenceFingerprint(
                order.payment_method,
                payment.transactionReference
            );
            const [paymentResult] = await connection.execute(
                "INSERT INTO payments (order_id, payment_method, amount_paid, transaction_reference, reference_fingerprint, proof_object_key, proof_content_type, status, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
                [
                    orderId,
                    order.payment_method,
                    payment.amountPaid,
                    payment.transactionReference,
                    referenceFingerprint,
                    proofObjectKey,
                    proofContentType,
                    "Submitted"
                ]
            );
            await connection.execute(
                "INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status) VALUES (?, ?, ?, ?, ?)",
                [paymentResult.insertId, orderId, "Submitted", order.payment_status, "Submitted"]
            );
            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, payment_status = ?, payment_reference = ?, payment_submitted_at = CURRENT_TIMESTAMP, payment_rejection_reason = NULL, reservation_expires_at = NULL WHERE id = ? AND customer_id = ? AND payment_status IN (?, ?) AND status IN (?, ?, ?)",
                ["Payment Verification", "Submitted", payment.transactionReference, orderId, request.customer.id, "Unpaid", "Rejected", "Pending", "Confirmed", "Payment Rejected"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "Payment details have already been submitted for this order." });
                return;
            }
            commitAttempted = true;
            await connection.commit();
            await notifyCustomer(request.customer.email, orderId, "paymentSubmitted");
            response.json({ success: true, paymentStatus: "Submitted", status: "Payment Verification" });
        } catch (error) {
            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error(`Could not roll back payment submission for order #${orderId}.`, rollbackError);
                }
            }
            if (proofObjectKey && !commitAttempted) {
                try {
                    await proofStorage.delete(proofObjectKey);
                } catch (cleanupError) {
                    console.error(`Could not remove uncommitted payment proof for order #${orderId}.`, cleanupError);
                }
            }
            if (error.code === "ER_DUP_ENTRY") {
                response.status(409).json({ error: "This transaction reference has already been submitted." });
                return;
            }
            handleError(response, error);
        } finally {
            connection?.release();
        }
    });

    customer.patch("/orders/:id/lalamove-booking", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        let bookingUrl;
        try {
            bookingUrl = validateLalamoveBookingUrl(request.body);
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }

        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                "SELECT id, delivery_method, payment_status, fulfillment_status, order_type FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE",
                [orderId, request.customer.id]
            );
            if (!rows.length) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const order = rows[0];
            if (order.order_type === "Quick Inquiry"
                || order.delivery_method !== "Lalamove"
                || order.payment_status !== "Paid"
                || order.fulfillment_status !== "Ready for Rider Pickup") {
                await connection.rollback();
                response.status(409).json({ error: "The Lalamove link can only be submitted after payment is verified and the order is ready for rider pickup." });
                return;
            }
            await connection.execute(
                "UPDATE orders SET lalamove_booking_url = ?, lalamove_booking_submitted_at = CURRENT_TIMESTAMP WHERE id = ? AND customer_id = ? AND delivery_method = ? AND payment_status = ?",
                [bookingUrl, orderId, request.customer.id, "Lalamove", "Paid"]
            );
            await connection.commit();
            response.json({ success: true, lalamoveBookingUrl: bookingUrl });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    customer.patch("/orders/:id/cancel", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }

        await expireStaleReservations(true);
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                "SELECT id, status, order_type, payment_status FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE",
                [orderId, request.customer.id]
            );
            if (!rows.length) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }

            const order = rows[0];
            if (order.order_type === "Quick Inquiry"
                || !["Pending", "Confirmed", "Payment Verification", "Payment Rejected"].includes(String(order.status))
                || order.payment_status === "Paid") {
                await connection.rollback();
                response.status(409).json({ error: "Only unpaid pending or confirmed orders can be cancelled." });
                return;
            }

            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, fulfillment_status = ?, reservation_expires_at = NULL WHERE id = ? AND customer_id = ? AND status IN (?, ?, ?, ?) AND payment_status <> ? AND order_type <> ?",
                ["Cancelled", "Cancelled", orderId, request.customer.id, "Pending", "Confirmed", "Payment Verification", "Payment Rejected", "Paid", "Quick Inquiry"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This order can no longer be cancelled." });
                return;
            }

            await releaseOrderReservations(
                connection,
                orderId,
                null,
                "Released after customer cancellation."
            );

            await connection.commit();
            response.json({ success: true, status: "Cancelled" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    app.use("/api/customer", customer);

    app.post("/api/admin/login", requireSameOriginJson, loginLimit, async (request, response) => {
        const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
        const password = typeof request.body?.password === "string" ? request.body.password : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            || email.length > 254
            || !password
            || password.length > 200) {
            response.status(400).json({ error: "Enter a valid email address and password." });
            return;
        }
        try {
            const [admins] = await pool.execute(
                "SELECT id, email, password_hash, role FROM admins WHERE email = ? LIMIT 1",
                [email]
            );
            const admin = admins[0];
            const passwordMatches = await passwordCompare(password, admin?.password_hash || dummyPasswordHash);
            if (!passwordMatches || !admin) {
                response.status(401).json({ error: "Incorrect email or password." });
                return;
            }
            await regenerateSession(request);
            request.session.adminId = admin.id;
            await saveSession(request);
            response.json({ email: admin.email, role: admin.role || "administrator" });
        } catch (error) {
            handleError(response, error);
        }
    });

    const admin = express.Router();
    admin.use((request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
            requireSameOriginJson(request, response, next);
            return;
        }
        next();
    });
    admin.use(async (request, response, next) => {
        try {
            const adminId = request.session?.adminId;
            if (!adminId) {
                clearSessionCookie(response, secureCookie, sessionCookieName);
                response.status(401).json({ error: "Your session has expired. Please sign in again." });
                return;
            }
            const [rows] = await pool.execute(
                "SELECT id, email, role FROM admins WHERE id = ? LIMIT 1",
                [adminId]
            );
            if (!rows.length) {
                await destroySession(request);
                clearSessionCookie(response, secureCookie, sessionCookieName);
                response.status(401).json({ error: "Your session has expired. Please sign in again." });
                return;
            }
            request.admin = { ...rows[0], role: rows[0].role || "administrator" };
            if (!adminRoles.has(request.admin.role)) {
                response.status(403).json({ error: "This account has an unsupported administrator role." });
                return;
            }
            if (!canAccessAdminRoute(request.admin.role, request.method, request.path)) {
                response.status(403).json({ error: "Your administrator role cannot access this operation." });
                return;
            }
            next();
        } catch (error) {
            next(error);
        }
    });

    admin.get("/session", (request, response) => {
        response.json({ email: request.admin.email, role: request.admin.role });
    });

    admin.post("/logout", async (request, response) => {
        try {
            await destroySession(request);
            clearSessionCookie(response, secureCookie, sessionCookieName);
            response.json({ success: true });
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/content", async (request, response) => {
        try {
            const [contentRows] = await pool.execute(
                "SELECT content_key, content_value FROM site_content"
            );
            const [productRows] = await pool.execute(
                "SELECT id, name, category, price, wholesale_price, unit, image, description, CASE WHEN stock_quantity IS NULL THEN NULL ELSE stock_quantity - stock_reserved_quantity END AS stock_quantity FROM products ORDER BY id"
            );
            const content = { ...defaultSiteContent, products: productRows.map(normalizeProduct) };
            for (const row of contentRows) content[row.content_key] = row.content_value;
            response.json(content);
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.put("/content", async (request, response) => {
        let validated;
        try {
            validated = validateSiteContent(request.body);
        } catch (error) {
            error.status = 400;
            handleError(response, error);
            return;
        }
        const { content, products } = validated;
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const productIds = products.map(product => product.id);
            const productPlaceholders = productIds.map(() => "?").join(", ");
            const [reservedProducts] = await connection.execute(
                `SELECT id, name, stock_reserved_quantity FROM products WHERE id NOT IN (${productPlaceholders}) AND stock_reserved_quantity > 0 FOR UPDATE`,
                productIds
            );
            if (reservedProducts.length > 0) {
                await connection.rollback();
                response.status(409).json({
                    error: `Cannot remove ${reservedProducts[0].name} while ${reservedProducts[0].stock_reserved_quantity || "some"} units are reserved for open orders.`
                });
                return;
            }
            await connection.execute("DELETE FROM site_content");
            for (const [key, value] of Object.entries(content)) {
                await connection.execute(
                    "INSERT INTO site_content (content_key, content_value) VALUES (?, ?)",
                    [key, value]
                );
            }
            for (const product of products) {
                await connection.execute(
                    "INSERT INTO products (id, name, category, price, wholesale_price, unit, image, description, stock_quantity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), category = VALUES(category), price = VALUES(price), wholesale_price = VALUES(wholesale_price), unit = VALUES(unit), image = VALUES(image), description = VALUES(description)",
                    [product.id, product.name, product.category, product.price, product.wholesalePrice, product.unit, product.image, product.desc, product.stockQuantity]
                );
            }
            await connection.execute(
                `DELETE FROM products WHERE id NOT IN (${productIds.map(() => "?").join(", ")})`,
                productIds
            );
            await connection.commit();
            response.json({ success: true });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.get("/inventory", async (request, response) => {
        try {
            await expireStaleReservations();
            const [rows] = await pool.execute(
                "SELECT id, name, unit, stock_quantity, stock_reserved_quantity FROM products ORDER BY id"
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                name: row.name,
                unit: row.unit,
                stockQuantity: row.stock_quantity === null
                    ? null
                    : Number(row.stock_quantity) - Number(row.stock_reserved_quantity),
                onHandQuantity: row.stock_quantity === null ? null : Number(row.stock_quantity),
                reservedQuantity: Number(row.stock_reserved_quantity),
                availableQuantity: row.stock_quantity === null
                    ? null
                    : Number(row.stock_quantity) - Number(row.stock_reserved_quantity)
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.post("/inventory/:id/restock", async (request, response) => {
        const id = Number(request.params.id);
        const quantity = request.body?.quantity;
        if (!Number.isInteger(id) || id < 1
            || !Number.isInteger(quantity)
            || quantity <= 0
            || quantity > maxRestockQuantity) {
            response.status(400).json({ error: "Enter a whole-number quantity greater than zero." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                "SELECT id, name, stock_quantity, stock_reserved_quantity FROM products WHERE id = ? FOR UPDATE",
                [id]
            );
            if (!rows.length) {
                await connection.rollback();
                response.status(404).json({ error: "Product not found." });
                return;
            }
            const product = rows[0];
            const onHand = product.stock_quantity === null ? 0 : Number(product.stock_quantity);
            const reservedQuantity = Number(product.stock_reserved_quantity);
            if (!Number.isSafeInteger(onHand) || !Number.isSafeInteger(reservedQuantity)
                || onHand < reservedQuantity || onHand + quantity > maxStockQuantity) {
                await connection.rollback();
                response.status(400).json({ error: "The added quantity exceeds the maximum stock." });
                return;
            }
            await connection.execute(
                "UPDATE products SET stock_quantity = ? WHERE id = ?",
                [onHand + quantity, id]
            );
            await recordInventoryMovement(connection, {
                productId: id,
                orderId: null,
                productName: product.name,
                movementType: "restock",
                quantity,
                movementKey: `admin-restock:${randomUUID()}`,
                actorAdminId: request.admin.id,
                details: "Stock added by an administrator."
            });
            await connection.commit();
            response.json({ success: true });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.put("/inventory/:id", async (request, response) => {
        const id = Number(request.params.id);
        const quantity = Object.prototype.hasOwnProperty.call(request.body || {}, "onHandQuantity")
            ? request.body.onHandQuantity
            : request.body?.stockQuantity;
        if (!Number.isInteger(id) || id < 1
            || (quantity !== null
                && (typeof quantity !== "number"
                    || !Number.isSafeInteger(quantity)
                    || quantity < 0
                    || quantity > maxStockQuantity))) {
            response.status(400).json({ error: "Enter a whole-number on-hand quantity or leave it untracked." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                "SELECT id, name, stock_quantity, stock_reserved_quantity FROM products WHERE id = ? FOR UPDATE",
                [id]
            );
            if (!rows.length) {
                await connection.rollback();
                response.status(404).json({ error: "Product not found." });
                return;
            }
            const product = rows[0];
            const currentOnHand = product.stock_quantity === null ? null : Number(product.stock_quantity);
            const reservedQuantity = Number(product.stock_reserved_quantity);
            if (quantity === null && (reservedQuantity > 0 || (currentOnHand !== null && currentOnHand > 0))) {
                await connection.rollback();
                response.status(409).json({ error: "A product can only be set to untracked after its on-hand and reserved quantities reach zero." });
                return;
            }
            if (quantity !== null && quantity < reservedQuantity) {
                await connection.rollback();
                response.status(409).json({ error: "On-hand quantity cannot be lower than the quantity reserved for open orders." });
                return;
            }
            if (quantity !== currentOnHand) {
                await connection.execute(
                    "UPDATE products SET stock_quantity = ? WHERE id = ?",
                    [quantity, id]
                );
                const delta = currentOnHand === null ? quantity : quantity - currentOnHand;
                if (delta !== 0) {
                    await recordInventoryMovement(connection, {
                        productId: id,
                        orderId: null,
                        productName: product.name,
                        movementType: "adjustment",
                        quantity: delta,
                        movementKey: `admin-adjustment:${randomUUID()}`,
                        actorAdminId: request.admin.id,
                        details: "On-hand inventory adjusted by an administrator."
                    });
                }
            }
            await connection.commit();
            response.json({ success: true });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.get("/staff", async (request, response) => {
        try {
            const [rows] = await pool.execute(
                "SELECT id, email, role FROM admins ORDER BY email"
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                email: row.email,
                role: row.role || "administrator"
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/payments", async (request, response) => {
        try {
            const [rows] = await pool.execute(
                "SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type, orders.status, orders.payment_status, orders.payment_method, orders.total_amount, orders.payment_reference, orders.created_at, EXISTS (SELECT 1 FROM payments AS payment_record WHERE payment_record.order_id = orders.id AND payment_record.proof_object_key IS NOT NULL) AS proof_available FROM orders WHERE orders.order_type <> ? AND orders.payment_status IN (?, ?, ?) ORDER BY orders.created_at DESC, orders.id DESC",
                ["Quick Inquiry", "Submitted", "Under Verification", "Payment Verification"]
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                customerName: row.customer_name,
                customerPhone: row.customer_phone,
                orderType: row.order_type,
                status: row.status,
                paymentStatus: row.payment_status === "Payment Verification" ? "Under Verification" : row.payment_status,
                paymentMethod: row.payment_method,
                totalAmount: Number(row.total_amount),
                paymentReference: row.payment_reference,
                paymentProofAvailable: Boolean(row.proof_available),
                createdAt: row.created_at
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/fulfillment", async (request, response) => {
        try {
            const [rows] = await pool.execute(
                "SELECT orders.id, orders.customer_name, orders.customer_phone, orders.delivery_method, orders.fulfillment_status, preparation.ready_at FROM orders LEFT JOIN order_preparations AS preparation ON preparation.order_id = orders.id WHERE orders.order_type <> ? AND orders.payment_status = ? AND orders.fulfillment_status IN (?, ?) ORDER BY preparation.ready_at, orders.id",
                ["Quick Inquiry", "Paid", "Ready for Rider Pickup", "Ready for Pickup"]
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                customerName: row.customer_name,
                customerPhone: row.customer_phone,
                orderType: "Retail",
                deliveryMethod: row.delivery_method,
                paymentStatus: "Paid",
                fulfillmentStatus: row.fulfillment_status,
                preparationReadyAt: row.ready_at,
                createdAt: row.ready_at
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.post("/staff", async (request, response) => {
        const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
        const password = typeof request.body?.password === "string" ? request.body.password : "";
        const role = request.body?.role;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            || email.length > 254
            || password.length < 12
            || password.length > 200
            || !adminRoles.has(role)
            || role === "administrator") {
            response.status(400).json({ error: "Enter a valid email, a password of at least 12 characters, and a staff role." });
            return;
        }
        try {
            const passwordHashValue = await passwordHash(password, 12);
            const [result] = await pool.execute(
                "INSERT INTO admins (email, password_hash, role) VALUES (?, ?, ?)",
                [email, passwordHashValue, role]
            );
            response.status(201).json({ id: Number(result.insertId), email, role });
        } catch (error) {
            if (error.code === "ER_DUP_ENTRY") {
                response.status(409).json({ error: "An account with this email already exists." });
                return;
            }
            handleError(response, error);
        }
    });

    admin.patch("/staff/:id/role", async (request, response) => {
        const adminId = Number(request.params.id);
        const role = request.body?.role;
        if (!Number.isSafeInteger(adminId) || adminId < 1 || !adminRoles.has(role)) {
            response.status(400).json({ error: "Select a valid staff member and role." });
            return;
        }
        if (adminId === Number(request.admin.id) && role !== "administrator") {
            response.status(409).json({ error: "You cannot remove your own administrator access." });
            return;
        }
        try {
            if (role !== "administrator") {
                const [admins] = await pool.execute(
                    "SELECT COUNT(*) AS administrator_count FROM admins WHERE role = ?",
                    ["administrator"]
                );
                if (Number(admins[0]?.administrator_count || 0) <= 1) {
                    response.status(409).json({ error: "At least one administrator account must remain." });
                    return;
                }
            }
            const [result] = await pool.execute(
                "UPDATE admins SET role = ? WHERE id = ?",
                [role, adminId]
            );
            if (!result.affectedRows) {
                response.status(404).json({ error: "Staff member not found." });
                return;
            }
            response.json({ success: true, id: adminId, role });
        } catch (error) {
            handleError(response, error);
        }
    });

    async function getPreparationRows(orderId = null, queueOnly = false) {
        const orderFilter = orderId === null ? "" : "AND orders.id = ?";
        const queueFilter = queueOnly
            ? `AND orders.status NOT IN ('Cancelled', 'Completed', 'Expired')
                AND (
                    preparation.status <> 'Waiting for Preparation'
                    OR orders.payment_status = 'Paid'
                    OR (orders.payment_method = 'Cash' AND orders.delivery_method = 'Pickup')
                )`
            : "";
        const values = orderId === null ? [] : [orderId];
        const [rows] = await pool.execute(
            `SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type,
                orders.delivery_method, orders.payment_method, orders.total_amount, orders.status AS order_status,
                orders.payment_status, orders.created_at, preparation.status AS preparation_status,
                preparation.assigned_admin_id, assigned_admin.email AS assigned_admin_email,
                preparation.preparation_notes, preparation.quality_notes, preparation.started_at,
                preparation.quality_checked_at, preparation.ready_at,
                item.id AS order_item_id, item.product_name, item.quantity,
                item.preparation_verified_quantity, item.preparation_checked_at,
                item.packed_at
            FROM orders
            JOIN order_preparations AS preparation ON preparation.order_id = orders.id
            LEFT JOIN admins AS assigned_admin ON assigned_admin.id = preparation.assigned_admin_id
            LEFT JOIN order_items AS item ON item.order_id = orders.id
            WHERE orders.order_type <> 'Quick Inquiry' ${orderFilter} ${queueFilter}
            ORDER BY orders.created_at DESC, orders.id DESC, item.id`,
            values
        );
        const grouped = new Map();
        for (const row of rows) {
            let preparation = grouped.get(Number(row.id));
            if (!preparation) {
                preparation = {
                    orderId: Number(row.id),
                    customerName: row.customer_name,
                    customerPhone: row.customer_phone,
                    orderType: row.order_type,
                    deliveryMethod: row.delivery_method,
                    paymentMethod: row.payment_method,
                    paymentStatus: row.payment_status,
                    orderStatus: row.order_status,
                    totalAmount: Number(row.total_amount),
                    createdAt: row.created_at,
                    status: row.preparation_status,
                    assignedAdminId: row.assigned_admin_id === null ? null : Number(row.assigned_admin_id),
                    assignedAdminEmail: row.assigned_admin_email || null,
                    preparationNotes: row.preparation_notes || "",
                    qualityNotes: row.quality_notes || "",
                    startedAt: row.started_at,
                    qualityCheckedAt: row.quality_checked_at,
                    readyAt: row.ready_at,
                    items: [],
                    events: []
                };
                grouped.set(preparation.orderId, preparation);
            }
            if (row.order_item_id !== null && row.order_item_id !== undefined) {
                preparation.items.push({
                    id: Number(row.order_item_id),
                    name: row.product_name,
                    quantity: Number(row.quantity),
                    verifiedQuantity: row.preparation_verified_quantity === null
                        ? null
                        : Number(row.preparation_verified_quantity),
                    checkedAt: row.preparation_checked_at,
                    packedAt: row.packed_at
                });
            }
        }
        return [...grouped.values()];
    }

    admin.get("/preparation", async (request, response) => {
        try {
            response.json(await getPreparationRows(null, true));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders/:id/preparation", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        try {
            const [preparation] = await getPreparationRows(orderId);
            if (!preparation) {
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            const [events] = await pool.execute(
                "SELECT events.event_type, events.from_status, events.to_status, events.details, events.created_at, admins.email AS actor_email FROM order_preparation_events AS events LEFT JOIN admins ON admins.id = events.actor_admin_id WHERE events.order_id = ? ORDER BY events.created_at DESC, events.id DESC",
                [orderId]
            );
            preparation.events = events.map(event => ({
                eventType: event.event_type,
                fromStatus: event.from_status,
                toStatus: event.to_status,
                details: event.details,
                createdAt: event.created_at,
                actorEmail: event.actor_email
            }));
            response.json(preparation);
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders", async (request, response) => {
        try {
            await expireStaleReservations();
            const [rows] = await pool.execute(
                `SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type,
                    orders.delivery_method, orders.payment_method, orders.total_amount, orders.status,
                    orders.payment_status, orders.payment_reference, orders.payment_submitted_at,
                    orders.payment_rejection_reason, orders.payment_verified_at, orders.payment_verified_by,
                    orders.fulfillment_status, orders.lalamove_booking_url,
                    orders.lalamove_booking_submitted_at, admins.email AS payment_verified_by_email,
                    orders.created_at, latest_payment.id AS latest_payment_id,
                    latest_payment.status AS latest_payment_status,
                    latest_payment.transaction_reference AS latest_payment_reference,
                    latest_payment.submitted_at AS latest_payment_submitted_at,
                    latest_payment.rejection_reason AS latest_payment_rejection_reason,
                    latest_payment.verified_at AS latest_payment_verified_at,
                    latest_payment.proof_object_key AS latest_payment_proof_key,
                    latest_payment_admin.email AS latest_payment_verified_by_email,
                    preparation.status AS preparation_status, preparation.started_at AS preparation_started_at,
                    preparation.ready_at AS preparation_ready_at, fulfillment.rider_name,
                    fulfillment.rider_phone, fulfillment.vehicle_type, fulfillment.plate_number,
                    fulfillment.booking_reference, fulfillment.tracking_url, fulfillment.pickup_schedule,
                    fulfillment.authorized_collector, fulfillment.collector_phone, fulfillment.handoff_at,
                    handed_off_admin.email AS handed_off_by_email,
                    order_items.product_name, order_items.quantity, order_items.unit_price
                FROM orders
                LEFT JOIN order_items ON order_items.order_id = orders.id
                LEFT JOIN admins ON admins.id = orders.payment_verified_by
                ${latestPaymentJoin}
                LEFT JOIN admins AS latest_payment_admin ON latest_payment_admin.id = latest_payment.verified_by
                LEFT JOIN order_preparations AS preparation ON preparation.order_id = orders.id
                LEFT JOIN order_fulfillments AS fulfillment ON fulfillment.order_id = orders.id
                LEFT JOIN admins AS handed_off_admin ON handed_off_admin.id = fulfillment.handed_off_by
                ORDER BY orders.created_at DESC, orders.id DESC`
            );
            const orders = new Map();
            for (const row of rows) {
                let order = orders.get(Number(row.id));
                if (!order) {
                    order = normalizeOrder({ ...row, items: [] });
                    orders.set(order.id, order);
                }
                if (row.product_name !== null) {
                    order.items.push({
                        name: row.product_name,
                        qty: Number(row.quantity),
                        price: Number(row.unit_price)
                    });
                }
            }
            response.json([...orders.values()]);
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders/:id/payment-proof", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        try {
            const [rows] = await pool.execute(
                "SELECT payments.proof_object_key FROM payments JOIN orders ON orders.id = payments.order_id WHERE orders.id = ? AND payments.proof_object_key IS NOT NULL ORDER BY payments.id DESC LIMIT 1",
                [orderId]
            );
            if (!rows.length) {
                response.status(404).json({ error: "No payment proof is available for this order." });
                return;
            }
            response.redirect(303, await proofStorage.createDownloadUrl(rows[0].proof_object_key));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders/:id/payment-events", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        try {
            const [rows] = await pool.execute(
                "SELECT payment_events.event_type, payment_events.from_status, payment_events.to_status, payment_events.details, payment_events.created_at, admins.email AS actor_email FROM payment_events JOIN orders ON orders.id = payment_events.order_id LEFT JOIN admins ON admins.id = payment_events.actor_admin_id WHERE orders.id = ? ORDER BY payment_events.created_at, payment_events.id",
                [orderId]
            );
            response.json(rows.map(row => ({
                eventType: row.event_type,
                fromStatus: row.from_status,
                toStatus: row.to_status,
                details: row.details,
                createdAt: row.created_at,
                actorEmail: row.actor_email
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders/:id/fulfillment-events", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        try {
            const [rows] = await pool.execute(
                "SELECT events.event_type, events.details, events.created_at, admins.email AS actor_email FROM order_fulfillment_events AS events JOIN orders ON orders.id = events.order_id LEFT JOIN admins ON admins.id = events.actor_admin_id WHERE orders.id = ? ORDER BY events.created_at, events.id",
                [orderId]
            );
            response.json(rows.map(row => ({
                eventType: row.event_type,
                details: row.details,
                createdAt: row.created_at,
                actorEmail: row.actor_email
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    async function lockAdminOrder(connection, orderId) {
        const [rows] = await connection.execute(
            "SELECT orders.id, orders.customer_id, orders.order_type, orders.payment_method, orders.delivery_method, orders.status, orders.payment_status, orders.fulfillment_status, orders.total_amount, customers.email AS customer_email FROM orders LEFT JOIN customers ON customers.id = orders.customer_id WHERE orders.id = ? FOR UPDATE",
            [orderId]
        );
        return rows[0];
    }

    async function lockPreparationRecord(connection, orderId) {
        const [rows] = await connection.execute(
            "SELECT order_id, status, assigned_admin_id FROM order_preparations WHERE order_id = ? FOR UPDATE",
            [orderId]
        );
        return rows[0];
    }

    async function lockPreparationItems(connection, orderId) {
        const [rows] = await connection.execute(
            "SELECT id, product_name, quantity, preparation_verified_quantity, packed_at FROM order_items WHERE order_id = ? ORDER BY id FOR UPDATE",
            [orderId]
        );
        return rows;
    }

    async function lockLatestPayment(connection, orderId) {
        const [rows] = await connection.execute(
            "SELECT id, status FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE",
            [orderId]
        );
        return rows[0];
    }

    admin.patch("/orders/:id/payment/review", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const payment = await lockLatestPayment(connection, orderId);
            if (!payment || payment.status !== "Submitted"
                || order.payment_status !== "Submitted"
                || order.status !== "Payment Verification") {
                await connection.rollback();
                response.status(409).json({ error: "Only a newly submitted payment can be moved under verification." });
                return;
            }
            await connection.execute(
                "UPDATE payments SET status = ? WHERE id = ? AND status = ?",
                ["Under Verification", payment.id, "Submitted"]
            );
            await connection.execute(
                "INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status, actor_admin_id) VALUES (?, ?, ?, ?, ?, ?)",
                [payment.id, orderId, "ReviewStarted", "Submitted", "Under Verification", request.admin.id]
            );
            await connection.execute(
                "UPDATE orders SET payment_status = ? WHERE id = ? AND payment_status = ?",
                ["Under Verification", orderId, "Submitted"]
            );
            await connection.commit();
            response.json({ success: true, paymentStatus: "Under Verification" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/payment/approve", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        let customerEmail;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            if (order.order_type === "Quick Inquiry"
                || !["GCash", "PayMaya"].includes(order.payment_method)
                || !["Submitted", "Under Verification", "Payment Verification"].includes(order.payment_status)
                || order.status !== "Payment Verification") {
                await connection.rollback();
                response.status(409).json({ error: "Only a submitted GCash or PayMaya payment can be approved." });
                return;
            }
            const payment = await lockLatestPayment(connection, orderId);
            if (!payment || !["Submitted", "Under Verification"].includes(payment.status)) {
                await connection.rollback();
                response.status(409).json({ error: "The latest payment record is no longer awaiting verification." });
                return;
            }
            await connection.execute(
                "UPDATE payments SET status = ?, verified_at = CURRENT_TIMESTAMP, verified_by = ?, rejection_reason = NULL WHERE id = ? AND status IN (?, ?)",
                ["Paid", request.admin.id, payment.id, "Submitted", "Under Verification"]
            );
            await connection.execute(
                "INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status, actor_admin_id) VALUES (?, ?, ?, ?, ?, ?)",
                [payment.id, orderId, "PaymentApproved", payment.status, "Paid", request.admin.id]
            );
            await deductOrderReservations(connection, orderId, request.admin.id);
            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, payment_status = ?, payment_verified_at = CURRENT_TIMESTAMP, payment_verified_by = ?, payment_rejection_reason = NULL, reservation_expires_at = NULL WHERE id = ? AND status = ? AND payment_status IN (?, ?, ?)",
                ["Confirmed", "Paid", request.admin.id, orderId, "Payment Verification", "Submitted", "Under Verification", "Payment Verification"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This payment has already been reviewed." });
                return;
            }
            customerEmail = order.customer_email;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "paymentVerified");
            response.json({ success: true, paymentStatus: "Paid", status: "Confirmed" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/payment/reject", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        let reason;
        try {
            reason = validatePaymentRejection(request.body);
        } catch (error) {
            response.status(400).json({ error: error.message });
            return;
        }
        const connection = await pool.getConnection();
        let customerEmail;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            if (!["Submitted", "Under Verification", "Payment Verification"].includes(order.payment_status)
                || order.status !== "Payment Verification") {
                await connection.rollback();
                response.status(409).json({ error: "Only a submitted payment can be rejected." });
                return;
            }
            const payment = await lockLatestPayment(connection, orderId);
            if (!payment || !["Submitted", "Under Verification"].includes(payment.status)) {
                await connection.rollback();
                response.status(409).json({ error: "The latest payment record is no longer awaiting verification." });
                return;
            }
            await connection.execute(
                "UPDATE payments SET status = ?, rejection_reason = ? WHERE id = ? AND status IN (?, ?)",
                ["Rejected", reason, payment.id, "Submitted", "Under Verification"]
            );
            await connection.execute(
                "INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status, actor_admin_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [payment.id, orderId, "PaymentRejected", payment.status, "Rejected", request.admin.id, reason]
            );
            await releaseOrderReservations(
                connection,
                orderId,
                request.admin.id,
                `Released after payment rejection: ${reason}`
            );
            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, payment_status = ?, payment_rejection_reason = ?, reservation_expires_at = NULL WHERE id = ? AND status = ? AND payment_status IN (?, ?, ?)",
                ["Payment Rejected", "Rejected", reason, orderId, "Payment Verification", "Submitted", "Under Verification", "Payment Verification"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This payment has already been reviewed." });
                return;
            }
            customerEmail = order.customer_email;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "paymentRejected", { reason });
            response.json({ success: true, paymentStatus: "Rejected", status: "Payment Rejected" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/cash-payment", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        await expireStaleReservations(true);
        const connection = await pool.getConnection();
        let customerEmail;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            if (order.payment_method !== "Cash"
                || order.delivery_method !== "Pickup"
                || order.payment_status !== "Unpaid"
                || ["Cancelled", "Completed", "Expired"].includes(order.status)) {
                await connection.rollback();
                response.status(409).json({ error: "Only an unpaid Cash store-pickup order can be marked paid." });
                return;
            }
            const [paymentResult] = await connection.execute(
                "INSERT INTO payments (order_id, payment_method, amount_paid, status, submitted_at, verified_at, verified_by) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)",
                [orderId, "Cash", Number(order.total_amount), "Paid", request.admin.id]
            );
            await connection.execute(
                "INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status, actor_admin_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [paymentResult.insertId, orderId, "CashPaymentRecorded", "Unpaid", "Paid", request.admin.id, "Cash payment recorded by an administrator."]
            );
            await deductOrderReservations(connection, orderId, request.admin.id);
            const [result] = await connection.execute(
                "UPDATE orders SET payment_status = ?, payment_verified_at = CURRENT_TIMESTAMP, payment_verified_by = ?, reservation_expires_at = NULL WHERE id = ? AND payment_method = ? AND delivery_method = ? AND payment_status = ?",
                ["Paid", request.admin.id, orderId, "Cash", "Pickup", "Unpaid"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This cash payment has already been recorded." });
                return;
            }
            customerEmail = order.customer_email;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "paymentVerified");
            response.json({ success: true, paymentStatus: "Paid" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation/assignment", async (request, response) => {
        const orderId = Number(request.params.id);
        const adminId = request.body?.adminId;
        if (!Number.isSafeInteger(orderId) || orderId < 1
            || (adminId !== null && (!Number.isSafeInteger(adminId) || adminId < 1))) {
            response.status(400).json({ error: "Select a valid staff member or leave the order unassigned." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            if (preparation.status === "Ready for Fulfillment" || order.status === "Completed") {
                await connection.rollback();
                response.status(409).json({ error: "Staff cannot be reassigned after preparation is complete." });
                return;
            }
            let assignedEmail = null;
            if (adminId !== null) {
                const [staff] = await connection.execute(
                    "SELECT id, email FROM admins WHERE id = ?",
                    [adminId]
                );
                if (!staff.length) {
                    await connection.rollback();
                    response.status(404).json({ error: "Staff member not found." });
                    return;
                }
                assignedEmail = staff[0].email;
            }
            await connection.execute(
                "UPDATE order_preparations SET assigned_admin_id = ?, updated_by = ? WHERE order_id = ?",
                [adminId, request.admin.id, orderId]
            );
            await recordPreparationEvent(connection, {
                orderId,
                eventType: "Assigned",
                fromStatus: preparation.status,
                toStatus: preparation.status,
                actorAdminId: request.admin.id,
                details: assignedEmail ? `Assigned to ${assignedEmail}.` : "Preparation assignment cleared."
            });
            await connection.commit();
            response.json({ success: true, assignedAdminId: adminId, assignedAdminEmail: assignedEmail });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation/notes", async (request, response) => {
        const orderId = Number(request.params.id);
        const notes = request.body?.notes;
        if (!Number.isSafeInteger(orderId) || orderId < 1
            || typeof notes !== "string"
            || notes.trim().length > 2000) {
            response.status(400).json({ error: "Preparation notes must be 2,000 characters or fewer." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            await connection.execute(
                "UPDATE order_preparations SET preparation_notes = ?, updated_by = ? WHERE order_id = ?",
                [notes.trim() || null, request.admin.id, orderId]
            );
            await recordPreparationEvent(connection, {
                orderId,
                eventType: "NotesUpdated",
                fromStatus: preparation.status,
                toStatus: preparation.status,
                actorAdminId: request.admin.id,
                details: "Preparation notes updated."
            });
            await connection.commit();
            response.json({ success: true });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation/checklist", async (request, response) => {
        const orderId = Number(request.params.id);
        const updates = request.body?.items;
        if (!Number.isSafeInteger(orderId) || orderId < 1
            || !Array.isArray(updates)
            || updates.length < 1
            || updates.length > 100
            || updates.some(item =>
                !Number.isSafeInteger(item?.orderItemId)
                || item.orderItemId < 1
                || !Number.isSafeInteger(item.verifiedQuantity)
                || item.verifiedQuantity < 0
                || typeof item.packed !== "boolean"
            )
            || new Set(updates.map(item => item.orderItemId)).size !== updates.length) {
            response.status(400).json({ error: "Submit a complete product quantity and packing checklist." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            if (!["Preparing", "Quality Checking"].includes(preparation.status)) {
                await connection.rollback();
                response.status(409).json({ error: "The checklist can only be updated while preparation is in progress." });
                return;
            }
            const items = await lockPreparationItems(connection, orderId);
            const requestedById = new Map(updates.map(item => [item.orderItemId, item]));
            if (items.length !== updates.length
                || items.some(item => !requestedById.has(Number(item.id)))) {
                await connection.rollback();
                response.status(400).json({ error: "The checklist must include every product in this order." });
                return;
            }
            for (const item of items) {
                const update = requestedById.get(Number(item.id));
                if (update.verifiedQuantity !== Number(item.quantity)) {
                    await connection.rollback();
                    response.status(409).json({
                        error: `Verified quantity for ${item.product_name} must match the ordered quantity (${item.quantity}).`
                    });
                    return;
                }
                const sql = update.packed
                    ? "UPDATE order_items SET preparation_verified_quantity = ?, preparation_checked_at = CURRENT_TIMESTAMP, preparation_checked_by = ?, packed_at = CURRENT_TIMESTAMP, packed_by = ? WHERE id = ? AND order_id = ? AND quantity = ?"
                    : "UPDATE order_items SET preparation_verified_quantity = ?, preparation_checked_at = CURRENT_TIMESTAMP, preparation_checked_by = ?, packed_at = NULL, packed_by = NULL WHERE id = ? AND order_id = ? AND quantity = ?";
                const values = update.packed
                    ? [update.verifiedQuantity, request.admin.id, request.admin.id, item.id, orderId, item.quantity]
                    : [update.verifiedQuantity, request.admin.id, item.id, orderId, item.quantity];
                await connection.execute(sql, values);
            }
            const nextStatus = preparation.status === "Quality Checking"
                ? "Preparing"
                : preparation.status;
            await connection.execute(
                "UPDATE order_preparations SET status = ?, quality_checked_at = NULL, quality_notes = NULL, updated_by = ? WHERE order_id = ?",
                [nextStatus, request.admin.id, orderId]
            );
            await recordPreparationEvent(connection, {
                orderId,
                eventType: "ChecklistUpdated",
                fromStatus: preparation.status,
                toStatus: nextStatus,
                actorAdminId: request.admin.id,
                details: preparation.status === "Quality Checking"
                    ? `${items.length} product checks saved; repeat quality inspection before fulfillment.`
                    : `${items.length} product quantity and packing checks saved.`
            });
            await connection.commit();
            response.json({ success: true });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation/quality", async (request, response) => {
        const orderId = Number(request.params.id);
        const passed = request.body?.passed;
        const notes = typeof request.body?.notes === "string" ? request.body.notes.trim() : "";
        if (!Number.isSafeInteger(orderId) || orderId < 1
            || typeof passed !== "boolean"
            || notes.length > 1000
            || (!passed && !notes)) {
            response.status(400).json({ error: "Record a quality-check result and provide notes when it fails." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            if (preparation.status !== "Preparing" || order.status !== "Preparing") {
                await connection.rollback();
                response.status(409).json({ error: "Quality inspection is only available after preparation starts." });
                return;
            }
            const items = await lockPreparationItems(connection, orderId);
            if (items.length === 0 || items.some(item =>
                Number(item.preparation_verified_quantity) !== Number(item.quantity) || !item.packed_at
            )) {
                await connection.rollback();
                response.status(409).json({ error: "Verify and pack every ordered product before quality inspection." });
                return;
            }
            const nextStatus = passed ? "Quality Checking" : preparation.status;
            const [result] = await connection.execute(
                "UPDATE order_preparations SET status = ?, quality_notes = ?, quality_checked_at = ?, updated_by = ? WHERE order_id = ?",
                [nextStatus, notes || null, passed ? new Date() : null, request.admin.id, orderId]
            );
            if (passed && !result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This preparation is no longer ready for quality inspection." });
                return;
            }
            await recordPreparationEvent(connection, {
                orderId,
                eventType: passed ? "QualityCheckPassed" : "QualityCheckFailed",
                fromStatus: preparation.status,
                toStatus: nextStatus,
                actorAdminId: request.admin.id,
                details: notes || "Quality inspection passed."
            });
            await connection.commit();
            response.json({ success: true, status: nextStatus, qualityNotes: notes });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation/ready", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            if (preparation.status !== "Quality Checking" || order.status !== "Preparing") {
                await connection.rollback();
                response.status(409).json({ error: "Complete quality inspection before marking the order ready for fulfillment." });
                return;
            }
            const items = await lockPreparationItems(connection, orderId);
            if (items.length === 0 || items.some(item =>
                Number(item.preparation_verified_quantity) !== Number(item.quantity) || !item.packed_at
            )) {
                await connection.rollback();
                response.status(409).json({ error: "Verify and pack every ordered product before marking it ready." });
                return;
            }
            const [result] = await connection.execute(
                "UPDATE order_preparations SET status = ?, ready_at = CURRENT_TIMESTAMP, updated_by = ? WHERE order_id = ? AND status = ?",
                ["Ready for Fulfillment", request.admin.id, orderId, "Quality Checking"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This preparation is no longer ready to be completed." });
                return;
            }
            await recordPreparationEvent(connection, {
                orderId,
                eventType: "ReadyForFulfillment",
                fromStatus: preparation.status,
                toStatus: "Ready for Fulfillment",
                actorAdminId: request.admin.id,
                details: "Preparation, packing, and quality checks are complete."
            });
            await connection.commit();
            response.json({ success: true, status: "Ready for Fulfillment" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/preparation", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        let customerEmail;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            const cashPickupException = order.payment_method === "Cash" && order.delivery_method === "Pickup";
            if (order.order_type === "Quick Inquiry"
                || !["Pending", "Confirmed"].includes(order.status)
                || (order.payment_status !== "Paid" && !cashPickupException)
                || preparation.status !== "Waiting for Preparation") {
                await connection.rollback();
                response.status(409).json({ error: "Preparation requires verified payment, except for Cash store-pickup orders." });
                return;
            }
            const requestedAssignee = request.body?.assignedAdminId;
            const assignedAdminId = requestedAssignee === undefined
                ? request.admin.id
                : requestedAssignee;
            if (assignedAdminId !== null
                && (!Number.isSafeInteger(assignedAdminId) || assignedAdminId < 1)) {
                await connection.rollback();
                response.status(400).json({ error: "Select a valid staff member." });
                return;
            }
            if (assignedAdminId !== null) {
                const [staff] = await connection.execute(
                    "SELECT id FROM admins WHERE id = ?",
                    [assignedAdminId]
                );
                if (!staff.length) {
                    await connection.rollback();
                    response.status(404).json({ error: "Staff member not found." });
                    return;
                }
            }
            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND status IN (?, ?) AND fulfillment_status IN (?, ?) AND (payment_status = ? OR (payment_method = ? AND delivery_method = ?)) AND order_type <> ?",
                ["Preparing", "Preparing", orderId, "Pending", "Confirmed", "Pending", "Confirmed", "Paid", "Cash", "Pickup", "Quick Inquiry"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This order is no longer eligible for preparation." });
                return;
            }
            const [preparationResult] = await connection.execute(
                "UPDATE order_preparations SET status = ?, assigned_admin_id = ?, started_at = CURRENT_TIMESTAMP, updated_by = ? WHERE order_id = ? AND status = ?",
                ["Preparing", assignedAdminId, request.admin.id, orderId, "Waiting for Preparation"]
            );
            if (!preparationResult.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This order is no longer waiting for preparation." });
                return;
            }
            await recordPreparationEvent(connection, {
                orderId,
                eventType: "Started",
                fromStatus: "Waiting for Preparation",
                toStatus: "Preparing",
                actorAdminId: request.admin.id,
                details: `Preparation started by ${request.admin.email}.`
            });
            customerEmail = order.customer_email;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "preparing");
            response.json({ success: true, status: "Preparing", fulfillmentStatus: "Preparing" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/ready", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        let customerEmail;
        let deliveryMethod;
        let readyStatus;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            const preparation = await lockPreparationRecord(connection, orderId);
            if (!preparation) {
                await connection.rollback();
                response.status(404).json({ error: "Preparation record not found." });
                return;
            }
            if (order.order_type === "Quick Inquiry"
                || order.status !== "Preparing"
                || order.fulfillment_status !== "Preparing"
                || order.payment_status !== "Paid"
                || preparation.status !== "Ready for Fulfillment") {
                await connection.rollback();
                response.status(409).json({ error: "An order can only be marked ready after payment and preparation checks are complete." });
                return;
            }
            readyStatus = order.delivery_method === "Lalamove"
                ? "Ready for Rider Pickup"
                : "Ready for Pickup";
            const [result] = await connection.execute(
                "UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND status = ? AND fulfillment_status = ? AND payment_status = ?",
                [readyStatus, readyStatus, orderId, "Preparing", "Preparing", "Paid"]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This order is no longer eligible to be marked ready." });
                return;
            }
            customerEmail = order.customer_email;
            deliveryMethod = order.delivery_method;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "ready", { deliveryMethod });
            response.json({ success: true, status: readyStatus, fulfillmentStatus: readyStatus });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/delivered", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }
        const connection = await pool.getConnection();
        let customerEmail;
        try {
            await connection.beginTransaction();
            const order = await lockAdminOrder(connection, orderId);
            if (!order) {
                await connection.rollback();
                response.status(404).json({ error: "Order not found." });
                return;
            }
            if (order.order_type === "Quick Inquiry"
                || order.payment_status !== "Paid"
                || !["Ready for Rider Pickup", "Ready for Pickup"].includes(order.fulfillment_status)) {
                await connection.rollback();
                response.status(409).json({ error: "Only a paid order that is ready for delivery or pickup can be marked delivered." });
                return;
            }
            let handoff;
            try {
                handoff = validateFulfillmentHandoff(request.body, order);
            } catch (error) {
                await connection.rollback();
                response.status(400).json({ error: error.message });
                return;
            }
            const [result] = await connection.execute(
                "INSERT INTO order_fulfillments (order_id, rider_name, rider_phone, vehicle_type, plate_number, booking_reference, tracking_url, pickup_schedule, authorized_collector, collector_phone, handoff_at, handed_off_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?) ON DUPLICATE KEY UPDATE rider_name = VALUES(rider_name), rider_phone = VALUES(rider_phone), vehicle_type = VALUES(vehicle_type), plate_number = VALUES(plate_number), booking_reference = VALUES(booking_reference), tracking_url = VALUES(tracking_url), pickup_schedule = VALUES(pickup_schedule), authorized_collector = VALUES(authorized_collector), collector_phone = VALUES(collector_phone), handoff_at = CURRENT_TIMESTAMP, handed_off_by = VALUES(handed_off_by)",
                [
                    orderId,
                    handoff.riderName,
                    handoff.riderPhone,
                    handoff.vehicleType,
                    handoff.plateNumber,
                    handoff.bookingReference,
                    handoff.trackingUrl,
                    handoff.pickupSchedule,
                    handoff.authorizedCollector,
                    handoff.collectorPhone,
                    request.admin.id
                ]
            );
            if (!result.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "The handoff details could not be recorded." });
                return;
            }
            const [statusResult] = await connection.execute(
                "UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND payment_status = ? AND fulfillment_status = ?",
                ["Completed", "Completed", orderId, "Paid", order.fulfillment_status]
            );
            if (!statusResult.affectedRows) {
                await connection.rollback();
                response.status(409).json({ error: "This order is no longer eligible for handoff." });
                return;
            }
            await connection.execute(
                "INSERT INTO order_fulfillment_events (order_id, event_type, details, actor_admin_id) VALUES (?, ?, ?, ?)",
                [
                    orderId,
                    order.delivery_method === "Lalamove" ? "RiderHandoff" : "PickupHandoff",
                    order.delivery_method === "Lalamove"
                        ? `Rider ${handoff.riderName} verified; booking ${handoff.bookingReference} handed off by ${request.admin.email}.`
                        : `Collector ${handoff.authorizedCollector} verified for pickup; released by ${request.admin.email}.`,
                    request.admin.id
                ]
            );
            customerEmail = order.customer_email;
            await connection.commit();
            await notifyCustomer(customerEmail, orderId, "completed");
            response.json({ success: true, status: "Completed", fulfillmentStatus: "Completed" });
        } catch (error) {
            await connection.rollback();
            handleError(response, error);
        } finally {
            connection.release();
        }
    });

    admin.patch("/orders/:id/confirm", async (request, response) => {
        const orderId = Number(request.params.id);
        if (!Number.isSafeInteger(orderId) || orderId < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }

        try {
            const [result] = await pool.execute(
                "UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND status = ? AND order_type <> ? AND fulfillment_status = ?",
                ["Confirmed", "Pending", orderId, "Pending", "Quick Inquiry", "Pending"]
            );
            if (!result.affectedRows) {
                const [rows] = await pool.execute(
                    "SELECT id, status, order_type, payment_status FROM orders WHERE id = ? LIMIT 1",
                    [orderId]
                );
                if (!rows.length) {
                    response.status(404).json({ error: "Order not found." });
                    return;
                }
                response.status(409).json({ error: "Only pending client orders can be confirmed." });
                return;
            }
            response.json({ success: true, status: "Confirmed" });
        } catch (error) {
            handleError(response, error);
        }
    });

    app.use("/api/admin", admin);

    app.get("/admin.html", async (request, response, next) => {
        try {
            const adminId = request.session?.adminId;
            if (!adminId) {
                clearSessionCookie(response, secureCookie, sessionCookieName);
                response.redirect("/admin-login.html");
                return;
            }
            const [rows] = await pool.execute(
                "SELECT id FROM admins WHERE id = ? LIMIT 1",
                [adminId]
            );
            if (!rows.length) {
                await destroySession(request);
                clearSessionCookie(response, secureCookie, sessionCookieName);
                response.redirect("/admin-login.html");
                return;
            }
            response.setHeader("Cache-Control", "no-store");
            response.sendFile(path.join(root, "admin.html"));
        } catch (error) {
            next(error);
        }
    });

    app.get("/api/*path", (request, response) => {
        response.status(404).json({ error: "API endpoint not found." });
    });

    app.use("/assets", express.static(path.join(root, "assets"), { dotfiles: "deny", fallthrough: false }));
    app.use("/css", express.static(path.join(root, "css"), { dotfiles: "deny", fallthrough: false }));
    app.use("/js", express.static(path.join(root, "js"), { dotfiles: "deny", fallthrough: false }));
    app.get(["/", "/index.html", "/admin-login.html", "/customer.html"], (request, response) => {
        const fileName = request.path === "/admin-login.html"
            ? "admin-login.html"
            : request.path === "/customer.html" ? "customer.html" : "index.html";
        response.sendFile(path.join(root, fileName));
    });
    app.use((error, request, response, next) => {
        if (response.headersSent) {
            next(error);
            return;
        }
        if (error instanceof multer.MulterError) {
            response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
                error: error.code === "LIMIT_FILE_SIZE"
                    ? "Payment proof files must be 4 MB or smaller."
                    : error.code === "LIMIT_UNEXPECTED_FILE"
                        ? "Upload no more than one payment proof file."
                        : "Payment form fields exceed the allowed limits."
            });
            return;
        }
        if (error.type === "entity.parse.failed") {
            response.status(400).json({ error: "Request body must be valid JSON." });
            return;
        }
        console.error(error);
        response.status(500).json({ error: "The request could not be completed. Please try again." });
    });

    return app;
}
