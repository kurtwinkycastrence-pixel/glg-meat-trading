import assert from "node:assert/strict";
import test from "node:test";
import {
    migrateOrderItemStockReservations,
    migrateInventoryReservationLedger,
    migrateOrderPreparation,
    migrateOrderFulfillment,
    migrateAdminRoles,
    migrateOrderIdempotency,
    migratePaymentWorkflow,
    migratePaymentRecords,
    migrateWholesalePrices
} from "./migrations.js";

test("adds the least-privilege admin role column without changing existing admins", async () => {
    let migrationApplied = false;
    let roleColumn = false;
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) {
                return [roleColumn ? [{ COLUMN_NAME: "role" }] : [], []];
            }
            if (sql.startsWith("ALTER TABLE admins ADD COLUMN role")) {
                roleColumn = true;
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migrateAdminRoles(connection);
    assert.equal(roleColumn, true);
    assert.equal(migrationApplied, true);
    assert.match(statements.find(statement => statement.sql.startsWith("ALTER TABLE admins")).sql, /DEFAULT 'administrator'/);
});

test("creates the fulfillment handoff and audit tables once", async () => {
    let migrationApplied = false;
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 1 }, []];
        }
    };

    await migrateOrderFulfillment(connection);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS order_fulfillments")
    ).length, 1);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS order_fulfillment_events")
    ).length, 1);
    assert.equal(migrationApplied, true);
    const countAfterFirstRun = statements.length;
    await migrateOrderFulfillment(connection);
    assert.equal(statements.length, countAfterFirstRun + 1);
});

test("creates the preparation workspace and imports existing order progress once", async () => {
    let migrationApplied = false;
    let committed = false;
    const columns = new Set();
    const statements = [];
    const connection = {
        async beginTransaction() {},
        async commit() {
            committed = true;
        },
        async rollback() {
            assert.fail("Preparation migration should not roll back.");
        },
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) {
                return [columns.has(values[1]) ? [{ COLUMN_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("SELECT CONSTRAINT_NAME")) return [[], []];
            if (sql.startsWith("ALTER TABLE order_items ADD COLUMN")) {
                columns.add(sql.match(/ADD COLUMN ([a-z_]+)/)[1]);
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 1 }, []];
        }
    };

    await migrateOrderPreparation(connection);
    assert.equal(committed, true);
    assert.equal(columns.size, 5);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("ALTER TABLE order_items ADD CONSTRAINT")
    ).length, 2);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS order_preparations")
    ).length, 1);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS order_preparation_events")
    ).length, 1);
    assert.match(statements.find(statement => statement.sql.startsWith("UPDATE order_items")).sql, /preparation_verified_quantity = item\.quantity/);
    assert.match(statements.find(statement => statement.sql.startsWith("INSERT IGNORE INTO order_preparations")).sql, /'Ready for Fulfillment'/);
    const countAfterFirstRun = statements.length;
    await migrateOrderPreparation(connection);
    assert.equal(statements.length, countAfterFirstRun + 1);
});

