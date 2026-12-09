/**
 * Builds Alur-Data-Stok-Tangki-STR-SAP-ID.pptx  (Bahasa Indonesia, Calibri)
 * Run:  node build-str-flow.js
 * Semua objek adalah shape / teks / tabel native PowerPoint, jadi bisa diedit.
 * Teks mengikuti versi yang sudah diedit user (3 Des 2026).
 */
const pptxgen = require('pptxgenjs');
const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
pptx.title = 'Alur Data Stok Tangki: Sounding, STR, DPR, SAP';
pptx.company = 'KPN';

// One accent colour (green), one warning colour (red), greys for everything else.
const C = {
  ink: '1F2933', green: '1E6B52', red: 'B03A2E', amber: '9A6A00',
  grey: '6B7280', line: 'C9CED4', soft: 'F3F4F6', white: 'FFFFFF',
};
const F = 'Calibri';
const R = pptx.ShapeType;

pptx.defineSlideMaster({
  title: 'CONTENT',
  background: { color: C.white },
  objects: [
    { line: { x: 0.6, y: 7.0, w: 12.13, h: 0, line: { color: C.line, width: 0.5 } } },
    { text: { text: 'KPN  |  Alur Data Stok Tangki', options: { x: 0.6, y: 7.05, w: 7, h: 0.3, fontFace: F, fontSize: 10, color: C.grey } } },
  ],
  slideNumber: { x: 12.2, y: 7.05, w: 0.5, h: 0.3, fontFace: F, fontSize: 10, color: C.grey, align: 'right' },
});
pptx.defineSlideMaster({ title: 'COVER', background: { color: C.white } });

// ---------- helpers ----------
function title(slide, t, sub) {
  slide.addText(t, { x: 0.6, y: 0.4, w: 12.1, h: 0.6, fontFace: F, fontSize: 30, bold: true, color: C.ink, margin: 0 });
  if (sub) slide.addText(sub, { x: 0.6, y: 1.0, w: 12.1, h: 0.4, fontFace: F, fontSize: 16, color: C.grey, margin: 0 });
}
function txt(slide, t, x, y, w, h, o = {}) {
  slide.addText(t, Object.assign({ x, y, w, h, fontFace: F, fontSize: 14, color: C.ink, valign: 'top', margin: 0 }, o));
}
function rect(slide, x, y, w, h, o = {}) {
  slide.addShape(R.rect, {
    x, y, w, h,
    fill: o.fill ? { color: o.fill } : { type: 'none' },
    line: o.line ? { color: o.line, width: o.lineW || 1, dashType: o.dash } : { type: 'none' },
  });
}
function hline(slide, x, y, w, color = C.line, width = 0.75) {
  slide.addShape(R.line, { x, y, w, h: 0, line: { color, width } });
}
function vline(slide, x, y, h, color = C.line, width = 0.75) {
  slide.addShape(R.line, { x, y, w: 0, h, line: { color, width } });
}
function arrow(slide, x, y, w, color = C.grey) {
  slide.addShape(R.line, { x, y, w, h: 0, line: { color, width: 1.5, endArrowType: 'triangle' } });
}
function dot(slide, n, x, y, d = 0.46) {
  slide.addShape(R.ellipse, { x, y, w: d, h: d, fill: { color: C.green }, line: { type: 'none' } });
  txt(slide, String(n), x, y, d, d, { fontSize: 15, bold: true, color: C.white, align: 'center', valign: 'middle' });
}
function bullets(items, o = {}) {
  return items.map((t, i) => ({
    text: t,
    options: { bullet: { indent: 16 }, breakLine: i < items.length - 1, paraSpaceAfter: o.gap || 6 },
  }));
}
// a short coloured rule on the left, then text: used for the "takeaway" line on a slide
function takeaway(slide, runs, y, h = 0.7, color = C.green) {
  rect(slide, 0.6, y, 0.07, h, { fill: color });
  txt(slide, runs, 0.85, y, 11.8, h, { fontSize: 17, valign: 'middle' });
}

