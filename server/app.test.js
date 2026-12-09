import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import session from "express-session";
import { createApp } from "./app.js";
import { defaultSiteContent } from "../js/site-content.js";

const orders = [];
const customers = [];
const staffUsers = [];
const payments = [];
const paymentEvents = [];
const preparations = new Map();
const preparationEvents = [];
const fulfillmentRecords = new Map();
const fulfillmentEvents = [];
const uploadedProofs = new Map();
const sentNotifications = [];
const stockQuantities = new Map(defaultSiteContent.products.map(product => [product.id, null]));
const reservedQuantities = new Map(defaultSiteContent.products.map(product => [product.id, 0]));
const inventoryMovements = [];
let nextOrderId = 1;
let nextCustomerId = 1;
let nextAdminId = 2;
let nextPaymentId = 1;
let nextOrderItemId = 1;
let nextPreparationEventId = 1;
const pool = {
    async query() {
        return [[{ ready: 1 }]];
    },
    async execute(sql, values = []) {
        if (sql.includes("FROM site_content")) return [[], []];
        if (sql.includes("FROM orders WHERE customer_id = ? AND idempotency_key = ?")) {
            const order = orders.find(item =>
                item.customerId === values[0] && item.idempotencyKey === values[1]
            );
            return [order ? [{ id: order.id }] : [], []];
        }
        if (sql.includes("SELECT id, name, category, price, wholesale_price, unit, image, description, CASE")) {
            return [defaultSiteContent.products.map(product => ({
                id: product.id,
                name: product.name,
                category: product.category,
                price: product.price,
                wholesale_price: product.wholesalePrice ?? null,
                unit: product.unit,
                image: product.image,
                description: product.desc,
                stock_quantity: stockQuantities.get(product.id) === null
                    ? null
                    : stockQuantities.get(product.id) - reservedQuantities.get(product.id)
            })), []];
        }
        if (sql.includes("SELECT id, name, unit, stock_quantity, stock_reserved_quantity FROM products")) {
            return [defaultSiteContent.products.map(product => ({
                id: product.id,
                name: product.name,
                unit: product.unit,
                stock_quantity: stockQuantities.get(product.id),
                stock_reserved_quantity: reservedQuantities.get(product.id)
            })), []];
        }
        if (sql.includes("SELECT payments.proof_object_key")) {
            const payment = payments.filter(item => item.orderId === values[0] && item.proofKey).at(-1);
            return [payment ? [{ proof_object_key: payment.proofKey }] : [], []];
        }
        if (sql.includes("SELECT payment_events.event_type")) {
            return [paymentEvents
                .filter(event => event.orderId === values[0])
                .map(event => ({
                    event_type: event.eventType,
                    from_status: event.fromStatus,
                    to_status: event.toStatus,
                    details: event.details,
                    created_at: event.createdAt,
                    actor_email: event.actorAdminId === 1 ? "admin@example.com" : null
                })), []];
        }
        if (sql.includes("FROM order_fulfillment_events AS events")) {
            return [fulfillmentEvents.filter(event => event.orderId === values[0])
                .map(event => ({
                    event_type: event.eventType,
                    details: event.details,
                    created_at: event.createdAt,
                    actor_email: event.actorAdminId === 1 ? "admin@example.com" : null
                })), []];
        }
        if (sql.includes("FROM orders WHERE orders.order_type <> ? AND orders.payment_status IN")) {
            return [orders.filter(order =>
                order.orderType !== values[0] && values.slice(1).includes(order.paymentStatus)
            ).map(order => ({
                id: order.id,
                customer_name: order.customerName,
                customer_phone: order.customerPhone,
                order_type: order.orderType,
                status: order.status,
                payment_status: order.paymentStatus,
                payment_method: order.paymentMethod,
                total_amount: order.totalAmount,
                payment_reference: order.paymentReference,
                created_at: new Date()
            })), []];
        }
        if (sql.includes("FROM orders LEFT JOIN order_preparations AS preparation")) {
            return [orders.filter(order =>
                order.orderType !== values[0]
                && order.paymentStatus === values[1]
                && values.slice(2).includes(order.fulfillmentStatus)
            ).map(order => ({
                id: order.id,
                customer_name: order.customerName,
                customer_phone: order.customerPhone,
                delivery_method: order.deliveryMethod,
                fulfillment_status: order.fulfillmentStatus,
                ready_at: preparations.get(order.id)?.readyAt || null
            })), []];
        }
        if (sql.includes("SET stock_quantity = COALESCE(stock_quantity, 0) + ?")) {
            const [quantity, id, maxCurrentQuantity] = values;
            const currentQuantity = stockQuantities.get(id);
            if (currentQuantity === undefined || (currentQuantity ?? 0) > maxCurrentQuantity) {
                return [{ affectedRows: 0 }, []];
            }
            stockQuantities.set(id, (currentQuantity ?? 0) + quantity);
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("UPDATE products SET stock_quantity = stock_quantity + ?")) {
            const [quantity, id] = values;
            const currentQuantity = stockQuantities.get(id);
            if (currentQuantity === null || currentQuantity === undefined) return [{ affectedRows: 0 }, []];
            stockQuantities.set(id, currentQuantity + quantity);
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("UPDATE products SET stock_quantity")) {
            const [quantity, id] = values;
            const currentQuantity = stockQuantities.get(id);
            if (currentQuantity === undefined) return [{ affectedRows: 0 }, []];
            stockQuantities.set(id, quantity);
            return [{ affectedRows: currentQuantity === quantity ? 0 : 1 }, []];
        }
        if (sql.includes("SELECT id FROM products WHERE id = ?")) {
            return [stockQuantities.has(values[0]) ? [{ id: values[0] }] : [], []];
        }
        if (sql.includes("SELECT id, name, price, wholesale_price FROM products")) {
            return [defaultSiteContent.products
                .filter(product => values.includes(product.id))
                .map(product => ({
                    id: product.id,
                    name: product.name,
                    price: product.id === 1 ? 950 : product.price,
                    wholesale_price: product.wholesalePrice ?? null
                })), []];
        }
        if (sql.includes("SELECT id, email, password_hash")) {
            const admin = values[0] === "admin@example.com"
                ? { id: 1, email: "admin@example.com", password_hash: "test-hash", role: "administrator" }
                : staffUsers.find(user => user.email === values[0]);
            return [admin ? [{ ...admin }] : [], []];
        }
        if (sql.startsWith("SELECT id, email, role FROM admins ORDER BY email")) {
            return [[{ id: 1, email: "admin@example.com", role: "administrator" }, ...staffUsers.map(user => ({ ...user }))], []];
        }
        if (sql.startsWith("INSERT INTO admins (email, password_hash, role)")) {
            const user = { id: nextAdminId++, email: values[0], password_hash: values[1], role: values[2] };
            staffUsers.push(user);
            return [{ insertId: user.id, affectedRows: 1 }, []];
        }
        if (sql.startsWith("SELECT COUNT(*) AS administrator_count")) {
            return [[{ administrator_count: staffUsers.filter(user => user.role === values[0]).length + 1 }], []];
        }
        if (sql.startsWith("UPDATE admins SET role = ?")) {
            const user = staffUsers.find(item => item.id === values[1]);
            if (!user) return [{ affectedRows: 0 }, []];
            user.role = values[0];
            return [{ affectedRows: 1 }, []];
        }
        if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ?")) {
            const [status, fulfillmentStatus, id, expectedStatus, excludedType, expectedFulfillment] = values;
            const order = orders.find(item => item.id === id);
            if (!order || order.status !== expectedStatus || order.orderType === excludedType
                || order.fulfillmentStatus !== expectedFulfillment) {
                return [{ affectedRows: 0 }, []];
            }
            order.status = status;
            order.fulfillmentStatus = fulfillmentStatus;
            return [{ affectedRows: 1 }, []];
        }
        if (sql.startsWith("SELECT id, status, order_type FROM orders WHERE id = ?")
            || sql.startsWith("SELECT id, status, order_type, payment_status FROM orders WHERE id = ? LIMIT 1")) {
            const order = orders.find(item => item.id === values[0]);
            return [order ? [{
                id: order.id,
                status: order.status,
                order_type: order.orderType,
                payment_status: order.paymentStatus
            }] : [], []];
        }
        if (sql.includes("INSERT INTO customers")) {
            const [fullName, phone, email, passwordHash] = values;
            if (customers.some(customer => customer.email === email)) {
                const error = new Error("Duplicate customer email");
                error.code = "ER_DUP_ENTRY";
                throw error;
            }
            const customer = { id: nextCustomerId++, full_name: fullName, phone, email, password_hash: passwordHash };
            customers.push(customer);
            return [{ insertId: customer.id, affectedRows: 1 }, []];
        }
        if (sql.includes("SELECT id, full_name, phone, email, password_hash FROM customers")) {
            return [customers.filter(customer => customer.email === values[0]), []];
        }
        if (sql.includes("SELECT id, full_name, phone, email FROM customers WHERE id = ?")) {
            return [customers
                .filter(customer => customer.id === values[0])
                .map(({ id, full_name, phone, email }) => ({ id, full_name, phone, email })), []];
        }
        if (sql.includes("WHERE orders.customer_id = ?")) {
            const customerOrders = orders.filter(order => order.customerId === values[0]);
            return [customerOrders.flatMap(order => (order.items || []).length
                ? order.items.map(item => ({
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    total_amount: order.totalAmount,
                    payment_status: order.paymentStatus,
                    payment_reference: order.paymentReference,
                    payment_submitted_at: order.paymentSubmittedAt,
                    payment_rejection_reason: order.paymentRejectionReason,
                    payment_verified_at: order.paymentVerifiedAt,
                    payment_verified_by: order.paymentVerifiedBy,
                    payment_verified_by_email: order.paymentVerifiedBy === 1 ? "admin@example.com" : null,
                    latest_payment_status: payments.filter(payment => payment.orderId === order.id).at(-1)?.status,
                    latest_payment_reference: payments.filter(payment => payment.orderId === order.id).at(-1)?.reference,
                    latest_payment_submitted_at: payments.filter(payment => payment.orderId === order.id).at(-1)?.submittedAt,
                    latest_payment_rejection_reason: payments.filter(payment => payment.orderId === order.id).at(-1)?.rejectionReason,
                    latest_payment_verified_at: payments.filter(payment => payment.orderId === order.id).at(-1)?.verifiedAt,
                    preparation_status: preparations.get(order.id)?.status,
                    preparation_started_at: preparations.get(order.id)?.startedAt,
                    preparation_ready_at: preparations.get(order.id)?.readyAt,
                    ...fulfillmentRecords.get(order.id),
                    status: order.status,
                    fulfillment_status: order.fulfillmentStatus,
                    created_at: new Date(),
                    product_id: item[1],
                    product_name: item[2],
                    quantity: item[3],
                    unit_price: item[4]
                }))
                : [{
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    total_amount: order.totalAmount,
                    status: order.status,
                    payment_status: order.paymentStatus,
                    payment_reference: order.paymentReference,
                    payment_submitted_at: order.paymentSubmittedAt,
                    payment_rejection_reason: order.paymentRejectionReason,
                    payment_verified_at: order.paymentVerifiedAt,
                    payment_verified_by: order.paymentVerifiedBy,
                    payment_verified_by_email: order.paymentVerifiedBy === 1 ? "admin@example.com" : null,
                    latest_payment_status: payments.filter(payment => payment.orderId === order.id).at(-1)?.status,
                    latest_payment_reference: payments.filter(payment => payment.orderId === order.id).at(-1)?.reference,
                    latest_payment_submitted_at: payments.filter(payment => payment.orderId === order.id).at(-1)?.submittedAt,
                    latest_payment_rejection_reason: payments.filter(payment => payment.orderId === order.id).at(-1)?.rejectionReason,
                    latest_payment_verified_at: payments.filter(payment => payment.orderId === order.id).at(-1)?.verifiedAt,
                    latest_payment_proof_key: payments.filter(payment => payment.orderId === order.id).at(-1)?.proofKey,
                    latest_payment_verified_by_email: payments.filter(payment => payment.orderId === order.id).at(-1)?.verifiedBy === 1 ? "admin@example.com" : null,
                    preparation_status: preparations.get(order.id)?.status,
                    preparation_started_at: preparations.get(order.id)?.startedAt,
                    preparation_ready_at: preparations.get(order.id)?.readyAt,
                    ...fulfillmentRecords.get(order.id),
                    fulfillment_status: order.fulfillmentStatus,
                    created_at: new Date(),
                    product_id: null,
                    product_name: null,
                    quantity: null,
                    unit_price: null
                }]), []];
        }
        if (sql.includes("SELECT id, email, role FROM admins WHERE id = ?")) {
            const admin = values[0] === 1
                ? { id: 1, email: "admin@example.com", role: "administrator" }
                : staffUsers.find(user => user.id === values[0]);
            return [admin ? [{ id: admin.id, email: admin.email, role: admin.role }] : [], []];
        }
        if (sql.includes("FROM order_preparation_events AS events")) {
            return [preparationEvents.filter(event => event.orderId === values[0])
                .sort((first, second) => second.id - first.id)
                .map(event => ({
                    event_type: event.eventType,
                    from_status: event.fromStatus,
                    to_status: event.toStatus,
                    details: event.details,
                    created_at: event.createdAt,
                    actor_email: event.actorAdminId === 1 ? "admin@example.com" : null
                })), []];
        }
        if (sql.includes("orders.status AS order_status")) {
            const filterOrderId = sql.includes("AND orders.id = ?") ? values[0] : null;
            const records = [...preparations.values()].filter(preparation => {
                const order = orders.find(item => item.id === preparation.orderId);
                if (!order || order.orderType === "Quick Inquiry") return false;
                if (filterOrderId !== null && order.id !== filterOrderId) return false;
                if (sql.includes("orders.status NOT IN")) {
                    if (["Cancelled", "Completed", "Expired"].includes(order.status)) return false;
                    if (preparation.status === "Waiting for Preparation"
                        && order.paymentStatus !== "Paid"
                        && !(order.paymentMethod === "Cash" && order.deliveryMethod === "Pickup")) return false;
                }
                return true;
            });
            return [records.flatMap(preparation => {
                const order = orders.find(item => item.id === preparation.orderId);
                return order.items.length ? order.items.map(item => ({
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    payment_status: order.paymentStatus,
                    total_amount: order.totalAmount,
                    order_status: order.status,
                    created_at: new Date(),
                    preparation_status: preparation.status,
                    assigned_admin_id: preparation.assignedAdminId,
                    assigned_admin_email: preparation.assignedAdminId === 1 ? "admin@example.com" : null,
                    preparation_notes: preparation.notes,
                    quality_notes: preparation.qualityNotes,
                    started_at: preparation.startedAt,
                    quality_checked_at: preparation.qualityCheckedAt,
                    ready_at: preparation.readyAt,
                    order_item_id: item.id,
                    product_name: item[2],
                    quantity: item[3],
                    preparation_verified_quantity: item.preparationVerifiedQuantity ?? null,
                    preparation_checked_at: item.preparationCheckedAt ?? null,
                    packed_at: item.packedAt ?? null
                })) : [{
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    payment_status: order.paymentStatus,
                    total_amount: order.totalAmount,
                    order_status: order.status,
                    created_at: new Date(),
                    preparation_status: preparation.status,
                    assigned_admin_id: preparation.assignedAdminId,
                    assigned_admin_email: preparation.assignedAdminId === 1 ? "admin@example.com" : null,
                    preparation_notes: preparation.notes,
                    quality_notes: preparation.qualityNotes,
                    started_at: preparation.startedAt,
                    quality_checked_at: preparation.qualityCheckedAt,
                    ready_at: preparation.readyAt,
                    order_item_id: null
                }];
            }), []];
        }
        if (sql.includes("SELECT id FROM admins WHERE id = ?")) {
            return [values[0] === 1 ? [{ id: 1 }] : [], []];
        }
        if (sql.includes("FROM orders") && sql.includes("LEFT JOIN order_items")) {
            return [orders.flatMap(order => (order.items || []).length
                ? order.items.map(item => ({
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    total_amount: order.totalAmount,
                    status: order.status,
                    payment_status: order.paymentStatus,
                    payment_reference: order.paymentReference,
                    payment_submitted_at: order.paymentSubmittedAt,
                    payment_rejection_reason: order.paymentRejectionReason,
                    payment_verified_at: order.paymentVerifiedAt,
                    payment_verified_by: order.paymentVerifiedBy,
                    payment_verified_by_email: order.paymentVerifiedBy === 1 ? "admin@example.com" : null,
                    preparation_status: preparations.get(order.id)?.status,
                    preparation_started_at: preparations.get(order.id)?.startedAt,
                    preparation_ready_at: preparations.get(order.id)?.readyAt,
                    ...fulfillmentRecords.get(order.id),
                    status: order.status,
                    handed_off_by_email: fulfillmentRecords.get(order.id)?.handed_off_by === 1 ? "admin@example.com" : null,
                    fulfillment_status: order.fulfillmentStatus,
                    created_at: new Date(),
                    product_name: item[2],
                    quantity: item[3],
                    unit_price: item[4]
                }))
                : [{
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    payment_method: order.paymentMethod,
                    total_amount: order.totalAmount,
                    payment_status: order.paymentStatus,
                    payment_reference: order.paymentReference,
                    payment_submitted_at: order.paymentSubmittedAt,
                    payment_rejection_reason: order.paymentRejectionReason,
                    payment_verified_at: order.paymentVerifiedAt,
                    payment_verified_by: order.paymentVerifiedBy,
                    payment_verified_by_email: order.paymentVerifiedBy === 1 ? "admin@example.com" : null,
                    preparation_status: preparations.get(order.id)?.status,
                    preparation_started_at: preparations.get(order.id)?.startedAt,
                    preparation_ready_at: preparations.get(order.id)?.readyAt,
                    ...fulfillmentRecords.get(order.id),
                    status: order.status,
                    handed_off_by_email: fulfillmentRecords.get(order.id)?.handed_off_by === 1 ? "admin@example.com" : null,
                    fulfillment_status: order.fulfillmentStatus,
                    created_at: new Date(),
                    product_name: null,
                    quantity: null,
                    unit_price: null
                }]), []];

        }
        throw new Error(`Unexpected SQL in test: ${sql}`);
    },
    async getConnection() {
        return {
            async beginTransaction() {},
            async commit() {},
            async rollback() {},
            release() {},
            async execute(sql, values = []) {
                if (sql.startsWith("INSERT INTO order_fulfillments (order_id, pickup_schedule)")) {
                    fulfillmentRecords.set(values[0], { pickup_schedule: values[1] });
                    return [{ insertId: values[0], affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO order_fulfillments")) {
                    const [
                        orderId, riderName, riderPhone, vehicleType, plateNumber, bookingReference,
                        trackingUrl, pickupSchedule, authorizedCollector, collectorPhone, handedOffBy
                    ] = values;
                    fulfillmentRecords.set(orderId, {
                        ...fulfillmentRecords.get(orderId),
                        rider_name: riderName,
                        rider_phone: riderPhone,
                        vehicle_type: vehicleType,
                        plate_number: plateNumber,
                        booking_reference: bookingReference,
                        tracking_url: trackingUrl,
                        pickup_schedule: pickupSchedule,
                        authorized_collector: authorizedCollector,
                        collector_phone: collectorPhone,
                        handoff_at: new Date(),
                        handed_off_by: handedOffBy
                    });
                    return [{ insertId: orderId, affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO order_fulfillment_events")) {
                    fulfillmentEvents.push({
                        orderId: values[0],
                        eventType: values[1],
                        details: values[2],
                        actorAdminId: values[3],
                        createdAt: new Date()
                    });
                    return [{ insertId: fulfillmentEvents.length, affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND payment_status = ? AND fulfillment_status = ?")) {
                    const [status, fulfillmentStatus, orderId, paymentStatus, expectedFulfillmentStatus] = values;
                    const order = orders.find(item => item.id === orderId);
                    if (!order || order.paymentStatus !== paymentStatus
                        || order.fulfillmentStatus !== expectedFulfillmentStatus) {
                        return [{ affectedRows: 0 }, []];
                    }
                    order.status = status;
                    order.fulfillmentStatus = fulfillmentStatus;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT id FROM orders WHERE reservation_expires_at")) {
                    return [orders.filter(order =>
                        order.reservationExpiresAt
                        && order.reservationExpiresAt <= Date.now()
                        && order.paymentStatus === values[0]
                        && values.slice(1, 4).includes(order.status)
                    ).map(order => ({ id: order.id })), []];
                }
                if (sql.startsWith("INSERT INTO inventory_movements")) {
                    const [productId, orderId, productName, movementType, quantity, movementKey, actorAdminId, details] = values;
                    if (inventoryMovements.some(movement => movement.movementKey === movementKey)) {
                        const error = new Error("Duplicate inventory movement key");
                        error.code = "ER_DUP_ENTRY";
                        throw error;
                    }
                    inventoryMovements.push({
                        productId,
                        orderId,
                        productName,
                        movementType,
                        quantity,
                        movementKey,
                        actorAdminId,
                        details
                    });
                    return [{ insertId: inventoryMovements.length, affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO order_preparations")) {
                    preparations.set(values[0], {
                        orderId: values[0],
                        status: values[1],
                        assignedAdminId: null,
                        notes: null,
                        qualityNotes: null,
                        startedAt: null,
                        qualityCheckedAt: null,
                        readyAt: null,
                        updatedBy: null
                    });
                    return [{ insertId: values[0], affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO order_preparation_events")) {
                    preparationEvents.push({
                        id: nextPreparationEventId++,
                        orderId: values[0],
                        eventType: values[1],
                        fromStatus: values[2],
                        toStatus: values[3],
                        actorAdminId: values[4] || null,
                        details: values[5] || null,
                        createdAt: new Date()
                    });
                    return [{ insertId: nextPreparationEventId - 1, affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT order_id, status, assigned_admin_id FROM order_preparations")) {
                    const preparation = preparations.get(values[0]);
                    return [preparation ? [{
                        order_id: preparation.orderId,
                        status: preparation.status,
                        assigned_admin_id: preparation.assignedAdminId
                    }] : [], []];
                }
                if (sql.startsWith("SELECT id, email FROM admins WHERE id = ?")) {
                    return [values[0] === 1 ? [{ id: 1, email: "admin@example.com" }] : [], []];
                }
                if (sql.startsWith("SELECT id FROM admins WHERE id = ?")) {
                    return [values[0] === 1 ? [{ id: 1 }] : [], []];
                }
                if (sql.startsWith("SELECT id, product_name, quantity, preparation_verified_quantity, packed_at FROM order_items")) {
                    const order = orders.find(item => item.id === values[0]);
                    return [order ? order.items.map(item => ({
                        id: item.id,
                        product_name: item[2],
                        quantity: item[3],
                        preparation_verified_quantity: item.preparationVerifiedQuantity ?? null,
                        packed_at: item.packedAt ?? null
                    })) : [], []];
                }
                if (sql.startsWith("UPDATE order_preparations SET assigned_admin_id")) {
                    const [assignedAdminId, updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation) return [{ affectedRows: 0 }, []];
                    preparation.assignedAdminId = assignedAdminId;
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET preparation_notes")) {
                    const [notes, updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation) return [{ affectedRows: 0 }, []];
                    preparation.notes = notes;
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET status = ?, assigned_admin_id")) {
                    const [status, assignedAdminId, updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation || preparation.status !== values[4]) return [{ affectedRows: 0 }, []];
                    preparation.status = status;
                    preparation.assignedAdminId = assignedAdminId;
                    preparation.startedAt = new Date();
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET status = ?, quality_notes")) {
                    const [status, notes, checkedAt, updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation) return [{ affectedRows: 0 }, []];
                    preparation.status = status;
                    preparation.qualityNotes = notes;
                    preparation.qualityCheckedAt = checkedAt;
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET status = ?, quality_checked_at = NULL")) {
                    const [status, updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation) return [{ affectedRows: 0 }, []];
                    preparation.status = status;
                    preparation.qualityNotes = null;
                    preparation.qualityCheckedAt = null;
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET status = ?, ready_at")) {
                    const [status, updatedBy, orderId, expectedStatus] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation || preparation.status !== expectedStatus) return [{ affectedRows: 0 }, []];
                    preparation.status = status;
                    preparation.readyAt = new Date();
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_preparations SET updated_by")) {
                    const [updatedBy, orderId] = values;
                    const preparation = preparations.get(orderId);
                    if (!preparation) return [{ affectedRows: 0 }, []];
                    preparation.updatedBy = updatedBy;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_items SET preparation_verified_quantity")) {
                    const orderItemId = sql.includes("packed_at = CURRENT_TIMESTAMP")
                        ? values[3]
                        : values[2];
                    const orderId = sql.includes("packed_at = CURRENT_TIMESTAMP")
                        ? values[4]
                        : values[3];
                    const quantity = sql.includes("packed_at = CURRENT_TIMESTAMP")
                        ? values[5]
                        : values[4];
                    const item = orders.find(order => order.id === orderId)
                        ?.items.find(candidate => candidate.id === orderItemId);
                    if (!item || item[3] !== quantity) return [{ affectedRows: 0 }, []];
                    item.preparationVerifiedQuantity = values[0];
                    item.preparationCheckedAt = new Date();
                    if (sql.includes("packed_at = CURRENT_TIMESTAMP")) {
                        item.packedAt = new Date();
                        item.packedBy = values[2];
                    } else {
                        item.packedAt = null;
                        item.packedBy = null;
                    }
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT orders.id, orders.customer_id, orders.order_type")) {
                    const order = orders.find(item => item.id === values[0]);
                    const customer = customers.find(item => item.id === order?.customerId);
                    return [order ? [{
                        id: order.id,
                        customer_id: order.customerId,
                        order_type: order.orderType,
                        payment_method: order.paymentMethod,
                        delivery_method: order.deliveryMethod,
                        status: order.status,
                        payment_status: order.paymentStatus,
                        fulfillment_status: order.fulfillmentStatus,
                        total_amount: order.totalAmount,
                        customer_email: customer?.email
                    }] : [], []];
                }
                if (sql.startsWith("SELECT id, status FROM payments WHERE order_id = ?")) {
                    const payment = payments.filter(item => item.orderId === values[0]).at(-1);
                    return [payment ? [{ id: payment.id, status: payment.status }] : [], []];
                }
                if (sql.startsWith("INSERT INTO payments")) {
                    const payment = sql.includes("reference_fingerprint")
                        ? {
                            orderId: values[0],
                            method: values[1],
                            amount: values[2],
                            reference: values[3],
                            fingerprint: values[4],
                            proofKey: values[5],
                            status: values[7],
                            submittedAt: new Date()
                        }
                        : {
                            orderId: values[0],
                            method: values[1],
                            amount: values[2],
                            status: values[3],
                            verifiedBy: values[4],
                            submittedAt: new Date(),
                            verifiedAt: new Date()
                        };
                    if (payment.fingerprint && payments.some(item => item.fingerprint === payment.fingerprint)) {
                        const error = new Error("Duplicate transaction reference");
                        error.code = "ER_DUP_ENTRY";
                        throw error;
                    }
                    payment.id = nextPaymentId++;
                    payments.push(payment);
                    return [{ insertId: payment.id, affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO payment_events")) {
                    paymentEvents.push({
                        paymentId: values[0],
                        orderId: values[1],
                        eventType: values[2],
                        fromStatus: values[3],
                        toStatus: values[4],
                        actorAdminId: values[5] || null,
                        details: values[6] || null,
                        createdAt: new Date()
                    });
                    return [{ insertId: paymentEvents.length, affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE payments SET status = ?")) {
                    const payment = payments.find(item => item.id === values[sql.includes("rejection_reason") ? 2 : 1]);
                    if (!payment) return [{ affectedRows: 0 }, []];
                    payment.status = values[0];
                    if (sql.includes("rejection_reason")) payment.rejectionReason = values[1];
                    if (sql.includes("verified_at")) {
                        payment.verifiedBy = values[1];
                        payment.verifiedAt = new Date();
                    }
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET payment_status = ? WHERE id = ?")) {
                    const [status, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order) return [{ affectedRows: 0 }, []];
                    order.paymentStatus = status;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT id, order_type, payment_method, status, payment_status, total_amount FROM orders")) {
                    const order = orders.find(item => item.id === values[0] && item.customerId === values[1]);
                    return [order ? [{
                        id: order.id,
                        order_type: order.orderType,
                        payment_method: order.paymentMethod,
                        status: order.status,
                        payment_status: order.paymentStatus,
                        total_amount: order.totalAmount
                    }] : [], []];
                }
                if (sql.startsWith("SELECT id, status, order_type, payment_status FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE")) {
                    const order = orders.find(item => item.id === values[0] && item.customerId === values[1]);
                    return [order ? [{
                        id: order.id,
                        status: order.status,
                        order_type: order.orderType,
                        payment_status: order.paymentStatus
                    }] : [], []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, payment_status = ?, payment_reference = ?")) {
                    const [status, paymentStatus, reference, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order) return [{ affectedRows: 0 }, []];
                    order.status = status;
                    order.paymentStatus = paymentStatus;
                    order.paymentReference = reference;
                    order.paymentSubmittedAt = new Date();
                    order.paymentRejectionReason = null;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ?, reservation_expires_at = NULL WHERE id = ? AND customer_id = ?")) {
                    const [status, fulfillmentStatus, id, customerId, ...conditions] = values;
                    const order = orders.find(item => item.id === id && item.customerId === customerId);
                    const allowedStatuses = conditions.slice(0, 4);
                    if (!order || !allowedStatuses.includes(order.status)
                        || order.paymentStatus === "Paid"
                        || order.orderType === "Quick Inquiry") {
                        return [{ affectedRows: 0 }, []];
                    }
                    order.status = status;
                    order.fulfillmentStatus = fulfillmentStatus;
                    order.reservationExpiresAt = null;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, payment_status = ?, payment_rejection_reason = ?")) {
                    const [status, paymentStatus, reason, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order || !values.slice(5).includes(order.paymentStatus)) return [{ affectedRows: 0 }, []];
                    order.status = status;
                    order.paymentStatus = paymentStatus;
                    order.paymentRejectionReason = reason;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, payment_status = ?, payment_verified_at")) {
                    const [status, paymentStatus, adminId, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order || !values.slice(5).includes(order.paymentStatus)) return [{ affectedRows: 0 }, []];
                    order.status = status;
                    order.paymentStatus = paymentStatus;
                    order.paymentVerifiedAt = new Date();
                    order.paymentVerifiedBy = adminId;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET payment_status = ?, payment_verified_at")) {
                    const [paymentStatus, adminId, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order || order.paymentStatus !== "Unpaid") return [{ affectedRows: 0 }, []];
                    order.paymentStatus = paymentStatus;
                    order.paymentVerifiedAt = new Date();
                    order.paymentVerifiedBy = adminId;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND status IN")) {
                    const [status, fulfillmentStatus, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order || !["Pending", "Confirmed"].includes(order.status)
                        || !(order.paymentStatus === "Paid"
                            || (order.paymentMethod === "Cash" && order.deliveryMethod === "Pickup"))
                        || order.orderType === "Quick Inquiry") {
                        return [{ affectedRows: 0 }, []];
                    }
                    order.status = status;
                    order.fulfillmentStatus = fulfillmentStatus;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ? WHERE id = ? AND status = ? AND fulfillment_status = ?")) {
                    const [status, fulfillmentStatus, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order || order.status !== "Preparing"
                        || order.fulfillmentStatus !== "Preparing"
                        || order.paymentStatus !== "Paid") {
                        return [{ affectedRows: 0 }, []];
                    }
                    order.status = status;
                    order.fulfillmentStatus = fulfillmentStatus;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT id, product_id, product_name, stock_reserved_quantity, stock_deducted_quantity FROM order_items")) {
                    const order = orders.find(item => item.id === values[0]);
                    return [order ? order.items.map(item => ({
                        id: item.id,
                        product_id: item[1],
                        product_name: item[2],
                        stock_reserved_quantity: item[5],
                        stock_deducted_quantity: item.stock_deducted_quantity ?? 0
                    })) : [], []];
                }
                if (sql.startsWith("UPDATE products SET stock_reserved_quantity = stock_reserved_quantity + ?")) {
                    const [quantity, id, minAvailable] = values;
                    const onHand = stockQuantities.get(id);
                    const reserved = reservedQuantities.get(id);
                    if (onHand === null || onHand === undefined || onHand - reserved < minAvailable) {
                        return [{ affectedRows: 0 }, []];
                    }
                    reservedQuantities.set(id, reserved + quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE products SET stock_reserved_quantity = stock_reserved_quantity - ?")) {
                    const [quantity, id, minimum] = values;
                    const reserved = reservedQuantities.get(id);
                    if (reserved < minimum) return [{ affectedRows: 0 }, []];
                    reservedQuantities.set(id, reserved - quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE products SET stock_quantity = stock_quantity - ?, stock_reserved_quantity")) {
                    const [quantity, reservedQuantity, id, minOnHand, minReserved] = values;
                    const onHand = stockQuantities.get(id);
                    const reserved = reservedQuantities.get(id);
                    if (onHand < minOnHand || reserved < minReserved) return [{ affectedRows: 0 }, []];
                    stockQuantities.set(id, onHand - quantity);
                    reservedQuantities.set(id, reserved - reservedQuantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_items SET stock_reserved_quantity = 0, stock_deducted_quantity = ?")) {
                    const [quantity, itemId] = values;
                    const item = orders.flatMap(order => order.items).find(candidate => candidate.id === itemId);
                    if (!item || item[5] !== quantity || (item.stock_deducted_quantity ?? 0) !== 0) return [{ affectedRows: 0 }, []];
                    item[5] = 0;
                    item.stock_deducted_quantity = quantity;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE order_items SET stock_reserved_quantity = 0 WHERE id = ?")) {
                    const [itemId, quantity] = values;
                    const item = orders.flatMap(order => order.items).find(candidate => candidate.id === itemId);
                    if (!item || item[5] !== quantity || (item.stock_deducted_quantity ?? 0) !== 0) return [{ affectedRows: 0 }, []];
                    item[5] = 0;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE products SET stock_quantity = stock_quantity + ?")) {
                    const [quantity, id] = values;
                    const currentQuantity = stockQuantities.get(id);
                    if (currentQuantity === null || currentQuantity === undefined) {
                        return [{ affectedRows: 0 }, []];
                    }
                    stockQuantities.set(id, currentQuantity + quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("SELECT id, stock_quantity, stock_reserved_quantity FROM products WHERE id IN")) {
                    return [values
                        .filter(id => stockQuantities.has(id))
                        .map(id => ({
                            id,
                            stock_quantity: stockQuantities.get(id),
                            stock_reserved_quantity: reservedQuantities.get(id)
                        })), []];
                }
                if (sql.startsWith("SELECT id, name, stock_quantity, stock_reserved_quantity FROM products WHERE id = ? FOR UPDATE")) {
                    const id = values[0];
                    const product = defaultSiteContent.products.find(item => item.id === id);
                    return [product ? [{
                        id,
                        name: product.name,
                        stock_quantity: stockQuantities.get(id),
                        stock_reserved_quantity: reservedQuantities.get(id)
                    }] : [], []];
                }
                if (sql.startsWith("UPDATE products SET stock_quantity = ? WHERE id = ?")) {
                    const [quantity, id] = values;
                    if (!stockQuantities.has(id)) return [{ affectedRows: 0 }, []];
                    stockQuantities.set(id, quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE products SET stock_quantity")) {
                    const [quantity, id] = values;
                    stockQuantities.set(id, quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("UPDATE orders SET status = ?, fulfillment_status = ?, reservation_expires_at = NULL WHERE id = ? AND payment_status = ?")) {
                    const [status, fulfillmentStatus, id] = values;
                    const order = orders.find(item => item.id === id);
                    if (!order) return [{ affectedRows: 0 }, []];
                    order.status = status;
                    order.fulfillmentStatus = fulfillmentStatus;
                    order.reservationExpiresAt = null;
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO orders")) {
                    const id = nextOrderId++;
                    orders.push({
                        id,
                        customerId: values[0],
                        reservationExpiresAt: values[8] ? new Date(values[8]).getTime() : null,
                        idempotencyKey: values[9],
                        customerName: values[1],
                        customerPhone: values[2],
                        orderType: values[3],
                        deliveryMethod: values[4],
                        paymentMethod: values[5],
                        totalAmount: values[6],
                        status: values[7],
                        paymentStatus: "Unpaid",
                        paymentReference: null,
                        paymentSubmittedAt: null,
                        paymentRejectionReason: null,
                        paymentVerifiedAt: null,
                        paymentVerifiedBy: null,
                        fulfillmentStatus: "Pending",
                        items: []
                    });
                    return [{ insertId: id }, []];
                }
                if (sql.startsWith("INSERT INTO order_items")) {
                    const order = orders.find(item => item.id === values[0]);
                    const item = [...values];
                    item.id = nextOrderItemId++;
                    item.stock_deducted_quantity = 0;
                    order.items.push(item);
                    return [{ insertId: item.id }, []];
                }
                throw new Error(`Unexpected transaction SQL in test: ${sql}`);
            }
        };
    }
};

const server = createServer(createApp({
    pool,
    sessionStore: new session.MemoryStore(),
    env: {
        NODE_ENV: "test",
        SESSION_HOURS: "1",
        SESSION_SECRET: "test-session-secret-with-at-least-32-characters"
    },
    passwordHash: async () => "customer-hash",
    passwordCompare: async (password, hash) =>
        (password === "correct-password" && hash === "test-hash")
        || (password === "customer-password" && hash === "customer-hash"),
    proofStorage: {
        isConfigured: true,
        async put(key, body, contentType) {
            uploadedProofs.set(key, { body, contentType });
        },
        async createDownloadUrl(key) {
            if (!uploadedProofs.has(key)) throw new Error("Missing mock proof object.");
            return "https://proof.example.test/signed";
        },
        async delete(key) {
            uploadedProofs.delete(key);
        }
    },
    sendNotification: async notification => {
        sentNotifications.push(notification);
    }
}));
let baseUrl;
let orderCustomerSequence = 0;
let idempotencyTestCustomer;

before(async () => {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

async function createOrderCustomer() {
    orderCustomerSequence += 1;
    const response = await fetch(`${baseUrl}/api/customer/register`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            Origin: baseUrl
        },
        body: JSON.stringify({
            fullName: `Order Customer ${orderCustomerSequence}`,
            phone: `0912345678${orderCustomerSequence}`,
            email: `order-customer-${orderCustomerSequence}@example.com`,
            password: "customer-password"
        })
    });
    assert.equal(response.status, 201);
    return {
        customer: await response.json(),
        cookie: response.headers.get("set-cookie").split(";")[0]
    };
}

function authenticatedOrderHeaders(cookie) {
    return {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "Idempotency-Key": randomUUID(),
        Origin: baseUrl,
        Cookie: cookie
    };
}

async function finishPreparation(orderId, headers) {
    const preparationResponse = await fetch(`${baseUrl}/api/admin/orders/${orderId}/preparation`, {
        headers: { Cookie: headers.Cookie }
    });
    const preparation = await preparationResponse.json();
    if (!preparationResponse.ok) throw new Error(preparation.error || "Could not load preparation details.");
    const checklist = await fetch(`${baseUrl}/api/admin/orders/${orderId}/preparation/checklist`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
            items: preparation.items.map(item => ({
                orderItemId: item.id,
                verifiedQuantity: item.quantity,
                packed: true
            }))
        })
    });
    const quality = await fetch(`${baseUrl}/api/admin/orders/${orderId}/preparation/quality`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ passed: true, notes: "Quality inspection passed." })
    });
    const ready = await fetch(`${baseUrl}/api/admin/orders/${orderId}/preparation/ready`, {
        method: "PATCH",
        headers,
        body: "{}"
    });
    return { checklist, quality, ready };
}

after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("mounts the application on a supplied Express instance", () => {
    const app = express();
    const mountedApp = createApp({
        pool,
        sessionStore: new session.MemoryStore(),
        app,
        env: {
            NODE_ENV: "test",
            SESSION_HOURS: "1",
            SESSION_SECRET: "test-session-secret-with-at-least-32-characters"
        }
    });

    assert.equal(mountedApp, app);
});

test("serves the seeded storefront through the API", async () => {
    const response = await fetch(`${baseUrl}/api/storefront`);
    const content = await response.json();
    assert.equal(response.status, 200);
    assert.equal(content.products.length, defaultSiteContent.products.length);
    assert.equal(content.brandName, defaultSiteContent.brandName);
    assert.equal(content.products[0].stockQuantity, null);
});

test("shows one product image and an add-to-cart action in product details", async () => {
    const response = await fetch(`${baseUrl}/index.html`);
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.match(page, /data-product-preview/);
    assert.match(page, /data-product-add/);
    assert.match(page, /data-product-quantity/);
    assert.match(page, /data-product-quantity-increment/);
    assert.doesNotMatch(page, /data-product-thumbnails/);
    assert.match(page, /setCartAccessGuard\(requireCustomerForCart\)/);
    assert.match(page, /id="cart-review-stage"/);
    assert.match(page, /id="proceed-to-checkout"/);
    assert.match(page, /id="cart-checkout-stage" class="cart-drawer-checkout hidden/);
    assert.match(page, /id="checkout-order-summary"/);
    assert.match(page, /id="checkout-total"/);
});

test("serves accessible controls for the featured-product slideshow", async () => {
    const response = await fetch(`${baseUrl}/index.html`);
    const page = await response.text();
    const slides = page.match(/<article class="hero-feature-card" data-hero-slide[^>]*>/g) ?? [];
    const indicators = page.match(/class="hero-feature-dot" data-hero-dot/g) ?? [];

    assert.equal(response.status, 200);
    assert.equal(slides.length, 4);
    assert.match(slides[0], /aria-roledescription="slide"/);
    assert.doesNotMatch(slides[0], /\shidden(?:\s|>)/);
    assert.equal(slides.slice(1).filter(slide => /\shidden(?:\s|>)/.test(slide)).length, 3);
    assert.equal(indicators.length, 4);
    assert.match(page, /data-hero-carousel role="region" aria-label="Featured core products" aria-roledescription="carousel"/);
    assert.match(page, /data-hero-prev/);
    assert.match(page, /data-hero-next/);
    assert.match(page, /data-hero-toggle/);
    assert.match(page, /prefers-reduced-motion:\s*reduce/);
});

test("serves the separate customer account page", async () => {
    const response = await fetch(`${baseUrl}/customer.html`);
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.match(page, /customer-login-form/);
    assert.match(page, /customer-register-form/);
    assert.match(page, /My Order History/);
    assert.match(page, /data-cancel-order-id/);
    assert.match(page, /https:\/\/www\.lalamove\.com\/en-ph\//);
    assert.match(page, /Open Lalamove/);
    assert.match(page, /Share booking link/);
    assert.match(page, /getLalamoveShareUrl/);
    assert.match(page, /Send link to admin/);
    assert.match(page, /lalamove-booking/);
    assert.match(page, /const paidLalamove/);
    assert.match(page, /getOrderTimeline/);
    assert.doesNotMatch(page, /admin-login\.html/);
});

test("serves a separate admin login page and protects the dashboard page", async () => {
    const loginPage = await fetch(`${baseUrl}/admin-login.html`);
    const loginMarkup = await loginPage.text();
    assert.equal(loginPage.status, 200);
    assert.match(loginMarkup, /admin-login-form/);

    const dashboard = await fetch(`${baseUrl}/admin.html`, { redirect: "manual" });
    assert.equal(dashboard.status, 302);
    assert.equal(dashboard.headers.get("location"), "/admin-login.html");
});

test("serves accessible password visibility controls on admin and customer forms", async () => {
    const [adminResponse, customerResponse] = await Promise.all([
        fetch(`${baseUrl}/admin-login.html`),
        fetch(`${baseUrl}/customer.html`)
    ]);
    const [adminPage, customerPage] = await Promise.all([
        adminResponse.text(),
        customerResponse.text()
    ]);

    assert.equal(adminResponse.status, 200);
    assert.equal(customerResponse.status, 200);
    assert.match(adminPage, /aria-controls="admin-password"[^>]*>Show<\/button>/);
    assert.match(customerPage, /aria-controls="customer-login-password"[^>]*>Show<\/button>/);
    assert.match(customerPage, /aria-controls="customer-register-password"[^>]*>Show<\/button>/);
});

test("serves the warm cream storefront stylesheet", async () => {
    const response = await fetch(`${baseUrl}/css/style.css`);
    const stylesheet = await response.text();
    assert.equal(response.status, 200);
    assert.match(stylesheet, /color-scheme:\s*light/);
    assert.match(stylesheet, /--ui-surface:\s*#fbf5e8/);
    assert.match(stylesheet, /background-color:\s*var\(--ui-canvas\)\s*!important/);
});

test("rejects malformed order data and calculates order totals from stored prices", async () => {
    const unauthenticated = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(unauthenticated.status, 401);

    const orderCustomer = await createOrderCustomer();
    idempotencyTestCustomer = orderCustomer;
    const headers = authenticatedOrderHeaders(orderCustomer.cookie);
    const invalid = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            items: [{ id: 1, quantity: 0 }]
        })
    });
    assert.equal(invalid.status, 400);

    const response = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": randomUUID() },
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            paymentMethod: "GCash",
            totalAmount: 0,
            items: [{ id: 1, quantity: 2, price: 0 }]
        })
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(orders.at(-1).totalAmount, 1900);
    assert.equal(orders.at(-1).customerId, orderCustomer.customer.id);
    assert.equal(orders.at(-1).deliveryMethod, "Lalamove");
    assert.equal(orders.at(-1).paymentMethod, "GCash");
    assert.equal(stockQuantities.get(1), null);
    assert.equal(result.id, orders.at(-1).id);
});

test("replays identical order submissions without creating duplicate orders or reserving stock twice", async () => {
    const orderCustomer = idempotencyTestCustomer;
    const headers = authenticatedOrderHeaders(orderCustomer.cookie);
    const stockBefore = stockQuantities.get(1);
    const reservedBefore = reservedQuantities.get(1);
    const orderCountBefore = orders.length;
    stockQuantities.set(1, 5);
    const body = JSON.stringify({
        customerName: "Customer",
        customerPhone: "09123456789",
        orderType: "Retail",
        items: [{ id: 1, quantity: 2 }]
    });

    try {
        const firstResponse = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body
        });
        const firstResult = await firstResponse.json();
        const replayResponse = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body
        });
        const replayResult = await replayResponse.json();

        assert.equal(firstResponse.status, 201);
        assert.equal(replayResponse.status, 200);
        assert.equal(replayResult.id, firstResult.id);
        assert.equal(orders.length, orderCountBefore + 1);
        assert.equal(stockQuantities.get(1), 5);
        assert.equal(reservedQuantities.get(1), reservedBefore + 2);

        const historyResponse = await fetch(`${baseUrl}/api/customer/orders`, {
            headers: { Cookie: orderCustomer.cookie }
        });
        const history = await historyResponse.json();
        const savedOrder = history.find(order => order.id === firstResult.id);
        assert.equal(savedOrder.items[0].productId, 1);
        assert.equal(savedOrder.items[0].qty, 2);
    } finally {
        stockQuantities.set(1, stockBefore);
        reservedQuantities.set(1, reservedBefore);
    }
});

test("applies retail and wholesale prices to Hungarian sausages", async () => {
    const orderCustomer = await createOrderCustomer();
    const headers = authenticatedOrderHeaders(orderCustomer.cookie);
    for (const [orderType, quantity, expectedTotal] of [
        ["Retail", 9, 3150],
        ["Retail", 10, 3000],
        ["Wholesale", 1, 350],
        ["Bulk Ton Order", 10, 3000]
    ]) {
        const response = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: { ...headers, "Idempotency-Key": randomUUID() },
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType,
                items: [{ id: 3, quantity }]
            })
        });
        assert.equal(response.status, 201);
        assert.equal(orders.at(-1).totalAmount, expectedTotal);
    }

    const splitProducts = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": randomUUID() },
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            items: [{ id: 3, quantity: 5 }, { id: 4, quantity: 5 }]
        })
    });
    assert.equal(splitProducts.status, 201);
    assert.equal(orders.at(-1).totalAmount, 3500);
});

