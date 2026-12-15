const path = require("node:path");
const fs = require("node:fs");
const bcrypt = require("bcryptjs");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const {rateLimit} = require("express-rate-limit");
const {randomBytes, randomInt, randomUUID} = require("node:crypto");
const {
  uploadSingle, PHOTO_ERROR_MESSAGE, saveImageAsWebp,
  UPLOAD_DIR, UPLOADS_ROOT, LEGACY_UPLOADS_ROOT
} = require("./upload");

const FRONTEND_ROOT = path.resolve(__dirname, "..", "frontend");
// Sesi in-memory dengan sliding expiration.
const SESSION_IDLE_TIMEOUT_MS = 8 * 60 * 60 * 1000;        // 8 jam
const REMEMBER_ME_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;    // 7 hari
// Anti brute-force login per IP.
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

// Pesan error produk yang spesifik & konsisten (frontend membaca `message`/`error`).
const DUPLICATE_SKU_MESSAGE = "Gagal: Kode SKU sudah digunakan oleh produk lain.";
const DUPLICATE_NAME_MESSAGE = "Gagal: Nama produk sudah terdaftar.";
// Slot produk unggulan di halaman awal: kelipatan 4, maksimal 3 baris (12).
const DEFAULT_FEATURED_SLOTS = 4;
const FEATURED_SLOTS_ALLOWED = new Set([4, 8, 12]);
const FEATURED_SETTING_KEY = "featured_slots";
const CATEGORY_SEARCH = {
  "Semen & Pasir": ["semen", "mortar", "pasir", "perekat", "acian"],
  "Besi & Baja": ["besi", "baja", "tulangan", "kawat"],
  "Bata & Mortar": ["bata", "dinding", "hebel", "aac"],
  "Cat Tembok": ["cat", "pelapis", "waterproof"],
  "Pipa & Sanitari": ["pipa", "sanitari", "fitting"],
  "Atap & Seng": ["atap", "seng", "spandek"]
};

function isBoolean(value) {
  return value === true || value === false;
}

function toIsoDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Deteksi koneksi aman di balik reverse proxy / Cloudflare.
function isSecureRequest(req) {
  return req.secure === true
    || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https"
    || process.env.NODE_ENV === "production";
}

// Opsi cookie sesi yang konsisten saat login maupun sliding expiration.
function applySessionCookieOptions(req) {
  if (!req.session?.cookie) return;
  req.session.cookie.httpOnly = true;
  req.session.cookie.sameSite = "strict";
  req.session.cookie.path = "/";
  req.session.cookie.secure = isSecureRequest(req);
}

// express-session menulis Expires, bukan Max-Age. Tambahkan Max-Age dari
// Expires tepat sebelum header dikirim (tanpa mengubah data sesi tersimpan).
function appendMaxAgeToSessionCookie(res) {
  const header = res.getHeader("set-cookie");
  if (!header) return;
  const values = Array.isArray(header) ? header : [String(header)];
  res.setHeader("set-cookie", values.map(value => {
    if (!/^cipta_jaya_session=/i.test(value) || /;\s*Max-Age=/i.test(value)) return value;
    const expires = /;\s*Expires=([^;]+)/i.exec(value);
    const expiresMs = expires ? Date.parse(expires[1]) : Number.NaN;
    if (!Number.isFinite(expiresMs)) return value;
    return `${value}; Max-Age=${Math.max(0, Math.floor((expiresMs - Date.now()) / 1000))}`;
  }));
}

// Dipasang sebelum express-session: wrapper writeHead kita akan dipanggil
// setelah listener onHeaders milik express-session menulis cookie.
function sessionCookieMaxAge(req, res, next) {
  const originalWriteHead = res.writeHead;
  res.writeHead = function writeHead(...args) {
    appendMaxAgeToSessionCookie(res);
    return originalWriteHead.apply(this, args);
  };
  next();
}

// === Pesanan WhatsApp: checkout (pending) -> konfirmasi admin (completed) ===
const ORDER_STATUSES = new Set(["pending", "completed", "cancelled"]);
const ORDER_CODE_ATTEMPTS = 100;

// === Soft-reserve pesanan pending (time-limited) ===
const DEFAULT_RESERVATION_HOURS = 24;
const RESERVATION_HOURS_MIN = 1;
const RESERVATION_HOURS_MAX = 168;
const RESERVATION_SETTING_KEY = "reservation_hours";

// === Kredensial admin ===
const ADMIN_USERNAME_MIN = 3;
const ADMIN_USERNAME_MAX = 80;
const ADMIN_PASSWORD_MIN = 6;
const BCRYPT_ROUNDS = 12;

function httpError(status, message) {
  return Object.assign(new Error(message), {status});
}

// === Pengaturan aplikasi (app_settings) ===
// Dibuat saat startup server atau saat endpoint pengaturan dipanggil.
async function ensureAppSettings(pool) {
  await pool.execute(
    `CREATE TABLE IF NOT EXISTS app_settings (
       setting_key VARCHAR(64) NOT NULL,
       setting_value VARCHAR(255) NOT NULL,
       updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (setting_key)
     ) ENGINE=InnoDB`
  );
  await pool.execute(
    "INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES (?, ?)",
    [RESERVATION_SETTING_KEY, String(DEFAULT_RESERVATION_HOURS)]
  );
  await pool.execute(
    "INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES (?, ?)",
    [FEATURED_SETTING_KEY, String(DEFAULT_FEATURED_SLOTS)]
  );
}

// Migrasi aman kolom urutan produk unggulan (idempotent).
async function ensureProductFeaturedOrder(pool) {
  const [rows] = await pool.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products'
       AND COLUMN_NAME = 'featured_order' LIMIT 1`
  );
  if (!Array.isArray(rows) || !rows.length) {
    await pool.execute("ALTER TABLE products ADD COLUMN featured_order INT NULL DEFAULT NULL");
  }
  // Isi featured_order lama yang masih NULL agar produk baru masuk ke urutan akhir.
  const [featuredRows] = await pool.execute(
    `SELECT id, featured_order FROM products
     WHERE featured = 1 AND deleted_at IS NULL
     ORDER BY COALESCE(featured_order, 999) ASC, id ASC`
  );
  let nextOrder = (Array.isArray(featuredRows) ? featuredRows : [])
    .reduce((max, row) => Math.max(max, Number(row.featured_order) || 0), 0) + 1;
  for (const row of Array.isArray(featuredRows) ? featuredRows : []) {
    if (row.featured_order != null) continue;
    await pool.execute("UPDATE products SET featured_order = ? WHERE id = ?", [nextOrder, String(row.id)]);
    nextOrder += 1;
  }
}

// Baca reservation_hours; fallback ke default bila tabel belum dibuat.
async function getReservationHours(executor) {
  try {
    const [rows] = await executor.execute(
      "SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1",
      [RESERVATION_SETTING_KEY]
    );
    const value = Number.parseInt(rows?.[0]?.setting_value, 10);
    if (Number.isInteger(value) && value >= RESERVATION_HOURS_MIN && value <= RESERVATION_HOURS_MAX) {
      return value;
    }
  } catch (error) {
    if (error.code !== "ER_NO_SUCH_TABLE") throw error;
  }
  return DEFAULT_RESERVATION_HOURS;
}

// Jumlah slot produk unggulan; hanya 4, 8, atau 12 yang valid.
async function getFeaturedSlots(executor) {
  try {
    const [rows] = await executor.execute(
      "SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1",
      [FEATURED_SETTING_KEY]
    );
    const value = Number.parseInt(rows?.[0]?.setting_value, 10);
    if (FEATURED_SLOTS_ALLOWED.has(value)) return value;
  } catch (error) {
    if (error.code !== "ER_NO_SUCH_TABLE") throw error;
  }
  return DEFAULT_FEATURED_SLOTS;
}

async function readAppSettings(executor) {
  return {
    reservation_hours: await getReservationHours(executor),
    featured_slots: await getFeaturedSlots(executor)
  };
}

// Lazy expiration: pesanan pending yang melewati reservation_hours
// dipindahkan ke cancelled agar tidak menumpuk di antrean konfirmasi.
async function syncExpiredOrders(executor, reservationHours) {
  await executor.execute(
    `UPDATE orders SET status = 'cancelled'
     WHERE status = 'pending' AND created_at < NOW() - INTERVAL ? HOUR`,
    [reservationHours]
  );
}

// === Validasi kredensial admin (hash: bcryptjs, sama dengan login) ===
function validateAdminUsername(value) {
  const username = String(value ?? "").trim();
  if (username.length < ADMIN_USERNAME_MIN) {
    return {error: `Username wajib diisi minimal ${ADMIN_USERNAME_MIN} karakter.`};
  }
  if (username.length > ADMIN_USERNAME_MAX) {
    return {error: `Username maksimal ${ADMIN_USERNAME_MAX} karakter.`};
  }
  return {username};
}

function validateAdminPassword(value, {optional = false} = {}) {
  const password = String(value ?? "");
  if (!password) {
    return optional ? {password: null} : {error: `Password wajib diisi minimal ${ADMIN_PASSWORD_MIN} karakter.`};
  }
  if (password.length < ADMIN_PASSWORD_MIN) {
    return {error: `Password wajib diisi minimal ${ADMIN_PASSWORD_MIN} karakter.`};
  }
  return {password};
}

// Jangan pernah menyertakan password_hash pada response.
function adminUserView(row) {
  return {id: row.id, username: row.username, created_at: row.created_at};
}

async function findAdminByUsername(pool, username, excludeId = null) {
  const [rows] = excludeId === null
    ? await pool.execute("SELECT id FROM admins WHERE username = ? LIMIT 1", [username])
    : await pool.execute("SELECT id FROM admins WHERE username = ? AND id <> ? LIMIT 1", [username, String(excludeId)]);
  return rows.length > 0;
}

// Format kode pesanan: CJ-XXXX (4 digit). Unik dijaga oleh UNIQUE KEY di MySQL
// dan percobaan ulang saat INSERT mendeteksi ER_DUP_ENTRY.
function generateOrderCode() {
  return `CJ-${String(randomInt(1000, 10000))}`;
}

function orderItemView(row) {
  return {
    id: row.id == null ? null : Number(row.id),
    order_id: row.order_id,
    product_id: row.product_id,
    product_name: row.product_name,
    price: Number(row.price),
    qty: Number(row.qty),
    subtotal: Number(row.subtotal)
  };
}

function orderReservationInfo(row, reservationHours) {
  const createdMs = Date.parse(toIsoDate(row.created_at) || "");
  const expiresMs = Number.isFinite(createdMs) ? createdMs + reservationHours * 60 * 60 * 1000 : Number.NaN;
  const expiresAt = Number.isFinite(expiresMs) ? new Date(expiresMs).toISOString() : null;
  return {
    reservation_hours: reservationHours,
    expires_at: expiresAt,
    is_expired: row.status === "pending" && expiresAt !== null && Date.now() > expiresMs
  };
}

function orderView(row, items = [], reservationHours = null) {
  const view = {
    id: row.id,
    order_code: row.order_code,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone || "",
    notes: row.notes || "",
    status: row.status,
    total_amount: Number(row.total_amount || 0),
    created_at: toIsoDate(row.created_at),
    confirmed_at: toIsoDate(row.confirmed_at),
    items: items.map(orderItemView)
  };
  return reservationHours == null ? view : {...view, ...orderReservationInfo(row, reservationHours)};
}

// Pesanan pending yang belum kedaluwarsa diprioritaskan (paling lama dulu,
// karena paling dekat batas reservasinya), sisanya tetap terbaru dulu.
function compareOrdersByReservation(a, b) {
  const aActive = a.status === "pending" && !a.is_expired;
  const bActive = b.status === "pending" && !b.is_expired;
  if (aActive !== bActive) return aActive ? -1 : 1;
  const aCreated = Date.parse(a.created_at) || 0;
  const bCreated = Date.parse(b.created_at) || 0;
  return aActive && bActive ? aCreated - bCreated : bCreated - aCreated;
}

// Simpan header pesanan pending. Kode pesanan diulang otomatis jika bentrok.
async function insertPendingOrderRow(connection, order) {
  for (let attempt = 0; attempt < ORDER_CODE_ATTEMPTS; attempt += 1) {
    const orderCode = generateOrderCode();
    try {
      await connection.execute(
        `INSERT INTO orders
          (id, order_code, customer_name, customer_phone, total_amount, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [order.id, orderCode, order.customerName, order.customerPhone, order.totalAmount, "pending", order.notes]
      );
      return orderCode;
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY" && attempt < ORDER_CODE_ATTEMPTS - 1) continue;
      throw error;
    }
  }
  throw httpError(500, "Gagal membuat kode pesanan unik.");
}