// =====================================================================
// 1. COVER
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'COVER' });
  rect(s, 0, 0, 0.3, 7.5, { fill: C.green });
  txt(s, 'Storage Tank Monitor  ·  Usulan alur bisnis', 1.0, 1.5, 11, 0.4, { fontSize: 16, color: C.grey });
  txt(s, 'Alur Data Stok Tangki\ndari Sounding hingga SAP', 1.0, 2.1, 11.3, 1.9, { fontSize: 46, bold: true, color: C.ink });
  txt(s, 'Satu kali input di Logsheet, STR dan DPR terbentuk, data SAP disetujui sebelum dikirim', 1.0, 4.2, 11, 0.5, { fontSize: 20, color: C.grey });
  hline(s, 1.0, 5.2, 1.6, C.green, 2);
  txt(s, '[Nama presenter]  ·  [Jabatan / Departemen]', 1.0, 5.45, 9, 0.35, { fontSize: 15, color: C.grey });
  txt(s, '[Tanggal meeting]', 1.0, 5.8, 9, 0.35, { fontSize: 15, color: C.grey });
}

// =====================================================================
// 2. ALUR SAAT INI
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Alur saat ini (tim PPIC)', 'Lima langkah setiap pagi, dan PPIC ada di tengah semuanya');

  const steps = [
    ['07:00  ·  Level sounding & suhu', 'Dari ATG. Sounding manual oleh TF untuk ATG error atau tangki tanpa ATG', 'TF Operator / ATG', 'Data datang lewat WA / form fisik'],
    ['Hitung stok tangki', 'Stok dihitung dari level sounding dan suhu', 'PPIC', 'Effort manual'],
    ['Buat STR + data kualitas', 'Data kualitas diminta dari Lab', 'PPIC, Lab', 'Menunggu dan mengejar Lab; STR tertunda'],
    ['Buat DPR', 'Disusun di Excel', 'PPIC', 'Angka yang sama diketik ulang dari STR ke Excel'],
    ['Input ke SAP', 'Diketik manual', 'PPIC', 'Ketik ulang ketiga kalinya; tidak ada jejak asal angka'],
  ];
  const w = 2.25, step = 2.47, x0 = 0.6;
  hline(s, x0 + 0.23, 2.03, 4 * step, C.line, 1.5);
  steps.forEach((st, i) => {
    const x = x0 + i * step;
    dot(s, i + 1, x, 1.8);
    txt(s, st[0], x, 2.45, w, 0.65, { fontSize: 16, bold: true });
    txt(s, st[1], x, 3.15, w, 1.0, { fontSize: 14 });
    txt(s, st[2], x, 4.2, w, 0.3, { fontSize: 13, italic: true, color: C.grey });
    hline(s, x, 4.7, w - 0.15);
    txt(s, 'Masalah', x, 4.82, w, 0.28, { fontSize: 13, bold: true, color: C.red });
    txt(s, st[3], x, 5.12, w - 0.1, 0.8, { fontSize: 14 });
  });
  takeaway(s, [
    { text: 'Intinya: ', options: { bold: true, color: C.green } },
    { text: 'Data yang sama diketik dua sampai tiga kali, dan setiap langkah menunggu langkah sebelumnya.', options: {} },
  ], 6.05, 0.65);
}