test("reconciles legacy reservations and stock movements once", async () => {
    let migrationApplied = false;
    let transactionStarted = false;
    let transactionCommitted = false;
    let rollbackCount = 0;
    const statements = [];
    const connection = {
        async beginTransaction() {
            transactionStarted = true;
        },
        async commit() {
            transactionCommitted = true;
        },
        async rollback() {
            rollbackCount += 1;
        },
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT id FROM products WHERE stock_quantity")) {
                return [[], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) return [[], []];
            if (sql.startsWith("SELECT INDEX_NAME")) return [[], []];
            if (sql.startsWith("SELECT product.id FROM products")) return [[], []];
            if (sql.startsWith("SELECT product_id, SUM(stock_reserved_quantity)")) return [[], []];
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 1 }, []];
        }
    };

    await migrateInventoryReservationLedger(connection, 36);
    assert.equal(transactionStarted, true);
    assert.equal(transactionCommitted, true);
    assert.equal(rollbackCount, 0);
    assert.equal(statements.filter(statement => statement.sql.startsWith("ALTER TABLE")).length, 3);
    assert.equal(statements.filter(statement => statement.sql.startsWith("CREATE INDEX orders_reservation_expiry")).length, 1);
    assert.match(statements.find(statement => statement.sql.includes("SELECT product.id\n")).sql, /reconciliation_quantity/);
    assert.match(statements.find(statement => statement.sql.startsWith("UPDATE products AS product")).sql, /'Cancelled', 'Payment Rejected', 'Expired'/);
    const releaseBackfill = statements.find(statement =>
        statement.sql.includes("'release', item.quantity")
    );
    assert.match(releaseBackfill.sql, /JOIN products AS product/);
    assert.match(releaseBackfill.sql, /customer_order\.payment_status <> 'Paid'/);
    const expiry = statements.find(statement => statement.sql.startsWith("UPDATE orders\n"));
    assert.match(expiry.sql, /TIMESTAMPADD\(HOUR, \?, CURRENT_TIMESTAMP\)/);
    assert.deepEqual(expiry.values, [36]);

    const countAfterFirstRun = statements.length;
    await migrateInventoryReservationLedger(connection, 36);
    assert.equal(statements.length, countAfterFirstRun + 1);
});

test("stops inventory migration before schema changes for fractional stock", async () => {
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) return [[], []];
            if (sql.startsWith("SELECT id FROM products WHERE stock_quantity")) return [[{ id: 8 }], []];
            return [[], []];
        }
    };

    await assert.rejects(
        migrateInventoryReservationLedger(connection),
        /product #8 has a fractional or oversized stock quantity/
    );
    assert.equal(statements.some(statement => statement.sql.startsWith("ALTER TABLE")), false);
});

test("rolls back legacy inventory reconciliation when restored stock exceeds the limit", async () => {
    let rollbackCount = 0;
    const statements = [];
    const connection = {
        async beginTransaction() {},
        async commit() {
            assert.fail("An overflowing legacy inventory migration must not commit.");
        },
        async rollback() {
            rollbackCount += 1;
        },
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) return [[], []];
            if (sql.startsWith("SELECT id FROM products WHERE stock_quantity")) return [[], []];
            if (sql.startsWith("SELECT COLUMN_NAME")) return [[], []];
            if (sql.startsWith("SELECT INDEX_NAME")) return [[], []];
            if (sql.includes("SELECT product.id\n")) return [[{ id: 3 }], []];
            return [{ affectedRows: 1 }, []];
        }
    };

    await assert.rejects(
        migrateInventoryReservationLedger(connection),
        /product #3 would exceed the supported stock limit/
    );
    assert.equal(rollbackCount, 1);
    assert.equal(statements.some(statement => statement.sql.startsWith("UPDATE order_items")), false);
    assert.equal(statements.some(statement => statement.sql.startsWith("INSERT INTO app_migrations")), false);
});

