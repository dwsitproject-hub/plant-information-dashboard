/**
 * Builds LogSheet-Rollout-Program.pptx
 * Run:  node build-deck.js
 * Everything is a native PowerPoint object (text, shapes, tables) so it can be edited in PowerPoint.
 * Text in [square brackets] is a placeholder to replace.
 */
const pptxgen = require('pptxgenjs');
const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
pptx.title = 'LogSheet Form Builder Rollout Program';
pptx.company = 'KPN';

const C = {
  dark: '0C242C',
  green: '0F7A55',
  mint: '5BB98C',
  teal: '2A8FA6',
  gold: 'D9A400',
  light: 'F4F8F6',
  line: 'D5E0DC',
  text: '1E2F2C',
  muted: '5E706C',
  white: 'FFFFFF',
  red: 'C0392B',
  grey: 'E5EAE8',
};
const F = 'Segoe UI';
const R = pptx.ShapeType;

// ---------- language ----------
// node build-deck.js        -> English  (LogSheet-Rollout-Program.pptx)
// node build-deck.js id     -> Bahasa   (LogSheet-Rollout-Program-ID.pptx)
const LANG = process.argv[2] === 'id' ? 'id' : 'en';
const DICT = LANG === 'id' ? require('./lang-id') : {};
const tr = (s) => {
  if (typeof s !== 'string' || LANG === 'en') return s;
  const out = Object.prototype.hasOwnProperty.call(DICT, s) ? DICT[s] : s;
  return out.replace(/\bDec\b/g, 'Des');
};
// translate every text and table cell as slides are created
const _addSlide = pptx.addSlide.bind(pptx);
pptx.addSlide = (opts) => {
  const slide = _addSlide(opts);
  const addText = slide.addText.bind(slide);
  slide.addText = (t, o) => addText(Array.isArray(t) ? t.map((run) => Object.assign({}, run, { text: tr(run.text) })) : tr(t), o);
  const addTable = slide.addTable.bind(slide);
  slide.addTable = (rows, o) => addTable(rows.map((r) => r.map((c) => Object.assign({}, c, { text: tr(c.text) }))), o);
  return slide;
};

// ---------- masters ----------
pptx.defineSlideMaster({
  title: 'CONTENT',
  background: { color: C.white },
  objects: [
    { rect: { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: C.green } } },
    { rect: { x: 0, y: 0, w: 2.2, h: 0.12, fill: { color: C.gold } } },
    { line: { x: 0.6, y: 7.0, w: 12.13, h: 0, line: { color: C.line, width: 0.75 } } },
    {
      text: {
        text: tr('KPN  |  LogSheet Form Builder Rollout Program'),
        options: { x: 0.6, y: 7.05, w: 7, h: 0.3, fontFace: F, fontSize: 9, color: C.muted },
      },
    },
  ],
  slideNumber: { x: 12.2, y: 7.05, w: 0.5, h: 0.3, fontFace: F, fontSize: 9, color: C.muted, align: 'right' },
});
pptx.defineSlideMaster({ title: 'COVER', background: { color: C.dark } });

// ---------- helpers ----------
function title(slide, t, sub) {
  slide.addText(t, { x: 0.6, y: 0.35, w: 12.1, h: 0.6, fontFace: F, fontSize: 28, bold: true, color: C.dark, margin: 0 });
  if (sub)
    slide.addText(sub, { x: 0.6, y: 0.95, w: 12.1, h: 0.4, fontFace: F, fontSize: 14, color: C.muted, margin: 0 });
}
function box(slide, x, y, w, h, fill, opts = {}) {
  slide.addShape(opts.round ? R.roundRect : R.rect, {
    x, y, w, h,
    fill: { color: fill },
    line: opts.line ? { color: opts.line, width: opts.lineW || 1, dashType: opts.dash } : { type: 'none' },
    rectRadius: opts.round ? opts.radius || 0.1 : undefined,
    shadow: opts.shadow ? { type: 'outer', color: '000000', opacity: 0.12, blur: 6, offset: 2, angle: 90 } : undefined,
  });
}
function txt(slide, t, x, y, w, h, o = {}) {
  slide.addText(t, Object.assign({ x, y, w, h, fontFace: F, fontSize: 12, color: C.text, valign: 'top', margin: 0 }, o));
}
function bullets(items, o = {}) {
  return items.map((t, i) => ({
    text: t,
    options: Object.assign({ bullet: { indent: 14 }, breakLine: i < items.length - 1, paraSpaceAfter: 5 }, o),
  }));
}
const dlabel = (n) => (n === 0 ? '30 Nov' : `${n} Dec`);