// =====================================================================
// 3. ALUR USULAN
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Alur usulan', 'Data diinput sekali oleh pemiliknya di Logsheet; PPIC mereview dan mengambil dari sana');

  // sources
  rect(s, 0.6, 1.65, 3.0, 2.05, { line: C.ink });
  txt(s, 'TF Operator', 0.8, 1.77, 2.6, 0.3, { fontSize: 17, bold: true, color: C.green });
  txt(s, bullets(['Input level sounding dan suhu di Logsheet', 'Sounding manual untuk ATG error atau tangki tanpa ATG', 'Tangki ber-ATG: data masuk dari gauge'], { gap: 4 }),
    0.8, 2.15, 2.65, 1.5, { fontSize: 13 });
  rect(s, 0.6, 3.95, 3.0, 1.7, { line: C.ink });
  txt(s, 'QC / Lab', 0.8, 4.07, 2.6, 0.3, { fontSize: 17, bold: true, color: C.green });
  txt(s, bullets(['Input data kualitas di Logsheet', 'FFA, LC, DOBI, IV, moisture, dan seterusnya'], { gap: 4 }),
    0.8, 4.45, 2.65, 1.1, { fontSize: 13 });
  arrow(s, 3.65, 2.7, 0.65);
  arrow(s, 3.65, 4.8, 0.65);

  // logsheet
  rect(s, 4.35, 1.65, 3.2, 4.0, { fill: C.green });
  txt(s, 'LOGSHEET +\nStorage Tank Monitor', 4.55, 1.8, 2.8, 0.6, { fontSize: 14, bold: true, color: 'DDEFE8' });
  txt(s, 'Satu sumber data', 4.55, 2.5, 2.8, 0.45, { fontSize: 24, bold: true, color: C.white });
  txt(s, bullets(['Sounding, suhu, dan kualitas di satu tempat', 'Stok (MT) dihitung otomatis dari kalibrasi tangki', 'Koreksi hanya dilakukan di Logsheet', 'Audit trail lengkap -  siapa input dan kapan'], { gap: 7 }),
    4.55, 3.15, 2.8, 2.4, { fontSize: 14, color: C.white });
  arrow(s, 7.6, 3.65, 0.65);

  // ppic + outputs
  rect(s, 8.3, 1.65, 4.43, 1.25, { line: C.ink });
  txt(s, 'PPIC: review dan ambil data', 8.5, 1.77, 4.0, 0.3, { fontSize: 17, bold: true, color: C.green });
  txt(s, 'Memeriksa kelengkapan dan kewajaran angka, lalu mengambil data dari Logsheet (bukan dari pesan).', 8.5, 2.15, 4.05, 0.7, { fontSize: 13 });
  const outs = [
    ['STR', 'Fase 2', 'Digenerate dari Storage Tank Monitor bila data sounding dan kualitas tersedia'],
    ['DPR', 'Fase 3', 'Digenerate dari Logsheet'],
    ['SAP', 'Fase 3', 'Dikirim dari Logsheet setelah review dan approval'],
  ];
  outs.forEach((o, i) => {
    const y = 3.15 + i * 0.84;
    hline(s, 8.3, y, 4.43);
    txt(s, o[0], 8.3, y + 0.05, 1.0, 0.7, { fontSize: 24, bold: true, color: C.green, valign: 'middle' });
    txt(s, o[1], 9.35, y + 0.08, 3.3, 0.25, { fontSize: 12, bold: true, color: C.grey });
    txt(s, o[2], 9.35, y + 0.32, 3.35, 0.5, { fontSize: 13 });
  });
  hline(s, 8.3, 5.67, 4.43);

  takeaway(s, [
    { text: 'Peran PPIC bergeser: ', options: { bold: true, color: C.green } },
    { text: 'dari mengumpulkan dan mengetik ulang data menjadi mereview, analisa, planning dan Menyusun strategi dari data yang diinput operator.', options: {} },
  ], 5.95, 0.75);
}

