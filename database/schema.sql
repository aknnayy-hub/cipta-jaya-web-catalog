CREATE DATABASE IF NOT EXISTS cipta_jaya
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE cipta_jaya;

CREATE TABLE IF NOT EXISTS admins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username VARCHAR(80) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  role ENUM('admin') NOT NULL DEFAULT 'admin',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_admins_username (username)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id CHAR(36) NOT NULL,
  name VARCHAR(180) NOT NULL,
  slug VARCHAR(200) NOT NULL,
  sku VARCHAR(80) NOT NULL,
  category VARCHAR(100) NOT NULL,
  description TEXT NULL,
  price BIGINT UNSIGNED NOT NULL,
  wholesale_price BIGINT UNSIGNED NULL,
  wholesale_min INT UNSIGNED NULL,
  unit VARCHAR(40) NOT NULL DEFAULT 'pcs',
  stock_qty INT UNSIGNED NOT NULL DEFAULT 0,
  image VARCHAR(2048) NULL,
  gallery JSON NULL,
  benefits JSON NULL,
  specifications JSON NULL,
  rating DECIMAL(2,1) NULL,
  review_count INT UNSIGNED NOT NULL DEFAULT 0,
  sold_count INT UNSIGNED NOT NULL DEFAULT 0,
  featured TINYINT(1) NOT NULL DEFAULT 0,
  featured_order INT NULL DEFAULT NULL,
  published TINYINT(1) NOT NULL DEFAULT 0,
  archived TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_slug (slug),
  UNIQUE KEY uq_products_sku (sku),
  KEY idx_products_public (published, archived, featured),
  KEY idx_products_category (category),
  KEY idx_products_stock (stock_qty),
  FULLTEXT KEY ft_products_search (name, sku, category, description)
) ENGINE=InnoDB;

-- Pesanan dibuat saat pelanggan checkout (status pending, stok belum dikurangi).
-- Stok baru dikurangi saat admin mengonfirmasi pesanan (status completed).
CREATE TABLE IF NOT EXISTS orders (
  id CHAR(36) NOT NULL,
  order_code VARCHAR(10) NOT NULL,
  customer_name VARCHAR(100) NOT NULL,
  customer_phone VARCHAR(30) NOT NULL DEFAULT '',
  notes VARCHAR(500) NULL,
  status ENUM('pending', 'completed', 'cancelled') NOT NULL DEFAULT 'pending',
  total_amount BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_order_code (order_code),
  KEY idx_orders_status_created (status, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id CHAR(36) NOT NULL,
  product_id CHAR(36) NOT NULL,
  product_name VARCHAR(180) NOT NULL,
  price BIGINT UNSIGNED NOT NULL,
  qty INT UNSIGNED NOT NULL,
  subtotal BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_order_items_order (order_id),
  KEY idx_order_items_product (product_id),
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_product FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sessions (
  session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
  expires INT UNSIGNED NOT NULL,
  data MEDIUMTEXT COLLATE utf8mb4_bin,
  PRIMARY KEY (session_id),
  KEY idx_sessions_expires (expires)
) ENGINE=InnoDB;

-- Pengaturan aplikasi (mis. reservation_hours untuk soft-reserve pesanan).
CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(64) NOT NULL,
  setting_value VARCHAR(255) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key)
) ENGINE=InnoDB;

INSERT IGNORE INTO app_settings (setting_key, setting_value)
VALUES ('reservation_hours', '24'), ('featured_slots', '4');

-- Catatan migrasi:
-- CREATE TABLE IF NOT EXISTS tidak mengubah tabel yang sudah ada. Jika database
-- lama masih memakai skema orders/order_items sebelumnya, backup data terlebih
-- dahulu lalu hapus tabel order_items dan orders (urutan ini penting karena FK)
-- sebelum mengimpor ulang skema ini.