// =====================================================
// 1. COVER
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'COVER' });
  // decorative shapes
  s.addShape(R.ellipse, { x: 8.6, y: -1.6, w: 7.2, h: 7.2, fill: { color: C.green, transparency: 55 }, line: { type: 'none' } });
  s.addShape(R.ellipse, { x: 10.4, y: 3.6, w: 5.6, h: 5.6, fill: { color: C.mint, transparency: 75 }, line: { type: 'none' } });
  s.addShape(R.ellipse, { x: 7.4, y: 4.9, w: 2.6, h: 2.6, fill: { color: C.gold, transparency: 70 }, line: { type: 'none' } });
  s.addShape(R.rect, { x: 0, y: 0, w: 0.35, h: 7.5, fill: { color: C.gold }, line: { type: 'none' } });

  // logo placeholder
  s.addShape(R.roundRect, {
    x: 0.9, y: 0.7, w: 2.2, h: 0.8, rectRadius: 0.08,
    fill: { color: C.dark }, line: { color: C.white, width: 1, dashType: 'dash' },
  });
  txt(s, '[ KPN LOGO ]', 0.9, 0.7, 2.2, 0.8, { align: 'center', valign: 'middle', color: C.white, fontSize: 12, bold: true });

  txt(s, 'PLANT INFORMATION DASHBOARD  ·  PROGRAM KICK-OFF', 0.9, 2.2, 8, 0.4, { color: C.gold, fontSize: 13, bold: true, charSpacing: 3 });
  txt(s, 'LogSheet Form Builder\nRollout Program', 0.9, 2.65, 8.5, 1.9, { fontSize: 46, bold: true, color: C.white });
  txt(s, 'Bringing Tank Farm and QC logsheets to 10 sites', 0.9, 4.6, 8, 0.5, { fontSize: 18, color: 'CFE3DB' });

  s.addShape(R.rect, { x: 0.9, y: 5.4, w: 0.9, h: 0.05, fill: { color: C.gold }, line: { type: 'none' } });
  txt(s, '30 Nov – 30 Dec 2026', 0.9, 5.6, 6, 0.4, { fontSize: 16, bold: true, color: C.white });
  txt(s, '[Presenter name]  ·  [Title / Department]', 0.9, 6.05, 7, 0.35, { fontSize: 12, color: 'CFE3DB' });
  txt(s, '[Meeting date]', 0.9, 6.4, 7, 0.35, { fontSize: 12, color: 'CFE3DB' });
}