// =====================================================================
// 4. TIGA FASE
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Tiga fase pelaksanaan', 'Setiap fase berdiri sendiri dan memberi manfaat sebelum fase berikutnya dimulai');

  const ph = [
    ['Fase 1', 'Pindahkan input ke Logsheet', [
      'TF Operator input sounding dan suhu di Logsheet',
      'QC input data kualitas di Logsheet',
      'PPIC mengambil data dari Logsheet, bukan dari pesan',
      'STR, DPR, dan input SAP masih disusun PPIC',
    ], 'Satu sumber data. Tidak ada lagi mengejar data.'],
    ['Fase 2', 'Storage Tank Monitor menghasilkan STR', [
      'Stok tangki dihitung otomatis oleh Storage Tank Monitor dari sounding, suhu, dan kalibrasi',
      'STR terbentuk otomatis bila data sounding dan kualitas sudah ada',
      'Data kualitas yang belum masuk ditandai "pending"',
      'PPIC mereview, koreksi dilakukan di Logsheet',
    ], 'STR siap pagi hari tanpa hitung manual.'],
    ['Fase 3', 'DPR dan SAP dari Logsheet', [
      'DPR digenerate dari data Logsheet',
      'Data ke SAP dikirim dari Logsheet',
      'Pengiriman hanya setelah review dan approval',
      'Angka disetujui oleh level yang sesuai',
    ], 'Input sekali, tanpa ketik ulang ke Excel dan SAP.'],
  ];
  const w = 3.75, step = 4.2;
  ph.forEach((p, i) => {
    const x = 0.6 + i * step;
    if (i > 0) vline(s, x - 0.22, 1.65, 4.9);
    txt(s, p[0], x, 1.65, w, 0.3, { fontSize: 15, bold: true, color: C.green });
    txt(s, p[1], x, 2.0, w, 0.8, { fontSize: 20, bold: true });
    txt(s, bullets(p[2], { gap: 8 }), x, 2.9, w, 2.65, { fontSize: 14 });
    hline(s, x, 5.65, w, C.green, 1.5);
    txt(s, [
      { text: 'Hasil: ', options: { bold: true, color: C.green } },
      { text: p[3], options: {} },
    ], x, 5.78, w, 0.8, { fontSize: 15 });
  });
}

// =====================================================================
// 5. STR: SUMBER DATA
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'STR: dari mana setiap bagian datang', 'Berdasarkan format STR saat ini (F/PPC-004, jam 07.00 WIB, per site)');

  const none = { type: 'none' };
  const bot = (pt, color) => [none, none, { type: 'solid', pt, color }, none];
  const H = (t) => ({ text: t, options: { bold: true, color: C.ink, fontFace: F, fontSize: 14, border: bot(1.5, C.ink) } });
  const cell = (t, o = {}) => ({ text: t, options: Object.assign({ fontFace: F, fontSize: 13.5, color: C.ink, border: bot(0.5, C.line) }, o) });
  const st = (t, color) => cell(t, { bold: true, color });
  const rows = [
    [H('Bagian STR'), H('Isi'), H('Sumber data'), H('Status di Storage Tank')],
    [cell('Level, Suhu, Quantity (MT), Loadable, Space, %UTY', { bold: true }),
      cell('Angka stok per tangki'),
      cell('Sounding dan suhu (ATG atau manual) × kalibrasi tangki atau LogSheet'),
      st('Otomatis ATG / Logsheet', C.green)],
    [cell('Quality', { bold: true }), cell('FFA, LC, DOBI, IV, M&I, M% per tangki'), cell('Logsheet QC'), st('Input QC', C.amber)],
    [cell('Shore Tank, Cargo, Capacity', { bold: true }), cell('Daftar tangki, produk, kapasitas'), cell('Master tangki'), st('Master data', C.grey)],
    [cell('Ringkasan atas: Total Quantity, Capacity, Utility', { bold: true }),
      cell('Total dan %UTY Edible, Non Edible, Solid'), cell('Dihitung dari angka per tangki'), st('Otomatis', C.green)],
    [cell('OIP, Drop Tank, Scan Jet', { bold: true }),
      cell('Quantity yang sedang di pipa / on progress'), cell('Belum jelas: pergerakan minyak atau input manual'), st('Perlu ditentukan', C.red)],
    [cell('Activity dan Remarks', { bold: true }),
      cell('Kegiatan tangki dan catatan'), cell('Input operator atau PPIC'), st('Perlu ditentukan', C.red)],
  ];
  s.addTable(rows, { x: 0.6, y: 1.6, w: 12.13, colW: [3.5, 3.0, 3.6, 2.03], rowH: 0.55, valign: 'middle', margin: [0.04, 0.08, 0.04, 0.0] });

  takeaway(s, [
    { text: 'Catatan: ', options: { bold: true, color: C.amber } },
    { text: 'bagian terbesar STR (angka stok dan kualitas) sudah bisa datang langsung dari Logsheet. Yang tersisa hanya OIP, Drop Tank, Activity, dan Remarks: pemilik inputnya perlu disepakati.', options: {} },
  ], 5.95, 0.8, C.amber);
}