test("allows admins to confirm pending client orders once", async () => {
    const orderCustomer = await createOrderCustomer();
    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: authenticatedOrderHeaders(orderCustomer.cookie),
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            paymentMethod: "GCash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const { id } = await orderResponse.json();
    const order = orders.find(item => item.id === id);
    assert.equal(order.status, "Pending");

    const headers = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const unauthorized = await fetch(`${baseUrl}/api/admin/orders/${id}/confirm`, {
        method: "PATCH",
        headers,
        body: "{}"
    });
    assert.equal(unauthorized.status, 401);

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    assert.equal(login.status, 200);
    const adminHeaders = {
        ...headers,
        Cookie: login.headers.get("set-cookie").split(";")[0]
    };

    const invalidId = await fetch(`${baseUrl}/api/admin/orders/abc/confirm`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(invalidId.status, 400);

    const notFound = await fetch(`${baseUrl}/api/admin/orders/999999/confirm`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(notFound.status, 404);

    const confirmed = await fetch(`${baseUrl}/api/admin/orders/${id}/confirm`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(await confirmed.json(), { success: true, status: "Confirmed" });
    assert.equal(order.status, "Confirmed");

    const repeated = await fetch(`${baseUrl}/api/admin/orders/${id}/confirm`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(repeated.status, 409);

    const inquiryResponse = await fetch(`${baseUrl}/api/inquiries`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            Origin: baseUrl
        },
        body: JSON.stringify({
            customerName: "Inquiry Customer",
            customerPhone: "09123456789",
            message: "Is ribeye available?"
        })
    });
    assert.equal(inquiryResponse.status, 201);
    const { id: inquiryId } = await inquiryResponse.json();
    const inquiry = orders.find(item => item.id === inquiryId);
    const inquiryConfirmation = await fetch(`${baseUrl}/api/admin/orders/${inquiry.id}/confirm`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(inquiryConfirmation.status, 409);
    assert.equal(inquiry.status, "Pending Inquiry");

    const adminOrders = await fetch(`${baseUrl}/api/admin/orders`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    const records = await adminOrders.json();
    assert.equal(records.find(record => record.id === id).status, "Confirmed");
});

test("enforces payment verification before preparation and rider readiness", async () => {
    const originalStocks = new Map([
        [1, stockQuantities.get(1)],
        [2, stockQuantities.get(2)]
    ]);
    const originalReservations = new Map([
        [1, reservedQuantities.get(1)],
        [2, reservedQuantities.get(2)]
    ]);
    stockQuantities.set(1, 3);
    reservedQuantities.set(1, 0);
    stockQuantities.set(2, 2);
    reservedQuantities.set(2, 0);
    const owner = await createOrderCustomer();
    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: authenticatedOrderHeaders(owner.cookie),
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            paymentMethod: "GCash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const { id } = await orderResponse.json();
    const order = orders.find(item => item.id === id);
    assert.equal(stockQuantities.get(1), 3);
    assert.equal(reservedQuantities.get(1), 1);
    const paymentUrl = `${baseUrl}/api/customer/orders/${id}/payment`;
    const ownerHeaders = authenticatedOrderHeaders(owner.cookie);
    const underpaid = await fetch(paymentUrl, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ amountPaid: 949, transactionReference: "TXN-1" })
    });
    assert.equal(underpaid.status, 400);
    assert.equal(order.status, "Pending");

    const submitted = await fetch(paymentUrl, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ amountPaid: 950, transactionReference: "TXN-1" })
    });
    assert.equal(submitted.status, 200);
    assert.equal(order.status, "Payment Verification");
    assert.equal(order.paymentStatus, "Submitted");
    assert.equal(sentNotifications.at(-1).event, "paymentSubmitted");

    const duplicatePayment = await fetch(paymentUrl, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ amountPaid: 950, transactionReference: "TXN-2" })
    });
    assert.equal(duplicatePayment.status, 409);

    const adminHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const unauthorizedApproval = await fetch(`${baseUrl}/api/admin/orders/${id}/payment/approve`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(unauthorizedApproval.status, 401);
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    adminHeaders.Cookie = login.headers.get("set-cookie").split(";")[0];

    const prematureReady = await fetch(`${baseUrl}/api/admin/orders/${id}/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(prematureReady.status, 409);
    const startReview = await fetch(`${baseUrl}/api/admin/orders/${id}/payment/review`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(startReview.status, 200);
    assert.equal(order.paymentStatus, "Under Verification");
    const approve = await fetch(`${baseUrl}/api/admin/orders/${id}/payment/approve`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(approve.status, 200);
    assert.equal(order.paymentStatus, "Paid");
    assert.equal(order.paymentVerifiedBy, 1);
    assert.equal(stockQuantities.get(1), 2);
    assert.equal(reservedQuantities.get(1), 0);
    assert.equal(order.items[0].stock_deducted_quantity, 1);
    assert.equal(sentNotifications.at(-1).event, "paymentVerified");
    const duplicateApproval = await fetch(`${baseUrl}/api/admin/orders/${id}/payment/approve`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(duplicateApproval.status, 409);
    assert.equal(stockQuantities.get(1), 2);
    assert.equal(reservedQuantities.get(1), 0);
    const preparationQueue = await fetch(`${baseUrl}/api/admin/preparation`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    const preparationQueueItems = await preparationQueue.json();
    assert.equal(preparationQueue.status, 200);
    assert.equal(preparationQueueItems.find(item => item.orderId === id).status, "Waiting for Preparation");
    const preparationStaff = await fetch(`${baseUrl}/api/admin/staff`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    assert.deepEqual(await preparationStaff.json(), [{
        id: 1,
        email: "admin@example.com",
        role: "administrator"
    }]);
    const assignment = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/assignment`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ adminId: 1 })
    });
    assert.equal(assignment.status, 200);
    const preparationNotes = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/notes`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ notes: "Keep chilled while staging." })
    });
    assert.equal(preparationNotes.status, 200);

    const preparation = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(preparation.status, 200);
    assert.equal(order.fulfillmentStatus, "Preparing");
    assert.equal(sentNotifications.at(-1).event, "preparing");
    const preparationDetailsResponse = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    const preparationDetails = await preparationDetailsResponse.json();
    assert.equal(preparationDetailsResponse.status, 200);
    assert.equal(preparationDetails.status, "Preparing");
    assert.equal(preparationDetails.assignedAdminEmail, "admin@example.com");
    assert.equal(preparationDetails.items.length, 1);
    const uncheckedQuality = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/quality`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ passed: true })
    });
    assert.equal(uncheckedQuality.status, 409);
    const invalidChecklist = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/checklist`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
            items: [{
                orderItemId: preparationDetails.items[0].id,
                verifiedQuantity: 0,
                packed: true
            }]
        })
    });
    assert.equal(invalidChecklist.status, 409);
    const savedChecklist = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/checklist`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
            items: preparationDetails.items.map(item => ({
                orderItemId: item.id,
                verifiedQuantity: item.quantity,
                packed: true
            }))
        })
    });
    assert.equal(savedChecklist.status, 200);
    const quality = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/quality`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ passed: false, notes: "Label was not aligned." })
    });
    assert.equal(quality.status, 200);
    assert.equal((await quality.json()).status, "Preparing");
    const qualityPassed = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/quality`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ passed: true, notes: "Seal and temperature checked." })
    });
    assert.equal(qualityPassed.status, 200);
    assert.equal((await qualityPassed.json()).status, "Quality Checking");
    const checklistChange = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/checklist`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
            items: preparationDetails.items.map(item => ({
                orderItemId: item.id,
                verifiedQuantity: item.quantity,
                packed: true
            }))
        })
    });
    assert.equal(checklistChange.status, 200);
    const staleQualityReady = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(staleQualityReady.status, 409);
    const repeatedQuality = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/quality`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ passed: true, notes: "Repeat inspection after checklist change." })
    });
    assert.equal(repeatedQuality.status, 200);
    const preparationReady = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(preparationReady.status, 200);
    assert.equal((await preparationReady.json()).status, "Ready for Fulfillment");
    const ready = await fetch(`${baseUrl}/api/admin/orders/${id}/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(ready.status, 200);
    assert.equal(order.status, "Ready for Rider Pickup");
    assert.equal(sentNotifications.at(-1).event, "ready");

    const history = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: owner.cookie }
    });
    const customerOrder = (await history.json()).find(item => item.id === id);
    assert.equal(customerOrder.paymentStatus, "Paid");
    assert.equal(customerOrder.fulfillmentStatus, "Ready for Rider Pickup");
    assert.ok(preparationEvents.some(event =>
        event.orderId === id && event.eventType === "ChecklistUpdated"
    ));
    const preparationHistory = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    const preparationHistoryRecord = await preparationHistory.json();
    assert.ok(preparationHistoryRecord.events.some(event => event.eventType === "QualityCheckFailed"));
    assert.equal(preparationHistoryRecord.preparationNotes, "Keep chilled while staging.");

    const rejectedOrderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: authenticatedOrderHeaders(owner.cookie),
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            paymentMethod: "PayMaya",
            items: [{ id: 2, quantity: 1 }]
        })
    });
    const { id: rejectedOrderId } = await rejectedOrderResponse.json();
    assert.equal(reservedQuantities.get(2), 1);
    const rejectedPayment = await fetch(`${baseUrl}/api/customer/orders/${rejectedOrderId}/payment`, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ amountPaid: 825, transactionReference: "MAYA-1" })
    });
    assert.equal(rejectedPayment.status, 200);
    const rejected = await fetch(`${baseUrl}/api/admin/orders/${rejectedOrderId}/payment/reject`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ reason: "Transaction amount could not be matched." })
    });
    assert.equal(rejected.status, 200);
    assert.equal(stockQuantities.get(2), 2);
    assert.equal(reservedQuantities.get(2), 0);
    const rejectedCustomerHistory = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: owner.cookie }
    });
    const rejectedRecord = (await rejectedCustomerHistory.json()).find(item => item.id === rejectedOrderId);
    assert.equal(rejectedRecord.paymentStatus, "Rejected");
    assert.equal(rejectedRecord.paymentRejectionReason, "Transaction amount could not be matched.");
    assert.equal(sentNotifications.at(-1).event, "paymentRejected");

    const proofOrderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: authenticatedOrderHeaders(owner.cookie),
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            paymentMethod: "GCash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    const { id: proofOrderId } = await proofOrderResponse.json();
    const proofUrl = `${baseUrl}/api/customer/orders/${proofOrderId}/payment`;
    const png = new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });
    const paymentForm = new FormData();
    paymentForm.set("amountPaid", "950");
    paymentForm.set("transactionReference", "TXN-1");
    paymentForm.set("proof", png, "proof.png");
    const proofHeaders = {
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl,
        Cookie: owner.cookie
    };
    const invalidProofForm = new FormData();
    invalidProofForm.set("amountPaid", "950");
    invalidProofForm.set("transactionReference", "INVALID-PROOF");
    invalidProofForm.set("proof", new Blob(["not an image"], { type: "image/png" }), "proof.png");
    const invalidProof = await fetch(proofUrl, {
        method: "POST",
        headers: proofHeaders,
        body: invalidProofForm
    });
    assert.equal(invalidProof.status, 400);
    assert.equal(uploadedProofs.size, 0);

    const duplicateReference = await fetch(proofUrl, {
        method: "POST",
        headers: proofHeaders,
        body: paymentForm
    });
    assert.equal(duplicateReference.status, 409);
    assert.equal(uploadedProofs.size, 0);

    paymentForm.set("transactionReference", "UNIQUE-PROOF-1");
    const uploadedPayment = await fetch(proofUrl, {
        method: "POST",
        headers: proofHeaders,
        body: paymentForm
    });
    assert.equal(uploadedPayment.status, 200);
    assert.equal(uploadedProofs.size, 1);
    const unauthenticatedProof = await fetch(`${baseUrl}/api/admin/orders/${proofOrderId}/payment-proof`, {
        redirect: "manual"
    });
    assert.equal(unauthenticatedProof.status, 401);
    const adminProof = await fetch(`${baseUrl}/api/admin/orders/${proofOrderId}/payment-proof`, {
        headers: { Cookie: adminHeaders.Cookie },
        redirect: "manual"
    });
    assert.equal(adminProof.status, 303);
    assert.equal(adminProof.headers.get("location"), "https://proof.example.test/signed");
    const auditResponse = await fetch(`${baseUrl}/api/admin/orders/${proofOrderId}/payment-events`, {
        headers: { Cookie: adminHeaders.Cookie }
    });
    const auditEvents = await auditResponse.json();
    assert.equal(auditResponse.status, 200);
    assert.equal(auditEvents[0].eventType, "Submitted");
    for (const [id, quantity] of originalStocks) stockQuantities.set(id, quantity);
    for (const [id, quantity] of originalReservations) reservedQuantities.set(id, quantity);
});

test("allows only Cash store-pickup preparation before payment and blocks unpaid handoff", async () => {
    const owner = await createOrderCustomer();
    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: authenticatedOrderHeaders(owner.cookie),
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Pickup",
            paymentMethod: "Cash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const { id } = await orderResponse.json();
    const order = orders.find(item => item.id === id);
    const adminHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    adminHeaders.Cookie = login.headers.get("set-cookie").split(";")[0];

    const prepBeforePay = await fetch(`${baseUrl}/api/admin/orders/${id}/preparation`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(prepBeforePay.status, 200);
    const blockedHandoff = await fetch(`${baseUrl}/api/admin/orders/${id}/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(blockedHandoff.status, 409);

    const recordedCash = await fetch(`${baseUrl}/api/admin/orders/${id}/cash-payment`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(recordedCash.status, 200);
    assert.equal(order.paymentStatus, "Paid");
    const completedPrep = await finishPreparation(id, adminHeaders);
    assert.equal(completedPrep.checklist.status, 200);
    assert.equal(completedPrep.quality.status, 200);
    assert.equal(completedPrep.ready.status, 200);
    const ready = await fetch(`${baseUrl}/api/admin/orders/${id}/ready`, {
        method: "PATCH",
        headers: adminHeaders,
        body: "{}"
    });
    assert.equal(ready.status, 200);
    assert.equal(order.status, "Ready for Pickup");

    const invalidHandoff = await fetch(`${baseUrl}/api/admin/orders/${id}/delivered`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
            orderNumber: String(id + 1),
            verified: true,
            pickupSchedule: "Dec 12, 2026 10:00 AM",
            authorizedCollector: "Authorized Customer"
        })
    });
    assert.equal(invalidHandoff.status, 400);
    assert.equal(order.status, "Ready for Pickup");

    const handoff = await fetch(`${baseUrl}/api/admin/orders/${id}/delivered`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
            orderNumber: String(id),
            verified: true,
            pickupSchedule: "Dec 12, 2026 10:00 AM",
            authorizedCollector: "Authorized Customer",
            collectorPhone: "09123456789"
        })
    });
    assert.equal(handoff.status, 200);
    assert.equal(order.status, "Completed");
    const customerOrders = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: owner.cookie }
    });
    const completedOrder = (await customerOrders.json()).find(item => item.id === id);
    assert.equal(completedOrder.authorizedCollector, "Authorized Customer");
    assert.equal(completedOrder.handoffAt !== null, true);
});

