import express from "express";
import { createApp } from "./server/app.js";
import { createPool } from "./server/database.js";
import { migrateCustomerMessages } from "./server/migrations.js";
import { createMySQLSessionStore } from "./server/session-store.js";

const pool = createPool({
    ...process.env,
    MYSQL_CONNECTION_LIMIT: process.env.MYSQL_CONNECTION_LIMIT || "1"
});
await migrateCustomerMessages(pool);
const sessionHours = Number(process.env.SESSION_HOURS || 8);
const sessionStore = createMySQLSessionStore(pool, sessionHours);
await sessionStore.onReady();
const app = express();
createApp({ pool, sessionStore, app });

export default app;