// =====================================================================
// 6. PERUBAHAN PERAN DAN NEXT STEPS
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Perubahan peran dan Next Steps', 'Yang berubah adalah siapa menginput dan siapa mereview');

  const none = { type: 'none' };
  const bot = (pt, color) => [none, none, { type: 'solid', pt, color }, none];
  const H = (t) => ({ text: t, options: { bold: true, color: C.ink, fontFace: F, fontSize: 14, border: bot(1.5, C.ink) } });
  const cell = (t, o = {}) => ({ text: t, options: Object.assign({ fontFace: F, fontSize: 14, color: C.ink, border: bot(0.5, C.line) }, o) });
  const rows = [
    [H('Peran'), H('Sekarang'), H('Usulan')],
    [cell('TF Operator', { bold: true }), cell('Kirim sounding dan suhu ke PPIC'), cell('Input sounding dan suhu langsung di Logsheet')],
    [cell('QC / Lab', { bold: true }), cell('Diminta PPIC saat membuat STR'), cell('Input data kualitas langsung di Logsheet')],
    [cell('PPIC', { bold: true }), cell('Hitung stok, susun STR dan DPR, input SAP'), cell('Review dan approve hasil generate')],
  ];
  s.addTable(rows, { x: 0.6, y: 1.65, w: 7.5, colW: [1.5, 3.0, 3.0], rowH: 0.7, valign: 'middle', margin: [0.04, 0.08, 0.04, 0.0] });

  vline(s, 8.55, 1.65, 4.95);
  txt(s, 'Open Items', 8.85, 1.65, 3.8, 0.35, { fontSize: 18, bold: true, color: C.green });
  txt(s, bullets([
    'Template STR final (F/PPC-004) dan kolom yang wajib',
    'Pemilik input OIP, Drop Tank, Activity, Remarks',
    'Matriks level approval sebelum SAP',
    'Site pilot untuk Fase 1 dan 2: [nama site]',
    'Target tanggal tiap fase: [tanggal]',
  ], { gap: 10 }), 8.85, 2.15, 3.85, 4.2, { fontSize: 15 });

  hline(s, 0.6, 4.95, 7.5, C.green, 1.5);
  txt(s, 'Target jangka panjang', 0.6, 5.1, 7.5, 0.35, { fontSize: 18, bold: true, color: C.green });
  txt(s, bullets([
    'STR dan DPR digenerate dari Logsheet',
    'Data ke SAP dikirim dari Logsheet setelah review dan approval',
  ], { gap: 6 }), 0.6, 5.55, 7.5, 1.1, { fontSize: 15 });
}

