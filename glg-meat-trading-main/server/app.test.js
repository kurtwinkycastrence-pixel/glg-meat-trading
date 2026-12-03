import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import session from "express-session";
import { createApp } from "./app.js";
import { defaultSiteContent } from "../js/site-content.js";

const orders = [];
const customers = [];
const messages = [];
const stockQuantities = new Map(defaultSiteContent.products.map(product => [product.id, null]));
let nextOrderId = 1;
let nextCustomerId = 1;
let nextMessageId = 1;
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
        if (sql.includes("SELECT customers.id, customers.full_name, customers.email")) {
            return [customers.map(customer => {
                const latestMessage = messages
                    .filter(message => message.customerId === customer.id)
                    .sort((first, second) => second.id - first.id)[0];
                return {
                    id: customer.id,
                    full_name: customer.full_name,
                    email: customer.email,
                    last_message: latestMessage?.message ?? null,
                    last_message_at: latestMessage?.createdAt ?? null
                };
            }), []];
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
        if (sql.includes("SELECT id FROM customers WHERE id = ? LIMIT 1")) {
            return [customers
                .filter(customer => customer.id === values[0])
                .map(customer => ({ id: customer.id })), []];
        }
        if (sql.includes("FROM customer_messages WHERE customer_id = ? AND id > ?")) {
            const [customerId, after, limit] = values;
            return [messages
                .filter(message => message.customerId === customerId && message.id > after)
                .sort((first, second) => first.id - second.id)
                .slice(0, limit)
                .map(message => ({
                    id: message.id,
                    sender: message.sender,
                    message: message.message,
                    created_at: message.createdAt
                })), []];
        }
        if (sql.includes("WHERE orders.customer_id = ?")) {
            const customerOrders = orders.filter(order => order.customerId === values[0]);
            return [customerOrders.map(order => ({
                id: order.id,
                customer_name: order.customerName,
                customer_phone: order.customerPhone,
                order_type: order.orderType,
                delivery_method: order.deliveryMethod,
                delivery_address: order.deliveryAddress,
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
        if (sql.startsWith("UPDATE orders SET status = 'Cancelled'")) {
            const [id, customerId] = values;
            const order = orders.find(item => item.id === id && item.customerId === customerId);
            if (!order || order.status !== "Pending" || order.orderType === "Quick Inquiry") {
                return [{ affectedRows: 0 }, []];
            }
            order.status = "Cancelled";
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("SELECT status, order_type FROM orders WHERE id = ? AND customer_id = ?")) {
            const [id, customerId] = values;
            const order = orders.find(item => item.id === id && item.customerId === customerId);
            return [order ? [{ status: order.status, order_type: order.orderType }] : [], []];
        }
        if (sql.includes("UPDATE orders SET status = 'Confirmed'")) {
            const order = orders.find(item => item.id === values[0]);
            if (!order || order.status !== "Pending") return [{ affectedRows: 0 }, []];
            order.status = "Confirmed";
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("SELECT status FROM orders WHERE id = ?")) {
            const order = orders.find(item => item.id === values[0]);
            return [order ? [{ status: order.status }] : [], []];
        }
        if (sql.includes("FROM orders LEFT JOIN order_items")) {
            return [orders.flatMap(order => {
                const common = {
                    id: order.id,
                    customer_name: order.customerName,
                    customer_phone: order.customerPhone,
                    order_type: order.orderType,
                    delivery_method: order.deliveryMethod,
                    delivery_address: order.deliveryAddress,
                    payment_method: order.paymentMethod,
                    total_amount: order.totalAmount,
                    status: order.status,
                    created_at: new Date()
                };
                return order.items.length
                    ? order.items.map(item => ({
                        ...common,
                        product_name: item[2],
                        quantity: item[3],
                        unit_price: item[4]
                    }))
                    : [{ ...common, product_name: null, quantity: null, unit_price: null }];
            }), []];
        }
        if (sql.startsWith("INSERT INTO customer_messages")) {
            const [customerId, message] = values;
            const sender = sql.includes("'admin'") ? "admin" : "customer";
            const storedMessage = {
                id: nextMessageId++,
                customerId,
                sender,
                message,
                createdAt: new Date()
            };
            messages.push(storedMessage);
            return [{ insertId: storedMessage.id, affectedRows: 1 }, []];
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
                if (sql.startsWith("INSERT INTO orders")) {
                    const id = nextOrderId++;
                    orders.push({
                        id,
                        customerId: values[0],
                        customerName: values[1],
                        customerPhone: values[2],
                        orderType: values[3],
                        deliveryMethod: values[4],
                        deliveryAddress: values[5],
                        paymentMethod: values[6],
                        totalAmount: values[7],
                        status: values[8],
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

before(async () => {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("serves the seeded storefront through the API", async () => {
    const response = await fetch(`${baseUrl}/api/storefront`);
    const content = await response.json();
    assert.equal(response.status, 200);
    assert.equal(content.products.length, defaultSiteContent.products.length);
    assert.equal(content.brandName, defaultSiteContent.brandName);
    assert.equal(content.products[0].stockQuantity, null);
});

test("serves the separate customer account page", async () => {
    const response = await fetch(`${baseUrl}/customer.html`);
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.match(page, /customer-login-form/);
    assert.match(page, /customer-register-form/);
    assert.match(page, /My Order History/);
    assert.match(page, /customer-chat-form/);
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

test("serves the updated light storefront stylesheet", async () => {
    const response = await fetch(`${baseUrl}/css/style.css`);
    const stylesheet = await response.text();
    assert.equal(response.status, 200);
    assert.match(stylesheet, /color-scheme:\s*light/);
    assert.match(stylesheet, /background-color:\s*#fff\s*!important/);
});

test("rejects malformed order data and calculates order totals from stored prices", async () => {
    const invalid = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            deliveryAddress: "  123 Sample Street, Quezon City  ",
            paymentMethod: "GCash",
            totalAmount: 0,
            items: [{ id: 1, quantity: 2, price: 0 }]
        })
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(orders.at(-1).totalAmount, 1900);
    assert.equal(orders.at(-1).customerId, null);
    assert.equal(orders.at(-1).deliveryMethod, "Lalamove");
    assert.equal(orders.at(-1).deliveryAddress, "123 Sample Street, Quezon City");
    assert.equal(orders.at(-1).paymentMethod, "GCash");
    assert.equal(result.id, orders.at(-1).id);

    const invalidDeliveryPayment = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            customerName: "Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            deliveryAddress: "123 Sample Street",
            paymentMethod: "Cash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(invalidDeliveryPayment.status, 400);
});

test("applies retail and wholesale prices to Hungarian sausages", async () => {
    for (const [orderType, quantity, expectedTotal] of [
        ["Retail", 9, 3150],
        ["Retail", 10, 3000],
        ["Wholesale", 1, 350],
        ["Bulk Ton Order", 10, 3000]
    ]) {
        const response = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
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

test("keeps customer accounts separate and links signed-in orders to customer history", async () => {
    assert.equal((await fetch(`${baseUrl}/api/customer/messages`)).status, 401);
    const originHeaders = {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Origin: baseUrl
    };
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
    let customerCookie = registration.headers.get("set-cookie").split(";")[0];
    assert.match(customerCookie, /^glg_customer_session=/);

    const customerSession = await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(customerSession.status, 200);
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
            deliveryMethod: "Lalamove",
            deliveryAddress: "45 Test Avenue, Quezon City",
            paymentMethod: "PayMaya",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const { id: customerOrderId } = await orderResponse.json();
    assert.equal(orders.at(-1).customerId, 1);
    assert.equal(orders.at(-1).customerName, "Customer One");
    assert.equal(orders.at(-1).customerPhone, "09123456789");
    assert.equal(orders.at(-1).deliveryAddress, "45 Test Avenue, Quezon City");

    const history = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal(history.status, 200);
    const customerOrders = await history.json();
    assert.equal(customerOrders.length, 1);
    assert.equal(customerOrders[0].customerName, "Customer One");
    assert.equal(customerOrders[0].deliveryAddress, "45 Test Avenue, Quezon City");

    const invalidChatMessage = await fetch(`${baseUrl}/api/customer/messages`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: JSON.stringify({ message: "  " })
    });
    assert.equal(invalidChatMessage.status, 400);
    const oversizedChatMessage = await fetch(`${baseUrl}/api/customer/messages`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: JSON.stringify({ message: "x".repeat(2001) })
    });
    assert.equal(oversizedChatMessage.status, 400);

    const sentChatMessage = await fetch(`${baseUrl}/api/customer/messages`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: JSON.stringify({ message: "Hello, I need help with my order." })
    });
    assert.equal(sentChatMessage.status, 201);
    const customerMessage = await sentChatMessage.json();
    assert.equal(customerMessage.sender, "customer");
    const customerChatHistory = await fetch(`${baseUrl}/api/customer/messages?after=0`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal((await customerChatHistory.json())[0].message, "Hello, I need help with my order.");

    const unauthenticatedCancel = await fetch(`${baseUrl}/api/customer/orders/${customerOrderId}/cancel`, {
        method: "PUT",
        headers: originHeaders,
        body: "{}"
    });
    assert.equal(unauthenticatedCancel.status, 401);

    const cancelOrder = await fetch(`${baseUrl}/api/customer/orders/${customerOrderId}/cancel`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: "{}"
    });
    assert.equal(cancelOrder.status, 200);
    assert.equal((await cancelOrder.json()).status, "Cancelled");
    assert.equal(orders.find(order => order.id === customerOrderId).status, "Cancelled");

    const cancelledHistory = await fetch(`${baseUrl}/api/customer/orders`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal((await cancelledHistory.json())[0].status, "Cancelled");

    const cancelAgain = await fetch(`${baseUrl}/api/customer/orders/${customerOrderId}/cancel`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: "{}"
    });
    assert.equal(cancelAgain.status, 409);

    const anonymousOrderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({
            customerName: "Another Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    const { id: anonymousOrderId } = await anonymousOrderResponse.json();
    const cancelAnotherCustomersOrder = await fetch(`${baseUrl}/api/customer/orders/${anonymousOrderId}/cancel`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: "{}"
    });
    assert.equal(cancelAnotherCustomersOrder.status, 404);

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

    const conversationsResponse = await fetch(`${baseUrl}/api/admin/chats`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(conversationsResponse.status, 200);
    const conversations = await conversationsResponse.json();
    assert.equal(conversations[0].customerId, 1);
    assert.equal(conversations[0].lastMessage, "Hello, I need help with my order.");

    const adminChatHistory = await fetch(`${baseUrl}/api/admin/chats/1/messages?after=0`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(adminChatHistory.status, 200);
    assert.equal((await adminChatHistory.json())[0].sender, "customer");

    const adminReply = await fetch(`${baseUrl}/api/admin/chats/1/messages`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: adminCookie },
        body: JSON.stringify({ message: "Hello, how can we help?" })
    });
    assert.equal(adminReply.status, 201);
    assert.equal((await adminReply.json()).sender, "admin");

    const customerReply = await fetch(`${baseUrl}/api/customer/messages?after=${customerMessage.id}`, {
        headers: { Cookie: customerCookie }
    });
    assert.equal((await customerReply.json())[0].message, "Hello, how can we help?");

    const orderToConfirmResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: JSON.stringify({
            customerName: "Customer One",
            customerPhone: "09123456789",
            orderType: "Retail",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    const { id: orderToConfirmId } = await orderToConfirmResponse.json();
    const confirmCustomerOrder = await fetch(`${baseUrl}/api/admin/orders/${orderToConfirmId}/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: adminCookie },
        body: "{}"
    });
    assert.equal(confirmCustomerOrder.status, 200);
    const cancelConfirmedOrder = await fetch(`${baseUrl}/api/customer/orders/${orderToConfirmId}/cancel`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: customerCookie },
        body: "{}"
    });
    assert.equal(cancelConfirmedOrder.status, 409);
    const adminDashboard = await fetch(`${baseUrl}/admin.html`, {
        headers: { Cookie: adminCookie }
    });
    assert.equal(adminDashboard.status, 200);
    const adminMarkup = await adminDashboard.text();
    assert.match(adminMarkup, /Storefront Content/);
    assert.match(adminMarkup, /id="products-editor"/);
    assert.match(adminMarkup, /id="add-product"/);
    assert.match(adminMarkup, /<details id="storefront-editor"/);
    assert.match(adminMarkup, /href="#orders"/);
    assert.match(adminMarkup, /href="#messages"/);
    assert.match(adminMarkup, /id="admin-chat-form"/);
    assert.match(adminMarkup, /href="#inventory"/);
    assert.match(adminMarkup, /href="#sales"/);
    assert.match(adminMarkup, /id="sales-chart"/);
    assert.match(adminMarkup, /data-confirm-order=/);
    assert.match(adminMarkup, /Confirm Order/);
    assert.match(adminMarkup, /Delivery Address/);
    assert.match(adminMarkup, /id="sales-total-item-count"/);
    assert.match(adminMarkup, /id="sales-product-breakdown"/);
    assert.match(adminMarkup, /Daily Order Value/);
    assert.match(adminMarkup, /id="products" class="hidden/);
    assert.match(adminMarkup, /id="sales" class="hidden/);
    assert.match(adminMarkup, /id="orders" class="hidden/);
    assert.match(adminMarkup, /id="inventory" class="hidden/);
    assert.match(adminMarkup, /function showAdminPage\(pageId\)/);
    assert.match(adminMarkup, /id="sales-total-order-value"/);
    assert.match(adminMarkup, /id="admin-toast"/);
    assert.doesNotMatch(adminMarkup, /Products \(JSON\)|products-json/);
    assert.equal(adminDashboard.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(`${baseUrl}/api/customer/session`, {
        headers: { Cookie: adminCookie }
    })).status, 401);
});

test("requires a same-origin authenticated session for admin APIs", async () => {
    const blocked = await fetch(`${baseUrl}/api/admin/orders`);
    assert.equal(blocked.status, 401);
    assert.equal((await fetch(`${baseUrl}/api/admin/chats`)).status, 401);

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

    const newOrder = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({
            customerName: "Order Customer",
            customerPhone: "09123456789",
            orderType: "Retail",
            deliveryMethod: "Lalamove",
            deliveryAddress: "45 Test Avenue, Quezon City",
            paymentMethod: "GCash",
            items: [{ id: 1, quantity: 1 }]
        })
    });
    assert.equal(newOrder.status, 201);
    const { id: orderId } = await newOrder.json();

    const adminOrdersResponse = await fetch(`${baseUrl}/api/admin/orders`, {
        headers: { Cookie: cookie }
    });
    assert.equal(adminOrdersResponse.status, 200);
    const adminOrders = await adminOrdersResponse.json();
    const adminOrder = adminOrders.find(order => order.id === orderId);
    assert.equal(adminOrder.deliveryAddress, "45 Test Avenue, Quezon City");
    assert.equal(adminOrder.paymentMethod, "GCash");

    const unauthorizedConfirm = await fetch(`${baseUrl}/api/admin/orders/${orderId}/confirm`, {
        method: "PUT",
        headers: originHeaders,
        body: "{}"
    });
    assert.equal(unauthorizedConfirm.status, 401);

    const invalidOrderId = await fetch(`${baseUrl}/api/admin/orders/not-an-id/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(invalidOrderId.status, 400);

    const confirmedOrder = await fetch(`${baseUrl}/api/admin/orders/${orderId}/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(confirmedOrder.status, 200);
    assert.equal((await confirmedOrder.json()).status, "Confirmed");
    assert.equal(orders.find(order => order.id === orderId).status, "Confirmed");

    const alreadyConfirmed = await fetch(`${baseUrl}/api/admin/orders/${orderId}/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(alreadyConfirmed.status, 409);

    const inquiryResponse = await fetch(`${baseUrl}/api/inquiries`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({
            customerName: "Inquiry Customer",
            customerPhone: "09123456789",
            message: "Please send product details."
        })
    });
    assert.equal(inquiryResponse.status, 201);
    const { id: inquiryId } = await inquiryResponse.json();
    const confirmInquiry = await fetch(`${baseUrl}/api/admin/orders/${inquiryId}/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(confirmInquiry.status, 409);
    assert.equal(orders.find(order => order.id === inquiryId).status, "Pending Inquiry");

    const missingOrder = await fetch(`${baseUrl}/api/admin/orders/999999/confirm`, {
        method: "PUT",
        headers: { ...originHeaders, Cookie: cookie },
        body: "{}"
    });
    assert.equal(missingOrder.status, 404);

    const session = await fetch(`${baseUrl}/api/admin/session`, { headers: { Cookie: cookie } });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).email, "admin@example.com");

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