// =====================================================
// 2. OBJECTIVE & SCOPE
// =====================================================
const SITES = ['Bontang', 'Tj Pura', 'Tj Morawa', 'Dumai', 'Belawan', 'Batam', 'Palembang', 'Tangerang', 'Malay – TPG', 'Malay – GLM'];
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Objective and scope', 'Every site ready to run Tank Farm and QC logsheets on the LogSheet application');

  txt(s, 'WHY THIS PROGRAM', 0.6, 1.6, 6, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  s.addText(
    bullets([
      'The LogSheet Form Builder application is the source of the data shown on the Plant Information Dashboard.',
      'More sites logging on the application means a more complete, current picture across plants.',
      'Each site needs three things in place: people (PICs), skills (training) and infrastructure (devices and access points).',
    ]),
    { x: 0.6, y: 1.95, w: 6.2, h: 2.4, fontFace: F, fontSize: 14, color: C.text, valign: 'top', margin: 0 }
  );

  // stat cards
  const stats = [
    ['10', 'sites'],
    ['9', 'workstreams'],
    ['30', 'days'],
    ['3', 'PIC roles per site'],
  ];
  stats.forEach((st, i) => {
    const x = 0.6 + i * 1.58;
    box(s, x, 4.3, 1.45, 1.55, C.light, { round: true, line: C.line });
    txt(s, st[0], x, 4.45, 1.45, 0.7, { fontSize: 36, bold: true, color: C.green, align: 'center' });
    txt(s, st[1], x + 0.1, 5.2, 1.25, 0.55, { fontSize: 11, color: C.muted, align: 'center' });
  });

  // sites
  txt(s, 'SITES IN SCOPE', 7.4, 1.6, 5, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  SITES.forEach((name, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 7.4 + col * 2.7;
    const y = 1.95 + row * 0.88;
    box(s, x, y, 2.55, 0.72, C.white, { round: true, line: C.line, shadow: true });
    box(s, x, y, 0.09, 0.72, i % 2 === 0 ? C.green : C.gold);
    txt(s, name, x + 0.25, y, 2.2, 0.72, { fontSize: 14, bold: true, color: C.dark, valign: 'middle' });
  });
}

// =====================================================
// 3. PROGRAM AT A GLANCE
// =====================================================
const PH = {
  mobilize: C.green,
  enable: C.teal,
  infra: C.gold,
  govern: C.dark,
  adopt: C.mint,
};
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Program at a glance', 'Nine workstreams in five phases');

  const cards = [
    ['MOBILIZE', PH.mobilize, ['1  Introduce LogSheet Builder to each site', '2  Assign PICs: Tank Farm, QC and IT Site']],
    ['ENABLE', PH.enable, ['3  PICs attend the LogSheet Form Builder training (online, by IT ERP Digitalization Team)']],
    ['INFRASTRUCTURE', PH.infra, ['4  Understand device and access point requirements', '5  Drive sites to raise Purchase Requests for tablets and access points', '6  Align access point timeline with IT Site PICs']],
    ['GOVERN', PH.govern, ['7  Share the overall plan and timeline with every site', '8  Hold a weekly checkpoint to monitor progress']],
    ['ADOPT', PH.adopt, ['9  Support Tank Farm and QC to use the logsheet properly']],
  ];
  const w = 2.27;
  cards.forEach((c, i) => {
    const x = 0.6 + i * (w + 0.195);
    box(s, x, 1.6, w, 3.3, C.light, { round: true, line: C.line, radius: 0.08 });
    box(s, x, 1.6, w, 0.6, c[1], { round: true, radius: 0.08 });
    box(s, x, 1.9, w, 0.3, c[1]); // square off the header's bottom corners
    txt(s, c[0], x, 1.6, w, 0.6, { fontSize: 13, bold: true, color: c[1] === C.gold || c[1] === C.mint ? C.dark : C.white, align: 'center', valign: 'middle', charSpacing: 2 });
    s.addText(
      c[2].map((t, k) => ({ text: t, options: { breakLine: k < c[2].length - 1, paraSpaceAfter: 10 } })),
      { x: x + 0.18, y: 2.4, w: w - 0.36, h: 2.4, fontFace: F, fontSize: 12.5, color: C.text, valign: 'top', margin: 0 }
    );
  });

  // critical path
  txt(s, 'CRITICAL PATH', 0.6, 5.25, 4, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const steps = ['Requirements understood', 'PR submitted by 16 Dec', 'Access point ready by 23 Dec', 'Logsheet in daily use by 30 Dec'];
  steps.forEach((t, i) => {
    const x = 0.6 + i * 3.06;
    s.addShape(R.chevron, { x, y: 5.65, w: 3.0, h: 0.8, fill: { color: i === 3 ? C.green : C.dark }, line: { type: 'none' } });
    txt(s, t, x + 0.5, 5.65, 2.0, 0.8, { fontSize: 11, bold: true, color: C.white, align: 'center', valign: 'middle' });
  });
}

// =====================================================
// 4. ROADMAP (GANTT)
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Roadmap: 30 Nov – 30 Dec', 'Proposed phasing. Bars are shapes, so move or resize them when dates are confirmed.');

  const x0 = 4.4;
  const tw = 8.3;
  const dw = tw / 31; // 31 days, offset 0 = 30 Nov, offset n = n Dec
  const top = 1.55;
  const rowH = 0.42;

  // week header
  const weeks = [
    [0, 6, 'Wk 1  ·  30 Nov'],
    [7, 13, 'Wk 2  ·  7 Dec'],
    [14, 20, 'Wk 3  ·  14 Dec'],
    [21, 27, 'Wk 4  ·  21 Dec'],
    [28, 30, 'Wk 5'],
  ];
  weeks.forEach((wk, i) => {
    const x = x0 + wk[0] * dw;
    const w = (wk[1] - wk[0] + 1) * dw;
    box(s, x, top, w - 0.03, 0.36, i % 2 === 0 ? C.dark : C.green);
    txt(s, wk[2], x, top, w - 0.03, 0.36, { fontSize: wk[1] - wk[0] < 4 ? 8 : 10, bold: true, color: C.white, align: 'center', valign: 'middle' });
  });

  const rows = [
    ['1  Introduce to sites', 0, 2, PH.mobilize],
    ['2  Assign PICs', 0, 4, PH.mobilize],
    ['3  Form Builder training (online)', 7, 11, PH.enable],
    ['4  Device and AP requirements', 2, 11, PH.infra],
    ['5  Raise Purchase Requests', 9, 16, PH.infra],
    ['6  AP timeline with IT Site', 7, 23, PH.infra],
    ['7  Share plan and timeline', 0, 3, PH.govern],
    ['8  Weekly checkpoints  (◆)', 0, 30, PH.govern, true],
    ['9  Support Tank Farm and QC usage', 14, 30, PH.adopt],
  ];
  const gy = top + 0.45;
  const gEnd = gy + rows.length * rowH;
  // row backgrounds first, then milestone lines, so bars and labels sit on top
  rows.forEach((r, i) => {
    if (i % 2 === 0) box(s, 0.6, gy + i * rowH, 12.1, rowH, C.light);
  });
  [
    [16, C.red],
    [23, C.red],
    [30, C.dark],
  ].forEach((m) => {
    const x = x0 + m[0] * dw + dw / 2;
    s.addShape(R.line, { x, y: top + 0.38, w: 0, h: gEnd - top - 0.38, line: { color: m[1], width: 1.5, dashType: 'dash' } });
  });
  rows.forEach((r, i) => {
    const y = gy + i * rowH;
    txt(s, r[0], 0.75, y, 3.6, rowH, { fontSize: 11, color: C.text, valign: 'middle', bold: true });
    const bx = x0 + r[1] * dw;
    const bw = (r[2] - r[1] + 1) * dw;
    if (r[4]) {
      box(s, bx, y + rowH / 2 - 0.03, bw, 0.06, C.line);
      [4, 11, 18, 25, 30].forEach((d) => {
        s.addShape(R.diamond, { x: x0 + d * dw + dw / 2 - 0.12, y: y + rowH / 2 - 0.12, w: 0.24, h: 0.24, fill: { color: C.dark }, line: { color: C.white, width: 1 } });
      });
    } else {
      box(s, bx, y + 0.09, bw, rowH - 0.18, r[3], { round: true, radius: 0.06 });
      const label = `${dlabel(r[1])} – ${dlabel(r[2])}`;
      const dark = r[3] === C.gold || r[3] === C.mint;
      if (bw >= 1.7) txt(s, label, bx, y + 0.09, bw, rowH - 0.18, { fontSize: 9, bold: true, color: dark ? C.dark : C.white, align: 'center', valign: 'middle' });
      else txt(s, label, bx + bw + 0.08, y, 1.6, rowH, { fontSize: 9, color: C.muted, valign: 'middle' });
    }
  });

  // key dates chips
  const chips = [
    ['30 Nov', 'Program start', C.green],
    ['16 Dec', 'PR submission deadline (2 weeks before end)', C.red],
    ['23 Dec', 'Access point ready (1 week before end)', C.red],
    ['30 Dec', 'Program end', C.dark],
  ];
  chips.forEach((c, i) => {
    const x = 0.6 + i * 3.06;
    box(s, x, 6.0, 2.95, 0.8, C.white, { round: true, line: c[2], lineW: 1.5 });
    txt(s, c[0], x + 0.15, 6.0, 0.95, 0.8, { fontSize: 16, bold: true, color: c[2], valign: 'middle' });
    txt(s, c[1], x + 1.05, 6.0, 1.82, 0.8, { fontSize: 9.5, color: C.text, valign: 'middle' });
  });
}

