# Permintaan Infra: pilot HA dua zona untuk PID (Plant Information Dashboard)

Untuk tim Infra (dan agent Claude Infra). Kami menjalankan pilot HA PID mengikuti "HA, API GW, Redis & DRC - Application Team
Guideline v4" (Runbook Fase 1 dan Fase 7), pola yang sama dengan pilot JPS dan PM Tool, di empat server uji yang sama. Pilot
terisolasi: database sendiri, SSO Hub mati, tanpa cron, gauge mati; tidak ada perubahan di aplikasi produksi.
Panduan teknis: `deploy/zone-b-pilot/README.md` (repo `dwsitproject-hub/plant-information-dashboard`, branch `sit`).

Kami sudah mengecek keempat server (10 Des 2026, hanya baca, skrip `deploy/zone-b-pilot/assess.sh`). Permintaan di bawah memakai
hasil itu, jadi hanya hal yang benar-benar kami butuhkan. **Mohon koreksi bila ada yang kurang**, dan kirimkan checklist onboarding
ALB Infra bila ada.

## 1. Hasil pengecekan

| Hal | Hasil |
|---|---|
| Akses internet (GitHub, Docker Hub) | OK di keempat server |
| Docker 29.1.3, Compose 2.31, git, python3 | Ada di keempat server |
| Rute ke Synology dan kantor | OK, lewat gateway eth0, tidak ada yang lewat bridge Docker |
| RDS (port 5432) | Terjangkau dari keempat server (whitelist baru terbukti saat login) |
| ALB-Local port 80 | Terjangkau dari keempat server |
| Listener internal ALB 13010 | Belum ada (wajar, belum dibuat) |
| Port **8092** | **Dipakai** `overtime-ha-fe-nginx-1` di FE Zone A Test. PID pindah ke **8093** (bebas di kedua FE) |
| Port 13011 (BE) dan 13010 | Bebas di server tempat kami cek |
| Subnet Docker | Terpakai: 192.168.240, 242, 245, 246, 248, 249, 250, 251, 252, 253, 254 (/24) serta 192.168.0.0/20 dan 192.168.16.0/20 (FE Zone B). **192.168.247.0/24 bebas di keempat server** |
| Kapasitas | BE Zone B: 4 CPU, RAM tersedia 4,8 GB, **disk 78% (sisa 17 GB)**. BE Zone A Test: 2 CPU, RAM tersedia 2,1 GB. Kedua FE: 2 CPU, RAM tersedia sekitar 2 GB. Pilot PID ringan (1 container per server) |
| Gauge tangki (172.16.250.15/.16, 172.16.11.77/.28, port 80) | Terjangkau dari **Zone A Test**, **tidak terjangkau dari Zone B** (FE dan BE) |

Server **belum bersih**, seperti temuan pilot JPS: keempat server memuat banyak container produksi hasil clone (kebanyakan berhenti).
Yang berjalan di luar pilot antara lain di BE Zone B `slms-api-prod`, `slms-postgres-prod` (port 5000 terbuka di 0.0.0.0) dan
`slms-redis-prod`, serta di FE Zone B banyak container produksi dan nginx host (port 80/443/3010; port 3010 milik Downstream Hub).
Itu bukan milik PID dan tidak kami sentuh; kami sampaikan sebagai informasi. Peninggalan **PID** (hasil inspeksi 10 Des 2026):

| Server | Peninggalan |
|---|---|
| BE Zone A Test (85.51) dan BE Zone B (96.51) | Salinan secret produksi di `/opt/pid` (`secrets.production.env`: `DATABASE_URL`, `JWT_SECRET`, `DATAHUB_SECRET_KEY`) dan `production.env`; `/etc/cron.d/pid-production` (poll gauge 5 menit, purge, backup); container `pid-api` produksi (berhenti, restart policy `unless-stopped`) |
| BE Zone A Test (85.51) | **Backup harian ke database produksi masih berhasil** (dump 4,7 MB tiap malam di `/opt/pid/backups`), artinya IP ini sudah diizinkan di RDS produksi |
| FE Zone B (96.50) | Container `pid-web` produksi **berjalan** (restart `unless-stopped`), menunjuk ke backend produksi; 0 request dalam sejam terakhir |
| FE Zone A Test (85.50) | `pid-web` berhenti dan folder `/opt/pid` (tanpa secret) |

Kami akan mengarantina peninggalan PID tersebut (file dipindah, bukan dihapus; container dihentikan, bukan dihapus), kecuali Infra
lebih suka mengerjakannya.

## 2. Permintaan yang tepat

