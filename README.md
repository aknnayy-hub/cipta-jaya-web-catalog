# Katalog Web Cipta Jaya

Katalog HTML/JavaScript dan dashboard admin berjalan melalui server Node.js,
dengan data produk, stok, dan checkout intent tersimpan di MySQL; sesi admin
disimpan di memori server sehingga otomatis berakhir saat server di-restart.
Halaman utama tersedia di `/`; katalog produk di `/katalog/katalog.html` dan
keranjang belanja di `/keranjang/keranjang.html`.

## Menyiapkan aplikasi

1. Gunakan Node.js 20+ dan MySQL 8. Buat salinan `.env.example` menjadi `.env`,
   lalu isi kredensial MySQL, nomor WhatsApp internasional, dan secret sesi
   acak minimal 32 karakter. Jangan commit `.env`.
2. Import `database/schema.sql` melalui MySQL Workbench atau klien MySQL.
   Skrip membuat database `cipta_jaya`, tabel admin, produk, pesanan, item
   pesanan, dan sesi. Tidak ada akun/password atau data produk contoh di schema.
3. Jalankan `npm.cmd install` lalu `npm.cmd run setup-admin` untuk membuat akun
   admin pertama secara interaktif. Password minimum 12 karakter disimpan
   sebagai bcrypt hash.
4. Jalankan `npm.cmd start`, kemudian buka `http://127.0.0.1:3000`.

Di produksi, set `NODE_ENV=production` dan `SESSION_COOKIE_SECURE=true` di
belakang HTTPS; jika HTTPS diterminasi reverse proxy, set `TRUST_PROXY=1`.
Gunakan user MySQL khusus aplikasi dengan hak akses minimum. Untuk URL/path
gambar lokal, gunakan path root-relative seperti
`/dashboard/dashboard.assets/product-semen-pcc.png`.

## Konektivitas UI dan data

Server menyajikan seluruh folder `frontend`, mengisi konfigurasi publik saat
runtime melalui `/config.js`, dan mengaktifkan API otomatis. Produk baru tidak
terbit sebelum admin mengisinya dan mencentang status publikasi. Kelola SKU,
kategori, harga, harga grosir, satuan, stok, gambar, dan deskripsi di dashboard.
Galeri, manfaat, dan spesifikasi produk tersedia melalui API/database; input
dashboard saat ini mengelola field katalog dasar. Cart tetap dibagi melalui
`localStorage` (`cj_cart_items`), sedangkan server tidak mempercayai harga
atau stok dari browser saat checkout.

Checkout membuat pesanan berstatus `pending` dengan kode unik `CJ-XXXX`;
backend menghitung ulang harga (termasuk harga grosir), memeriksa stok, dan
menyimpan snapshot item sebelum halaman membuka WhatsApp dengan referensi
pesanan. Stok belum dikurangi pada tahap ini. Admin mengonfirmasi item final
lewat dashboard: isi `order_items` diganti dengan daftar terbaru, stok produk
dikurangi, total dihitung ulang, dan pesanan menjadi `completed`. Pembatalan
hanya mengubah status menjadi `cancelled` tanpa menyentuh stok.

Untuk preview desain tanpa server, buka berkas HTML langsung. Data contoh yang
sudah tertanam hanya aktif pada mode preview lokal; saat diakses melalui server,
UI selalu mengambil data API dan menampilkan loading, error, atau empty state
yang sesuai.

## API

- `GET /api/health`
- `GET /api/products?featured=true&search=&category=&status=&sort=&limit=`
- `GET /api/products/:id` (produk publik/terbit)
- `POST /api/admin/login`, `GET /api/admin/me`, `POST /api/admin/logout`
- `GET /api/admin/products?page=1&status=all&search=`
- `POST /api/admin/products`, `PUT /api/admin/products/:id`,
  `PATCH /api/admin/products/:id`
- `POST /api/orders` (checkout pelanggan; status `pending`, stok belum dikurangi)
- `GET /api/orders?status=&search=` (admin; daftar pesanan + item)
- `POST /api/orders/:id/confirm` (admin; item final, kurangi stok, status `completed`)
- `PATCH /api/orders/:id/cancel` (admin; status `cancelled`, stok tidak berubah)
- `POST /api/orders/checkout-intent` (alias lama untuk `POST /api/orders`)

Dashboard admin tersedia di `/dashboard/dashboard.html` (Kelola Produk),
`/dashboard/produk-unggulan.html` (kuota dan urutan Produk Unggulan),
`/dashboard/konfirmasi-pesanan.html` (Konfirmasi Pesanan: edit item final,
live search produk, potong stok, atau batalkan pesanan), dan
`/dashboard/pengaturan.html` (kunci stok soft-reserve serta kredensial admin).
Keempatnya memerlukan sesi admin.

Semua endpoint pengelolaan produk memerlukan sesi admin. Cookie sesi `HttpOnly`,
`SameSite=Strict`, `Secure` di HTTPS, dengan sliding timeout 8 jam (7 hari bila
"ingat sesi" dipilih). Login dibatasi 5 percobaan gagal per 15 menit per IP;
checkout juga memiliki rate limit.
Halaman dashboard mengarahkan pengguna yang belum masuk ke halaman login.