// === Helper transaksi konfirmasi pesanan ===
async function lockOrderForConfirmation(connection, orderId) {
  const [orderRows] = await connection.execute(
    "SELECT * FROM orders WHERE id = ? LIMIT 1 FOR UPDATE",
    [orderId]
  );
  const order = Array.isArray(orderRows) ? orderRows[0] : null;
  if (!order) throw httpError(404, "Pesanan tidak ditemukan.");
  // Pesanan cancelled boleh dikonfirmasi ulang; completed tidak.
  if (order.status === "completed") throw httpError(400, "Pesanan sudah dikonfirmasi.");
  if (order.status !== "pending" && order.status !== "cancelled") {
    throw httpError(400, "Status pesanan tidak dapat dikonfirmasi.");
  }
  return order;
}

async function lockProductsForConfirmation(connection, finalItems) {
  const productIds = [...new Set(finalItems.map(item => item.productId))];
  const placeholders = productIds.map(() => "?").join(",");
  const [products] = await connection.execute(
    `SELECT id, name, price, stock_qty, deleted_at FROM products
     WHERE id IN (${placeholders}) FOR UPDATE`,
    productIds
  );
  return new Map(
    (Array.isArray(products) ? products : []).map(product => [String(product.id), product])
  );
}

// Perlindungan ganda: stok fisik harus cukup untuk total qty per produk
// sebelum stok dikurangi dan pesanan menjadi completed.
function assertConfirmedStockAvailable(finalItems, productMap) {
  const qtyByProduct = new Map();
  for (const item of finalItems) {
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + item.qty);
  }
  for (const [productId, qty] of qtyByProduct) {
    const product = productMap.get(productId);
    if (!product) continue;
    const stock = Number(product.stock_qty) || 0;
    if (stock < qty) {
      throw httpError(400, `Stok ${product.name} tidak mencukupi. Sisa stok: ${stock}.`);
    }
  }
}

// Lengkapi nama/harga item final dari produk, hitung subtotal, lalu total.
function validateConfirmedOrderItems(finalItems, productMap) {
  for (const item of finalItems) {
    const product = productMap.get(item.productId);
    if (!product || product.deleted_at != null) {
      const name = item.productName || product?.name || item.productId;
      throw httpError(400, `Produk "${name}" sudah dihapus/diarsipkan. Hapus item tersebut dari pesanan terlebih dahulu sebelum konfirmasi.`);
    }
    if (!item.productName) item.productName = product.name;
    if (item.price === null) item.price = Number(product.price);
    item.subtotal = item.price * item.qty;
    if (!Number.isSafeInteger(item.subtotal)) {
      throw httpError(400, "Subtotal item pesanan tidak valid.");
    }
  }
  assertConfirmedStockAvailable(finalItems, productMap);
  let total = 0;
  for (const item of finalItems) {
    total += item.subtotal;
    if (!Number.isSafeInteger(total)) {
      throw httpError(400, "Total pesanan melampaui batas yang dapat diproses.");
    }
  }
  return total;
}