### Wajib untuk memulai pilot
1. **Port register:** FE **8093**, BE **13011**, listener internal ALB **13010**, subnet Docker **192.168.247.0/24** (sama di keempat server). Mohon dicek terhadap register Infra, karena kami hanya melihat port di server.
2. **Security group KPN-EUP:** izinkan TCP **8093** (FE) dan **13011** (BE) dari `172.28.80.0/20` dan `172.28.96.0/20`, satu aturan per baris dengan deskripsi PID.
3. **RDS staging** (`pgm-d9jx9o06qae8gf3h...`): whitelist `172.28.85.51` dan `172.28.96.51` (saat ini hanya `172.28.92.57`). Sumber data pilot adalah salinan database staging PID (`pid_db`) di instance yang sama, jadi **RDS produksi tidak perlu dibuka**. Mohon:
   - buatkan user `pid_pilot` dan database `pid_pilot` (atau beri hak akun yang kami pakai untuk membuatnya),
   - kabari hasil `SHOW max_connections;` (kebutuhan: 2 backend x 10 = 20 koneksi tambahan).
4. **Peninggalan PID (tabel di atas).** Boleh kami karantina? Dan karena secret produksi sempat berada di server uji, apakah kebijakan Infra mengharuskan rotasi (`JWT_SECRET` dan password database produksi)? Itu keputusan Infra/pemilik; rotasi `JWT_SECRET` membuat semua pengguna login ulang.
5. **Hostname dan ALB (Fase 7):** `pid-pilot.kpndomain.com` di ALB-Local, tanpa DNS (file hosts ke 172.28.92.68). Siapa yang membuat server group, aturan hostname, listener internal 13010, dan security group ALB? Kami bisa mengerjakannya bila diberi akses konsol ALB-Local. Pengaturannya ada di bagian 3.

### Pertanyaan
6. **TLS RDS staging:** pada pilot JPS ditolak. Apakah sekarang sudah aktif? Bila ya, mohon file CA; bila belum, pilot PID berjalan tanpa TLS.
7. **Kapasitas:** BE Zone B disk 78% dengan sekitar 35 GB image clone yang bisa dibersihkan. Apakah Infra berkenan membersihkannya? Build image frontend di server 2 CPU / 2 GB tersedia agak ketat; bila gagal kami akan membangun di tempat lain dan memindahkan image.

### Untuk go-live (dicatat, bukan syarat pilot)
8. **Rute ke gauge tangki dari Zone B** (172.16.250.15/.16 dan 172.16.11.77/.28 belum terjangkau dari Zone B), dan pemilik gauge perlu mengizinkan IP backend baru. Saat ini poll gauge hanya bisa berjalan dari Zone A.
9. Callback SSO Hub untuk hostname PID final, dan tempat cron (poll gauge, purge, backup) berjalan bila ada dua backend (keputusan D4 guideline).

## 3. Pengaturan ALB (Fase 7), setelah backend dan frontend berjalan

| Langkah | Pengaturan |
|---|---|
| Server group `pid-pilot-web` | FE 172.28.85.50 dan 172.28.96.50 port **8093**, bobot 100. Health check HTTP **HEAD `/healthz`**, timeout 2 s, interval 2 s, healthy 2, unhealthy 2, `http_2xx`. Draining 30 s. Session persistence mati |
| Aturan di listener HTTP:80 | Domain `pid-pilot.kpndomain.com` -> `pid-pilot-web`. Default action tidak diubah |
| Server group `pid-pilot-api` | BE 172.28.85.51 dan 172.28.96.51 port **13011**, bobot 100. Health check HTTP **GET `/api/v1/health/ready`**, 2 s / 2 s / 2 / 2, `http_2xx`. Draining 30 s |
| Listener internal | HTTP **13010**, `pid-pilot-api-internal`, default action -> `pid-pilot-api`. Request timeout 120 s, idle timeout **75 s**, X-Forwarded-For aktif |
| `sg-alb-local` | Allow TCP 13010 dari 172.28.85.50/32 dan 172.28.96.50/32 (prioritas 1); **Deny TCP 13010 dari 0.0.0.0/0** (prioritas 100); default Allow 80/443. Deny ini bukan di KPN-EUP |

Path health check PID berbeda dari contoh guideline (`/healthz` untuk FE, `/api/v1/health/ready` untuk BE).

## 4. Pembagian tugas

| Pihak | Pekerjaan |
|---|---|
| Infra | Butir 1-3, 5, 7 di bagian 2 (dan jawaban butir 4, 6) |
| Rian | Fase 2 (membereskan peninggalan PID, clone repo, `/opt/pid-pilot`, `preflight.sh`), Fase 4 (database pilot), Fase 5-6 (deploy BE lalu FE), Fase 8 (uji T1-T11, dijalankan dari server di dalam jaringan, bukan laptop VPN), Fase 11 (bersih-bersih) |

## 5. Yang tidak disentuh

Pilot tidak mengubah container, port, subnet, folder, cron, atau mount aplikasi lain, tidak menyentuh produksi, DNS, atau firewall.
Gauge dan sinkronisasi DataHub di salinan database dimatikan skrip. PID tidak mengirim email dan tidak menyimpan file, jadi Synology dan
mail catcher tidak diperlukan.

## 6. Mohon dibalas dengan

Konfirmasi port dan subnet (1), nama security group dan nomor aturan (2), whitelist, user/database dan `max_connections` (3), jawaban
butir 4, status TLS (6), dan siapa mengerjakan ALB (5).