// =====================================================
// 5. ROLES
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Roles and responsibilities', 'Three PICs per site, supported by a central program team');

  txt(s, 'AT EACH SITE  (×10)', 0.6, 1.55, 6, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const pics = [
    ['Tank Farm PIC', C.green, ['Owns Tank Farm logsheet entry', 'Defines device needs for field rounds', 'Attends training, coaches operators']],
    ['QC PIC', C.teal, ['Owns QC / lab logsheet entry', 'Defines device needs for the lab', 'Attends training, coaches analysts']],
    ['IT Site PIC', C.gold, ['Owns access point readiness', 'Sets up and supports devices', 'Shares the AP implementation timeline']],
  ];
  pics.forEach((p, i) => {
    const x = 0.6 + i * 4.1;
    box(s, x, 1.9, 3.95, 2.1, C.light, { round: true, line: C.line, radius: 0.08 });
    box(s, x, 1.9, 3.95, 0.55, p[1], { round: true, radius: 0.08 });
    box(s, x, 2.2, 3.95, 0.25, p[1]);
    txt(s, p[0], x + 0.2, 1.9, 3.6, 0.55, { fontSize: 15, bold: true, color: p[1] === C.gold ? C.dark : C.white, valign: 'middle' });
    s.addText(bullets(p[2]), { x: x + 0.2, y: 2.65, w: 3.6, h: 1.6, fontFace: F, fontSize: 12.5, color: C.text, valign: 'top', margin: 0 });
  });

  txt(s, 'CENTRAL TEAM', 0.6, 4.3, 6, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const central = [
    ['Program Lead', '[Name]', 'Runs the program, the weekly checkpoint and the tracker. Escalates blockers.'],
    ['IT ERP Digitalization Team', '[Names]', 'Facilitates the online training and supports Form Builder and logsheet usage.'],
    ['Site Sponsor', '[Name, e.g. Site Manager]', 'Approves Purchase Requests and removes site-level blockers.'],
  ];
  central.forEach((c, i) => {
    const x = 0.6 + i * 4.1;
    box(s, x, 4.65, 3.95, 1.8, C.white, { round: true, line: C.line, shadow: true, radius: 0.08 });
    box(s, x, 4.65, 0.09, 1.8, C.dark);
    txt(s, c[0], x + 0.3, 4.75, 3.5, 0.35, { fontSize: 14, bold: true, color: C.dark });
    txt(s, c[1], x + 0.3, 5.1, 3.5, 0.3, { fontSize: 12, bold: true, color: C.green });
    txt(s, c[2], x + 0.3, 5.45, 3.5, 0.95, { fontSize: 11.5, color: C.muted });
  });
}

// =====================================================
// 6. PIC REGISTER
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'PIC register', 'Names to be confirmed by each site. Update this table as PICs are assigned.');
  const hdr = ['Site', 'Tank Farm PIC', 'QC PIC', 'IT Site PIC', 'Training date'].map((t) => ({
    text: t,
    options: { bold: true, color: C.white, fill: { color: C.dark }, fontSize: 12, valign: 'middle' },
  }));
  const body = SITES.map((n, i) =>
    [
      { text: n, options: { bold: true, color: C.dark } },
      { text: '[Name]', options: { color: C.muted } },
      { text: '[Name]', options: { color: C.muted } },
      { text: '[Name]', options: { color: C.muted } },
      { text: '[dd Mmm]', options: { color: C.muted } },
    ].map((c) => ({ text: c.text, options: Object.assign({ fontSize: 12, valign: 'middle', fill: { color: i % 2 === 0 ? C.light : C.white } }, c.options) }))
  );
  s.addTable([hdr, ...body], {
    x: 0.6, y: 1.55, w: 12.13,
    colW: [2.4, 2.5, 2.5, 2.5, 2.23],
    rowH: 0.43,
    fontFace: F,
    border: { type: 'solid', color: C.line, pt: 0.75 },
    margin: [0, 0.12, 0, 0.12],
  });
}