// =====================================================================
// 7. SYARAT STR
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Agar STR bisa langsung dari Storage Tank Monitor', 'Syarat data, dan hal yang masih perlu dikerjakan');

  const cols = [
    ['Syarat agar STR terbentuk otomatis', C.green, [
      'Sounding dan suhu setiap tangki sudah ada untuk jam 07.00 (dari ATG atau input manual TF)',
      'Data kualitas sudah diinput QC. Bila belum, STR tetap terbentuk dengan kualitas "pending"',
      'Master tangki, produk, kapasitas, dan kalibrasi lengkap',
      'Tangki yang belum ada sounding tampil sebagai "belum ada sounding", jadi PPIC langsung tahu apa yang kurang',
    ]],
    ['Yang masih perlu dikerjakan', C.amber, [
      'Stok di Storage Tank Monitor harus diambil per tanggal bisnis. Saat ini layar stok menampilkan sounding terakhir',
      'Format STR (F/PPC-004) belum ada di Storage Tank Monitor',
      'Tentukan pemilik input untuk OIP, Drop Tank, Activity, dan Remarks',
      'DPR baru sebagian: baru form inti yang terbaca',
      'Integrasi SAP dan alur approval belum ada',
    ]],
  ];
  cols.forEach((c, i) => {
    const x = 0.6 + i * 6.3;
    txt(s, c[0], x, 1.65, 5.8, 0.4, { fontSize: 19, bold: true, color: c[1] });
    hline(s, x, 2.1, 5.8, c[1], 1.5);
    txt(s, bullets(c[2], { gap: 10 }), x, 2.3, 5.8, 3.4, { fontSize: 15.5 });
  });
  takeaway(s, 'Sebagian besar sudah ada. Yang menentukan adalah disiplin input di Logsheet dan beberapa pekerjaan di Storage Tank Monitor.', 6.0, 0.65);
}

// =====================================================================
// 8. KONTROL SEBELUM SAP
// =====================================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Kontrol sebelum data masuk SAP', 'Otomatis tidak berarti tanpa pengawasan: angka disetujui oleh level yang sesuai');

  const steps = [
    ['Input', 'TF Operator dan QC mengisi Logsheet'],
    ['Verifikasi', 'Pemeriksaan kelengkapan dan kewajaran angka'],
    ['Review PPIC', 'PPIC mereview STR dan DPR hasil generate'],
    ['Approval', 'Disetujui oleh level yang sesuai'],
    ['Kirim ke SAP', 'Data dikirim dari Logsheet, bukan diketik ulang'],
  ];
  const w = 2.25, step = 2.47, x0 = 0.6;
  hline(s, x0 + 0.23, 1.93, 4 * step, C.line, 1.5);
  steps.forEach((st, i) => {
    const x = x0 + i * step;
    dot(s, i + 1, x, 1.7);
    txt(s, st[0], x, 2.35, w, 0.35, { fontSize: 17, bold: true });
    txt(s, st[1], x, 2.75, w, 0.9, { fontSize: 14 });
  });

  rect(s, 0.6, 3.95, 12.13, 0.75, { line: C.amber, lineW: 1.25, dash: 'dash' });
  txt(s, [
    { text: 'Level approval: ', options: { bold: true, color: C.amber } },
    { text: '[ditentukan bersama manajemen dan Accounting]. Diisi setelah matriks approval disepakati.', options: {} },
  ], 0.85, 3.95, 11.6, 0.75, { fontSize: 15, valign: 'middle' });

  const prin = [
    ['Koreksi hanya di Logsheet', 'Sumber tetap satu. Angka yang salah diperbaiki di sana, lalu STR, DPR, dan data SAP ikut terbarui.'],
    ['Ada jejak', 'Tercatat siapa yang mengisi, memeriksa, dan menyetujui, serta kapan.'],
    ['Belum disetujui, belum terkirim', 'SAP hanya menerima angka yang sudah melewati approval.'],
  ];
  prin.forEach((p, i) => {
    const x = 0.6 + i * 4.2;
    hline(s, x, 5.1, 3.75, C.green, 1.5);
    txt(s, p[0], x, 5.22, 3.75, 0.35, { fontSize: 17, bold: true, color: C.green });
    txt(s, p[1], x, 5.62, 3.75, 1.1, { fontSize: 14 });
  });
}

pptx.writeFile({ fileName: 'Alur-Data-Stok-Tangki-STR-SAP-ID.pptx' }).then((f) => console.log('Wrote', f));
