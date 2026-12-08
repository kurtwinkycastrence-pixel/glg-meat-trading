import "dotenv/config";
import { createApp } from "./app.js";
import { createPool } from "./database.js";
import {
    migrateOrderIdempotency,
    migratePaymentWorkflow,
    migratePaymentRecords,
    migrateOrderItemStockReservations,
    migrateInventoryReservationLedger,
    migrateOrderPreparation,
    migrateOrderFulfillment,
    migrateAdminRoles,
    migrateWholesalePrices
} from "./migrations.js";
import { createMySQLSessionStore } from "./session-store.js";

const pool = createPool();
try {
    await pool.query("SELECT 1");
    const migrationConnection = await pool.getConnection();
    try {
        await migrateAdminRoles(migrationConnection);
        await migratePaymentWorkflow(migrationConnection);
        await migrateOrderItemStockReservations(migrationConnection);
        await migrateInventoryReservationLedger(
            migrationConnection,
            Number(process.env.INVENTORY_RESERVATION_HOURS || 24)
        );
        await migrateOrderPreparation(migrationConnection);
        await migrateOrderFulfillment(migrationConnection);
        await migrationConnection.beginTransaction();
        await migrateOrderIdempotency(migrationConnection);
        await migratePaymentRecords(migrationConnection);
        await migrateWholesalePrices(migrationConnection);
        await migrationConnection.commit();
    } catch (error) {
        await migrationConnection.rollback();
        throw error;
    } finally {
        migrationConnection.release();
    }
} catch (error) {
    console.error("Could not connect to MySQL or run database migrations.", error.message);
    process.exit(1);
}

const sessionHours = Number(process.env.SESSION_HOURS || 8);
const sessionStore = createMySQLSessionStore(pool, sessionHours);
try {
    await sessionStore.onReady();
} catch (error) {
    console.error("Could not initialize MySQL session storage.", error.message);
    await pool.end();
    process.exit(1);
}

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";
const server = createApp({ pool, sessionStore }).listen(port, host, () => {
    console.log(`GLG Meat Trading is listening at http://${host}:${port}`);
});

async function shutdown() {
    server.close(async () => {
        try {
            await sessionStore.close();
            await pool.end();
            process.exit(0);
        } catch (error) {
            console.error("Could not close the MySQL session store cleanly.", error);
            process.exit(1);
        }
    });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