// =====================================================
// 7. TRAINING
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'LogSheet Form Builder training', 'Online sessions facilitated by the IT ERP Digitalization Team');

  // left facts
  const facts = [
    ['Format', 'Online'],
    ['Facilitator', 'IT ERP Digitalization Team'],
    ['Audience', 'Tank Farm, QC and IT Site PICs from all 10 sites'],
    ['Proposed window', '7 – 11 Dec  [confirm]'],
    ['Platform', '[Teams / Zoom link]'],
    ['Duration', '[e.g. 2 × 90 min]'],
  ];
  box(s, 0.6, 1.6, 4.9, 5.1, C.light, { round: true, line: C.line, radius: 0.08 });
  txt(s, 'SESSION DETAILS', 0.85, 1.8, 4, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  facts.forEach((f, i) => {
    const y = 2.25 + i * 0.7;
    txt(s, f[0], 0.85, y, 1.5, 0.6, { fontSize: 11, color: C.muted, bold: true });
    txt(s, f[1], 2.35, y, 3.0, 0.6, { fontSize: 12.5, color: C.dark });
    if (i < facts.length - 1) s.addShape(R.line, { x: 0.85, y: y + 0.6, w: 4.4, h: 0, line: { color: C.line, width: 0.75 } });
  });

  // right agenda
  txt(s, 'PROPOSED AGENDA  (to be confirmed with the ERP team)', 5.9, 1.6, 6.8, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const mods = [
    ['LogSheet application overview', 'How logsheet data feeds the Plant Information Dashboard'],
    ['Form Builder', 'Build and maintain logsheet forms'],
    ['Daily use: Tank Farm', 'Entering Tank Farm logsheets correctly'],
    ['Daily use: QC', 'Entering QC logsheets correctly'],
    ['Hands-on and Q&A', 'Practice on the device each site plans to use'],
  ];
  mods.forEach((m, i) => {
    const y = 2.0 + i * 0.95;
    box(s, 5.9, y, 6.83, 0.82, C.white, { round: true, line: C.line, shadow: true, radius: 0.08 });
    s.addShape(R.ellipse, { x: 6.1, y: y + 0.16, w: 0.5, h: 0.5, fill: { color: i % 2 === 0 ? C.green : C.teal }, line: { type: 'none' } });
    txt(s, String(i + 1), 6.1, y + 0.16, 0.5, 0.5, { fontSize: 15, bold: true, color: C.white, align: 'center', valign: 'middle' });
    txt(s, m[0], 6.85, y + 0.1, 4.6, 0.32, { fontSize: 14, bold: true, color: C.dark });
    txt(s, m[1], 6.85, y + 0.43, 4.6, 0.32, { fontSize: 11, color: C.muted });
    txt(s, '[xx min]', 11.7, y, 0.9, 0.82, { fontSize: 11, color: C.muted, align: 'right', valign: 'middle' });
  });
}

// =====================================================
// 8. DEVICES & ACCESS POINTS
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Devices and access points', 'No standard model: each site defines its needs, then raises its own Purchase Request');

  // device track
  txt(s, 'DEVICE TRACK  (tablets)', 0.6, 1.5, 6, 0.28, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const d = [
    ['Gather requirements', 'to 11 Dec'],
    ['Site validates', 'to 11 Dec'],
    ['Raise PR', 'by 16 Dec'],
    ['Procure and deliver', '[date TBC]'],
    ['Set up and go live', '[date TBC]'],
  ];
  d.forEach((t, i) => {
    const x = 0.6 + i * 2.45;
    s.addShape(R.chevron, { x, y: 1.82, w: 2.4, h: 0.75, fill: { color: i === 2 ? C.red : C.green }, line: { type: 'none' } });
    txt(s, t[0], x + 0.35, 1.84, 1.75, 0.4, { fontSize: 10.5, bold: true, color: C.white, align: 'center', valign: 'middle' });
    txt(s, t[1], x + 0.35, 2.2, 1.75, 0.3, { fontSize: 9.5, color: 'E8F3EE', align: 'center', valign: 'top' });
  });

  // AP track
  txt(s, 'ACCESS POINT TRACK  (IT Site)', 0.6, 2.8, 6, 0.28, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const a = [
    ['Assess coverage', 'to 11 Dec'],
    ['Confirm timeline', 'to 18 Dec'],
    ['Implement', 'to 23 Dec'],
    ['Access point ready', 'by 23 Dec'],
  ];
  a.forEach((t, i) => {
    const x = 0.6 + i * 2.45;
    s.addShape(R.chevron, { x, y: 3.12, w: 2.4, h: 0.75, fill: { color: i === 3 ? C.red : C.teal }, line: { type: 'none' } });
    txt(s, t[0], x + 0.35, 3.14, 1.75, 0.4, { fontSize: 10.5, bold: true, color: C.white, align: 'center', valign: 'middle' });
    txt(s, t[1], x + 0.35, 3.5, 1.75, 0.3, { fontSize: 9.5, color: 'E8F3EE', align: 'center', valign: 'top' });
  });

  // checklists
  const panels = [
    [
      'Device requirement checklist (per site)',
      C.green,
      [
        'Number of tablets: Tank Farm and QC lab',
        'Where they are used: field, control room, lab',
        'Environment: rugged, weatherproof, hazardous-area rating if needed',
        'Model and spec chosen by the site (minimum spec: [TBC])',
        'Accessories: case, charger, mount',
        'Budget owner and PR owner',
      ],
    ],
    [
      'Access point checklist (per site)',
      C.teal,
      [
        'Current Wi-Fi coverage in tank farm and lab',
        'Number and location of access points needed',
        'Power and cabling readiness',
        'Implementation timeline from IT Site PIC',
        'Dependencies: vendor, network team, approvals',
        'Target ready date: 23 Dec',
      ],
    ],
  ];
  panels.forEach((p, i) => {
    const x = 0.6 + i * 6.15;
    box(s, x, 4.15, 5.98, 2.7, C.light, { round: true, line: C.line, radius: 0.08 });
    box(s, x, 4.15, 0.09, 2.7, p[1]);
    txt(s, p[0], x + 0.3, 4.2, 5.5, 0.35, { fontSize: 13, bold: true, color: C.dark });
    s.addText(bullets(p[2], { fontSize: 12 }), { x: x + 0.3, y: 4.65, w: 5.5, h: 2.1, fontFace: F, fontSize: 12, color: C.text, valign: 'top', margin: 0 });
  });
}

// =====================================================
// 9. GOVERNANCE
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Governance: weekly checkpoint', 'One recurring checkpoint keeps ten sites moving at the same pace');

  box(s, 0.6, 1.6, 4.6, 5.15, C.dark, { round: true, radius: 0.08 });
  txt(s, 'CADENCE', 0.9, 1.85, 4, 0.3, { fontSize: 11, bold: true, color: C.gold, charSpacing: 2 });
  txt(s, 'Weekly', 0.9, 2.15, 4, 0.7, { fontSize: 34, bold: true, color: C.white });
  txt(s, '[Day]  ·  [Time]  ·  [Meeting link]', 0.9, 2.9, 4, 0.35, { fontSize: 12, color: 'CFE3DB' });
  txt(s, 'ATTENDEES', 0.9, 3.5, 4, 0.3, { fontSize: 11, bold: true, color: C.gold, charSpacing: 2 });
  s.addText(bullets(['Program Lead', 'IT ERP Digitalization Team', 'Site PICs: Tank Farm, QC, IT Site', 'Site Sponsors (as needed)'], { color: C.white }), {
    x: 0.9, y: 3.85, w: 4.0, h: 1.4, fontFace: F, fontSize: 12, color: C.white, valign: 'top', margin: 0,
  });
  txt(s, 'AGENDA  (30 min)', 0.9, 5.4, 4, 0.3, { fontSize: 11, bold: true, color: C.gold, charSpacing: 2 });
  txt(s, 'Tracker review  →  blockers  →  decisions  →  next week actions', 0.9, 5.75, 3.9, 0.8, { fontSize: 12, color: C.white });

  // checkpoint timeline
  txt(s, 'CHECKPOINT FOCUS', 5.6, 1.6, 6, 0.3, { fontSize: 11, bold: true, color: C.green, charSpacing: 2 });
  const cps = [
    ['4 Dec', 'Checkpoint 1', 'Plan shared with all sites. PICs assigned.'],
    ['11 Dec', 'Checkpoint 2', 'Training done. Device and AP requirements received.'],
    ['18 Dec', 'Checkpoint 3', 'PRs submitted (deadline 16 Dec). AP timelines confirmed.'],
    ['24 Dec', 'Checkpoint 4', 'Access points ready (target 23 Dec). Usage support. Adjust for the 25 Dec holiday.'],
    ['30 Dec', 'Close-out', 'Final status per site. Open items and handover.'],
  ];
  s.addShape(R.line, { x: 6.07, y: 2.2, w: 0, h: 4.2, line: { color: C.line, width: 2 } });
  cps.forEach((c, i) => {
    const y = 2.0 + i * 0.95;
    s.addShape(R.ellipse, { x: 5.82, y: y + 0.18, w: 0.5, h: 0.5, fill: { color: i === 4 ? C.green : C.gold }, line: { color: C.white, width: 2 } });
    txt(s, c[0], 6.6, y + 0.02, 1.2, 0.35, { fontSize: 15, bold: true, color: C.dark });
    txt(s, c[1], 6.6, y + 0.4, 1.4, 0.3, { fontSize: 10, color: C.muted });
    box(s, 8.0, y, 4.73, 0.8, C.light, { round: true, line: C.line, radius: 0.06 });
    txt(s, c[2], 8.2, y, 4.4, 0.8, { fontSize: 11.5, color: C.text, valign: 'middle' });
  });
}

// =====================================================
// 10. SITE TRACKER
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Site progress tracker', 'Update before each weekly checkpoint. Change the cell text and fill colour to show status.');

  const ST = {
    ns: ['Not started', C.grey, C.muted],
    ok: ['On track', 'CDEBDD', '0B5E41'],
    risk: ['At risk', 'FBE3B5', '8A5A00'],
    done: ['Done', C.green, C.white],
    late: ['Delayed', 'F6CFC9', '9B2C20'],
  };
  const cols = ['Site', 'PICs assigned', 'Training', 'Requirements', 'PR raised', 'Access point', 'Logsheet usage', 'Overall', 'Notes'];
  const hdr = cols.map((t) => ({ text: t, options: { bold: true, color: C.white, fill: { color: C.dark }, fontSize: 10.5, valign: 'middle', align: t === 'Site' || t === 'Notes' ? 'left' : 'center' } }));
  const body = SITES.map((n) => {
    const row = [{ text: n, options: { bold: true, color: C.dark, fontSize: 11, fill: { color: C.white }, valign: 'middle' } }];
    for (let k = 0; k < 7; k++) {
      const st = ST.ns;
      row.push({ text: st[0], options: { fill: { color: st[1] }, color: st[2], fontSize: 9, align: 'center', valign: 'middle', bold: true } });
    }
    row.push({ text: '[Add note]', options: { color: C.muted, fontSize: 9, fill: { color: C.white }, valign: 'middle' } });
    return row;
  });
  s.addTable([hdr, ...body], {
    x: 0.6, y: 1.5, w: 12.13,
    colW: [1.55, 1.2, 1.2, 1.3, 1.2, 1.2, 1.35, 1.2, 1.93],
    rowH: 0.42,
    fontFace: F,
    border: { type: 'solid', color: 'FFFFFF', pt: 2 },
    margin: [0, 0.08, 0, 0.08],
  });

  // legend
  let lx = 0.6;
  txt(s, 'Legend', lx, 6.4, 0.7, 0.3, { fontSize: 10, bold: true, color: C.muted, valign: 'middle' });
  lx += 0.75;
  Object.values(ST).forEach((v) => {
    box(s, lx, 6.43, 1.15, 0.26, v[1], { round: true, radius: 0.05 });
    txt(s, v[0], lx, 6.43, 1.15, 0.26, { fontSize: 9, bold: true, color: v[2], align: 'center', valign: 'middle' });
    lx += 1.28;
  });
  txt(s, 'Last updated: [dd Mmm yyyy]', 9.3, 6.4, 3.4, 0.3, { fontSize: 10, color: C.muted, align: 'right', valign: 'middle' });
}

