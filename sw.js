// Service Worker — cache offline
const CACHE_NAME = 'pos-retail-v1.2.1';

// Detect base path (GitHub Pages = /repo-name/, localhost = /)
const BASE = self.location.pathname.replace(/\/sw\.js$/, '/');

const ASSETS = [
  BASE,
  `${BASE}index.html`,
  `${BASE}manifest.json`,
  `${BASE}icon-192.png`,
  `${BASE}icon-512.png`,
  `${BASE}src/app.js`,
  `${BASE}src/ui/styles.css`,
  `${BASE}src/ui/theme.js`,
  `${BASE}src/ui/utils.js`,
  `${BASE}src/data/db.js`,
  `${BASE}src/data/schema.js`,
  `${BASE}src/core/hpp.js`,
  `${BASE}src/core/purchase.js`,
  `${BASE}src/core/shift.js`,
  `${BASE}src/core/reports.js`,
  `${BASE}src/core/receipt.js`,
  `${BASE}src/core/returns.js`,
  `${BASE}src/core/holdOrder.js`,
  `${BASE}src/services/productService.js`,
  `${BASE}src/services/purchaseService.js`,
  `${BASE}src/services/saleService.js`,
  `${BASE}src/services/customerService.js`,
  `${BASE}src/services/deliveryOrderService.js`,
  `${BASE}src/services/holdOrderService.js`,
  `${BASE}src/services/shiftService.js`,
  `${BASE}src/services/cashflowService.js`,
  `${BASE}src/services/stockService.js`,
  `${BASE}src/services/reportService.js`,
  `${BASE}src/services/returnService.js`,
  `${BASE}src/services/backupService.js`,
  `${BASE}src/services/printService.js`,
  `${BASE}src/services/desktopBridge.js`,
  `${BASE}src/services/archiveService.js`,
  `${BASE}src/print/renderHTML.js`,
  `${BASE}src/print/renderESCPOS.js`,
  `${BASE}src/print/drawer.js`,
  `${BASE}src/print/bluetooth.js`,
  `${BASE}src/print/renderInvoiceImage.js`,
  `${BASE}src/ui/kasir.js`,
  `${BASE}src/ui/produk.js`,
  `${BASE}src/ui/barang-masuk.js`,
  `${BASE}src/ui/stok.js`,
  `${BASE}src/ui/shift.js`,
  `${BASE}src/ui/kas.js`,
  `${BASE}src/ui/laporan.js`,
  `${BASE}src/ui/pengaturan.js`,
  `${BASE}src/ui/riwayat-penjualan.js`,
  `${BASE}src/ui/invoice-modal.js`,
  `${BASE}src/ui/customer-delivery-modal.js`,
  `${BASE}src/ui/checkout-modal.js`,
  `${BASE}src/ui/item-edit-modal.js`,
  `${BASE}src/ui/hold-orders-modal.js`,
  `${BASE}src/ui/delivery-list.js`,
  `${BASE}src/ui/keyboardShortcuts.js`,
  `${BASE}src/ui/numeric-input.js`,
  `${BASE}src/core/checkout.js`,
  `${BASE}src/core/importProduk.js`,
  `${BASE}src/core/importPelanggan.js`,
  `${BASE}src/core/wholesale.js`,
  `${BASE}src/core/whatsapp.js`,
  `${BASE}src/core/productSearch.js`,
  `${BASE}src/core/shippingLabel.js`,
  `${BASE}src/ui/pelanggan.js`
];

// Install — cache semua file
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'no-store' })));
    })
  );
  self.skipWaiting();
});

// Activate — hapus cache lama
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      );
    })
  );
  self.clients.claim();
});

// Fetch — network-first no-store untuk JS/CSS/HTML agar pembaruan langsung aktif, cache-first aset statis
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  const isDynamic =
    e.request.mode === 'navigate' ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.html') ||
    url.pathname === BASE;

  if (isDynamic) {
    e.respondWith(
      fetch(e.request.url, { cache: 'no-store' }).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match(e.request, { ignoreSearch: true }))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((cached) => {
      return cached || fetch(e.request);
    })
  );
});
