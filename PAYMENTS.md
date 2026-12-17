# Velta Payments — dokumen internal, BUKAN fitur live

Status per 2026-12-17: **logika teruji, pembayaran tidak aktif dan tidak bisa
diaktifkan dari env.** Tidak ada route publik baru, tidak ada alamat deposit,
tidak ada akun/saldo server, tidak ada Stripe, tidak ada wallet operator.
Jangan klaim "pembayaran live / selesai" di mana pun.

## Yang ada dan terbukti tes

| File | Isi |
|---|---|
| `lib/payments.js` | Ledger double-entry murni (in-memory test harness): jurnal yang selalu berjumlah nol, akun non-eksternal tidak pernah negatif, idempotency (replay aman, parameter beda = 409, percobaan gagal bisa diulang), reservasi → settlement (kelebihan hold kembali) / refund / expiry, Velta Pay antar-akun, penjualan marketplace (tanpa fee, seller terima penuh, hold earnings, refund penuh), antrean payout operator (queue → cancel / sent dengan external ref), `verifyLedger()` dari jurnal saja |
| `lib/payments-deposits.js` | Deteksi deposit USDG read-only sebagai logika murni: parse log Transfer ERC-20, cek chain/token/penerima/jumlah, minimal konfirmasi, hash blok kanonik wajib cocok, dedupe `chain:txHash:logIndex`, reorg atas deposit yang sudah dikreditkan = watcher **freeze** + alert. Tidak fetch apa pun, tidak ada alamat deposit default |
| `lib/payments-x402.js` | Challenge + validasi struktural x402 spec v2 (sumber resmi: github.com/coinbase/x402 `specs/x402-specification-v2.md`, dicek 2026-12-17). Selalu `signatureVerified: false, settleable: false` |
| `lib/payments-stripe.js` | Stub disabled. Tidak baca env, tidak import SDK, tidak ada network |
| `lib/payments-schema.sql` | Draft migrasi Postgres/Neon: akun, jurnal+entries, idempotency PK, reservasi, sales, payout queue, deposit events, nonce x402, fungsi posting row-locking urutan tetap, view audit. **Belum pernah dieksekusi** — tidak ada database |
| `tests/payments.test.js` | 16 tes: disabled/env, double-entry, reservasi/refund/expiry, idempotency replay+409, overspend, guard Velta Pay, no-fee sale/hold/refund-blocked, payout, konfirmasi/reorg/freeze deposit, x402, cek file SQL |

Fakta on-chain yang diverifikasi ulang read-only 2026-12-17 (RPC publik yang
sama dengan `lib/tools-chain.js`): chain 4663, USDG
`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, `symbol()="USDG"`,
`name()="Global Dollar"`, `decimals()=6` (1 unit atomik = 1 micro-USD).
`authorizationState()` dan `DOMAIN_SEPARATOR()` menjawab, `version()` revert.

## Yang BELUM terbukti (jangan dianggap beres)

- **Konkurensi antar-instance.** Harness in-memory sinkron dalam satu proses;
  bukti sebenarnya adalah row lock SQL, dan SQL-nya belum pernah jalan di
  Postgres mana pun. Perlu scratch DB + tes beban reserver bersamaan.
- **Atribusi deposit ke user.** ERC-20 tidak punya memo. Belum diputuskan:
  alamat deposit per user (butuh HD wallet + sweep gas), atau model lain.
  Mencocokkan dari alamat pengirim saja tidak aman (exchange, wallet bersama).
- **x402 settlement.** Domain version EIP-712 USDG tidak diketahui
  (`version()` revert), `transferWithAuthorization` belum pernah dicoba, dan
  tidak ada facilitator yang diketahui mendukung `eip155:4663`.
- **Stripe.** Nol: tidak ada akun, entitas, webhook, atau kebijakan dispute.
- **Marketplace sungguhan.** `lib/marketplace.js` masih punya saldo sendiri;
  integrasi ke satu ledger ini belum dilakukan, dan listing/abuse review
  belum ada.
- Fee: **0 selamanya** (keputusan febri 2026-12-17, `feeBps` selain 0 ditolak kode). Angka placeholder yang **belum diputuskan febri**: cap transfer
  $100, minimum payout $1, 20 konfirmasi, lama hold earnings.

## Dependensi persis

1. **Item 1 dulu, utuh:** database Neon, Google OAuth, email operator persis,
   key OpenRouter berdana kecil. Tanpa akun server tidak ada yang bisa
   dikreditkan. Juga harus diputuskan: test credits private-beta
   (`lib/core.js`) dikonversi, hangus, atau tetap saldo non-uang terpisah —
   skema payments sengaja tidak menyerapnya diam-diam.
2. **Wallet operator:** wallet khusus Velta yang febri miliki dan sebut
   namanya, custody-nya jelas (siapa pegang key, backup, batas saldo panas),
   plus keputusan model alamat deposit di atas. Key tidak pernah lewat chat.
3. **Legal/operator:** siapa operatornya secara hukum, syarat layanan +
   kebijakan refund, KYC/AML dan sanksi untuk saldo kustodial + payout seller,
   pajak, dan apakah memegang dana user di yurisdiksi febri butuh izin.
   Ini keputusan febri dengan penasihat sungguhan, bukan default kode.
4. **Refund/chargeback:** jendela refund marketplace, siapa menanggung
   chargeback kartu (kalau Stripe pernah ada), aturan saldo negatif akibat
   dispute, dan proses manual untuk `refund_blocked`.
5. **Audit/operasional:** review kode uang oleh pihak kedua, alert
   `pay_ledger_audit` tidak kosong, rekonsiliasi harian ledger vs saldo
   on-chain, kill switch, backup + restore teruji, batas rate dan fraud.

## Urutan aktivasi aman (tiap langkah gerbang sendiri)

1. Item 1 live dan terverifikasi; test credits diputuskan nasibnya.
2. SQL dijalankan di scratch Postgres, tes konkurensi + audit view lolos,
   baru migrasi ke Neon dengan payments tetap disabled.
3. Ledger dipakai internal untuk kredit non-uang dulu (bayangan), rekonsiliasi
   bersih beberapa hari.
4. Keputusan legal/operator + kebijakan tertulis; wallet operator dibuat
   febri; model alamat deposit dipilih.
5. Deposit USDG untuk **satu akun febri sendiri**, jumlah kecil, konfirmasi +
   reorg guard teramati nyata, refund manual teruji. Baru invite terbatas.
6. Velta Pay antar-akun invite, cap kecil.
7. Marketplace: satu seller tepercaya, hold earnings, payout manual pertama
   dengan external ref. Stripe dan x402 paling akhir, masing-masing hanya
   kalau akun/facilitator dan review-nya nyata ada.

Setiap langkah butuh perintah eksplisit febri; tidak ada langkah yang
mengaktifkan langkah berikutnya sendiri.
