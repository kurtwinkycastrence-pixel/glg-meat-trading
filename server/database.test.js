import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "./app.js";
import { createPool } from "./database.js";
import { createMySQLSessionStore } from "./session-store.js";
import { setupDatabase } from "../scripts/setup-database.js";
import { defaultSiteContent } from "../js/site-content.js";

test("MySQL setup seeds the store and supports customer and admin accounts", {
    skip: !process.env.MYSQL_TEST_DATABASE
}, async t => {
    const suffix = randomBytes(8).toString("hex");
    const customerEmail = `customer-${suffix}@example.com`;
    const adminEmail = `admin-${suffix}@example.com`;
    const pool = createPool({ ...process.env, MYSQL_DATABASE: process.env.MYSQL_TEST_DATABASE });
    const sessionStore = createMySQLSessionStore(pool, 1);
    let server;
    t.after(async () => {
        if (server?.listening) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        await sessionStore.close();
        await pool.end();
    });

    await sessionStore.onReady();
    await setupDatabase(pool);
    await setupDatabase(pool);
    const [products] = await pool.execute("SELECT id, name, price, wholesale_price, unit FROM products ORDER BY id");
    assert.equal(products.length, defaultSiteContent.products.length);
    for (const product of products.filter(item => ["Hungarian Cheese", "Hungarian Spicy"].includes(item.name))) {
        assert.equal(Number(product.price), 350);
        assert.equal(Number(product.wholesale_price), 300);
        assert.equal(product.unit, "1 kg");
    }

    await pool.execute(
        "INSERT INTO admins (email, password_hash) VALUES (?, ?)",
        [adminEmail, "hash:admin-password"]
    );

    server = createServer(createApp({
        pool,
        sessionStore,
        env: {
            NODE_ENV: "test",
            SESSION_HOURS: "1",
            SESSION_SECRET: "integration-test-session-secret-with-at-least-32-characters"
        },
        passwordHash: async password => `hash:${password}`,
        passwordCompare: async (password, hash) => hash === `hash:${password}`
    }));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const jsonHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };

    const registration = await fetch(`${baseUrl}/api/customer/register`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
            fullName: "Test Customer",
            phone: "09123456789",
            email: customerEmail,
            password: "customer-password"
        })
    });
    assert.equal(registration.status, 201);
    const registeredCustomer = await registration.json();
    const customerCookie = registration.headers.get("set-cookie").split(";")[0];
    assert.match(customerCookie, /^glg_customer_session=/);
    const customerSessionValue = decodeURIComponent(customerCookie.split("=")[1]);
    const customerSessionId = customerSessionValue.slice(2).split(".")[0];
    const [storedSessions] = await pool.execute(
        "SELECT session_data FROM express_sessions WHERE session_id = ?",
        [customerSessionId]
    );
    assert.equal(JSON.parse(storedSessions[0].session_data).customerId, registeredCustomer.id);

    const duplicateRegistration = await fetch(`${baseUrl}/api/customer/register`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
            fullName: "Test Customer",
            phone: "09123456789",
            email: customerEmail,
            password: "customer-password"
        })
    });
    assert.equal(duplicateRegistration.status, 409);

    const customerSession = await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(customerSession.status, 200);

    const idempotencyKey = randomUUID();
    const submitOrder = () => fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { ...jsonHeaders, Cookie: customerCookie, "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
            customerName: "Ignored Name",
            customerPhone: "000",
            orderType: "Retail",
            items: [{ id: 1, quantity: 2 }]
        })
    });
    const [orderResponse, replayResponse] = await Promise.all([
        submitOrder(),
        submitOrder()
    ]);
    const [orderResult, replayResult] = await Promise.all([
        orderResponse.json(),
        replayResponse.json()
    ]);
    assert.deepEqual([orderResponse.status, replayResponse.status].sort(), [200, 201]);
    assert.equal(orderResult.id, replayResult.id);
    const orderHistory = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: customerCookie }
    });
    const customerOrders = await orderHistory.json();
    assert.equal(orderHistory.status, 200);
    assert.equal(customerOrders.length, 1);
    assert.equal(customerOrders[0].customerName, "Test Customer");
    assert.equal(customerOrders[0].items[0].qty, 2);

    const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ email: adminEmail, password: "admin-password" })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
    assert.match(adminCookie, /^glg_admin_session=/);

    assert.equal((await fetch(`${baseUrl}/api/admin/session`, {
        headers: { Cookie: adminCookie }
    })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/admin/session`, {
        headers: { Cookie: customerCookie }
    })).status, 401);
});