test("customers can cancel pending or confirmed orders and reserved stock is restored once", async () => {
    const originalStock = stockQuantities.get(1);
    const originalReserved = reservedQuantities.get(1);
    stockQuantities.set(1, 20);
    reservedQuantities.set(1, 0);
    try {
        const owner = await createOrderCustomer();
        const otherCustomer = await createOrderCustomer();
        const orderResponse = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: authenticatedOrderHeaders(owner.cookie),
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 2 }]
            })
        });
        assert.equal(orderResponse.status, 201);
        const { id } = await orderResponse.json();
        const order = orders.find(item => item.id === id);
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 2);

        const cancelUrl = `${baseUrl}/api/customer/orders/${id}/cancel`;
        const ownerHeaders = authenticatedOrderHeaders(owner.cookie);
        const unauthorized = await fetch(cancelUrl, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Origin: baseUrl
            },
            body: "{}"
        });
        assert.equal(unauthorized.status, 401);

        const otherCustomerAttempt = await fetch(cancelUrl, {
            method: "PATCH",
            headers: authenticatedOrderHeaders(otherCustomer.cookie),
            body: "{}"
        });
        assert.equal(otherCustomerAttempt.status, 404);
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 2);

        const cancelled = await fetch(cancelUrl, {
            method: "PATCH",
            headers: ownerHeaders,
            body: "{}"
        });
        assert.equal(cancelled.status, 200);
        assert.deepEqual(await cancelled.json(), { success: true, status: "Cancelled" });
        assert.equal(order.status, "Cancelled");
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 0);

        const repeatedCancellation = await fetch(cancelUrl, {
            method: "PATCH",
            headers: ownerHeaders,
            body: "{}"
        });
        assert.equal(repeatedCancellation.status, 409);
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 0);

        const confirmedOrderResponse = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: authenticatedOrderHeaders(owner.cookie),
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 3 }]
            })
        });
        assert.equal(confirmedOrderResponse.status, 201);
        const { id: confirmedOrderId } = await confirmedOrderResponse.json();
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 3);

        const adminHeaders = {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            Origin: baseUrl
        };
        const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
        });
        assert.equal(adminLogin.status, 200);
        adminHeaders.Cookie = adminLogin.headers.get("set-cookie").split(";")[0];
        const confirmed = await fetch(`${baseUrl}/api/admin/orders/${confirmedOrderId}/confirm`, {
            method: "PATCH",
            headers: adminHeaders,
            body: "{}"
        });
        assert.equal(confirmed.status, 200);

        const cancelConfirmed = await fetch(`${baseUrl}/api/customer/orders/${confirmedOrderId}/cancel`, {
            method: "PATCH",
            headers: ownerHeaders,
            body: "{}"
        });
        assert.equal(cancelConfirmed.status, 200);
        assert.equal(stockQuantities.get(1), 20);
        assert.equal(reservedQuantities.get(1), 0);

        const customerHistory = await fetch(`${baseUrl}/api/customer/orders`, {
            headers: { Cookie: owner.cookie }
        });
        const history = await customerHistory.json();
        assert.equal(history.find(item => item.id === id).status, "Cancelled");
        assert.equal(history.find(item => item.id === confirmedOrderId).status, "Cancelled");
    } finally {
        stockQuantities.set(1, originalStock);
        reservedQuantities.set(1, originalReserved);
    }
});

