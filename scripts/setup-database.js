import "dotenv/config";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPool } from "../server/database.js";
import {
    migratePaymentWorkflow,
    migrateOrderItemStockReservations,
    migrateOrderIdempotency,
    migratePaymentRecords,
    migrateInventoryReservationLedger,
    migrateOrderPreparation,
    migrateOrderFulfillment,
    migrateAdminRoles,
    migrateWholesalePrices
} from "../server/migrations.js";
import { defaultSiteContent } from "../js/site-content.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export async function setupDatabase(pool) {
    const schema = await readFile(path.join(root, "database", "schema.sql"), "utf8");
    for (const statement of schema.split(";").map(part => part.trim()).filter(Boolean)) {
        await pool.execute(statement);
    }

    const connection = await pool.getConnection();
    try {
        await migrateAdminRoles(connection);
        await migratePaymentWorkflow(connection);
        await migrateOrderItemStockReservations(connection);
        await migrateOrderIdempotency(connection);
        await migratePaymentRecords(connection);
        await migrateInventoryReservationLedger(
            connection,
            Number(process.env.INVENTORY_RESERVATION_HOURS || 24)
        );
        await migrateOrderPreparation(connection);
        await migrateOrderFulfillment(connection);
        await connection.beginTransaction();

        const [catalogMigrations] = await connection.execute(
            "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
            ["catalog-2026-11"]
        );
        if (catalogMigrations.length === 0) {
            for (const product of defaultSiteContent.products) {
                await connection.execute(
                    "INSERT INTO products (id, name, category, price, wholesale_price, unit, image, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), category = VALUES(category), price = VALUES(price), wholesale_price = VALUES(wholesale_price), unit = VALUES(unit), image = VALUES(image), description = VALUES(description)",
                    [product.id, product.name, product.category, product.price, product.wholesalePrice ?? null, product.unit, product.image, product.desc]
                );
            }
            await connection.execute(
                "INSERT INTO app_migrations (migration_key) VALUES (?)",
                ["catalog-2026-11"]
            );
        } else {
            for (const product of defaultSiteContent.products) {
                await connection.execute(
                    "INSERT INTO products (id, name, category, price, wholesale_price, unit, image, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id",
                    [product.id, product.name, product.category, product.price, product.wholesalePrice ?? null, product.unit, product.image, product.desc]
                );
            }
        }

        await migrateWholesalePrices(connection);

        const [contactMigrations] = await connection.execute(
            "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
            ["whatsapp-number-2026-11"]
        );
        if (contactMigrations.length === 0) {
            for (const key of ["phoneValue", "whatsAppNumber"]) {
                await connection.execute(
                    "INSERT INTO site_content (content_key, content_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE content_value = VALUES(content_value)",
                    [key, String(defaultSiteContent[key])]
                );
            }
            await connection.execute(
                "INSERT INTO app_migrations (migration_key) VALUES (?)",
                ["whatsapp-number-2026-11"]
            );
        }

        for (const [key, value] of Object.entries(defaultSiteContent)) {
            if (key === "products") continue;
            await connection.execute(
                "INSERT INTO site_content (content_key, content_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE content_key = content_key",
                [key, String(value)]
            );
        }

        await connection.commit();
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const pool = createPool();
    try {
        await setupDatabase(pool);
        console.log("MySQL tables and default storefront data are ready.");
    } finally {
        await pool.end();
    }
}