// =====================================================
// 11. RISKS & ASKS
// =====================================================
{
  const s = pptx.addSlide({ masterName: 'CONTENT' });
  title(s, 'Risks and support needed', 'What could slow the program, and what we need from site leadership');

  const hdr = ['Risk', 'Mitigation', 'Owner'].map((t) => ({ text: t, options: { bold: true, color: C.white, fill: { color: C.dark }, fontSize: 11, valign: 'middle' } }));
  const risks = [
    ['Devices ordered on 16 Dec may not arrive by 30 Dec', 'Agree procurement lead time and approval SLA now. Use existing devices as an interim option.', '[Owner]'],
    ['Access point work depends on site network and vendors', 'Engage IT Site PICs from week 1. Confirm timelines by 18 Dec.', '[Owner]'],
    ['PICs not assigned or not available', 'Escalate to the Site Sponsor after the 4 Dec checkpoint.', '[Owner]'],
    ['Device needs in tank farm areas unclear (e.g. rugged, hazardous-area rating)', 'Capture environment needs in the requirement checklist early.', '[Owner]'],
    ['Year-end holidays reduce availability', 'Plan checkpoints and deliveries around 24–25 Dec and 31 Dec.', '[Owner]'],
    ['Teams slip back to old ways of logging', 'Hands-on support in the first weeks. Name a champion per site.', '[Owner]'],
  ];
  const body = risks.map((r, i) =>
    r.map((c, k) => ({ text: c, options: { fontSize: 10.5, valign: 'middle', bold: k === 0, color: k === 2 ? C.muted : C.text, fill: { color: i % 2 === 0 ? C.light : C.white } } }))
  );
  s.addTable([hdr, ...body], {
    x: 0.6, y: 1.55, w: 8.1,
    colW: [3.1, 3.9, 1.1],
    rowH: [0.38, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8],
    fontFace: F,
    border: { type: 'solid', color: C.line, pt: 0.75 },
    margin: [0, 0.1, 0, 0.1],
  });

  // asks
  box(s, 9.05, 1.55, 3.68, 5.2, C.dark, { round: true, radius: 0.08 });
  txt(s, 'SUPPORT NEEDED', 9.35, 1.8, 3.2, 0.3, { fontSize: 11, bold: true, color: C.gold, charSpacing: 2 });
  const asks = [
    ['Name the three PICs', 'Tank Farm, QC and IT Site, by 4 Dec'],
    ['Protect training time', 'PICs join the online sessions'],
    ['Approve PRs quickly', 'Submission deadline: 16 Dec'],
    ['Back the IT Site PIC', 'Access point ready by 23 Dec'],
  ];
  asks.forEach((a, i) => {
    const y = 2.25 + i * 1.1;
    s.addShape(R.ellipse, { x: 9.35, y: y + 0.05, w: 0.38, h: 0.38, fill: { color: C.gold }, line: { type: 'none' } });
    txt(s, String(i + 1), 9.35, y + 0.05, 0.38, 0.38, { fontSize: 12, bold: true, color: C.dark, align: 'center', valign: 'middle' });
    txt(s, a[0], 9.9, y, 2.7, 0.35, { fontSize: 13, bold: true, color: C.white });
    txt(s, a[1], 9.9, y + 0.36, 2.7, 0.55, { fontSize: 10.5, color: 'CFE3DB' });
  });
}

pptx.writeFile({ fileName: LANG === 'id' ? 'LogSheet-Rollout-Program-ID.pptx' : 'LogSheet-Rollout-Program.pptx' }).then((f) => console.log('Wrote', f));