test("reserves tracked stock and rejects unavailable quantities without partial updates", async () => {
    const orderCustomer = await createOrderCustomer();
    const headers = authenticatedOrderHeaders(orderCustomer.cookie);
    const originalStocks = new Map([
        [1, stockQuantities.get(1)],
        [2, stockQuantities.get(2)]
    ]);
    const originalReserved = new Map([
        [1, reservedQuantities.get(1)],
        [2, reservedQuantities.get(2)]
    ]);
    try {
        stockQuantities.set(1, 2);
        reservedQuantities.set(1, 0);
        stockQuantities.set(2, 0);
        reservedQuantities.set(2, 0);
        const orderCount = orders.length;
        const unavailable = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 2 }, { id: 2, quantity: 1 }]
            })
        });
        const unavailableResult = await unavailable.json();
        assert.equal(unavailable.status, 409);
        assert.deepEqual(unavailableResult.stock, { productId: 2, availableQuantity: 0 });
        assert.equal(stockQuantities.get(1), 2);
        assert.equal(reservedQuantities.get(1), 0);
        assert.equal(orders.length, orderCount);

        const overAvailable = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 3 }]
            })
        });
        const overAvailableResult = await overAvailable.json();
        assert.equal(overAvailable.status, 409);
        assert.deepEqual(overAvailableResult.stock, { productId: 1, availableQuantity: 2 });

        const reserved = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: { ...headers, "Idempotency-Key": randomUUID() },
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 1 }, { id: 1, quantity: 1 }]
            })
        });
        assert.equal(reserved.status, 201);
        const { id: reservedOrderId } = await reserved.json();
        assert.equal(stockQuantities.get(1), 2);
        assert.equal(reservedQuantities.get(1), 2);

        const soldOut = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: { ...headers, "Idempotency-Key": randomUUID() },
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 1 }]
            })
        });
        const soldOutResult = await soldOut.json();
        assert.equal(soldOut.status, 409);
        assert.deepEqual(soldOutResult.stock, { productId: 1, availableQuantity: 0 });

        const expiredOrder = orders.find(order => order.id === reservedOrderId);
        expiredOrder.reservationExpiresAt = Date.now() - 1;
        const afterExpiry = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: { ...headers, "Idempotency-Key": randomUUID() },
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 2 }]
            })
        });
        assert.equal(afterExpiry.status, 201);
        assert.equal(expiredOrder.status, "Expired");
        assert.equal(reservedQuantities.get(1), 2);
        assert.equal(inventoryMovements.filter(movement =>
            movement.orderId === reservedOrderId && movement.movementType === "release"
        ).length, 2);
    } finally {
        for (const [id, quantity] of originalStocks) stockQuantities.set(id, quantity);
        for (const [id, quantity] of originalReserved) reservedQuantities.set(id, quantity);
    }
});

