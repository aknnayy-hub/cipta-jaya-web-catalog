# Frontend

Halaman statis di folder ini disajikan oleh backend dari root URL aplikasi.
Untuk menjalankan UI yang terhubung ke MySQL, ikuti setup pada `../README.md`;
server mengirim konfigurasi API dan nomor WhatsApp melalui `/config.js`.

Tanpa server, halaman dapat dibuka langsung sebagai preview mockup dengan data
contoh bawaan. Pada mode server, produk dan status stok selalu berasal dari API;
data contoh tidak digunakan sebagai fallback jika API gagal.

Halaman publik yang tersedia: `halaman.awal/index.html`, `katalog/katalog.html`,
dan `keranjang/keranjang.html`. Dashboard berada di `dashboard/dashboard.html`
(Kelola Produk) dan `dashboard/konfirmasi-pesanan.html` (Konfirmasi Pesanan);
keduanya memerlukan sesi admin.
