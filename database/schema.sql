CREATE TABLE IF NOT EXISTS products (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(180) NOT NULL,
    category VARCHAR(100) NOT NULL,
    price DECIMAL(12, 2) NOT NULL CHECK (price >= 0),
    wholesale_price DECIMAL(12, 2) CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
    unit VARCHAR(80) NOT NULL,
    image VARCHAR(255) NOT NULL,
    description TEXT NOT NULL,
    stock_quantity DECIMAL(12, 3) CHECK (stock_quantity IS NULL OR stock_quantity >= 0),
    stock_reserved_quantity INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS site_content (
    content_key VARCHAR(100) NOT NULL PRIMARY KEY,
    content_value TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_migrations (
    migration_key VARCHAR(100) NOT NULL PRIMARY KEY,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admins (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(40) NOT NULL DEFAULT 'administrator',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customers (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(180) NOT NULL,
    phone VARCHAR(80) NOT NULL,
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    customer_id INT UNSIGNED NULL,
    customer_name VARCHAR(180) NOT NULL,
    customer_phone VARCHAR(80) NOT NULL,
    order_type VARCHAR(30) NOT NULL CHECK (order_type IN ('Retail', 'Wholesale', 'Bulk Ton Order', 'Quick Inquiry')),
    delivery_method VARCHAR(20) NOT NULL DEFAULT 'Pickup' CHECK (delivery_method IN ('Lalamove', 'Pickup')),
    payment_method VARCHAR(20) NOT NULL DEFAULT 'Cash' CHECK (payment_method IN ('Cash', 'GCash', 'PayMaya')),
    total_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
    status VARCHAR(40) NOT NULL DEFAULT 'Pending',
    payment_status VARCHAR(30) NOT NULL DEFAULT 'Unpaid',
    payment_reference VARCHAR(180) NULL,
    payment_submitted_at TIMESTAMP NULL,
    payment_rejection_reason VARCHAR(500) NULL,
    payment_verified_at TIMESTAMP NULL,
    payment_verified_by INT UNSIGNED NULL,
    fulfillment_status VARCHAR(40) NOT NULL DEFAULT 'Pending',
    reservation_expires_at TIMESTAMP NULL,
    lalamove_booking_url VARCHAR(2000) NULL,
    lalamove_booking_submitted_at TIMESTAMP NULL,
    idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    INDEX orders_created_at (created_at),
    INDEX orders_customer (customer_id),
    INDEX orders_payment_status (payment_status),
    INDEX orders_reservation_expiry (reservation_expires_at, payment_status, status),
    UNIQUE INDEX orders_idempotency_key (idempotency_key)
);

CREATE TABLE IF NOT EXISTS payments (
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
);

CREATE TABLE IF NOT EXISTS payment_events (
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
);

CREATE TABLE IF NOT EXISTS order_items (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    order_id INT UNSIGNED NOT NULL,
    product_id INT UNSIGNED NULL,
    product_name TEXT NOT NULL,
    quantity INT UNSIGNED NOT NULL CHECK (quantity >= 1),
    unit_price DECIMAL(12, 2) NOT NULL DEFAULT 0,
    stock_reserved_quantity INT UNSIGNED NOT NULL DEFAULT 0,
    stock_deducted_quantity INT UNSIGNED NOT NULL DEFAULT 0,
    preparation_verified_quantity INT UNSIGNED NULL,
    preparation_checked_at TIMESTAMP NULL,
    preparation_checked_by INT UNSIGNED NULL,
    packed_at TIMESTAMP NULL,
    packed_by INT UNSIGNED NULL,
    CONSTRAINT order_items_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT order_items_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL,
    CONSTRAINT order_items_preparation_checked_by_fk FOREIGN KEY (preparation_checked_by) REFERENCES admins (id) ON DELETE SET NULL,
    CONSTRAINT order_items_packed_by_fk FOREIGN KEY (packed_by) REFERENCES admins (id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS order_preparations (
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
);

CREATE TABLE IF NOT EXISTS order_preparation_events (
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
);

CREATE TABLE IF NOT EXISTS order_fulfillments (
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
);

CREATE TABLE IF NOT EXISTS order_fulfillment_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    order_id INT UNSIGNED NOT NULL,
    event_type VARCHAR(40) NOT NULL,
    details VARCHAR(1000) NULL,
    actor_admin_id INT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT order_fulfillment_events_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT order_fulfillment_events_admin_fk FOREIGN KEY (actor_admin_id) REFERENCES admins (id) ON DELETE SET NULL,
    INDEX order_fulfillment_events_order_created (order_id, created_at)
);

CREATE TABLE IF NOT EXISTS inventory_movements (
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
);