test("keeps customer accounts separate and links signed-in orders to customer history", async () => {
    const originHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const unauthenticatedSession = await fetch(`${baseUrl}/api/customer/session`);
    assert.equal(unauthenticatedSession.status, 401);
    assert.equal(unauthenticatedSession.headers.get("cache-control"), "no-store");

    const registration = await fetch(`${baseUrl}/api/customer/register`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({
            fullName: "Customer One",
            phone: "09123456789",
            email: "customer@example.com",
            password: "a-secure-password"
        })
    });
    assert.equal(registration.status, 201);
    const registeredCustomer = await registration.json();
    let customerCookie = registration.headers.get("set-cookie").split(";")[0];
    assert.match(customerCookie, /^glg_customer_session=/);

    const customerSession = await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(customerSession.status, 200);
    assert.equal(customerSession.headers.get("cache-control"), "no-store");
    assert.equal((await customerSession.json()).email, "customer@example.com");
    assert.equal((await fetch(`${baseUrl}/api/admin/session`, {
        headers: { Cookie: customerCookie }
    })).status, 401);

    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie, "Idempotency-Key": randomUUID() },
        body: JSON.stringify({
            customerName: "Changed Name",
            customerPhone: "000",
            orderType: "Retail",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(orderResponse.status, 201);
    assert.equal(orders.at(-1).customerId, registeredCustomer.id);
    assert.equal(orders.at(-1).customerName, "Customer One");
    assert.equal(orders.at(-1).customerPhone, "09123456789");

    const history = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(history.status, 200);
    const customerOrders = await history.json();
    assert.equal(customerOrders.length, 1);
    assert.equal(customerOrders[0].customerName, "Customer One");

    const customerLogout = await fetch(`${baseUrl}/api/customer/logout`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: "{}"
    });
    assert.equal(customerLogout.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: customerCookie }
    })).status, 401);
    const customerLogin = await fetch(`${baseUrl}/api/customer/login`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({ email: "customer@example.com", password: "customer-password" })
    });
    assert.equal(customerLogin.status, 200);
    customerCookie = customerLogin.headers.get("set-cookie").split(";")[0];
    assert.match(customerCookie, /^glg_customer_session=/);

    const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
    assert.match(adminCookie, /^glg_admin_session=/);
    assert.notEqual(adminCookie.split("=")[1], customerCookie.split("=")[1]);
    const adminDashboard = await fetch(`${baseUrl}/admin.html`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(adminDashboard.status, 200);
    assert.match(await adminDashboard.text(), /Storefront Content/);
    assert.equal(adminDashboard.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: adminCookie }
    })).status, 401);
});

