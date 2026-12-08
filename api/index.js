import "dotenv/config";
import { createApp } from "../server/app.js";
import { createPool } from "../server/database.js";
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
} from "../server/migrations.js";
import { createMySQLSessionStore } from "../server/session-store.js";

const pool = createPool();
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

const sessionHours = Number(process.env.SESSION_HOURS || 8);
const sessionStore = createMySQLSessionStore(pool, sessionHours);
await sessionStore.onReady();

export default createApp({ pool, sessionStore });
