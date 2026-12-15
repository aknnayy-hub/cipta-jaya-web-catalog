/**
 * upload.js
 * Middleware multer untuk upload foto produk ke folder uploads/products/.
 * Buffer disimpan di memory (multer.memoryStorage), lalu diproses sharp:
 * resize maksimal lebar 1000px (withoutEnlargement), konversi ke .webp quality 80,
 * dan disimpan dengan nama unik (UUID + .webp) ke folder products/ di bawah
 * UPLOAD_DIR (default ./uploads, dapat dipindah via env UPLOAD_DIR).
 * Menolak file selain gambar JPG/PNG/WEBP dan ukuran > 5 MB.
 */
const path = require("node:path");
const fs = require("node:fs");
const {randomUUID} = require("node:crypto");

// multer akan diinstall sebagai dependency
const multer = require("multer");
const sharp = require("sharp");

// Root penyimpanan upload (dapat dipindah ke luar repo via UPLOAD_DIR).
const UPLOADS_ROOT = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(__dirname, "..", "uploads");
// Foto produk tetap di subfolder products agar URL /uploads/products/... lama valid.
const UPLOAD_DIR = path.join(UPLOADS_ROOT, "products");
// Lokasi lama di dalam repo, dipakai sebagai fallback URL gambar lama.
const LEGACY_UPLOADS_ROOT = path.join(__dirname, "..", "uploads");

// Pastikan folder upload selalu ada
fs.mkdirSync(UPLOAD_DIR, {recursive: true});

// Pesan validasi foto konsisten untuk backend & frontend.
const PHOTO_ERROR_MESSAGE = "Gagal: Ukuran foto maksimal 5 MB dan format harus JPG/PNG/WEBP.";

// Hanya JPG/PNG/WEBP (tanpa GIF).
const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp"
]);

const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

const MAX_SIZE = 5 * 1024 * 1024; // 5 MB

const MAX_WIDTH = 1000;      // resize maksimal lebar 1000px
const WEBP_QUALITY = 80;     // konversi .webp quality 80

// Simpan di memory; proses sharp setelahnya.
const storage = multer.memoryStorage();

function fileFilter(req, file, callback) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (!ALLOWED_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
    return callback(new Error(PHOTO_ERROR_MESSAGE));
  }
  callback(null, true);
}

const uploadSingle = multer({storage, fileFilter, limits: {fileSize: MAX_SIZE}}).single("photo");

// Proses buffer gambar dengan sharp -> .webp, simpan ke folder products/ UPLOAD_DIR.
async function saveImageAsWebp(file, destDir = UPLOAD_DIR) {
  if (!file || !file.buffer) throw new Error("Tidak ada file gambar untuk diproses.");
  await fs.promises.mkdir(destDir, {recursive: true});
  const filename = `${randomUUID()}.webp`;
  const absolutePath = path.join(destDir, filename);
  await sharp(file.buffer)
    .rotate()                                   // auto-orientasi EXIF
    .resize({width: MAX_WIDTH, withoutEnlargement: true})
    .webp({quality: WEBP_QUALITY})
    .toFile(absolutePath);
  const stat = await fs.promises.stat(absolutePath);
  return {
    filename,
    absolutePath,
    urlPath: `/uploads/products/${filename}`,
    size: stat.size,
    mimetype: "image/webp"
  };
}

module.exports = {
  uploadSingle, UPLOAD_DIR, UPLOADS_ROOT, LEGACY_UPLOADS_ROOT,
  PHOTO_ERROR_MESSAGE, MAX_SIZE, saveImageAsWebp, MAX_WIDTH, WEBP_QUALITY
};