test("enforces administrator roles and protects staff account management", async () => {
    const headers = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
    const created = await fetch(`${baseUrl}/api/admin/staff`, {
        method: "POST",
        headers: { ...headers, Cookie: adminCookie },
        body: JSON.stringify({
            email: "payment-verifier@example.com",
            password: "temporary-password-12",
            role: "payment_verifier"
        })
    });
    assert.equal(created.status, 201);

    const staffLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email: "payment-verifier@example.com", password: "customer-password" })
    });
    assert.equal(staffLogin.status, 200);
    assert.equal((await staffLogin.json()).role, "payment_verifier");
    const staffCookie = staffLogin.headers.get("set-cookie").split(";")[0];
    const paymentQueue = await fetch(`${baseUrl}/api/admin/payments`, { headers: { Cookie: staffCookie } });
    assert.equal(paymentQueue.status, 200);
    const unrestrictedOrders = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: staffCookie } });
    assert.equal(unrestrictedOrders.status, 403);
    const inventory = await fetch(`${baseUrl}/api/admin/inventory`, { headers: { Cookie: staffCookie } });
    assert.equal(inventory.status, 403);
    const staffManagement = await fetch(`${baseUrl}/api/admin/staff`, { headers: { Cookie: staffCookie } });
    assert.equal(staffManagement.status, 403);
});

