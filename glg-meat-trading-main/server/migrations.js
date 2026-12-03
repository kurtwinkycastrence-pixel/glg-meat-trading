export async function migrateCustomerMessages(connection) {
    await connection.execute(
        "CREATE TABLE IF NOT EXISTS customer_messages (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, customer_id INT UNSIGNED NOT NULL, sender VARCHAR(10) NOT NULL CHECK (sender IN ('customer', 'admin')), message TEXT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT customer_messages_customer_fk FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE, INDEX customer_messages_thread (customer_id, id))"
    );
}

export async function migrateWholesalePrices(connection) {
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

    const [beefScrapImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["beef-scrap-image-2026-12"]
    );
    if (beefScrapImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/beef-scrap.png", "Beef Scrap"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["beef-scrap-image-2026-12"]
        );
    }

    const [germanPaprikaImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["german-paprika-image-2026-12"]
    );
    if (germanPaprikaImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/german-paprika.png", "German Paprika"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["german-paprika-image-2026-12"]
        );
    }

    const [japaneseSausageImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["japanese-sausage-image-2026-12"]
    );
    if (japaneseSausageImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/japanese-sausage.png", "Japanese Sausage"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["japanese-sausage-image-2026-12"]
        );
    }

    const [schubligImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["chessy-schublig-image-2026-12"]
    );
    if (schubligImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/chessy-schublig.png", "Chessy Schublig"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["chessy-schublig-image-2026-12"]
        );
    }

    const [breakfastSausageImageMigration] = await connection.execute(
        "SELECT migration_key FROM app_migrations WHERE migration_key = ?",
        ["breakfast-sausage-image-2026-12"]
    );
    if (breakfastSausageImageMigration.length === 0) {
        await connection.execute(
            "UPDATE products SET image = ? WHERE name = ?",
            ["assets/images/breakfast-sausage.png", "Breakfast Sausage"]
        );
        await connection.execute(
            "INSERT INTO app_migrations (migration_key) VALUES (?)",
            ["breakfast-sausage-image-2026-12"]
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

    const [deliveryAddressColumn] = await connection.execute(
        "SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        ["orders", "delivery_address"]
    );
    if (deliveryAddressColumn.length === 0) {
        await connection.execute(
            "ALTER TABLE orders ADD COLUMN delivery_address VARCHAR(500) NULL"
        );
    }

    await migrateCustomerMessages(connection);
}