async function replaceOrderItemsInTx(connection, orderId, finalItems) {
  await connection.execute("DELETE FROM order_items WHERE order_id = ?", [orderId]);
  for (const item of finalItems) {
    await connection.execute(
      `INSERT INTO order_items
        (order_id, product_id, product_name, price, qty, subtotal)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [orderId, item.productId, item.productName, item.price, item.qty, item.subtotal]
    );
  }
}

async function deductProductStocksInTx(connection, finalItems) {
  // Jika ada produk yang sama di beberapa baris, jumlahkan qty-nya agar
  // pengurangan stok tidak dobel.
  const stockByProduct = new Map();
  for (const item of finalItems) {
    stockByProduct.set(item.productId, (stockByProduct.get(item.productId) || 0) + item.qty);
  }
  for (const [productId, qty] of stockByProduct) {
    // stock_qty bertipe UNSIGNED; cast ke SIGNED agar pengurangan tidak
    // overflow saat qty > stok, lalu GREATEST menahan hasil minimum 0.
    await connection.execute(
      "UPDATE products SET stock_qty = GREATEST(0, CAST(stock_qty AS SIGNED) - ?) WHERE id = ?",
      [qty, productId]
    );
  }
}

// Kembalikan stok fisik saat pesanan completed dibatalkan. Qty produk yang
// sama di beberapa baris dijumlahkan agar pengembalian tidak dobel.
async function restoreProductStocksInTx(connection, items) {
  const qtyByProduct = new Map();
  for (const item of items) {
    const productId = String(item.product_id);
    qtyByProduct.set(productId, (qtyByProduct.get(productId) || 0) + (Number(item.qty) || 0));
  }
  for (const [productId, qty] of qtyByProduct) {
    if (qty < 1) continue;
    await connection.execute(
      "UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?",
      [qty, productId]
    );
  }
}

async function completeOrderInTx(connection, orderId, total) {
  await connection.execute(
    "UPDATE orders SET status = 'completed', total_amount = ?, confirmed_at = NOW() WHERE id = ?",
    [total, orderId]
  );
}

function confirmedOrderItemsView(orderId, finalItems) {
  return finalItems.map((item, index) => ({
    id: index + 1,
    order_id: orderId,
    product_id: item.productId,
    product_name: item.productName,
    price: item.price,
    qty: item.qty,
    subtotal: item.subtotal
  }));
}

// Validasi daftar item final yang dikirim admin saat konfirmasi pesanan.
// Harga boleh dikirim frontend; jika tidak ada, harga diambil dari tabel products.
function parseConfirmItems(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    throw httpError(400, "Daftar item final pesanan wajib diisi dengan benar.");
  }
  return input.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw httpError(400, "Item pesanan tidak valid.");
    }
    const productId = String(item.product_id ?? item.productId ?? item.id ?? "").trim();
    const productName = String(item.product_name ?? item.productName ?? item.name ?? "").trim();
    const qty = Number(item.qty ?? item.quantity);
    const rawPrice = item.price ?? item.unit_price ?? item.unitPrice;
    const price = rawPrice == null || rawPrice === "" ? null : Number(rawPrice);
    if (!productId || productId.length > 36 || !Number.isSafeInteger(qty) || qty < 1 || qty > 100000) {
      throw httpError(400, "Produk atau jumlah item pesanan tidak valid.");
    }
    if (productName.length > 180) {
      throw httpError(400, "Nama produk pada item pesanan terlalu panjang.");
    }
    if (price !== null && (!Number.isSafeInteger(price) || price < 0)) {
      throw httpError(400, "Harga item pesanan tidak valid.");
    }
    return {productId, productName, qty, price, subtotal: null};
  });
}

// Subquery reservasi aktif: qty item dari pesanan pending yang belum kedaluwarsa.
function reservedStockJoinSql() {
  return `LEFT JOIN (
    SELECT oi.product_id, SUM(oi.qty) AS reserved_qty
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status = 'pending'
      AND o.created_at >= NOW() - INTERVAL ? HOUR
    GROUP BY oi.product_id
  ) r ON r.product_id = p.id`;
}

async function getReservedStockByProduct(executor, productIds, reservationHours) {
  if (!productIds.length) return new Map();
  const placeholders = productIds.map(() => "?").join(",");
  const [rows] = await executor.execute(
    `SELECT oi.product_id, SUM(oi.qty) AS reserved_qty
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE oi.product_id IN (${placeholders})
       AND o.status = 'pending'
       AND o.created_at >= NOW() - INTERVAL ? HOUR
     GROUP BY oi.product_id`,
    [...productIds, reservationHours]
  );
  return new Map(
    (Array.isArray(rows) ? rows : []).map(row => [String(row.product_id), Number(row.reserved_qty) || 0])
  );
}

function productStockView(row) {
  const stock = Number(row.stock_qty) || 0;
  const reserved = Number(row.reserved_stock) || 0;
  const available = row.available_stock == null
    ? Math.max(0, stock - reserved)
    : Math.max(0, Number(row.available_stock) || 0);
  return {stock, reserved, available};
}

function productView(row) {
  const {stock, reserved, available} = productStockView(row);
  return {
    id: row.id,
    name: row.name,
    sku: row.sku,
    category: row.category,
    description: row.description || "",
    price: Number(row.price),
    wholesalePrice: row.wholesale_price == null ? null : Number(row.wholesale_price),
    wholesaleMin: row.wholesale_min == null ? null : Number(row.wholesale_min),
    unit: row.unit,
    stockQty: stock,
    stock,
    reservedStock: reserved,
    reserved_stock: reserved,
    availableStock: available,
    available_stock: available,
    inStock: available > 0,
    stockStatus: available > 0 ? "ready" : "out_of_stock",
    image: row.image || "",
    gallery: row.gallery || [],
    benefits: row.benefits || [],
    specifications: row.specifications || [],
    rating: row.rating == null ? null : Number(row.rating),
    reviewCount: Number(row.review_count),
    soldCount: Number(row.sold_count),
    featured: Boolean(row.featured),
    featuredOrder: row.featured_order == null ? null : Number(row.featured_order),
    featured_order: row.featured_order == null ? null : Number(row.featured_order),
    published: Boolean(row.published),
    archived: Boolean(row.archived),
    deletedAt: toIsoDate(row.deleted_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// Nomor urut berikutnya untuk produk yang baru dijadikan unggulan.
async function nextFeaturedOrder(executor) {
  const [rows] = await executor.execute(
    "SELECT COALESCE(MAX(featured_order), 0) + 1 AS next_order FROM products WHERE featured = 1 AND deleted_at IS NULL"
  );
  return Number(rows?.[0]?.next_order) || 1;
}

// Pertahankan urutan lama bila sudah ada; produk yang baru diunggulkan masuk terakhir.
async function resolveFeaturedOrder(executor, productId, featured) {
  if (!featured) return null;
  const [rows] = await executor.execute("SELECT featured_order FROM products WHERE id = ? LIMIT 1", [String(productId)]);
  return rows?.[0]?.featured_order ?? await nextFeaturedOrder(executor);
}

// Array urutan unggulan dari body { order: [id...] } atau body array langsung.
function parseFeaturedOrder(input) {
  const raw = Array.isArray(input) ? input : input?.order;
  if (!Array.isArray(raw) || raw.length > 12) return null;
  const order = raw.map(id => String(id ?? "").trim());
  if (order.some(id => !id) || new Set(order).size !== order.length) return null;
  return order;
}

// Validasi kolom teks wajib produk (nama, SKU, kategori, satuan).
function validateProductIdentity(input) {
  const name = String(input.name ?? "").trim();
  const sku = String(input.sku ?? "").trim();
  const category = String(input.category ?? "").trim();
  const unit = String(input.unit ?? "").trim();

  // Kolom wajib: sebutkan kolom mana yang harus diisi dengan benar.
  if (!name) return {error: "Gagal: Nama produk wajib diisi dengan benar."};
  if (name.length > 180) return {error: "Gagal: Nama produk maksimal 180 karakter."};
  if (!sku) return {error: "Gagal: SKU wajib diisi dengan benar."};
  if (sku.length > 80) return {error: "Gagal: SKU maksimal 80 karakter."};
  if (!category) return {error: "Gagal: Kategori wajib diisi dengan benar."};
  if (category.length > 100) return {error: "Gagal: Kategori maksimal 100 karakter."};
  if (!unit) return {error: "Gagal: Satuan wajib diisi dengan benar."};
  if (unit.length > 40) return {error: "Gagal: Satuan maksimal 40 karakter."};
  return {name, sku, category, unit};
}

function validateProductPrice(input) {
  const rawPrice = input.price;
  const priceMissing = rawPrice === null || rawPrice === undefined
    || (typeof rawPrice === "string" && rawPrice.trim() === "");
  const price = Number(rawPrice);
  if (priceMissing || !Number.isSafeInteger(price) || price <= 0) {
    return {error: "Gagal: Harga satuan wajib diisi dengan angka bulat lebih dari 0."};
  }
  return {price};
}

function validateProductStock(input) {
  const rawStock = input.stockQty;
  const stockMissing = rawStock === null || rawStock === undefined
    || (typeof rawStock === "string" && rawStock.trim() === "");
  const stockQty = Number(rawStock);
  if (stockMissing || !Number.isSafeInteger(stockQty) || stockQty < 0 || stockQty > 4294967295) {
    return {error: "Gagal: Stok wajib diisi dengan angka bulat tidak negatif (0 atau lebih)."};
  }
  return {stockQty};
}

function validateProductMedia(input) {
  const description = String(input.description ?? "").trim();
  const image = String(input.image ?? "").trim();
  if (description.length > 10000 || image.length > 2048) {
    return {error: "Gagal: Deskripsi atau URL gambar terlalu panjang."};
  }
  return {description, image};
}

function validateProductWholesale(input) {
  const wholesalePrice = input.wholesalePrice == null || input.wholesalePrice === ""
    ? null
    : Number(input.wholesalePrice);
  const wholesaleMin = input.wholesaleMin == null || input.wholesaleMin === ""
    ? null
    : Number(input.wholesaleMin);
  if ((wholesalePrice === null) !== (wholesaleMin === null)) {
    return {error: "Harga grosir dan minimum pembeliannya harus diisi bersama."};
  }
  if ((wholesalePrice !== null && (!Number.isSafeInteger(wholesalePrice) || wholesalePrice < 0))
      || (wholesaleMin !== null && (!Number.isSafeInteger(wholesaleMin) || wholesaleMin < 1 || wholesaleMin > 4294967295))) {
    return {error: "Harga dan minimum pembelian grosir tidak valid."};
  }
  return {wholesalePrice, wholesaleMin};
}

function toJsonArray(value, label) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > 100) throw new Error(`${label} harus berupa daftar maksimal 100 item.`);
  return JSON.stringify(value);
}

function validateProduct(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {error: "Gagal: Data produk tidak valid."};
  }
  const identity = validateProductIdentity(input);
  if (identity.error) return identity;
  const price = validateProductPrice(input);
  if (price.error) return price;
  const stock = validateProductStock(input);
  if (stock.error) return stock;
  const media = validateProductMedia(input);
  if (media.error) return media;
  const wholesale = validateProductWholesale(input);
  if (wholesale.error) return wholesale;
  try {
    return {
      product: {
        name: identity.name,
        sku: identity.sku,
        category: identity.category,
        unit: identity.unit,
        price: price.price,
        stockQty: stock.stockQty,
        description: media.description,
        image: media.image,
        wholesalePrice: wholesale.wholesalePrice,
        wholesaleMin: wholesale.wholesaleMin,
        featured: isBoolean(input.featured) ? input.featured : false,
        published: isBoolean(input.published) ? input.published : false,
        gallery: toJsonArray(input.gallery, "Galeri"),
        benefits: toJsonArray(input.benefits, "Manfaat"),
        specifications: toJsonArray(input.specifications, "Spesifikasi")
      }
    };
  } catch (error) {
    return {error: error.message};
  }
}

function slugify(value) {
  return value.toLocaleLowerCase("id")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 200) || randomUUID();
}

// === Soft Delete (masa tenggang 30 hari) ===
const PRODUCT_PHOTO_URL_PREFIX = "/uploads/products/";
const PRODUCT_PHOTO_UPLOAD_PREFIX = "uploads/products/";
// Masa tenggang soft delete: produk yang dihapus sementara > 30 hari dibersihkan permanen.

// Petakan path gambar produk ke file lokal di uploads/products/.
// Hanya file di dalam UPLOAD_DIR yang boleh di-unlink (cegah path traversal);
// URL eksternal, path aplikasi, atau file di luar folder uploads diabaikan.
function resolveProductPhotoPath(candidate, uploadDir = UPLOAD_DIR) {
  if (typeof candidate !== "string") return null;
  let value = candidate.trim();
  if (!value) return null;
  value = value.split(/[?#]/, 1)[0];
  let relative = null;
  if (value.startsWith(PRODUCT_PHOTO_URL_PREFIX)) {
    relative = value.slice(PRODUCT_PHOTO_URL_PREFIX.length);
  } else if (value.startsWith(PRODUCT_PHOTO_UPLOAD_PREFIX)) {
    relative = value.slice(PRODUCT_PHOTO_UPLOAD_PREFIX.length);
  } else {
    try {
      const parsed = new URL(value);
      if (parsed.pathname.startsWith(PRODUCT_PHOTO_URL_PREFIX)) {
        relative = parsed.pathname.slice(PRODUCT_PHOTO_URL_PREFIX.length);
      }
    } catch { /* bukan URL absolut */ }
  }
  if (relative === null || relative === "") return null;
  try { relative = decodeURIComponent(relative); } catch { /* pakai apa adanya */ }
  if (relative.includes("/") || relative.includes("\\") || relative.includes("\0")) return null;
  if (relative.split(/[\\/]/).includes("..") || relative === "." || relative === "..") return null;
  const base = path.resolve(uploadDir);
  const resolved = path.resolve(base, relative);
  if (resolved !== path.join(base, relative)) return null;
  if (!resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

// Kumpulkan semua file foto lokal milik produk (foto utama + galeri).
function collectProductPhotoPaths(product, uploadDir = UPLOAD_DIR) {
  const candidates = [];
  if (typeof product.image === "string") candidates.push(product.image);
  let gallery = product.gallery;
  if (typeof gallery === "string") {
    try { gallery = JSON.parse(gallery); } catch { gallery = []; }
  }
  if (Array.isArray(gallery)) {
    for (const item of gallery) {
      if (typeof item === "string") candidates.push(item);
      else if (item && typeof item === "object") {
        for (const key of ["url", "src", "image", "path", "filename"]) {
          if (typeof item[key] === "string") candidates.push(item[key]);
        }
      }
    }
  }
  const files = new Set();
  for (const candidate of candidates) {
    const resolved = resolveProductPhotoPath(candidate, uploadDir);
    if (resolved) files.add(resolved);
  }
  return [...files];
}

// Hapus file foto via fs.unlink; abaikan file yang sudah tidak ada.
function unlinkFile(filePath) {
  return new Promise(resolve => {
    fs.unlink(filePath, error => {
      if (error && error.code !== "ENOENT") console.error("Gagal menghapus file foto:", filePath, error.message);
      resolve();
    });
  });
}

async function unlinkProductPhotos(product, uploadDir = UPLOAD_DIR) {
  const photoPaths = collectProductPhotoPaths(product, uploadDir);
  for (const filePath of photoPaths) await unlinkFile(filePath);
}

// Hapus permanen satu produk dari MySQL + file foto terkait di uploads/products/.
async function deleteProductPermanently(pool, productId, uploadDir = UPLOAD_DIR) {
  const id = String(productId);
  const [rows] = await pool.execute("SELECT * FROM products WHERE id = ? LIMIT 1", [id]);
  const product = rows[0];
  if (!product) return {deleted: false};
  await pool.execute("DELETE FROM products WHERE id = ?", [id]);
  await unlinkProductPhotos(product, uploadDir);
  return {deleted: true, product};
}

// Pembersihan otomatis: hapus permanen produk & file foto yang
// deleted_at < NOW() - INTERVAL 30 DAY (masa tenggang soft delete 30 hari).
async function purgeExpiredDeletedProducts(pool, uploadDir = UPLOAD_DIR) {
  const [rows] = await pool.execute(
    `SELECT * FROM products
     WHERE deleted_at IS NOT NULL AND deleted_at < NOW() - INTERVAL 30 DAY`
  );
  let purged = 0;
  for (const product of rows) {
    try {
      await pool.execute("DELETE FROM products WHERE id = ?", [String(product.id)]);
    } catch (error) {
      console.error("Pembersihan produk sampah gagal menghapus produk:", product.id, error.message);
      continue;
    }
    await unlinkProductPhotos(product, uploadDir);
    purged += 1;
  }
  return purged;
}

function createApp({pool, sessionStore, env = process.env}) {
  const app = express();
  app.disable("x-powered-by");
  // Percayai satu reverse proxy (Cloudflare/NGINX) untuk req.secure, protocol, ip.
  app.set("trust proxy", 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        // Izinkan embed Google Maps (frame-src) agar <iframe> tidak diblokir CSP.
        frameSrc: ["'self'", "https://www.google.com", "https://maps.google.com"]
      }
    }
  }));
  app.use(express.json({limit: "64kb"}));
  // Dipasang SEBELUM session agar wrapper-nya berjalan setelah express-session
  // menulis header Set-Cookie.
  app.use(sessionCookieMaxAge);
  app.use(session({
    name: "cipta_jaya_session",
    secret: env.SESSION_SECRET,
    store: sessionStore, // undefined -> MemoryStore (sesi hilang saat server restart)
    genid: () => randomBytes(32).toString("hex"), // token sesi 64 karakter hex
    resave: false,
    saveUninitialized: false,
    rolling: true, // kirim ulang Set-Cookie dengan expiry terbaru
    cookie: {
      httpOnly: true,
      sameSite: "strict",
      secure: false, // ditentukan per request oleh isSecureRequest()
      path: "/",
      maxAge: SESSION_IDLE_TIMEOUT_MS
    }
  }));
  app.use((req, res, next) => {
    applySessionCookieOptions(req);
    next();
  });
  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (origin && env.NODE_ENV !== "production") {
      try {
        const parsed = new URL(origin);
        if (["127.0.0.1", "localhost"].includes(parsed.hostname)) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Access-Control-Allow-Credentials", "true");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type");
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
          if (req.method === "OPTIONS") return res.status(204).end();
          return next();
        }
      } catch {
        return res.status(403).json({message: "Origin permintaan tidak valid."});
      }
    }
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
    if (origin) {
      try {
        if (new URL(origin).host !== req.get("host")) {
          return res.status(403).json({message: "Permintaan lintas origin ditolak."});
        }
      } catch {
        return res.status(403).json({message: "Origin permintaan tidak valid."});
      }
    }
    next();
  });

  const checkoutLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {message: "Terlalu banyak permintaan checkout. Coba lagi sebentar."}
  });

  // === Anti brute-force login per IP (in-memory) ===
  const loginFailures = new Map(); // ip -> {count, firstAt}
  const loginClientIp = req => String(req.headers["cf-connecting-ip"] || req.ip || "").trim() || "unknown";
  const activeLoginFailure = ip => {
    const entry = loginFailures.get(ip);
    if (!entry) return null;
    if (Date.now() - entry.firstAt >= LOGIN_FAILURE_WINDOW_MS) {
      loginFailures.delete(ip);
      return null;
    }
    return entry;
  };
  const loginRateLimit = (req, res, next) => {
    const entry = activeLoginFailure(loginClientIp(req));
    if (entry && entry.count >= LOGIN_FAILURE_LIMIT) {
      return res.status(429).json({message: "Terlalu banyak percobaan login gagal. Silakan coba lagi dalam 15 menit."});
    }
    next();
  };
  const recordLoginFailure = req => {
    const ip = loginClientIp(req);
    const entry = activeLoginFailure(ip);
    if (entry) entry.count += 1;
    else loginFailures.set(ip, {count: 1, firstAt: Date.now()});
  };
  const resetLoginFailures = req => loginFailures.delete(loginClientIp(req));

  const requireAdmin = (req, res, next) => {
    if (req.session?.user?.role !== "admin") {
      return res.status(401).json({message: "Silakan masuk sebagai admin."});
    }
    if (!req.session.expiresAt || Date.now() >= req.session.expiresAt) {
      return req.session.destroy(() => res.status(401).json({message: "Silakan masuk sebagai admin."}));
    }
    // Sliding expiration: perpanjang sesi selama admin aktif.
    const timeoutMs = Number(req.session.timeoutMs) || SESSION_IDLE_TIMEOUT_MS;
    req.session.expiresAt = Date.now() + timeoutMs;
    req.session.cookie.maxAge = timeoutMs;
    applySessionCookieOptions(req);
    req.session.save(error => {
      if (error) return next(error);
      next();
    });
  };
  const publicConfig = {
    whatsappNumber: String(env.WHATSAPP_NUMBER || "").replace(/\D/g, "")
  };

  app.get("/config.js", (req, res) => {
    res.type("application/javascript").send(
      `window.CIPTA_API_BASE = "";\nwindow.CIPTA_API_ENABLED = true;\nwindow.CIPTA_WHATSAPP_NUMBER = ${JSON.stringify(publicConfig.whatsappNumber)};\n`
    );
  });
  app.get("/api/health", async (req, res, next) => {
    try {
      await pool.query("SELECT 1");
      res.json({status: "ok"});
    } catch (error) {
      next(error);
    }
  });
  // Pengaturan publik yang dibutuhkan etalase halaman awal.
  app.get("/api/settings", async (req, res, next) => {
    try {
      res.json(await readAppSettings(pool));
    } catch (error) {
      next(error);
    }
  });
  const handleAdminLogin = async (req, res, next) => {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    if (!username || !password || username.length > 80) {
      return res.status(400).json({message: "Username dan kata sandi wajib diisi."});
    }
    const rememberMe = req.body?.rememberMe === true || req.body?.rememberMe === "true";
    const timeoutMs = rememberMe ? REMEMBER_ME_TIMEOUT_MS : SESSION_IDLE_TIMEOUT_MS;
    try {
      const [rows] = await pool.execute(
        "SELECT id, username, password_hash, display_name, role FROM admins WHERE username = ? LIMIT 1",
        [username]
      );
      const admin = rows[0];
      if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
        recordLoginFailure(req);
        return res.status(401).json({message: "Username atau kata sandi tidak cocok."});
      }
      resetLoginFailures(req);
      // Regenerasi sesi: token acak baru, sesi lama dihapus.
      req.session.regenerate(error => {
        if (error) return next(error);
        req.session.user = {id: admin.id, username: admin.username, name: admin.display_name, role: admin.role};
        req.session.timeoutMs = timeoutMs;
        req.session.expiresAt = Date.now() + timeoutMs;
        req.session.cookie.maxAge = timeoutMs;
        applySessionCookieOptions(req);
        req.session.save(saveError => {
          if (saveError) return next(saveError);
          res.json({user: req.session.user});
        });
      });
    } catch (error) {
      next(error);
    }
  };
  app.post("/api/admin/login", loginRateLimit, handleAdminLogin);
  app.post("/api/login", loginRateLimit, handleAdminLogin);
  app.get("/api/admin/me", requireAdmin, (req, res) => res.json({user: req.session.user}));
  // Cek ringan sesi aktif; requireAdmin sekaligus memperpanjang sliding timeout.
  app.get("/api/admin/session", requireAdmin, (req, res) => {
    res.json({authenticated: true, admin: req.session.user});
  });
  app.post("/api/admin/logout", requireAdmin, (req, res, next) => {
    req.session.destroy(error => {
      if (error) return next(error);
      res.clearCookie("cipta_jaya_session", {
        httpOnly: true,
        sameSite: "strict",
        secure: isSecureRequest(req),
        path: "/"
      });
      res.status(204).end();
    });
  });

  // === Pengaturan aplikasi (admin) ===
  app.get("/api/admin/settings", requireAdmin, async (req, res, next) => {
    try {
      await ensureAppSettings(pool);
      res.json(await readAppSettings(pool));
    } catch (error) {
      next(error);
    }
  });
  app.put("/api/admin/settings", requireAdmin, async (req, res, next) => {
    const updates = [];
    if (req.body?.reservation_hours !== undefined) {
      const raw = req.body.reservation_hours;
      const value = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
        ? Number(raw)
        : Number.NaN;
      if (!Number.isInteger(value) || value < RESERVATION_HOURS_MIN || value > RESERVATION_HOURS_MAX) {
        return res.status(400).json({message: "reservation_hours harus bilangan bulat antara 1 sampai 168 jam."});
      }
      updates.push([RESERVATION_SETTING_KEY, String(value)]);
    }
    if (req.body?.featured_slots !== undefined) {
      const raw = req.body.featured_slots;
      const value = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
        ? Number(raw)
        : Number.NaN;
      if (!FEATURED_SLOTS_ALLOWED.has(value)) {
        return res.status(400).json({message: "featured_slots harus bernilai 4, 8, atau 12."});
      }
      updates.push([FEATURED_SETTING_KEY, String(value)]);
    }
    if (!updates.length) {
      return res.status(400).json({message: "Tidak ada pengaturan yang diubah."});
    }
    try {
      await ensureAppSettings(pool);
      for (const [key, value] of updates) {
        await pool.execute(
          `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
           ON DUPLICATE KEY UPDATE setting_value = ?`,
          [key, value, value]
        );
      }
      const response = await readAppSettings(pool);
      for (const [key, value] of updates) {
        if (key === RESERVATION_SETTING_KEY) response.reservation_hours = Number(value);
        if (key === FEATURED_SETTING_KEY) response.featured_slots = Number(value);
      }
      res.json(response);
    } catch (error) {
      next(error);
    }
  });

  // === Pengelolaan kredensial admin ===
  app.get("/api/admin/users", requireAdmin, async (req, res, next) => {
    try {
      const [rows] = await pool.execute("SELECT id, username, created_at FROM admins ORDER BY id ASC");
      res.json({data: (Array.isArray(rows) ? rows : []).map(adminUserView)});
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/users", requireAdmin, async (req, res, next) => {
    const usernameResult = validateAdminUsername(req.body?.username);
    if (usernameResult.error) return res.status(400).json({message: usernameResult.error, field: "username"});
    const passwordResult = validateAdminPassword(req.body?.password);
    if (passwordResult.error) return res.status(400).json({message: passwordResult.error, field: "password"});
    try {
      if (await findAdminByUsername(pool, usernameResult.username)) {
        return res.status(400).json({message: "Username sudah digunakan oleh admin lain.", field: "username"});
      }
      const passwordHash = await bcrypt.hash(passwordResult.password, BCRYPT_ROUNDS);
      await pool.execute(
        "INSERT INTO admins (username, password_hash, display_name) VALUES (?, ?, ?)",
        [usernameResult.username, passwordHash, usernameResult.username]
      );
      const [rows] = await pool.execute("SELECT id, username, created_at FROM admins WHERE username = ? LIMIT 1", [usernameResult.username]);
      res.status(201).json({data: adminUserView(rows[0])});
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(400).json({message: "Username sudah digunakan oleh admin lain.", field: "username"});
      }
      next(error);
    }
  });

  app.put("/api/admin/users/:id", requireAdmin, async (req, res, next) => {
    const id = String(req.params.id);
    let username = null;
    if (req.body?.username !== undefined && req.body?.username !== null) {
      const usernameResult = validateAdminUsername(req.body.username);
      if (usernameResult.error) return res.status(400).json({message: usernameResult.error, field: "username"});
      username = usernameResult.username;
    }
    const passwordResult = validateAdminPassword(req.body?.password, {optional: true});
    if (passwordResult.error) return res.status(400).json({message: passwordResult.error, field: "password"});
    try {
      const [existingRows] = await pool.execute("SELECT id, username, created_at FROM admins WHERE id = ? LIMIT 1", [id]);
      if (!Array.isArray(existingRows) || !existingRows.length) {
        return res.status(404).json({message: "Admin tidak ditemukan."});
      }
      if (username !== null && await findAdminByUsername(pool, username, id)) {
        return res.status(400).json({message: "Username sudah digunakan oleh admin lain.", field: "username"});
      }
      const fields = [];
      const values = [];
      if (username !== null) {
        fields.push("username = ?");
        values.push(username);
      }
      if (passwordResult.password !== null) {
        fields.push("password_hash = ?");
        values.push(await bcrypt.hash(passwordResult.password, BCRYPT_ROUNDS));
      }
      if (fields.length) {
        await pool.execute(`UPDATE admins SET ${fields.join(", ")} WHERE id = ?`, [...values, id]);
      }
      const [rows] = await pool.execute("SELECT id, username, created_at FROM admins WHERE id = ? LIMIT 1", [id]);
      res.json({data: adminUserView(rows[0])});
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(400).json({message: "Username sudah digunakan oleh admin lain.", field: "username"});
      }
      next(error);
    }
  });

  app.delete("/api/admin/users/:id", requireAdmin, async (req, res, next) => {
    const id = String(req.params.id);
    try {
      const [rows] = await pool.execute("SELECT id FROM admins WHERE id = ? LIMIT 1", [id]);
      if (!Array.isArray(rows) || !rows.length) return res.status(404).json({message: "Admin tidak ditemukan."});
      const [countRows] = await pool.execute("SELECT COUNT(*) AS total FROM admins");
      const total = Number(countRows?.[0]?.total || 0);
      if (total <= 1) {
        return res.status(400).json({message: "Tidak dapat menghapus admin terakhir."});
      }
      if (String(req.session.user?.id) === id) {
        return res.status(400).json({message: "Tidak dapat menghapus akun sendiri yang sedang aktif."});
      }
      await pool.execute("DELETE FROM admins WHERE id = ?", [id]);
      res.json({message: "Admin berhasil dihapus.", id});
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/products", async (req, res, next) => {
    const conditions = ["p.published = 1", "p.archived = 0", "p.deleted_at IS NULL"];
    const values = [];
    if (req.query.featured === "true") conditions.push("p.featured = 1");
    if (req.query.exclude) {
      conditions.push("p.id <> ?");
      values.push(String(req.query.exclude));
    }
    if (req.query.category) {
      const category = String(req.query.category).trim();
      const aliases = CATEGORY_SEARCH[category];
      if (aliases) {
        conditions.push(`(${aliases.map(() => "p.category LIKE ?").join(" OR ")})`);
        values.push(...aliases.map(alias => `%${alias}%`));
      } else {
        conditions.push("p.category = ?");
        values.push(category.slice(0, 100));
      }
    }
    if (req.query.search) {
      const term = `%${String(req.query.search).trim().slice(0, 100)}%`;
      conditions.push("(p.name LIKE ? OR p.sku LIKE ? OR p.category LIKE ? OR p.description LIKE ?)");
      values.push(term, term, term, term);
    }
    if (req.query.status === "ready") conditions.push("p.stock_qty > 0");
    if (req.query.status === "out") conditions.push("p.stock_qty = 0");
    // Etalase unggulan selalu mengikuti urutan yang disimpan admin.
    const sort = req.query.featured === "true"
      ? "COALESCE(p.featured_order, 999) ASC, p.id ASC"
      : ({
          "price-asc": "p.price ASC, p.name ASC",
          "price-desc": "p.price DESC, p.name ASC",
          name: "p.name ASC",
          popular: "p.sold_count DESC, p.name ASC"
        }[req.query.sort] || "p.featured DESC, p.name ASC");
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 500));
    const where = conditions.join(" AND ");
    try {
      const reservationHours = await getReservationHours(pool);
      const [[rows], [[countRow]], [categoryRows], [[updatedRow]], [[publishedCount]]] = await Promise.all([
        pool.execute(
          `SELECT p.*, COALESCE(r.reserved_qty, 0) AS reserved_stock,
             GREATEST(0, CAST(p.stock_qty AS SIGNED) - COALESCE(r.reserved_qty, 0)) AS available_stock
           FROM products p
           ${reservedStockJoinSql()}
           WHERE ${where} ORDER BY ${sort} LIMIT ?`,
          [reservationHours, ...values, limit]
        ),
        pool.execute(`SELECT COUNT(*) AS total FROM products p WHERE ${where}`, values),
        pool.execute(
          "SELECT category, COUNT(*) AS total FROM products WHERE published = 1 AND archived = 0 AND deleted_at IS NULL GROUP BY category"
        ),
        pool.execute("SELECT MAX(updated_at) AS last_updated FROM products WHERE published = 1 AND archived = 0 AND deleted_at IS NULL"),
        pool.execute("SELECT COUNT(*) AS total FROM products WHERE published = 1 AND archived = 0 AND deleted_at IS NULL")
      ]);
      const categoryCounts = Object.fromEntries(categoryRows.map(row => [row.category, Number(row.total)]));
      res.json({
        data: rows.map(productView),
        total: Number(countRow.total),
        totalPublished: Number(publishedCount.total),
        categoryCounts,
        lastUpdated: updatedRow.last_updated
      });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/products/:id", async (req, res, next) => {
    try {
      const reservationHours = await getReservationHours(pool);
      const [rows] = await pool.execute(
        `SELECT p.*, COALESCE(r.reserved_qty, 0) AS reserved_stock,
           GREATEST(0, CAST(p.stock_qty AS SIGNED) - COALESCE(r.reserved_qty, 0)) AS available_stock
         FROM products p
         ${reservedStockJoinSql()}
         WHERE p.id = ? AND p.published = 1 AND p.archived = 0 AND p.deleted_at IS NULL LIMIT 1`,
        [reservationHours, String(req.params.id)]
      );
      if (!rows.length) return res.status(404).json({message: "Produk tidak ditemukan."});
      res.json({data: productView(rows[0])});
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/products", requireAdmin, async (req, res, next) => {
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const pageSize = 10;
    const search = String(req.query.search || "").trim().slice(0, 100);
    const conditions = [];
    const values = [];
    const status = String(req.query.status || "all");
    const trash = status === "trash" || status === "sampah";
    if (trash) {
      // Tab Sampah: hanya produk yang di-soft-delete (masa tenggang 30 hari).
      conditions.push("deleted_at IS NOT NULL");
    } else {
      // Produk yang sudah di-soft-delete tidak tampil di tab lain.
      conditions.push("deleted_at IS NULL");
      if (status === "published") conditions.push("published = 1 AND archived = 0");
      else if (status === "out") conditions.push("stock_qty = 0 AND archived = 0");
      else if (status === "archived") conditions.push("archived = 1");
      else if (status === "draft") conditions.push("published = 0 AND archived = 0");
    }
    if (search) {
      conditions.push("(name LIKE ? OR sku LIKE ? OR category LIKE ?)");
      const term = `%${search}%`;
      values.push(term, term, term);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    try {
      const [[rows], [[countRow]], [[summary]]] = await Promise.all([
        pool.execute(`SELECT * FROM products ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`, [...values, pageSize, (page - 1) * pageSize]),
        pool.execute(`SELECT COUNT(*) AS total FROM products ${where}`, values),
        pool.execute(
          `SELECT COUNT(*) AS total,
            SUM(featured = 1 AND archived = 0) AS featured,
            SUM(stock_qty > 0 AND archived = 0) AS ready,
            SUM(stock_qty = 0 AND archived = 0) AS outOfStock,
            SUM(archived = 1) AS archived,
            SUM(published = 0 AND archived = 0) AS draft,
            SUM(published = 1 AND archived = 0) AS published,
            (SELECT COUNT(*) FROM products WHERE deleted_at IS NOT NULL) AS trash,
            (SELECT COUNT(*) FROM products WHERE deleted_at IS NOT NULL) AS sampah
           FROM products
           WHERE deleted_at IS NULL`
        )
      ]);
      res.json({
        data: rows.map(productView),
        total: Number(countRow.total),
        page,
        pageSize,
        pages: Math.max(1, Math.ceil(Number(countRow.total) / pageSize)),
        summary: Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value || 0)]))
      });
    } catch (error) {
      next(error);
    }
  });
  // Daftar produk unggulan terurut untuk panel Manajemen Produk Unggulan.
  app.get("/api/admin/featured-products", requireAdmin, async (req, res, next) => {
    try {
      const [rows] = await pool.execute(
        `SELECT * FROM products
         WHERE featured = 1 AND deleted_at IS NULL
         ORDER BY COALESCE(featured_order, 999) ASC, id ASC`
      );
      res.json({
        data: (Array.isArray(rows) ? rows : []).map(productView),
        featured_slots: await getFeaturedSlots(pool)
      });
    } catch (error) {
      next(error);
    }
  });

  // Simpan urutan produk unggulan: featured_order = 1, 2, 3, ...
  app.put("/api/admin/featured-order", requireAdmin, async (req, res, next) => {
    const order = parseFeaturedOrder(req.body);
    if (!order) {
      return res.status(400).json({message: "Urutan produk unggulan tidak valid. Kirim array ID unik maksimal 12."});
    }
    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      if (order.length) {
        const placeholders = order.map(() => "?").join(",");
        const [rows] = await connection.execute(
          `SELECT id FROM products
           WHERE id IN (${placeholders}) AND featured = 1 AND deleted_at IS NULL FOR UPDATE`,
          order
        );
        if (!Array.isArray(rows) || rows.length !== order.length) {
          throw httpError(400, "Urutan berisi produk yang tidak ditemukan atau bukan produk unggulan.");
        }
      }
      await connection.execute("UPDATE products SET featured_order = NULL WHERE featured = 1 AND deleted_at IS NULL");
      for (let index = 0; index < order.length; index += 1) {
        await connection.execute(
          "UPDATE products SET featured_order = ? WHERE id = ?",
          [index + 1, order[index]]
        );
      }
      await connection.commit();
      res.json({
        message: "Urutan produk unggulan berhasil disimpan.",
        data: order.map((id, index) => ({id, featured_order: index + 1}))
      });
    } catch (error) {
      if (connection) {
        try { await connection.rollback(); } catch { /* transaksi mungkin sudah berakhir */ }
      }
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      next(error);
    } finally {
      if (connection) connection.release();
    }
  });

  // Nama produk yang sama persis tidak boleh ada dua; saat edit, kecualikan produk itu sendiri.
  async function findDuplicateName(name, excludeId = null) {
    if (excludeId === null) {
      const [rows] = await pool.execute("SELECT id FROM products WHERE name COLLATE utf8mb4_bin = ? LIMIT 1", [name]);
      return rows.length > 0;
    }
    const [rows] = await pool.execute(
      "SELECT id FROM products WHERE name COLLATE utf8mb4_bin = ? AND id <> ? LIMIT 1", [name, excludeId]
    );
    return rows.length > 0;
  }

  const respondProductError = (res, message, field, status = 400) =>
    res.status(status).json({message, error: message, ...(field ? {field} : {})});

  // Hitung produk unggulan aktif (kecuali produk yang sedang diedit & produk sampah).
  async function countFeaturedProducts(excludeId = null) {
    const base = "SELECT COUNT(*) AS total FROM products WHERE featured = 1 AND deleted_at IS NULL";
    const [rows] = excludeId === null
      ? await pool.execute(base)
      : await pool.execute(`${base} AND id <> ?`, [String(excludeId)]);
    return Number(rows[0]?.total || 0);
  }
  function featuredLimitMessage(count, limit) {
    return `Gagal: Slot produk unggulan sudah penuh (${count}/${limit}). Tambah slot hingga kelipatan 4 (maks. 12) melalui menu Pengaturan.`;
  }
  // Validasi slot unggulan sesuai pengaturan aktif; `excludeId` mengecualikan produk saat edit.
  async function checkFeaturedLimit(excludeId = null) {
    const limit = await getFeaturedSlots(pool);
    const featuredCount = await countFeaturedProducts(excludeId);
    return featuredCount >= limit ? featuredLimitMessage(featuredCount, limit) : null;
  }

  async function handleCreateProduct(req, res, next) {
    const result = validateProduct(req.body);
    if (result.error) return respondProductError(res, result.error, null);
    const product = result.product;
    const id = randomUUID();
    const baseSlug = slugify(product.name);
    try {
      // Cek duplikat nama terlebih dahulu.
      if (await findDuplicateName(product.name)) {
        return respondProductError(res, DUPLICATE_NAME_MESSAGE, "name");
      }
      // Validasi slot produk unggulan sesuai pengaturan aktif.
      if (product.featured) {
        const featuredError = await checkFeaturedLimit(null);
        if (featuredError) return respondProductError(res, featuredError, "featured");
      }
      const [existing] = await pool.execute("SELECT id FROM products WHERE slug = ? LIMIT 1", [baseSlug]);
      const slug = existing.length ? `${baseSlug}-${id.slice(0, 8)}` : baseSlug;
      const featuredOrder = product.featured ? await nextFeaturedOrder(pool) : null;
      await pool.execute(
        `INSERT INTO products
          (id, name, slug, sku, category, description, price, wholesale_price, wholesale_min,
           unit, stock_qty, image, gallery, benefits, specifications, featured, featured_order, published)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, product.name, slug, product.sku, product.category, product.description, product.price,
          product.wholesalePrice, product.wholesaleMin, product.unit, product.stockQty, product.image,
          product.gallery, product.benefits, product.specifications, product.featured, featuredOrder, product.published]
      );
      const [rows] = await pool.execute("SELECT * FROM products WHERE id = ?", [id]);
      res.status(201).json({data: productView(rows[0])});
    } catch (error) {
      // Duplikat (mis. SKU unik) -> 400 pesan spesifik, bukan status 500.
      if (error.code === "ER_DUP_ENTRY") return respondProductError(res, DUPLICATE_SKU_MESSAGE, "sku");
      return next(error);
    }
  }

  async function handleUpdateProduct(req, res, next) {
    const result = validateProduct(req.body);
    if (result.error) return respondProductError(res, result.error, null);
    const product = result.product;
    const id = String(req.params.id);
    try {
      // Cek duplikat nama terlebih dahulu, kecualikan produk itu sendiri.
      if (await findDuplicateName(product.name, id)) {
        return respondProductError(res, DUPLICATE_NAME_MESSAGE, "name");
      }
      // Validasi slot produk unggulan, kecualikan produk itu sendiri.
      if (product.featured) {
        const featuredError = await checkFeaturedLimit(id);
        if (featuredError) return respondProductError(res, featuredError, "featured");
      }
      const featuredOrder = await resolveFeaturedOrder(pool, id, product.featured);
      await pool.execute(
        `UPDATE products SET name = ?, sku = ?, category = ?, description = ?, price = ?,
          wholesale_price = ?, wholesale_min = ?, unit = ?, stock_qty = ?, image = ?,
          gallery = ?, benefits = ?, specifications = ?, featured = ?, featured_order = ?, published = ?
         WHERE id = ?`,
        [product.name, product.sku, product.category, product.description, product.price,
          product.wholesalePrice, product.wholesaleMin, product.unit, product.stockQty, product.image,
          product.gallery, product.benefits, product.specifications, product.featured, featuredOrder,
          product.published, id]
      );
      const [rows] = await pool.execute("SELECT * FROM products WHERE id = ?", [id]);
      if (!rows.length) return res.status(404).json({message: "Produk tidak ditemukan."});
      res.json({data: productView(rows[0])});
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") return respondProductError(res, DUPLICATE_SKU_MESSAGE, "sku");
      return next(error);
    }
  }

  // Middleware opsional: terima foto produk (multipart field `photo`) bersamaan dengan data produk.
  // Validasi ukuran > 5 MB / format bukan JPG/PNG/WEBP -> 400 PHOTO_ERROR_MESSAGE. JSON tetap didukung.
  function withOptionalProductPhoto(req, res, next) {
    uploadSingle(req, res, async (error) => {
      if (error) {
        return res.status(400).json({message: PHOTO_ERROR_MESSAGE, error: PHOTO_ERROR_MESSAGE});
      }
      if (req.file) {
        try {
          // multer.memoryStorage + sharp -> .webp max 1000px quality 80 -> uploads/products/
          const saved = await saveImageAsWebp(req.file);
          req.body = {...(req.body || {}), image: saved.urlPath};
        } catch (sharpError) {
          return next(sharpError);
        }
      }
      next();
    });
  }

  app.post("/api/admin/products", requireAdmin, withOptionalProductPhoto, handleCreateProduct);
  app.put("/api/admin/products/:id", requireAdmin, withOptionalProductPhoto, handleUpdateProduct);
  // Alias sesuai penamaan endpoint pada permintaan (tetap dilindungi admin).
  app.post("/api/products", requireAdmin, withOptionalProductPhoto, handleCreateProduct);
  app.put("/api/products/:id", requireAdmin, withOptionalProductPhoto, handleUpdateProduct);
  app.patch("/api/admin/products/:id", requireAdmin, async (req, res, next) => {
    const allowed = {
      featured: ["featured", value => isBoolean(value) ? Number(value) : null],
      published: ["published", value => isBoolean(value) ? Number(value) : null],
      archived: ["archived", value => isBoolean(value) ? Number(value) : null],
      inStock: ["stock_qty", value => isBoolean(value) ? (value ? 1 : 0) : null],
      stockQty: ["stock_qty", value => Number.isSafeInteger(value) && value >= 0 && value <= 4294967295 ? value : null]
    };
    const entries = Object.entries(req.body || {});
    if (!entries.length || entries.some(([key]) => !allowed[key])) {
      return res.status(400).json({message: "Perubahan produk tidak valid."});
    }
    const fields = [];
    const values = [];
    let featuredValue = null;
    for (const [key, value] of entries) {
      const [column, normalize] = allowed[key];
      const normalized = normalize(value);
      if (normalized === null) return res.status(400).json({message: `Nilai ${key} tidak valid.`});
      if (key === "featured") featuredValue = normalized;
      fields.push(`${column} = ?`);
      values.push(normalized);
    }
    try {
      // Validasi slot produk unggulan, kecualikan produk itu sendiri.
      if (featuredValue === 1) {
        const featuredError = await checkFeaturedLimit(String(req.params.id));
        if (featuredError) return respondProductError(res, featuredError, "featured");
      }
      // Isi nomor urut saat diunggulkan; kosongkan saat dilepas.
      if (featuredValue === 1) {
        const [currentRows] = await pool.execute("SELECT featured_order FROM products WHERE id = ? LIMIT 1", [String(req.params.id)]);
        if (currentRows?.[0]?.featured_order == null) {
          fields.push("featured_order = ?");
          values.push(await nextFeaturedOrder(pool));
        }
      } else if (featuredValue === 0) {
        fields.push("featured_order = NULL");
      }
      await pool.execute(
        `UPDATE products SET ${fields.join(", ")} WHERE id = ?`,
        [...values, String(req.params.id)]
      );
      const [rows] = await pool.execute("SELECT * FROM products WHERE id = ?", [String(req.params.id)]);
      if (!rows.length) return res.status(404).json({message: "Produk tidak ditemukan."});
      res.json({data: productView(rows[0])});
    } catch (error) {
      next(error);
    }
  });

  // === Soft Delete (masa tenggang 30 hari) ===
  // Hapus sementara: set deleted_at = NOW(); produk disembunyikan dari list & katalog publik.
  const handleSoftDeleteProduct = async (req, res, next) => {
    const id = String(req.params.id);
    try {
      const [rows] = await pool.execute("SELECT id FROM products WHERE id = ? LIMIT 1", [id]);
      if (!rows.length) return res.status(404).json({message: "Produk tidak ditemukan."});
      await pool.execute("UPDATE products SET deleted_at = NOW() WHERE id = ?", [id]);
      res.json({message: "Produk dipindahkan ke Sampah. Dapat dipulihkan dalam 30 hari.", id});
    } catch (error) {
      next(error);
    }
  };
  // Pulihkan produk dari Sampah: set deleted_at = NULL.
  const handleRestoreProduct = async (req, res, next) => {
    const id = String(req.params.id);
    try {
      const [rows] = await pool.execute("SELECT id FROM products WHERE id = ? LIMIT 1", [id]);
      if (!rows.length) return res.status(404).json({message: "Produk tidak ditemukan."});
      await pool.execute("UPDATE products SET deleted_at = NULL WHERE id = ?", [id]);
      const [updated] = await pool.execute("SELECT * FROM products WHERE id = ? LIMIT 1", [id]);
      res.json({message: "Produk berhasil dipulihkan.", data: updated.length ? productView(updated[0]) : null});
    } catch (error) {
      next(error);
    }
  };
  // Hapus permanen: hapus baris MySQL + file foto terkait di uploads/products/ via fs.unlink.
  const handlePermanentDeleteProduct = async (req, res, next) => {
    const id = String(req.params.id);
    try {
      const result = await deleteProductPermanently(pool, id);
      if (!result.deleted) return res.status(404).json({message: "Produk tidak ditemukan."});
      res.json({message: "Produk dihapus permanen.", id});
    } catch (error) {
      // FK ke order_items: produk sudah terpakai di pesanan; hapus permanen tidak diizinkan.
      if (error.code === "ER_ROW_IS_REFERENCED_2" || error.code === "ER_ROW_IS_REFERENCED") {
        const message = "Produk tidak dapat dihapus permanen karena sudah dipakai pada pesanan.";
        return res.status(409).json({message, error: message});
      }
      next(error);
    }
  };

  // Alias penamaan endpoint pada permintaan + varian admin; semua tetap dilindungi admin.
  app.delete("/api/products/:id/permanent", requireAdmin, handlePermanentDeleteProduct);
  app.delete("/api/admin/products/:id/permanent", requireAdmin, handlePermanentDeleteProduct);
  app.delete("/api/products/:id", requireAdmin, handleSoftDeleteProduct);
  app.delete("/api/admin/products/:id", requireAdmin, handleSoftDeleteProduct);
  app.patch("/api/products/:id/restore", requireAdmin, handleRestoreProduct);
  app.patch("/api/admin/products/:id/restore", requireAdmin, handleRestoreProduct);

  // === Pesanan WhatsApp ===
  // Alur: checkout pelanggan (pending, stok TIDAK dikurangi) -> admin
  // mengonfirmasi item final (completed, stok dikurangi) atau membatalkan.
  const createOrderHandler = async (req, res, next, {legacy = false} = {}) => {
    const rawItems = req.body?.items;
    const customer = req.body?.customer || {};
    const name = String(req.body?.customer_name ?? req.body?.customerName ?? customer.name ?? "").trim();
    const phone = String(
      req.body?.customer_phone ?? req.body?.customerPhone
      ?? customer.phone ?? customer.phoneNumber ?? customer.whatsapp ?? ""
    ).trim();
    const notesInput = String(req.body?.notes ?? customer.notes ?? "").trim();
    const address = String(customer.address ?? "").trim();
    // Skema baru tidak punya kolom alamat; alias checkout lama yang masih
    // mengirim address tetap disimpan sebagai catatan bila notes kosong.
    const notes = notesInput || address;
    if (!name || name.length > 100 || phone.length > 30 || notes.length > 500
        || !Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 50) {
      return res.status(400).json({message: "Data pemesan dan daftar barang wajib diisi dengan benar."});
    }

    const quantities = new Map();
    try {
      for (const item of rawItems) {
        const productId = String(item?.product_id ?? item?.productId ?? item?.id ?? "").trim();
        const quantity = Number(item?.qty ?? item?.quantity);
        if (!productId || productId.length > 36 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) {
          throw httpError(400, "Produk atau jumlah pesanan tidak valid.");
        }
        const nextQty = (quantities.get(productId) || 0) + quantity;
        if (nextQty > 100000) throw httpError(400, "Jumlah produk melampaui batas pemesanan.");
        quantities.set(productId, nextQty);
      }
    } catch (error) {
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      return next(error);
    }

    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const ids = [...quantities.keys()].sort();
      const placeholders = ids.map(() => "?").join(",");
      const [products] = await connection.execute(
        `SELECT id, name, price, wholesale_price, wholesale_min, stock_qty
         FROM products
         WHERE id IN (${placeholders}) AND deleted_at IS NULL
         ORDER BY id FOR UPDATE`,
        ids
      );
      if (!Array.isArray(products) || products.length !== ids.length) {
        throw httpError(409, "Satu atau beberapa produk sudah tidak tersedia.");
      }
      // Reservasi aktif milik pesanan pending lain (time-limited).
      const reservationHours = await getReservationHours(connection);
      const reservedByProduct = await getReservedStockByProduct(connection, ids, reservationHours);
      let total = 0;
      const orderItems = products.map(product => {
        const qty = quantities.get(product.id);
        const stockQty = Number(product.stock_qty) || 0;
        const reservedQty = reservedByProduct.get(String(product.id)) || 0;
        const availableStock = Math.max(0, stockQty - reservedQty);
        if (qty > availableStock) {
          throw httpError(400, `Stok ${product.name} tidak mencukupi. Sisa stok tersedia: ${availableStock}.`);
        }
        const price = product.wholesale_price != null && qty >= Number(product.wholesale_min)
          ? Number(product.wholesale_price)
          : Number(product.price);
        const subtotal = price * qty;
        if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(total + subtotal)) {
          throw httpError(400, "Total pesanan melampaui batas yang dapat diproses.");
        }
        total += subtotal;
        return {
          productId: product.id,
          productName: product.name,
          price,
          qty,
          subtotal
        };
      });

      const orderId = randomUUID();
      const orderCode = await insertPendingOrderRow(connection, {
        id: orderId,
        customerName: name,
        customerPhone: phone,
        notes: notes || null,
        totalAmount: total
      });
      for (const item of orderItems) {
        await connection.execute(
          `INSERT INTO order_items
            (order_id, product_id, product_name, price, qty, subtotal)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [orderId, item.productId, item.productName, item.price, item.qty, item.subtotal]
        );
      }
      // Stok sengaja tidak diubah di tahap ini. Stok baru dikurangi setelah
      // admin mengonfirmasi pesanan lewat POST /api/orders/:id/confirm.
      await connection.commit();

      const order = {
        id: orderId,
        order_code: orderCode,
        customer_name: name,
        customer_phone: phone,
        notes: notes || "",
        status: "pending",
        total_amount: total,
        created_at: new Date().toISOString(),
        confirmed_at: null,
        items: orderItems.map(item => ({
          order_id: orderId,
          product_id: item.productId,
          product_name: item.productName,
          price: item.price,
          qty: item.qty,
          subtotal: item.subtotal
        }))
      };
      if (legacy) {
        // Bentuk respons lama dipertahankan untuk halaman checkout yang sudah ada.
        return res.status(201).json({
          data: {
            id: orderId,
            order_code: orderCode,
            status: "pending_confirmation",
            total,
            items: orderItems.map(item => ({
              productId: item.productId,
              name: item.productName,
              quantity: item.qty,
              unitPrice: item.price,
              lineTotal: item.subtotal
            }))
          }
        });
      }
      res.status(201).json({data: order, order_code: orderCode});
    } catch (error) {
      if (connection) {
        try { await connection.rollback(); } catch { /* transaksi mungkin sudah berakhir */ }
      }
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      next(error);
    } finally {
      if (connection) connection.release();
    }
  };

  app.post("/api/orders", checkoutLimiter, (req, res, next) => createOrderHandler(req, res, next));
  // Alias lama; tetap memakai alur baru (pending, stok belum dikurangi).
  app.post("/api/orders/checkout-intent", checkoutLimiter, (req, res, next) => createOrderHandler(req, res, next, {legacy: true}));
  app.post("/api/checkout", checkoutLimiter, (req, res, next) => createOrderHandler(req, res, next, {legacy: true}));

  // Daftar pesanan untuk admin, lengkap dengan item. Filter ?status= dan
  // pencarian kode/nama pelanggan (?search= atau ?q=).
  app.get("/api/orders", requireAdmin, async (req, res, next) => {
    const status = String(req.query.status || "").trim();
    if (status && !ORDER_STATUSES.has(status)) {
      return res.status(400).json({message: "Status pesanan tidak valid."});
    }
    const conditions = [];
    const values = [];
    if (status) {
      conditions.push("status = ?");
      values.push(status);
    }
    const search = String(req.query.search ?? req.query.q ?? "").trim().slice(0, 100);
    if (search) {
      conditions.push("(order_code LIKE ? OR customer_name LIKE ?)");
      const term = `%${search}%`;
      values.push(term, term);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    try {
      const reservationHours = await getReservationHours(pool);
      // Sinkronkan dulu pesanan pending yang sudah kedaluwarsa.
      await syncExpiredOrders(pool, reservationHours);
      const [orderRows] = await pool.execute(
        `SELECT * FROM orders ${where} ORDER BY created_at DESC, id DESC`,
        values
      );
      const orders = Array.isArray(orderRows) ? orderRows : [];
      let itemRows = [];
      if (orders.length) {
        const ids = orders.map(order => order.id);
        const placeholders = ids.map(() => "?").join(",");
        // LEFT JOIN agar riwayat tetap tampil walau produk sudah di Sampah
        // atau hilang; snapshot product_name diutamakan.
        const [rows] = await pool.execute(
          `SELECT oi.id, oi.order_id, oi.product_id,
             COALESCE(NULLIF(TRIM(oi.product_name), ''), p.name, '') AS product_name,
             oi.price, oi.qty, oi.subtotal
           FROM order_items oi
           LEFT JOIN products p ON p.id = oi.product_id
           WHERE oi.order_id IN (${placeholders})
           ORDER BY oi.id ASC`,
          ids
        );
        itemRows = rows;
      }
      const itemsByOrder = new Map();
      for (const item of itemRows) {
        const key = String(item.order_id);
        if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
        itemsByOrder.get(key).push(item);
      }
      const data = orders
        .map(order => orderView(order, itemsByOrder.get(String(order.id)) || [], reservationHours))
        .sort(compareOrdersByReservation);
      res.json({data, total: orders.length});
    } catch (error) {
      next(error);
    }
  });

  // Konfirmasi deal final oleh admin. Semua perubahan (ganti item, kurangi
  // stok, tandai selesai) dilakukan dalam satu transaksi MySQL.
  app.post("/api/orders/:id/confirm", requireAdmin, async (req, res, next) => {
    const orderId = String(req.params.id);
    const rawItems = Array.isArray(req.body) ? req.body : req.body?.items;
    let finalItems;
    try {
      finalItems = parseConfirmItems(rawItems);
    } catch (error) {
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      return next(error);
    }

    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();

      // Sinkronkan pesanan pending yang kedaluwarsa sebelum cek status.
      const reservationHours = await getReservationHours(connection);
      await syncExpiredOrders(connection, reservationHours);
      const order = await lockOrderForConfirmation(connection, orderId);
      const productMap = await lockProductsForConfirmation(connection, finalItems);
      const total = validateConfirmedOrderItems(finalItems, productMap);

      // 1) Ganti item, 2) potong stok, 3) tandai selesai: satu transaksi.
      await replaceOrderItemsInTx(connection, orderId, finalItems);
      await deductProductStocksInTx(connection, finalItems);
      // Status stok dashboard diturunkan dari stock_qty (productView), jadi
      // stock_qty = 0 otomatis menjadi "Stok Habis".
      await completeOrderInTx(connection, orderId, total);
      await connection.commit();

      res.json({
        message: "Pesanan berhasil dikonfirmasi.",
        data: orderView({
          ...order,
          status: "completed",
          total_amount: total,
          confirmed_at: new Date().toISOString()
        }, confirmedOrderItemsView(orderId, finalItems))
      });
    } catch (error) {
      if (connection) {
        try { await connection.rollback(); } catch { /* transaksi mungkin sudah berakhir */ }
      }
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      next(error);
    } finally {
      if (connection) connection.release();
    }
  });

  // Batalkan pesanan. Pending: tanpa perubahan stok. Completed: stok fisik
  // setiap item dikembalikan dalam transaksi yang sama.
  app.patch("/api/orders/:id/cancel", requireAdmin, async (req, res, next) => {
    const orderId = String(req.params.id);
    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [orderRows] = await connection.execute(
        "SELECT * FROM orders WHERE id = ? LIMIT 1 FOR UPDATE",
        [orderId]
      );
      const order = Array.isArray(orderRows) ? orderRows[0] : null;
      if (!order) throw httpError(404, "Pesanan tidak ditemukan.");
      if (order.status === "cancelled") throw httpError(400, "Pesanan sudah dibatalkan.");
      if (order.status === "completed") {
        const [items] = await connection.execute(
          "SELECT product_id, qty FROM order_items WHERE order_id = ?",
          [orderId]
        );
        await restoreProductStocksInTx(connection, Array.isArray(items) ? items : []);
      }
      await connection.execute("UPDATE orders SET status = 'cancelled' WHERE id = ?", [orderId]);
      await connection.commit();
      res.json({
        message: "Pesanan dibatalkan.",
        data: {id: orderId, status: "cancelled"}
      });
    } catch (error) {
      if (connection) {
        try { await connection.rollback(); } catch { /* transaksi mungkin sudah berakhir */ }
      }
      if (error.status) return res.status(error.status).json({message: error.message, error: error.message});
      next(error);
    } finally {
      if (connection) connection.release();
    }
  });

  // === Upload foto produk (admin only) ===
  app.post("/api/admin/upload", requireAdmin, (req, res, next) => {
    uploadSingle(req, res, async (error) => {
      if (error) {
        // Ukuran > 5 MB atau format bukan JPG/PNG/WEBP -> pesan spesifik.
        const message = (error.code === "LIMIT_FILE_SIZE" || error.message === PHOTO_ERROR_MESSAGE || !error.message)
          ? PHOTO_ERROR_MESSAGE
          : (error.code && String(error.code).startsWith("LIMIT_") ? PHOTO_ERROR_MESSAGE : error.message);
        return res.status(400).json({message, error: message});
      }
      if (!req.file) {
        return res.status(400).json({message: "Tidak ada file yang diunggah."});
      }
      try {
        // multer.memoryStorage + sharp -> .webp max 1000px quality 80 -> uploads/products/
        const saved = await saveImageAsWebp(req.file);
        // Kembalikan path relatif yang bisa langsung dipakai sebagai src gambar
        res.status(201).json({
          data: {
            filename: saved.filename,
            path: saved.urlPath,
            size: saved.size,
            mimetype: saved.mimetype
          }
        });
      } catch (sharpError) {
        next(sharpError);
      }
    });
  });

  app.get("/", (req, res) => res.sendFile(path.join(FRONTEND_ROOT, "halaman.awal", "index.html")));
  app.get("/dashboard/dashboard.html", (req, res) => {
    if (req.session.user?.role !== "admin") return res.redirect("/login/login.html");
    res.sendFile(path.join(FRONTEND_ROOT, "dashboard", "dashboard.html"));
  });
  app.get("/dashboard/konfirmasi-pesanan.html", (req, res) => {
    if (req.session.user?.role !== "admin") return res.redirect("/login/login.html");
    res.sendFile(path.join(FRONTEND_ROOT, "dashboard", "konfirmasi-pesanan.html"));
  });
  app.get("/dashboard/pengaturan.html", (req, res) => {
    if (req.session.user?.role !== "admin") return res.redirect("/login/login.html");
    res.sendFile(path.join(FRONTEND_ROOT, "dashboard", "pengaturan.html"));
  });
  app.get("/dashboard/produk-unggulan.html", (req, res) => {
    if (req.session.user?.role !== "admin") return res.redirect("/login/login.html");
    res.sendFile(path.join(FRONTEND_ROOT, "dashboard", "produk-unggulan.html"));
  });
  // Sajikan folder uploads dan halaman.awal sebagai file statis
  app.use("/uploads", express.static(UPLOADS_ROOT, {index: false}));
  // Kompatibilitas URL gambar lama yang masih tersimpan di uploads repo.
  if (path.resolve(LEGACY_UPLOADS_ROOT) !== path.resolve(UPLOADS_ROOT)) {
    app.use("/uploads", express.static(LEGACY_UPLOADS_ROOT, {index: false}));
  }
  app.use(express.static(path.join(FRONTEND_ROOT, "halaman.awal"), {index: false}));
  app.use(express.static(FRONTEND_ROOT, {index: false}));
  app.use("/api", (req, res) => res.status(404).json({message: "Endpoint API tidak ditemukan."}));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error("Permintaan gagal:", error);
    // Kembalikan pesan error asli yang mudah dipahami, bukan sekadar 500 tanpa keterangan.
    const status = Number(error.status || error.statusCode) || 500;
    const message = (error && error.message) ? error.message : "Terjadi kesalahan server.";
    res.status(status).json({
      message,
      error: message,
      ...(error && error.code ? {code: error.code} : {})
    });
  });
  return app;
}

module.exports = {
  createApp,
  productView,
  validateProduct,
  deleteProductPermanently,
  purgeExpiredDeletedProducts,
  collectProductPhotoPaths,
  resolveProductPhotoPath,
  ensureAppSettings,
  ensureProductFeaturedOrder
};
