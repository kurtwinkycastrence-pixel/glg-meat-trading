import bcrypt from "bcrypt";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import { rateLimit } from "express-rate-limit";
import { defaultSiteContent } from "../js/site-content.js";
import {
    validateInquiry,
    validateOrder,
    validateSiteContent
} from "./validation.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sessionCookieName = "glg_admin_session";
const customerSessionCookieName = "glg_customer_session";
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
    return {
        id: Number(row.id),
        name: row.name,
        category: row.category,
        price: Number(row.price),
        wholesalePrice: row.wholesale_price === null || row.wholesale_price === undefined
            ? null
            : Number(row.wholesale_price),
        unit: row.unit,
        image: row.image,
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
        deliveryAddress: row.delivery_address || null,
        paymentMethod: row.payment_method || "Cash",
        totalAmount: Number(row.total_amount),
        status: row.status,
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

function requireSameOriginJson(request, response, next) {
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
    if (request.get("x-requested-with") !== "XMLHttpRequest"
        || !request.is("application/json")) {
        response.status(403).json({ error: "This request is not allowed." });
        return;
    }
    next();
}

export function createApp({
    pool,
    sessionStore,
    app = express(),
    env = process.env,
    passwordCompare = bcrypt.compare,
    passwordHash = bcrypt.hash
}) {
    if (!sessionStore) {
        throw new Error("A MySQL-backed session store is required.");
    }
    const secureCookie = env.NODE_ENV === "production";
    const sessionHours = Number(env.SESSION_HOURS || 8);
    const sessionSecret = env.SESSION_SECRET;
    if (typeof sessionSecret !== "string" || sessionSecret.length < 32) {
        throw new Error("SESSION_SECRET must contain at least 32 characters.");
    }
    if (!Number.isFinite(sessionHours) || sessionHours <= 0) {
        throw new Error("SESSION_HOURS must be a positive number.");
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

    app.disable("x-powered-by");
    app.use(express.json({ limit: "100kb", strict: true }));
    app.use((request, response, next) => {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Referrer-Policy", "same-origin");
        response.setHeader("X-Frame-Options", "DENY");
        next();
    });
    app.use("/api/customer", customerSessionMiddleware);
    app.use("/api/orders", customerSessionMiddleware);
    app.use("/api/inquiries", customerSessionMiddleware);
    app.use("/api/admin", adminSessionMiddleware);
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
            const [contentRows] = await pool.execute(
                "SELECT content_key, content_value FROM site_content"
            );
            const [productRows] = await pool.execute(
                "SELECT id, name, category, price, wholesale_price, unit, image, description, stock_quantity FROM products ORDER BY id"
            );
            const content = { ...defaultSiteContent, products: productRows.map(normalizeProduct) };
            for (const row of contentRows) content[row.content_key] = row.content_value;
            response.setHeader("Cache-Control", "no-store");
            response.json(content);
        } catch (error) {
            handleError(response, error);
        }
    });

    async function saveOrder(order, items, totalAmount, customerId = null) {
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [insertResult] = await connection.execute(
                "INSERT INTO orders (customer_id, customer_name, customer_phone, order_type, delivery_method, delivery_address, payment_method, total_amount, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [customerId, order.customerName, order.customerPhone, order.orderType, order.deliveryMethod || "Pickup", order.deliveryAddress ?? null, order.paymentMethod || "Cash", totalAmount, order.orderType === "Quick Inquiry" ? "Pending Inquiry" : "Pending"]
            );
            for (const item of items) {
                await connection.execute(
                    "INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price) VALUES (?, ?, ?, ?, ?)",
                    [insertResult.insertId, item.productId, item.name, item.quantity, item.price]
                );
            }
            await connection.commit();
            return insertResult.insertId;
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

    app.post("/api/orders", attachOptionalCustomer, publicOrderLimit, async (request, response) => {
        let order;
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
            const orderId = await saveOrder({
                ...order,
                customerName: request.customer?.full_name || order.customerName,
                customerPhone: request.customer?.phone || order.customerPhone
            }, items, totalAmount, request.customer?.id ?? null);
            response.status(201).json({ id: Number(orderId) });
        } catch (error) {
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
            const orderId = await saveOrder({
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
            response.status(201).json({ id: Number(orderId) });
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
            requireSameOriginJson(request, response, next);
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
            const [rows] = await pool.execute(
                "SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type, orders.delivery_method, orders.delivery_address, orders.payment_method, orders.total_amount, orders.status, orders.created_at, order_items.product_name, order_items.quantity, order_items.unit_price FROM orders LEFT JOIN order_items ON order_items.order_id = orders.id WHERE orders.customer_id = ? ORDER BY orders.created_at DESC, orders.id DESC",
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

    customer.get("/messages", async (request, response) => {
        const after = request.query.after === undefined ? 0 : Number(request.query.after);
        if (!Number.isSafeInteger(after) || after < 0) {
            response.status(400).json({ error: "Enter a valid message cursor." });
            return;
        }

        try {
            const [rows] = await pool.execute(
                "SELECT id, sender, message, created_at FROM customer_messages WHERE customer_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                [request.customer.id, after, 100]
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                sender: row.sender,
                message: row.message,
                createdAt: row.created_at
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    customer.post("/messages", async (request, response) => {
        const message = typeof request.body?.message === "string" ? request.body.message.trim() : "";
        if (!message || message.length > 2000) {
            response.status(400).json({ error: "Enter a message of 1 to 2000 characters." });
            return;
        }

        try {
            const [result] = await pool.execute(
                "INSERT INTO customer_messages (customer_id, sender, message) VALUES (?, 'customer', ?)",
                [request.customer.id, message]
            );
            response.status(201).json({
                id: Number(result.insertId),
                sender: "customer",
                message,
                createdAt: new Date()
            });
        } catch (error) {
            handleError(response, error);
        }
    });

    customer.put("/orders/:id/cancel", async (request, response) => {
        const id = Number(request.params.id);
        if (!Number.isSafeInteger(id) || id < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }

        try {
            const [result] = await pool.execute(
                "UPDATE orders SET status = 'Cancelled' WHERE id = ? AND customer_id = ? AND status = 'Pending' AND order_type <> 'Quick Inquiry'",
                [id, request.customer.id]
            );
            if (result.affectedRows === 1) {
                response.json({ success: true, status: "Cancelled" });
                return;
            }

            const [rows] = await pool.execute(
                "SELECT status, order_type FROM orders WHERE id = ? AND customer_id = ? LIMIT 1",
                [id, request.customer.id]
            );
            if (!rows.length) {
                response.status(404).json({ error: "Order not found." });
                return;
            }
            response.status(409).json({ error: "Only pending orders can be cancelled." });
        } catch (error) {
            handleError(response, error);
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
                "SELECT id, email, password_hash FROM admins WHERE email = ? LIMIT 1",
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
            response.json({ email: admin.email });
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
                "SELECT id, email FROM admins WHERE id = ? LIMIT 1",
                [adminId]
            );
            if (!rows.length) {
                await destroySession(request);
                clearSessionCookie(response, secureCookie, sessionCookieName);
                response.status(401).json({ error: "Your session has expired. Please sign in again." });
                return;
            }
            request.admin = rows[0];
            next();
        } catch (error) {
            next(error);
        }
    });

    admin.get("/session", (request, response) => {
        response.json({ email: request.admin.email });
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

    admin.get("/chats", async (request, response) => {
        try {
            const [rows] = await pool.execute(
                "SELECT customers.id, customers.full_name, customers.email, (SELECT message FROM customer_messages WHERE customer_id = customers.id ORDER BY id DESC LIMIT 1) AS last_message, (SELECT created_at FROM customer_messages WHERE customer_id = customers.id ORDER BY id DESC LIMIT 1) AS last_message_at FROM customers ORDER BY last_message_at DESC, customers.full_name, customers.id"
            );
            response.json(rows.map(row => ({
                customerId: Number(row.id),
                customerName: row.full_name,
                email: row.email,
                lastMessage: row.last_message,
                lastMessageAt: row.last_message_at
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/chats/:customerId/messages", async (request, response) => {
        const customerId = Number(request.params.customerId);
        const after = request.query.after === undefined ? 0 : Number(request.query.after);
        if (!Number.isSafeInteger(customerId) || customerId < 1
            || !Number.isSafeInteger(after) || after < 0) {
            response.status(400).json({ error: "Enter a valid conversation and message cursor." });
            return;
        }

        try {
            const [rows] = await pool.execute(
                "SELECT id, sender, message, created_at FROM customer_messages WHERE customer_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                [customerId, after, 100]
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                sender: row.sender,
                message: row.message,
                createdAt: row.created_at
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.post("/chats/:customerId/messages", async (request, response) => {
        const customerId = Number(request.params.customerId);
        const message = typeof request.body?.message === "string" ? request.body.message.trim() : "";
        if (!Number.isSafeInteger(customerId) || customerId < 1) {
            response.status(400).json({ error: "Enter a valid customer ID." });
            return;
        }
        if (!message || message.length > 2000) {
            response.status(400).json({ error: "Enter a message of 1 to 2000 characters." });
            return;
        }

        try {
            const [customers] = await pool.execute(
                "SELECT id FROM customers WHERE id = ? LIMIT 1",
                [customerId]
            );
            if (!customers.length) {
                response.status(404).json({ error: "Customer not found." });
                return;
            }
            const [result] = await pool.execute(
                "INSERT INTO customer_messages (customer_id, sender, message) VALUES (?, 'admin', ?)",
                [customerId, message]
            );
            response.status(201).json({
                id: Number(result.insertId),
                sender: "admin",
                message,
                createdAt: new Date()
            });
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
                "SELECT id, name, category, price, wholesale_price, unit, image, description, stock_quantity FROM products ORDER BY id"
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
            const productIds = products.map(product => product.id);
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
            const [rows] = await pool.execute(
                "SELECT id, name, unit, stock_quantity FROM products ORDER BY id"
            );
            response.json(rows.map(row => ({
                id: Number(row.id),
                name: row.name,
                unit: row.unit,
                stockQuantity: row.stock_quantity === null ? null : Number(row.stock_quantity)
            })));
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.put("/inventory/:id", async (request, response) => {
        const id = Number(request.params.id);
        const quantity = request.body?.stockQuantity;
        if (!Number.isInteger(id) || id < 1
            || (quantity !== null
                && (typeof quantity !== "number"
                    || !Number.isFinite(quantity)
                    || quantity < 0
                    || quantity > 999999999.999))) {
            response.status(400).json({ error: "Enter a valid product and stock quantity." });
            return;
        }
        try {
            const [result] = await pool.execute(
                "UPDATE products SET stock_quantity = ? WHERE id = ?",
                [quantity, id]
            );
            if (!result.affectedRows) {
                const [rows] = await pool.execute(
                    "SELECT id FROM products WHERE id = ?",
                    [id]
                );
                if (!rows.length) {
                    response.status(404).json({ error: "Product not found." });
                    return;
                }
            }
            response.json({ success: true });
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.put("/orders/:id/confirm", async (request, response) => {
        const id = Number(request.params.id);
        if (!Number.isSafeInteger(id) || id < 1) {
            response.status(400).json({ error: "Enter a valid order ID." });
            return;
        }

        try {
            const [result] = await pool.execute(
                "UPDATE orders SET status = 'Confirmed' WHERE id = ? AND status = 'Pending'",
                [id]
            );
            if (result.affectedRows === 1) {
                response.json({ success: true, status: "Confirmed" });
                return;
            }

            const [rows] = await pool.execute(
                "SELECT status FROM orders WHERE id = ? LIMIT 1",
                [id]
            );
            if (!rows.length) {
                response.status(404).json({ error: "Order not found." });
                return;
            }
            response.status(409).json({ error: "Only pending orders can be confirmed." });
        } catch (error) {
            handleError(response, error);
        }
    });

    admin.get("/orders", async (request, response) => {
        try {
            const [rows] = await pool.execute(
                "SELECT orders.id, orders.customer_name, orders.customer_phone, orders.order_type, orders.delivery_method, orders.delivery_address, orders.payment_method, orders.total_amount, orders.status, orders.created_at, order_items.product_name, order_items.quantity, order_items.unit_price FROM orders LEFT JOIN order_items ON order_items.order_id = orders.id ORDER BY orders.created_at DESC, orders.id DESC"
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
        if (error.type === "entity.parse.failed") {
            response.status(400).json({ error: "Request body must be valid JSON." });
            return;
        }
        console.error(error);
        response.status(500).json({ error: "The request could not be completed. Please try again." });
    });

    return app;
}
