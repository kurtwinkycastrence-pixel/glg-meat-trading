import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import session from "express-session";
import { createApp } from "./app.js";
import { defaultSiteContent } from "../js/site-content.js";

const orders = [];
const customers = [];
const stockQuantities = new Map(defaultSiteContent.products.map(product => [product.id, null]));
let nextOrderId = 1;
let nextCustomerId = 1;
const pool = {
    async query() {
        return [[{ ready: 1 }]];
    },
    async execute(sql, values = []) {
        if (sql.includes("FROM site_content")) return [[], []];
        if (sql.includes("SELECT id, name, category, price, wholesale_price, unit, image, description, stock_quantity FROM products")) {
            return [defaultSiteContent.products.map(product => ({
                id: product.id,
                name: product.name,
                category: product.category,
                price: product.price,
                wholesale_price: product.wholesalePrice ?? null,
                unit: product.unit,
                image: product.image,
                description: product.desc,
                stock_quantity: stockQuantities.get(product.id)
            })), []];
        }
        if (sql.includes("SELECT id, name, unit, stock_quantity FROM products")) {
            return [defaultSiteContent.products.map(product => ({
                id: product.id,
                name: product.name,
                unit: product.unit,
                stock_quantity: stockQuantities.get(product.id)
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
        if (sql.includes("SELECT id, email, password_hash FROM admins")) {
            return [values[0] === "admin@example.com"
                ? [{ id: 1, email: "admin@example.com", password_hash: "test-hash" }]
                : [], []];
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
            return [customerOrders.map(order => ({
                id: order.id,
                customer_name: order.customerName,
                customer_phone: order.customerPhone,
                order_type: order.orderType,
                delivery_method: order.deliveryMethod,
                payment_method: order.paymentMethod,
                total_amount: order.totalAmount,
                status: order.status,
                created_at: new Date(),
                product_name: null,
                quantity: null,
                unit_price: null
            })), []];
        }
        if (sql.includes("SELECT id, email FROM admins WHERE id = ?")) {
            return [values[0] === 1 ? [{ id: 1, email: "admin@example.com" }] : [], []];
        }
        if (sql.includes("SELECT id FROM admins WHERE id = ?")) {
            return [values[0] === 1 ? [{ id: 1 }] : [], []];
        }
        if (sql.includes("FROM orders LEFT JOIN order_items")) return [[], []];
        throw new Error(`Unexpected SQL in test: ${sql}`);
    },
    async getConnection() {
        return {
            async beginTransaction() {},
            async commit() {},
            async rollback() {},
            release() {},
            async execute(sql, values = []) {
                if (sql.startsWith("SELECT id, stock_quantity FROM products")) {
                    return [values
                        .filter(id => stockQuantities.has(id))
                        .map(id => ({ id, stock_quantity: stockQuantities.get(id) })), []];
                }
                if (sql.startsWith("UPDATE products SET stock_quantity")) {
                    const [quantity, id] = values;
                    stockQuantities.set(id, quantity);
                    return [{ affectedRows: 1 }, []];
                }
                if (sql.startsWith("INSERT INTO orders")) {
                    const id = nextOrderId++;
                    orders.push({
                        id,
                        customerId: values[0],
                        customerName: values[1],
                        customerPhone: values[2],
                        orderType: values[3],
                        deliveryMethod: values[4],
                        paymentMethod: values[5],
                        totalAmount: values[6],
                        status: values[7],
                        items: []
                    });
                    return [{ insertId: id }, []];
                }
                if (sql.startsWith("INSERT INTO order_items")) {
                    const order = orders.find(item => item.id === values[0]);
                    order.items.push(values);
                    return [{ insertId: 1 }, []];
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
        || (password === "customer-password" && hash === "customer-hash")
}));
let baseUrl;
let orderCustomerSequence = 0;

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
        Origin: baseUrl,
        Cookie: cookie
    };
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
        headers,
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
            headers,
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
        headers,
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

test("reserves tracked stock and rejects unavailable quantities without partial updates", async () => {
    const orderCustomer = await createOrderCustomer();
    const headers = authenticatedOrderHeaders(orderCustomer.cookie);
    const originalStocks = new Map([
        [1, stockQuantities.get(1)],
        [2, stockQuantities.get(2)]
    ]);
    try {
        stockQuantities.set(1, 2.5);
        stockQuantities.set(2, 0);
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
        assert.equal(stockQuantities.get(1), 2.5);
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
        assert.deepEqual(overAvailableResult.stock, { productId: 1, availableQuantity: 2.5 });

        const reserved = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 1 }, { id: 1, quantity: 1 }]
            })
        });
        assert.equal(reserved.status, 201);
        assert.equal(stockQuantities.get(1), 0.5);

        const soldOut = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                customerName: "Customer",
                customerPhone: "09123456789",
                orderType: "Retail",
                items: [{ id: 1, quantity: 1 }]
            })
        });
        const soldOutResult = await soldOut.json();
        assert.equal(soldOut.status, 409);
        assert.deepEqual(soldOutResult.stock, { productId: 1, availableQuantity: 0.5 });
    } finally {
        for (const [id, quantity] of originalStocks) stockQuantities.set(id, quantity);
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
        headers: { ...originHeaders, Cookie: customerCookie },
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
    assert.match(adminMarkup, /data-stock-action="add"[^>]*>[\s\S]*?Add stock/);
    assert.match(adminMarkup, /name="addQuantity" type="number" min="1" max="999999999" step="1"/);
    assert.match(adminMarkup, /name="stockQuantity" type="number" min="0" max="999999999" step="1"/);
    assert.match(adminMarkup, /id="product-catalog-list"/);
    assert.match(adminMarkup, /id="add-catalog-product"/);
    assert.match(adminMarkup, /data-product-field="name"/);
    assert.doesNotMatch(adminMarkup, /products-json|Products catalog \(JSON\)/);

    const inventory = await fetch(`${baseUrl}/api/admin/inventory`, { headers: { Cookie: cookie } });
    assert.equal(inventory.status, 200);
    assert.equal((await inventory.json())[0].stockQuantity, null);

    const inventoryHeaders = { ...originHeaders, Cookie: cookie };
    const savedInventory = await fetch(`${baseUrl}/api/admin/inventory/1`, {
        method: "PUT",
        headers: inventoryHeaders,
        body: JSON.stringify({ stockQuantity: 12.5 })
    });
    assert.equal(savedInventory.status, 200);
    assert.equal(stockQuantities.get(1), 12.5);

    const restockedInventory = await fetch(`${baseUrl}/api/admin/inventory/1/restock`, {
        method: "POST",
        headers: inventoryHeaders,
        body: JSON.stringify({ quantity: 2 })
    });
    assert.equal(restockedInventory.status, 200);
    assert.equal(stockQuantities.get(1), 14.5);

    const publicCatalog = await fetch(`${baseUrl}/api/storefront`);
    const publicContent = await publicCatalog.json();
    assert.equal(publicContent.products.find(product => product.id === 1).stockQuantity, 14.5);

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
        body: JSON.stringify({ stockQuantity: 12.5 })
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