test("requires a same-origin authenticated session for admin APIs", async () => {
    const blocked = await fetch(`${baseUrl}/api/admin/orders`);
    assert.equal(blocked.status, 401);

    const originHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
    const nonAdminLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({ email: "customer@example.com", password: "correct-password" })
    });
    assert.equal(nonAdminLogin.status, 401);

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({ email: "admin@example.com", password: "correct-password" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const session = await fetch(`${baseUrl}/api/admin/session`, { headers: { Cookie: cookie } });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).email, "admin@example.com");

    const adminPage = await fetch(`${baseUrl}/admin.html`, { headers: { Cookie: cookie } });
    const adminMarkup = await adminPage.text();
    assert.equal(adminPage.status, 200);
    assert.match(adminMarkup, /data-stock-action="add"[^>]*>[\s\S]*?Restock/);
    assert.match(adminMarkup, /name="addQuantity" type="number" min="1" max="999999999" step="1"/);
    assert.match(adminMarkup, /name="onHandQuantity" type="number" min="0" max="999999999" step="1"/);
    assert.match(adminMarkup, /Reserved:/);
    assert.match(adminMarkup, /href="#preparation"/);
    assert.match(adminMarkup, /id="preparation-queue"/);
    assert.match(adminMarkup, /Product quantity and packing checklist/);
    assert.match(adminMarkup, /Pass quality inspection/);
    assert.match(adminMarkup, /id="product-catalog-list"/);
    assert.match(adminMarkup, /id="add-catalog-product"/);
    assert.match(adminMarkup, /data-product-field="name"/);
    assert.match(adminMarkup, /Send to customer via WhatsApp/);
    assert.match(adminMarkup, /Mark delivered/);
    assert.match(adminMarkup, /getOrderTrackingLabel/);
    assert.match(adminMarkup, /getLalamoveShareUrl/);
    assert.match(adminMarkup, /data-confirm-order-id/);
    assert.doesNotMatch(adminMarkup, /products-json|Products catalog \(JSON\)/);

    const inventory = await fetch(`${baseUrl}/api/admin/inventory`, { headers: { Cookie: cookie } });
    assert.equal(inventory.status, 200);
    assert.equal((await inventory.json())[0].stockQuantity, null);

    const inventoryHeaders = { ...originHeaders, Cookie: cookie };
    const savedInventory = await fetch(`${baseUrl}/api/admin/inventory/1`, {
        method: "PUT",
        headers: inventoryHeaders,
        body: JSON.stringify({ stockQuantity: 12 })
    });
    assert.equal(savedInventory.status, 200);
    assert.equal(stockQuantities.get(1), 12);
    const updatedInventory = await fetch(`${baseUrl}/api/admin/inventory`, { headers: { Cookie: cookie } });
    const updatedInventoryRows = await updatedInventory.json();
    assert.equal(updatedInventoryRows[0].onHandQuantity, 12);
    assert.equal(updatedInventoryRows[0].reservedQuantity, 0);
    assert.equal(updatedInventoryRows[0].availableQuantity, 12);

    const restockedInventory = await fetch(`${baseUrl}/api/admin/inventory/1/restock`, {
        method: "POST",
        headers: inventoryHeaders,
        body: JSON.stringify({ quantity: 2 })
    });
    assert.equal(restockedInventory.status, 200);
    assert.equal(stockQuantities.get(1), 14);
    assert.equal(inventoryMovements.at(-1).movementType, "restock");
    assert.equal(inventoryMovements.at(-1).quantity, 2);

    const publicCatalog = await fetch(`${baseUrl}/api/storefront`);
    const publicContent = await publicCatalog.json();
    assert.equal(publicContent.products.find(product => product.id === 1).stockQuantity, 14);

    const invalidRestock = await fetch(`${baseUrl}/api/admin/inventory/1/restock`, {
        method: "POST",
        headers: inventoryHeaders,
        body: JSON.stringify({ quantity: 0 })
    });
    assert.equal(invalidRestock.status, 400);

    const fractionalRestock = await fetch(`${baseUrl}/api/admin/inventory/1/restock`, {
        method: "POST",
        headers: inventoryHeaders,
        body: JSON.stringify({ quantity: 0.5 })
    });
    assert.equal(fractionalRestock.status, 400);

    const missingProductRestock = await fetch(`${baseUrl}/api/admin/inventory/999/restock`, {
        method: "POST",
        headers: inventoryHeaders,
        body: JSON.stringify({ quantity: 1 })
    });
    assert.equal(missingProductRestock.status, 404);

    const unchangedInventory = await fetch(`${baseUrl}/api/admin/inventory/1`, {
        method: "PUT",
        headers: inventoryHeaders,
        body: JSON.stringify({ stockQuantity: 12 })
    });
    assert.equal(unchangedInventory.status, 200);

    const invalidInventory = await fetch(`${baseUrl}/api/admin/inventory/1`, {
        method: "PUT",
        headers: inventoryHeaders,
        body: JSON.stringify({ stockQuantity: -1 })
    });
    assert.equal(invalidInventory.status, 400);

    const rejectedMutation = await fetch(`${baseUrl}/api/admin/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(defaultSiteContent)
    });
    assert.equal(rejectedMutation.status, 403);

    const logout = await fetch(`${baseUrl}/api/admin/logout`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/admin/session`, {
        headers: { Cookie: cookie }
    })).status, 401);
});
