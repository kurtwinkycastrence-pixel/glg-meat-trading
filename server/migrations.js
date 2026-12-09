export async function migrateOrderItemStockReservations(connection) {
    const migrationKey = "order-item-stock-reservations-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const [columns] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["order_items", "stock_reserved_quantity"]
    );
    if (columns.length === 0) {
        await connection.execute(
            "ALTER TABLE order_items ADD COLUMN stock_reserved_quantity INT UNSIGNED NOT NULL DEFAULT 0"
        );
    }

    await connection.execute(
        "UPDATE order_items AS item JOIN orders AS customer_order ON customer_order.id = item.order_id JOIN products AS product ON product.id = item.product_id SET item.stock_reserved_quantity = item.quantity WHERE customer_order.status IN (?, ?) AND customer_order.order_type <> ? AND product.stock_quantity IS NOT NULL",
        ["Pending", "Confirmed", "Quick Inquiry"]
    );
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migrateInventoryReservationLedger(connection, reservationExpiryHours = 24) {
    const migrationKey = "inventory-reservation-ledger-2026-12";
    if (!Number.isInteger(reservationExpiryHours) || reservationExpiryHours < 1 || reservationExpiryHours > 720) {
        throw new Error("Inventory reservation expiry must be a whole number between 1 and 720 hours.");
    }
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const [fractionalStock] = await connection.execute(
        "SELECT id FROM products WHERE stock_quantity IS NOT NULL AND (stock_quantity <> FLOOR(stock_quantity) OR stock_quantity > ?) LIMIT 1",
        [999999999]
    );
    if (fractionalStock.length > 0) {
        throw new Error(`Inventory migration stopped: product #${fractionalStock[0].id} has a fractional or oversized stock quantity that needs manual reconciliation.`);
    }

    const columns = [
        ["products", "stock_reserved_quantity", "INT UNSIGNED NOT NULL DEFAULT 0"],
        ["orders", "reservation_expires_at", "TIMESTAMP NULL"],
        ["order_items", "stock_deducted_quantity", "INT UNSIGNED NOT NULL DEFAULT 0"]
    ];
    for (const [table, name, definition] of columns) {
        const [existing] = await connection.execute(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
            [table, name]
        );
        if (existing.length === 0) {
            await connection.execute(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
        }
    }
    const [expiryIndexes] = await connection.execute(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        ["orders", "orders_reservation_expiry"]
    );
    if (expiryIndexes.length === 0) {
        await connection.execute(
            "CREATE INDEX orders_reservation_expiry ON orders (reservation_expires_at, payment_status, status)"
        );
    }

    await connection.execute(
        `CREATE TABLE IF NOT EXISTS inventory_movements (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            product_id INT UNSIGNED NULL,
            order_id INT UNSIGNED NULL,
            product_name VARCHAR(180) NOT NULL,
            movement_type VARCHAR(24) NOT NULL,
            quantity INT NOT NULL CHECK (quantity <> 0),
            movement_key VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            actor_admin_id INT UNSIGNED NULL,
            details VARCHAR(500) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT inventory_movements_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL,
            CONSTRAINT inventory_movements_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE SET NULL,
            CONSTRAINT inventory_movements_admin_fk FOREIGN KEY (actor_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
            UNIQUE INDEX inventory_movements_key (movement_key),
            INDEX inventory_movements_product_created (product_id, created_at),
            INDEX inventory_movements_order_created (order_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );

    await connection.beginTransaction();
    try {
        const [overflowingProducts] = await connection.execute(
            `SELECT product.id
            FROM products AS product
            LEFT JOIN (
                SELECT item.product_id,
                    SUM(CASE
                        WHEN customer_order.order_type <> 'Quick Inquiry'
                            AND customer_order.status IN ('Pending', 'Confirmed', 'Payment Verification', 'Preparing')
                            AND customer_order.payment_status IN ('Unpaid', 'Submitted', 'Under Verification', 'Payment Verification')
                        THEN item.quantity
                        WHEN customer_order.payment_status <> 'Paid'
                            AND customer_order.status IN ('Cancelled', 'Payment Rejected', 'Expired')
                        THEN item.quantity
                        ELSE 0
                    END) AS reconciliation_quantity
                FROM order_items AS item
                JOIN orders AS customer_order ON customer_order.id = item.order_id
                WHERE item.product_id IS NOT NULL
                GROUP BY item.product_id
            ) AS legacy_stock ON legacy_stock.product_id = product.id
            WHERE product.stock_quantity IS NOT NULL
                AND product.stock_quantity + COALESCE(legacy_stock.reconciliation_quantity, 0) > ?
            LIMIT 1`,
            [999999999]
        );
        if (overflowingProducts.length > 0) {
            throw new Error(`Inventory migration stopped: product #${overflowingProducts[0].id} would exceed the supported stock limit after legacy reconciliation.`);
        }
        await connection.execute(
            `UPDATE order_items AS item
            LEFT JOIN products AS product ON product.id = item.product_id
            JOIN orders AS customer_order ON customer_order.id = item.order_id
            SET item.stock_reserved_quantity = CASE
                    WHEN product.stock_quantity IS NOT NULL
                        AND customer_order.order_type <> 'Quick Inquiry'
                        AND customer_order.status IN ('Pending', 'Confirmed', 'Payment Verification', 'Preparing')
                        AND customer_order.payment_status IN ('Unpaid', 'Submitted', 'Under Verification', 'Payment Verification')
                    THEN item.quantity ELSE 0 END,
                item.stock_deducted_quantity = CASE
                    WHEN product.stock_quantity IS NOT NULL
                        AND (customer_order.payment_status = 'Paid' OR customer_order.status = 'Completed')
                    THEN item.quantity ELSE 0 END`
        );
        const [oversizedReservations] = await connection.execute(
            "SELECT product_id, SUM(stock_reserved_quantity) AS reserved_total FROM order_items WHERE stock_reserved_quantity > 0 GROUP BY product_id HAVING reserved_total > ? LIMIT 1",
            [999999999]
        );
        if (oversizedReservations.length > 0) {
            throw new Error(`Inventory migration stopped: product #${oversizedReservations[0].product_id} has more active reservations than the supported stock limit.`);
        }
        await connection.execute(
            `UPDATE products AS product
            LEFT JOIN (
                SELECT item.product_id, SUM(item.stock_reserved_quantity) AS reserved_total
                FROM order_items AS item
                WHERE item.stock_reserved_quantity > 0
                GROUP BY item.product_id
            ) AS active_reservations ON active_reservations.product_id = product.id
            LEFT JOIN (
                SELECT item.product_id, SUM(item.quantity) AS rejected_total
                FROM order_items AS item
                JOIN orders AS customer_order ON customer_order.id = item.order_id
                WHERE customer_order.status IN ('Cancelled', 'Payment Rejected', 'Expired')
                    AND customer_order.payment_status <> 'Paid'
                    AND item.product_id IS NOT NULL
                GROUP BY item.product_id
            ) AS rejected_orders ON rejected_orders.product_id = product.id
            SET product.stock_quantity = product.stock_quantity
                    + COALESCE(active_reservations.reserved_total, 0)
                    + COALESCE(rejected_orders.rejected_total, 0),
                product.stock_reserved_quantity = COALESCE(active_reservations.reserved_total, 0)
            WHERE product.stock_quantity IS NOT NULL`
        );
        await connection.execute(
            `INSERT INTO inventory_movements (
                product_id, order_id, product_name, movement_type, quantity, movement_key, details, created_at
            )
            SELECT item.product_id, item.order_id, LEFT(item.product_name, 180),
                'deduct', item.stock_deducted_quantity, CONCAT('legacy-deduct:', item.id),
                'Imported historical paid-order stock deduction.', customer_order.created_at
            FROM order_items AS item
            JOIN orders AS customer_order ON customer_order.id = item.order_id
            JOIN products AS product ON product.id = item.product_id
            WHERE item.stock_deducted_quantity > 0`
        );
        await connection.execute(
            `INSERT INTO inventory_movements (
                product_id, order_id, product_name, movement_type, quantity, movement_key, details, created_at
            )
            SELECT item.product_id, item.order_id, LEFT(item.product_name, 180),
                'reserve', item.stock_reserved_quantity, CONCAT('legacy-reserve:', item.id),
                'Imported active reservation; on-hand stock was reconciled during migration.', customer_order.created_at
            FROM order_items AS item
            JOIN orders AS customer_order ON customer_order.id = item.order_id
            WHERE item.stock_reserved_quantity > 0`
        );
        await connection.execute(
            `INSERT INTO inventory_movements (
                product_id, order_id, product_name, movement_type, quantity, movement_key, details, created_at
            )
            SELECT item.product_id, item.order_id, LEFT(item.product_name, 180),
                'release', item.quantity, CONCAT('legacy-release:', item.id),
                'Released legacy rejected-payment reservation during migration.', customer_order.created_at
            FROM order_items AS item
            JOIN orders AS customer_order ON customer_order.id = item.order_id
            JOIN products AS product ON product.id = item.product_id
            WHERE customer_order.status IN ('Cancelled', 'Payment Rejected', 'Expired')
                AND customer_order.payment_status <> 'Paid'`
        );
        await connection.execute(
            `UPDATE orders
            SET reservation_expires_at = CASE
                WHEN order_type <> 'Quick Inquiry'
                    AND payment_status = 'Unpaid'
                    AND status IN ('Pending', 'Confirmed', 'Preparing')
                THEN TIMESTAMPADD(HOUR, ?, CURRENT_TIMESTAMP)
                ELSE NULL END`
            , [reservationExpiryHours]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            [migrationKey]
        );
        await connection.commit();
    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            console.error("Could not roll back the inventory reservation migration.", rollbackError);
        }
        throw error;
    }
}

