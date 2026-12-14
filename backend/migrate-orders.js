/*
 * Migrasi aman tabel orders & order_items ke skema terbaru
 * (database/schema.sql + query backend/app.js).
 *
 * - Hanya menyentuh orders dan order_items.
 * - products, admins, dan sessions TIDAK dihapus atau diubah.
 * - Jika orders/order_items masih berisi data, migrasi dibatalkan agar tidak
 *   ada data pesanan yang hilang.
 *
 * Jalankan: node backend/migrate-orders.js
 */
require("dotenv").config();

const mysql = require("mysql2/promise");
const {ensureAppSettings} = require("./app");

const ORDERS_DDL = `
CREATE TABLE orders (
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
) ENGINE=InnoDB`;

const ORDER_ITEMS_DDL = `
CREATE TABLE order_items (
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
) ENGINE=InnoDB`;

const EXPECTED_ORDERS_COLUMNS = [
  "id", "order_code", "customer_name", "customer_phone", "notes",
  "status", "total_amount", "created_at", "confirmed_at"
];
const EXPECTED_ORDER_ITEMS_COLUMNS = [
  "id", "order_id", "product_id", "product_name", "price", "qty", "subtotal"
];

function createConnection() {
  return mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "cipta_jaya"
  });
}

async function countRows(connection, table) {
  try {
    const [[row]] = await connection.query(`SELECT COUNT(*) AS total FROM ${table}`);
    return Number(row.total);
  } catch (error) {
    if (error.code === "ER_NO_SUCH_TABLE") return 0;
    throw error;
  }
}

function assertColumns(columns, expected, table) {
  const names = columns.map(column => column.Field);
  const matches = names.length === expected.length && names.every((name, index) => name === expected[index]);
  if (!matches) {
    throw new Error(`Kolom ${table} tidak sesuai. Aktual: ${names.join(", ")}`);
  }
}

async function verifyForeignKeys(connection) {
  const [rows] = await connection.query(
    `SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items'
       AND REFERENCED_TABLE_NAME IS NOT NULL`
  );
  const hasOrderFk = rows.some(row => row.CONSTRAINT_NAME === "fk_order_items_order" && row.REFERENCED_TABLE_NAME === "orders");
  const hasProductFk = rows.some(row => row.CONSTRAINT_NAME === "fk_order_items_product" && row.REFERENCED_TABLE_NAME === "products");
  if (!hasOrderFk || !hasProductFk) throw new Error("Foreign key order_items tidak lengkap.");
}

async function simulateInsertSelect(connection) {
  const [[product]] = await connection.query(
    "SELECT id, name, price FROM products WHERE deleted_at IS NULL ORDER BY id LIMIT 1"
  );
  if (!product) {
    console.log("Simulasi insert/select dilewati: tabel products kosong.");
    return;
  }
  await connection.beginTransaction();
  try {
    const orderId = `test-${Date.now()}`;
    const orderCode = `TST${String(Date.now()).slice(-6)}`;
    const price = Number(product.price) || 0;
    await connection.execute(
      `INSERT INTO orders (id, order_code, customer_name, customer_phone, notes, status, total_amount)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      [orderId, orderCode, "Simulasi Migrasi", "0800000000", "uji insert/select", price]
    );
    await connection.execute(
      `INSERT INTO order_items (order_id, product_id, product_name, price, qty, subtotal)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [orderId, product.id, product.name, price, price]
    );
    const [rows] = await connection.query(
      `SELECT o.order_code, o.status, oi.product_name, oi.qty, oi.subtotal
       FROM orders o JOIN order_items oi ON oi.order_id = o.id
       WHERE o.id = ?`,
      [orderId]
    );
    if (!rows.length) throw new Error("Simulasi insert/select tidak mengembalikan baris.");
    console.log("Simulasi insert & select berhasil:", rows[0]);
  } finally {
    // Tidak meninggalkan data uji.
    await connection.rollback();
  }
}

(async () => {
  const connection = await createConnection();
  try {
    const ordersCount = await countRows(connection, "orders");
    const itemsCount = await countRows(connection, "order_items");
    console.log(`Data saat ini: orders=${ordersCount}, order_items=${itemsCount}`);
    if (ordersCount > 0 || itemsCount > 0) {
      throw new Error("orders/order_items masih berisi data. Migrasi dibatalkan agar tidak ada data yang hilang.");
    }

    await connection.query("DROP TABLE IF EXISTS order_items");
    await connection.query("DROP TABLE IF EXISTS orders");
    await connection.query(ORDERS_DDL);
    await connection.query(ORDER_ITEMS_DDL);
    await ensureAppSettings(connection);
    console.log("Tabel orders, order_items & app_settings siap.");

    const [ordersColumns] = await connection.query("SHOW COLUMNS FROM orders");
    const [itemColumns] = await connection.query("SHOW COLUMNS FROM order_items");
    assertColumns(ordersColumns, EXPECTED_ORDERS_COLUMNS, "orders");
    assertColumns(itemColumns, EXPECTED_ORDER_ITEMS_COLUMNS, "order_items");

    const status = ordersColumns.find(column => column.Field === "status");
    if (!status || status.Default !== "pending" || !status.Type.includes("'pending'")
        || !status.Type.includes("'completed'") || !status.Type.includes("'cancelled'")) {
      throw new Error("Kolom status orders tidak sesuai ENUM/default.");
    }
    const [orderIndexes] = await connection.query("SHOW INDEX FROM orders");
    if (!orderIndexes.some(index => index.Key_name === "uq_orders_order_code" && Number(index.Non_unique) === 0)) {
      throw new Error("Unique key order_code tidak ditemukan.");
    }
    await verifyForeignKeys(connection);

    console.table(ordersColumns.map(column => ({Field: column.Field, Type: column.Type, Null: column.Null, Key: column.Key, Default: column.Default})));
    console.table(itemColumns.map(column => ({Field: column.Field, Type: column.Type, Null: column.Null, Key: column.Key, Default: column.Default})));

    await simulateInsertSelect(connection);
    console.log("\nMigrasi selesai. products & admins tidak disentuh.");
  } finally {
    await connection.end();
  }
})().catch(error => {
  console.error("Migrasi gagal:", error.message);
  process.exitCode = 1;
});