test("adds and backfills order item reservations once", async () => {
    let migrationApplied = false;
    let columnExists = false;
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) {
                return [columnExists ? [{ COLUMN_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("ALTER TABLE order_items")) {
                columnExists = true;
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migrateOrderItemStockReservations(connection);
    assert.equal(columnExists, true);
    assert.equal(migrationApplied, true);
    assert.equal(statements.filter(statement => statement.sql.startsWith("UPDATE order_items")).length, 1);
    assert.deepEqual(statements.find(statement => statement.sql.startsWith("UPDATE order_items")).values, [
        "Pending",
        "Confirmed",
        "Quick Inquiry"
    ]);

    await migrateOrderItemStockReservations(connection);
    assert.equal(statements.filter(statement => statement.sql.startsWith("ALTER TABLE order_items")).length, 1);
    assert.equal(statements.filter(statement => statement.sql.startsWith("UPDATE order_items")).length, 1);
});

test("adds payment workflow columns and index once", async () => {
    let migrationApplied = false;
    let paymentIndexExists = false;
    const columns = new Set();
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) {
                return [columns.has(values[1]) ? [{ COLUMN_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("SELECT INDEX_NAME")) {
                return [paymentIndexExists ? [{ INDEX_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("ALTER TABLE orders ADD COLUMN")) {
                columns.add(sql.match(/ADD COLUMN ([a-z_]+)/)[1]);
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("CREATE INDEX orders_payment_status")) {
                paymentIndexExists = true;
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migratePaymentWorkflow(connection);
    assert.equal(columns.size, 7);
    assert.equal(paymentIndexExists, true);
    assert.equal(statements.filter(statement => statement.sql.startsWith("UPDATE orders SET fulfillment_status")).length, 1);
    await migratePaymentWorkflow(connection);
    assert.equal(statements.filter(statement => statement.sql.startsWith("ALTER TABLE orders")).length, 7);
    assert.equal(statements.filter(statement => statement.sql.startsWith("CREATE INDEX orders_payment_status")).length, 1);
});

test("adds the unique order idempotency key once", async () => {
    let migrationApplied = false;
    let columnExists = false;
    let indexExists = false;
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("SELECT COLUMN_NAME")) {
                return [columnExists ? [{ COLUMN_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("SELECT INDEX_NAME")) {
                return [indexExists ? [{ INDEX_NAME: values[1] }] : [], []];
            }
            if (sql.startsWith("ALTER TABLE orders ADD COLUMN idempotency_key")) {
                columnExists = true;
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("CREATE UNIQUE INDEX orders_idempotency_key")) {
                indexExists = true;
                return [{ affectedRows: 0 }, []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migrateOrderIdempotency(connection);
    assert.equal(columnExists, true);
    assert.equal(indexExists, true);
    assert.equal(migrationApplied, true);
    await migrateOrderIdempotency(connection);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("ALTER TABLE orders ADD COLUMN idempotency_key")
    ).length, 1);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE UNIQUE INDEX orders_idempotency_key")
    ).length, 1);
});

test("adds the T-Bone cut images once", async () => {
    let imageMigrationApplied = false;
    const updates = [];
    const connection = {
        async execute(sql, values = []) {
            if (sql.startsWith("SELECT migration_key")) {
                if (values[0] === "t-bone-cut-images-2026-12") {
                    return [imageMigrationApplied ? [{ migration_key: values[0] }] : [], []];
                }
                return [[{ migration_key: values[0] }], []];
            }
            if (sql.startsWith("UPDATE products SET image = ?")) {
                updates.push(values);
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                if (values[0] === "t-bone-cut-images-2026-12") imageMigrationApplied = true;
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migrateWholesalePrices(connection);
    assert.deepEqual(updates, [
        ["assets/images/t-bone-3-cuts.png", "T-Bone (3 Cuts)"],
        ["assets/images/t-bone-4-cuts.png", "T-Bone (4 Cuts)"],
        ["assets/images/t-bone-5-cuts.png", "T-Bone (5 Cuts)"]
    ]);

    await migrateWholesalePrices(connection);
    assert.equal(updates.length, 3);
});

test("creates payment records and imports legacy payment history once", async () => {
    let migrationApplied = false;
    const statements = [];
    const connection = {
        async execute(sql, values = []) {
            statements.push({ sql, values });
            if (sql.startsWith("SELECT migration_key")) {
                return [migrationApplied ? [{ migration_key: values[0] }] : [], []];
            }
            if (sql.startsWith("INSERT INTO app_migrations")) {
                migrationApplied = true;
                return [{ affectedRows: 1 }, []];
            }
            return [{ affectedRows: 0 }, []];
        }
    };

    await migratePaymentRecords(connection);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS payments")
    ).length, 1);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS payment_events")
    ).length, 1);
    const legacyImport = statements.find(statement => statement.sql.includes("INSERT INTO payments"));
    assert.match(legacyImport.sql, /WHEN 'Payment Verification' THEN 'Under Verification'/);
    assert.match(legacyImport.sql, /orders\.payment_reference IS NOT NULL/);
    assert.equal(statements.filter(statement => statement.sql.includes("INSERT INTO payment_events")).length, 1);

    await migratePaymentRecords(connection);
    assert.equal(statements.filter(statement =>
        statement.sql.startsWith("CREATE TABLE IF NOT EXISTS payments")
    ).length, 1);
});