export async function migrateOrderPreparation(connection) {
    const migrationKey = "order-preparation-workspace-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const columns = [
        ["preparation_verified_quantity", "INT UNSIGNED NULL"],
        ["preparation_checked_at", "TIMESTAMP NULL"],
        ["preparation_checked_by", "INT UNSIGNED NULL"],
        ["packed_at", "TIMESTAMP NULL"],
        ["packed_by", "INT UNSIGNED NULL"]
    ];
    for (const [name, definition] of columns) {
        const [existing] = await connection.execute(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
            ["order_items", name]
        );
        if (existing.length === 0) {
            await connection.execute(`ALTER TABLE order_items ADD COLUMN ${name} ${definition}`);
        }
    }
    const itemForeignKeys = [
        ["order_items_preparation_checked_by_fk", "preparation_checked_by"],
        ["order_items_packed_by_fk", "packed_by"]
    ];
    for (const [constraintName, columnName] of itemForeignKeys) {
        const [constraints] = await connection.execute(
            "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY' AND CONSTRAINT_NAME = ?",
            ["order_items", constraintName]
        );
        if (constraints.length === 0) {
            await connection.execute(
                `ALTER TABLE order_items ADD CONSTRAINT ${constraintName} FOREIGN KEY (${columnName}) REFERENCES admins (id) ON DELETE SET NULL`
            );
        }
    }

    await connection.execute(
        `CREATE TABLE IF NOT EXISTS order_preparations (
            order_id INT UNSIGNED NOT NULL PRIMARY KEY,
            status VARCHAR(32) NOT NULL DEFAULT 'Waiting for Preparation',
            assigned_admin_id INT UNSIGNED NULL,
            preparation_notes VARCHAR(2000) NULL,
            quality_notes VARCHAR(1000) NULL,
            started_at TIMESTAMP NULL,
            quality_checked_at TIMESTAMP NULL,
            ready_at TIMESTAMP NULL,
            updated_by INT UNSIGNED NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT order_preparations_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT order_preparations_assigned_admin_fk FOREIGN KEY (assigned_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
            CONSTRAINT order_preparations_updated_by_fk FOREIGN KEY (updated_by) REFERENCES admins (id) ON DELETE SET NULL,
            INDEX order_preparations_status (status, updated_at),
            INDEX order_preparations_assigned_admin (assigned_admin_id, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    await connection.execute(
        `CREATE TABLE IF NOT EXISTS order_preparation_events (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_id INT UNSIGNED NOT NULL,
            event_type VARCHAR(40) NOT NULL,
            from_status VARCHAR(32) NULL,
            to_status VARCHAR(32) NULL,
            actor_admin_id INT UNSIGNED NULL,
            details VARCHAR(1000) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT order_preparation_events_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT order_preparation_events_admin_fk FOREIGN KEY (actor_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
            INDEX order_preparation_events_order_created (order_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );

    await connection.beginTransaction();
    try {
        await connection.execute(
            `UPDATE order_items AS item
            JOIN orders AS customer_order ON customer_order.id = item.order_id
            SET item.preparation_verified_quantity = item.quantity,
                item.preparation_checked_at = customer_order.created_at,
                item.packed_at = customer_order.created_at
            WHERE customer_order.status IN (
                'Preparing', 'Ready for Rider Pickup', 'Ready for Pickup', 'Completed'
            )`
        );
        await connection.execute(
            `INSERT IGNORE INTO order_preparations (order_id, status, started_at, quality_checked_at, ready_at)
            SELECT customer_order.id,
                CASE
                    WHEN customer_order.status = 'Preparing' THEN 'Preparing'
                    WHEN customer_order.status IN ('Ready for Rider Pickup', 'Ready for Pickup', 'Completed')
                        THEN 'Ready for Fulfillment'
                    ELSE 'Waiting for Preparation'
                END,
                CASE WHEN customer_order.status IN (
                    'Preparing', 'Ready for Rider Pickup', 'Ready for Pickup', 'Completed'
                ) THEN customer_order.created_at ELSE NULL END,
                CASE WHEN customer_order.status IN (
                    'Ready for Rider Pickup', 'Ready for Pickup', 'Completed'
                ) THEN customer_order.created_at ELSE NULL END,
                CASE WHEN customer_order.status IN (
                    'Ready for Rider Pickup', 'Ready for Pickup', 'Completed'
                ) THEN customer_order.created_at ELSE NULL END
            FROM orders AS customer_order
            WHERE customer_order.order_type <> 'Quick Inquiry'`
        );
        await connection.execute(
            `INSERT INTO order_preparation_events (
                order_id, event_type, from_status, to_status, details, created_at
            )
            SELECT preparation.order_id, 'LegacyImported', NULL, preparation.status,
                'Imported existing order preparation progress.', preparation.updated_at
            FROM order_preparations AS preparation
            WHERE NOT EXISTS (
                SELECT 1 FROM order_preparation_events AS event
                WHERE event.order_id = preparation.order_id
            )`
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            [migrationKey]
        );
        await connection.commit();
    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            console.error("Could not roll back the order preparation migration.", rollbackError);
        }
        throw error;
    }
}

export async function migrateOrderFulfillment(connection) {
    const migrationKey = "order-fulfillment-handoff-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    await connection.execute(
        `CREATE TABLE IF NOT EXISTS order_fulfillments (
            order_id INT UNSIGNED NOT NULL PRIMARY KEY,
            rider_name VARCHAR(180) NULL,
            rider_phone VARCHAR(80) NULL,
            vehicle_type VARCHAR(80) NULL,
            plate_number VARCHAR(40) NULL,
            booking_reference VARCHAR(180) NULL,
            tracking_url VARCHAR(2000) NULL,
            pickup_schedule VARCHAR(180) NULL,
            authorized_collector VARCHAR(180) NULL,
            collector_phone VARCHAR(80) NULL,
            handoff_at TIMESTAMP NULL,
            handed_off_by INT UNSIGNED NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT order_fulfillments_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT order_fulfillments_admin_fk FOREIGN KEY (handed_off_by) REFERENCES admins (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    await connection.execute(
        `CREATE TABLE IF NOT EXISTS order_fulfillment_events (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_id INT UNSIGNED NOT NULL,
            event_type VARCHAR(40) NOT NULL,
            details VARCHAR(1000) NULL,
            actor_admin_id INT UNSIGNED NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT order_fulfillment_events_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT order_fulfillment_events_admin_fk FOREIGN KEY (actor_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
            INDEX order_fulfillment_events_order_created (order_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migrateAdminRoles(connection) {
    const migrationKey = "administrator-roles-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const [columns] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["admins", "role"]
    );
    if (columns.length === 0) {
        await connection.execute(
            "ALTER TABLE admins ADD COLUMN role VARCHAR(40) NOT NULL DEFAULT 'administrator'"
        );
    }
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migratePaymentWorkflow(connection) {
    const migrationKey = "payment-first-workflow-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const columns = [
        ["payment_status", "VARCHAR(30) NOT NULL DEFAULT 'Unpaid'"],
        ["payment_reference", "VARCHAR(180) NULL"],
        ["payment_submitted_at", "TIMESTAMP NULL"],
        ["payment_rejection_reason", "VARCHAR(500) NULL"],
        ["payment_verified_at", "TIMESTAMP NULL"],
        ["payment_verified_by", "INT UNSIGNED NULL"],
        ["fulfillment_status", "VARCHAR(40) NOT NULL DEFAULT 'Pending'"]
    ];
    for (const [name, definition] of columns) {
        const [existing] = await connection.execute(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
            ["orders", name]
        );
        if (existing.length === 0) {
            await connection.execute(`ALTER TABLE orders ADD COLUMN ${name} ${definition}`);
        }
    }
    const [indexes] = await connection.execute(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        ["orders", "orders_payment_status"]
    );
    if (indexes.length === 0) {
        await connection.execute("CREATE INDEX orders_payment_status ON orders (payment_status)");
    }
    await connection.execute(
        "UPDATE orders SET fulfillment_status = status WHERE status IN (?, ?) AND fulfillment_status = ?",
        ["Cancelled", "Completed", "Pending"]
    );
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migrateOrderIdempotency(connection) {
    const migrationKey = "order-idempotency-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    const [columns] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["orders", "idempotency_key"]
    );
    if (columns.length === 0) {
        await connection.execute(
            "ALTER TABLE orders ADD COLUMN idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL"
        );
    }

    const [indexes] = await connection.execute(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        ["orders", "orders_idempotency_key"]
    );
    if (indexes.length === 0) {
        await connection.execute("CREATE UNIQUE INDEX orders_idempotency_key ON orders (idempotency_key)");
    }
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migratePaymentRecords(connection) {
    const migrationKey = "payment-records-2026-12";
    const [migrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        [migrationKey]
    );
    if (migrations.length > 0) return;

    await connection.execute(
        `CREATE TABLE IF NOT EXISTS payments (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            order_id INT UNSIGNED NOT NULL,
            payment_method VARCHAR(20) NOT NULL,
            amount_paid DECIMAL(14, 2) NOT NULL CHECK (amount_paid >= 0),
            transaction_reference VARCHAR(180) NULL,
            reference_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
            submission_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
            proof_object_key VARCHAR(512) NULL,
            proof_content_type VARCHAR(100) NULL,
            status VARCHAR(30) NOT NULL,
            rejection_reason VARCHAR(500) NULL,
            submitted_at TIMESTAMP NULL,
            verified_at TIMESTAMP NULL,
            verified_by INT UNSIGNED NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT payments_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT payments_verified_by_fk FOREIGN KEY (verified_by) REFERENCES admins (id) ON DELETE SET NULL,
            INDEX payments_order_created (order_id, created_at),
            INDEX payments_status (status),
            UNIQUE INDEX payments_reference_fingerprint (reference_fingerprint),
            UNIQUE INDEX payments_submission_key (submission_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    await connection.execute(
        `CREATE TABLE IF NOT EXISTS payment_events (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            payment_id BIGINT UNSIGNED NOT NULL,
            order_id INT UNSIGNED NOT NULL,
            event_type VARCHAR(40) NOT NULL,
            from_status VARCHAR(30) NULL,
            to_status VARCHAR(30) NOT NULL,
            actor_admin_id INT UNSIGNED NULL,
            details VARCHAR(500) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT payment_events_payment_fk FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE CASCADE,
            CONSTRAINT payment_events_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
            CONSTRAINT payment_events_admin_fk FOREIGN KEY (actor_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
            INDEX payment_events_order_created (order_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    await connection.execute(
        `INSERT INTO payments (
            order_id, payment_method, amount_paid, transaction_reference, status,
            rejection_reason, submitted_at, verified_at, verified_by, created_at
        )
        SELECT orders.id, orders.payment_method, orders.total_amount, orders.payment_reference,
            CASE orders.payment_status
                WHEN 'Payment Verification' THEN 'Under Verification'
                ELSE orders.payment_status
            END,
            orders.payment_rejection_reason, orders.payment_submitted_at,
            orders.payment_verified_at, orders.payment_verified_by, orders.created_at
        FROM orders
        WHERE orders.payment_reference IS NOT NULL
            AND orders.payment_status IN ('Payment Verification', 'Paid', 'Rejected')
            AND NOT EXISTS (
                SELECT 1 FROM payments WHERE payments.order_id = orders.id
            )`
    );
    await connection.execute(
        `INSERT INTO payment_events (payment_id, order_id, event_type, from_status, to_status, details, created_at)
        SELECT payments.id, payments.order_id, 'LegacyImported', NULL, payments.status,
            'Imported from the legacy order payment fields.', payments.created_at
        FROM payments
        WHERE NOT EXISTS (
            SELECT 1 FROM payment_events WHERE payment_events.payment_id = payments.id
        )`
    );
    await connection.execute(
        "INSERT INTO app_migrations (migration_key) VALUES (?)",
        [migrationKey]
    );
}

export async function migrateWholesalePrices(connection) {
    const [ribeyeVariantImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["imported-ribeye-cut-images-2026-12"]
    );
    if (ribeyeVariantImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name IN (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                "assets/images/mondelli-ribeye-2-cuts.png",
                "Mondelli Ribeye (2 Cuts)",
                "Mondelli Ribeye (3 Cuts)",
                "Mondelli Ribeye (4 Cuts)",
                "Mondelli Ribeye (5 Cuts)",
                "Brazilian Ribeye (2 Cuts)",
                "Brazilian Ribeye (3 Cuts)",
                "Brazilian Ribeye (4 Cuts)",
                "Brazilian Ribeye (5 Cuts)"
            ]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["imported-ribeye-cut-images-2026-12"]
        );
    }

    const [mondelliImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["mondelli-ribeye-2-cuts-image-2026-12"]
    );
    if (mondelliImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/mondelli-ribeye-2-cuts.png", "Mondelli Ribeye (2 Cuts)"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["mondelli-ribeye-2-cuts-image-2026-12"]
        );
    }

    const [tboneImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["t-bone-cut-images-2026-12"]
    );
    if (tboneImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/t-bone-3-cuts.png", "T-Bone (3 Cuts)"]
        );
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/t-bone-4-cuts.png", "T-Bone (4 Cuts)"]
        );
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/t-bone-5-cuts.png", "T-Bone (5 Cuts)"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["t-bone-cut-images-2026-12"]
        );
    }

    const [sausageMigrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["hungarian-sausage-prices-2026-11"]
    );
    if (sausageMigrations.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, unit = ?, description = ? WHERE name IN (?, ?)",
            [350, 300, "1 kg", "Retail ₱350 per kg; wholesale ₱300 per kg from 10 kg.", "Hungarian Cheese", "Hungarian Spicy"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["hungarian-sausage-prices-2026-11"]
        );
    }

    const [catalogMigrations] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["updated-meat-seafood-prices-2026-11"]
    );
    if (catalogMigrations.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name LIKE 'T-Bone (%'",
            [525, 575, "Retail ₱525; wholesale ₱575."]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name LIKE 'Porterhouse (%'",
            [600, 550, "Retail ₱600; wholesale ₱550."]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, unit = ?, description = ? WHERE name = ?",
            [0, 550, "1 kg", "Wholesale ₱550 per kg; wholesale only.", "Shortloin"]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [300, 350, "Retail ₱300; wholesale ₱350.", "Beef Scrap"]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [650, 550, "Retail ₱650; wholesale ₱550.", "Tuna Belly"]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [550, 450, "Retail ₱550; wholesale ₱450.", "Tuna Panga"]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [1100, 980, "Retail ₱1,100; wholesale ₱980.", "Salmon Fillet"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["updated-meat-seafood-prices-2026-11"]
        );
    }

    const [salmonMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["salmon-fillet-retail-price-2026-11"]
    );
    if (salmonMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [1100, 980, "Retail ₱1,100; wholesale ₱980.", "Salmon Fillet"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["salmon-fillet-retail-price-2026-11"]
        );
    }

    const [mondelliMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["mondelli-ribeye-prices-2026-11"]
    );
    if (mondelliMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name LIKE 'Mondelli Ribeye (%'",
            [1050, 980, "Retail ₱1,050; wholesale ₱980."]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["mondelli-ribeye-prices-2026-11"]
        );
    }

    const [salmonCutsMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["salmon-belly-crazycut-prices-2026-11"]
    );
    if (salmonCutsMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name IN (?, ?)",
            [550, 450, "Retail ₱550; wholesale ₱450.", "Salmon Belly", "Salmon Crazycut"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["salmon-belly-crazycut-prices-2026-11"]
        );
    }

    const [wagyuCubeMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["wagyu-cube-prices-2026-11"]
    );
    if (wagyuCubeMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [775, 850, "Retail ₱850; wholesale ₱775.", "Saikoro Wagyu"]
        );
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [750, 825, "Retail ₱825; wholesale ₱750.", "Kuchidoke"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["wagyu-cube-prices-2026-11"]
        );
    }

    const [sausageVarietyMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["sausage-variety-prices-2026-11"]
    );
    if (sausageVarietyMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name IN (?, ?, ?)",
            [350, 275, "Retail ₱350; wholesale ₱275.", "German Paprika", "Breakfast Sausage", "Chessy Schublig"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["sausage-variety-prices-2026-11"]
        );
    }

    const [sausageWholesaleCorrection] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["sausage-variety-wholesale-correction-2026-11"]
    );
    if (sausageWholesaleCorrection.length === 0) {
        await connection.execute(
            "UPDATE products SET wholesale_price = ?, description = ? WHERE name IN (?, ?, ?)",
            [325, "Retail ₱350; wholesale ₱325.", "German Paprika", "Breakfast Sausage", "Chessy Schublig"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["sausage-variety-wholesale-correction-2026-11"]
        );
    }

    const [sausageVarietyPriceCorrection] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["sausage-variety-price-correction-2026-11"]
    );
    if (sausageVarietyPriceCorrection.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name IN (?, ?, ?)",
            [325, 275, "Retail ₱325; wholesale ₱275.", "German Paprika", "Breakfast Sausage", "Chessy Schublig"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["sausage-variety-price-correction-2026-11"]
        );
    }

    const [butteragedRibeyeMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["butteraged-ribeye-prices-2026-11"]
    );
    if (butteragedRibeyeMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name LIKE 'Butteraged Ribeye (%'",
            [1150, 1080, "Retail ₱1,150; wholesale ₱1,080."]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["butteraged-ribeye-prices-2026-11"]
        );
    }

    const [meltiqueRibeyeMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["meltique-ribeye-prices-2026-11"]
    );
    if (meltiqueRibeyeMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name LIKE 'Meltique Ribeye (%'",
            [1000, 900, "Retail ₱1,000; wholesale ₱900."]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["meltique-ribeye-prices-2026-11"]
        );
    }

    const [flatironMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["flatiron-prices-2026-11"]
    );
    if (flatironMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [975, 875, "Retail ₱975; wholesale ₱875.", "Flatiron"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["flatiron-prices-2026-11"]
        );
    }

    const [japaneseSausageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["japanese-sausage-prices-2026-11"]
    );
    if (japaneseSausageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [275, 225, "Retail ₱275; wholesale ₱225.", "Japanese Sausage"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["japanese-sausage-prices-2026-11"]
        );
    }

    const [japaneseSausageCorrection] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["japanese-sausage-price-correction-2026-11"]
    );
    if (japaneseSausageCorrection.length === 0) {
        await connection.execute(
            "UPDATE products SET price = ?, wholesale_price = ?, description = ? WHERE name = ?",
            [300, 250, "Retail ₱300; wholesale ₱250.", "Japanese Sausage"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["japanese-sausage-price-correction-2026-11"]
        );
    }

    const [deliveryMethodColumn] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["orders", "delivery_method"]
    );
    if (deliveryMethodColumn.length === 0) {
        await connection.execute(
            "ALTER TABLE orders ADD COLUMN delivery_method VARCHAR(20) NOT NULL DEFAULT 'Pickup' CHECK (delivery_method IN ('Lalamove', 'Pickup'))"
        );
    }

    const [bookingUrlColumn] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["orders", "lalamove_booking_url"]
    );
    if (bookingUrlColumn.length === 0) {
        await connection.execute(
            "ALTER TABLE orders ADD COLUMN lalamove_booking_url VARCHAR(2000) NULL"
        );
    }

    const [bookingSubmittedColumn] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["orders", "lalamove_booking_submitted_at"]
    );
    if (bookingSubmittedColumn.length === 0) {
        await connection.execute(
            "ALTER TABLE orders ADD COLUMN lalamove_booking_submitted_at TIMESTAMP NULL"
        );
    }
}
