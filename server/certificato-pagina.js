/* Pagina di certificato del documento finale (V6 Sign): lo stesso layout del
 * certificato che il firmatario vede nella sua copia (logo, intestazione navy,
 * sezioni numerate, catena di hash, QR di verifica, nota giuridica), disegnato
 * sul PDF con pdf-lib. Un solo disegno per due percorsi di assemblaggio:
 * server.js (inline) e pdf-assemblaggio-worker.js (pool worker).
 * Gli hash (genesis, catena eventi, radice) usano le stesse formule di prima:
 * stessi input, stessi valori, catena invariata rispetto ai certificati gia'
 * emessi. Tutto il disegno e' best-effort: chi chiama gestisce gli errori. */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const W = 595.28, H = 841.89, M = 48;

let logoCache; /* undefined = non ancora letto, false = non disponibile */

function logoV6Sign() {
  if (logoCache !== undefined) return logoCache;
  try {
    logoCache = fs.readFileSync(path.join(__dirname, 'assets', 'logo_v6sign.png'));
  } catch (_) {
    logoCache = false;
  }
  return logoCache;
}

/* QR Code Generator (la stessa libreria che il firmatario carica dal client,
 * gia' nel repository): best-effort, senza il QR restano le istruzioni testuali. */
function qrcodeLib() {
  try { return require('../qrcode-generator'); } catch (_) { return null; }
}

function drawQrOnPage(page, qr, x, yTop, size, color) {
  const count = qr.getModuleCount();
  const cell = size / count;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (!qr.isDark(r, c)) continue;
      page.drawRectangle({ x: x + c * cell, y: yTop - (r + 1) * cell, width: cell, height: cell, color });
    }
  }
}

/* Payload del QR di verifica: numero certificato + hash radice, un payload
 * diverso per ogni certificato (cid casuale e radice legata al documento).
 * Esportati per il test: il disegno usa queste stesse funzioni, cosi' il
 * test puo' rigenerare la matrice attesa e confrontarla con quella disegnata
 * nel PDF (il QR non e' decorativo: contiene davvero cid e radice). */
function qrPayloadFirma(cid, root) {
  return 'V6SIGN|' + cid + '|' + root;
}
function qrPayloadDeposito(cid, root) {
  return 'V6SIGN-DEP|' + cid + '|' + root;
}
/* Con l'URL pubblico del servizio (V6_PUBLIC_URL / RENDER_EXTERNAL_URL) il QR
 * porta direttamente alla pagina di verifica brandizzata /verifica/<cid>;
 * senza URL noto resta il payload testuale (cid + radice, verificabile a mano). */
function qrPayloadConBase(payloadTesto, cid, baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return base ? base + '/verifica/' + encodeURIComponent(cid) : payloadTesto;
}

function wrapHex(hex, cols) {
  const rows = [];
  for (let i = 0; i < hex.length; i += cols) rows.push(hex.slice(i, i + cols));
  return rows;
}

function wrapTesto(testo, misura, larghezza) {
  const righe = [];
  let cur = '';
  for (const word of String(testo).split(' ')) {
    const cand = cur ? cur + ' ' + word : word;
    if (misura(cand) > larghezza) { righe.push(cur); cur = word; } else { cur = cand; }
  }
  righe.push(cur);
  return righe;
}

/* Pill di stato della marca temporale sotto il titolo: pallino verde +
 * 'MARCA TEMPORALE OTTENUTA' quando c'e' l'ancoraggio RFC 3161, pallino
 * ambra + 'MARCA TEMPORALE ASSENTE' quando il certificato porta solo la
 * data del registro (indicativa, non certa). La scritta si vede subito anche
 * sfogliando il PDF, senza leggere la sezione ancoraggio. */
function pillMarcaTemporale(page, opts) {
  const { rgb, bold, x, y, ok, qualificata } = opts;
  const colore = ok ? rgb(0.05, 0.45, 0.25) : rgb(0.72, 0.45, 0.05);
  const testo = ok
    ? (qualificata ? 'MARCA TEMPORALE QUALIFICATA \u00b7 DATA CERTA (ART. 41 EIDAS)' : 'MARCA TEMPORALE OTTENUTA \u00b7 DATA CERTA')
    : 'MARCA TEMPORALE ASSENTE \u00b7 DATA INDICATIVA DEL REGISTRO';
  page.drawEllipse({ x: x + 3.5, y: y + 3, xSize: 3.5, ySize: 3.5, color: colore });
  page.drawText(testo, { x: x + 12, y, size: 8, font: bold, color: colore });
}

/* Aggiunge al documento la pagina (o le pagine) di certificato con i dati del
 * documento finale appena assemblato. Ritorna { cid, issued, genesis, evHash,
 * root }: il chiamante usa cid nella notifica email, come prima. */
async function aggiungiPaginaCertificato(opts) {
  const doc = opts.doc;
  const { rgb, StandardFonts } = opts.pdfLib;
  const docName = opts.docName || 'documento';
  const codice = opts.codice || '';
  const revisione = opts.revisione || null;
  const signedSha = String(opts.signedSha || '');
  const eventi = Array.isArray(opts.eventi) ? opts.eventi : [];
  const tsaInfo = opts.tsaInfo || null;
  const tsaNota = opts.tsaNota || { tipo: 'non-richiesto' };

  const signedShaOk = /^[0-9a-fA-F]{64}$/.test(signedSha) ? signedSha.toLowerCase()
    : crypto.createHash('sha256').update(String(signedSha)).digest('hex');
  const rnd = crypto.randomBytes(4).toString('hex').toUpperCase();
  const cid = 'V6S-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + rnd;
  const issued = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  const genesis = crypto.createHash('sha256').update(cid + signedShaOk).digest('hex');
  const eventHashes = [];
  let evHash = genesis;
  for (const ev of eventi) {
    evHash = crypto.createHash('sha256').update(JSON.stringify(ev) + evHash).digest('hex');
    eventHashes.push(evHash);
  }
  const root = crypto.createHash('sha256').update(signedShaOk + evHash + issued + cid).digest('hex');

  const NAVY = rgb(0.051, 0.137, 0.278);
  const GOLD = rgb(0.788, 0.541, 0.235);
  const INK = rgb(0.106, 0.122, 0.114);
  const MUTED = rgb(0.42, 0.478, 0.451);
  const LINE = rgb(0.788, 0.827, 0.804);
  const BOXBG = rgb(0.957, 0.965, 0.961);
  const GOLD_BG = rgb(0.996, 0.973, 0.929);
  const WHITE = rgb(1, 1, 1);

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const tw = (t, s, f) => (f || helv).widthOfTextAtSize(String(t), s);

  let page = doc.addPage([W, H]);
  let y = H - M;
  const pageList = [page];
  const newPage = () => { page = doc.addPage([W, H]); pageList.push(page); y = H - M; };

  /* intestazione: logo a sinistra, numero certificato a destra, filetto navy */
  const logo = logoV6Sign();
  if (logo) {
    try {
      const img = await doc.embedPng(logo);
      page.drawImage(img, { x: M, y: y - 34, width: 34, height: 34 });
    } catch (_) { /* senza logo l'intestazione resta pulita */ }
  }
  page.drawText('CERTIFICATO N. ' + cid, { x: W - M - tw('CERTIFICATO N. ' + cid, 8, bold), y: y - 14, size: 8, font: bold, color: NAVY });
  page.drawText('Emesso il ' + issued + ' (UTC) dal server V6', { x: W - M - tw('Emesso il ' + issued + ' (UTC) dal server V6', 7.5), y: y - 26, size: 7.5, color: MUTED });
  y -= 42;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: NAVY });
  y -= 20;

  /* titolo */
  page.drawText('Certificato delle evidenze di firma', { x: M, y, size: 16, font: bold, color: NAVY });
  y -= 15;
  page.drawText('Registrazione di integrit\u00e0 del documento e delle firme apposte tramite V6 Sign', { x: M, y, size: 8.5, color: MUTED });
  y -= 17;
  pillMarcaTemporale(page, { rgb, bold, x: M, y, ok: !!tsaInfo, qualificata: !!(tsaNota && tsaNota.qualificata) });
  y -= 18;

  const section = (title) => {
    if (y < M + 90) newPage();
    y -= 4;
    page.drawText(title, { x: M, y, size: 8.5, font: bold, color: NAVY });
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINE });
    y -= 12;
  };
  const kv = (label, value) => {
    if (y < M + 60) newPage();
    page.drawText(label, { x: M, y, size: 8, color: MUTED });
    page.drawText(String(value), { x: M + 110, y, size: 8, font: bold, color: INK });
    y -= 13;
  };

  /* 1. documento */
  section('1. DOCUMENTO');
  kv('Nome file', docName);
  kv('Codice documento', codice || '-');
  if (revisione && revisione.esito) {
    kv('Revisione professionale', revisione.esito + ' \u2014 ' + (revisione.ruolo || 'professionista') + ' ' + (revisione.nome || '')
      + (revisione.pacchetto ? ' (pacchetto ' + revisione.pacchetto + ')' : ''));
    page.drawText('del ' + new Date(Number(revisione.il) || Date.now()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', { x: M + 110, y, size: 7.5, color: MUTED });
    y -= 11;
    if (revisione.note) {
      page.drawText('nota: ' + String(revisione.note).slice(0, 200), { x: M + 110, y, size: 7.5, color: MUTED });
      y -= 11;
    }
  }
  kv('Pagine', String(doc.getPageCount()));
  kv('Hash del documento (SHA-256)', '');
  y += 5;
  for (const riga of wrapHex(signedShaOk, 32)) {
    page.drawText(riga, { x: M + 110, y, size: 7.5, color: INK });
    y -= 11;
  }
  y -= 6;

  /* 2. firmatari e hash degli eventi */
  section('2. FIRMATARI E HASH DEGLI EVENTI DI FIRMA');
  const colX = [M, M + 18, M + 168, M + 318];
  const colW = [18, 150, 150, W - M * 2 - 318];
  const tableRow = (cells, o) => {
    if (y < M + 70) { newPage(); tableHead(); }
    let cx = M;
    for (let i = 0; i < cells.length; i++) {
      page.drawText(cells[i], { x: cx + 3, y, size: 7.6, font: (o && o.bold) ? bold : helv, color: (o && o.white) ? WHITE : INK });
      cx += colW[i];
    }
    y -= (o && o.tall) ? 12 : 15;
  };
  const tableHead = () => {
    if (y < M + 70) newPage();
    page.drawRectangle({ x: M, y: y - 4, width: W - M * 2, height: 16, color: NAVY });
    tableRow(['#', 'Firmatario', 'Evento e metodo', 'Data e ora (UTC)'], { bold: true, white: true });
    y += 4;
  };
  tableHead();
  const tall = (txt, x, size, color, font) => {
    for (const ln of wrapTesto(txt, (t) => tw(t, size, font), colW[x - M] - 8)) {
      page.drawText(ln, { x, y, size, font: font || helv, color });
      y -= 9.5;
    }
  };
  let chainPrev = genesis;
  for (let ei = 0; ei < eventi.length; ei++) {
    const ev = eventi[ei];
    if (y < M + 70) newPage();
    const evHashRiga = eventHashes[ei];
    y += 2;
    page.drawText(String(ev.n || ei + 1), { x: colX[0] + 3, y, size: 7.6, font: bold, color: GOLD });
    tall((ev.name || ev.email || 'Invitato V6 Sign'), colX[1], 7.6, INK, bold);
    tall('Firma del documento', colX[2], 7.6, INK);
    page.drawText(String(ev.signed_at || '').replace('T', ' ').slice(0, 19) + ' UTC', { x: colX[3] + 3, y, size: 7.6, color: INK });
    y -= 10;
    page.drawText('metodo: ' + (ev.method || 'firma elettronica'), { x: colX[2] + 3, y, size: 6.8, color: MUTED });
    if (ev.ip) page.drawText('IP: ' + ev.ip, { x: colX[1] + 3, y, size: 6.8, color: MUTED });
    if (ev.via === 'v6chat') {
      y -= 9.5;
      page.drawText('via V6 Chat' + (ev.mxid ? ' \u00b7 ' + ev.mxid : '') + (ev.azienda ? ' \u00b7 per ' + ev.azienda : ''), { x: colX[2] + 3, y, size: 6.8, color: MUTED });
    }
    if (ev.auth) {
      y -= 9.5;
      page.drawText('identit\u00e0: ' + ev.auth.schema + ' livello ' + ev.auth.level + ' (' + ev.auth.idp + '), autenticato il ' + String(ev.auth.auth_at).slice(0, 19) + ' UTC', { x: colX[2] + 3, y, size: 6.8, color: MUTED });
    }
    y -= 14;
    page.drawText('Hash evento ' + (ev.n || ei + 1) + ' (SHA-256) \u00b7 precedente: ' + chainPrev.slice(0, 12) + '\u2026', { x: M + 21, y, size: 7, color: MUTED });
    y -= 11;
    for (const riga of wrapHex(evHashRiga, 32)) {
      page.drawText(riga, { x: M + 21, y, size: 7, color: INK });
      y -= 9.5;
    }
    y -= 8;
    chainPrev = evHashRiga;
  }
  const esitoLines = [
    'Esito: ' + eventi.length + ' eventi di firma registrati per questo documento - catena completa',
    'con firmatari, IP e ordine di firma forniti dal server V6.'
  ];
  for (const ln of esitoLines) {
    page.drawText(ln, { x: M, y, size: 7.4, color: INK });
    y -= 9.5;
  }
  y -= 3;
  const chainLines = [
    'Ogni hash e\u2019 lo SHA-256 della registrazione canonica dell\u2019evento (firmatario, metodo, data e hash',
    'del documento) concatenata con l\u2019hash dell\u2019evento precedente. La catena parte da: ' + genesis.slice(0, 32) + '\u2026',
    'Una modifica a qualunque evento cambia tutti gli hash successivi.'
  ];
  for (const ln of chainLines) {
    page.drawText(ln, { x: M, y, size: 7, color: MUTED });
    y -= 9;
  }
  y -= 6;

  /* 3. ancoraggio temporale */
  section('3. ANCORAGGIO TEMPORALE');
  if (tsaInfo) {
    kv('Tipo', 'Timestamp RFC 3161 (TSA esterna)');
    kv('Riferimento', tsaInfo.tsaUrl || 'TSA');
    kv('Stato', 'Token DER conservato nel registro del server');
    if (tsaNota && tsaNota.qualificata) {
      kv('Qualificazione', 'Prestatore qualificato QTST: data certa legale (art. 41 eIDAS)');
    }
  } else {
    const motivo = tsaNota && tsaNota.tipo === 'rifiutato' ? 'non ottenuto (' + tsaNota.motivo + ')'
      : tsaNota && tsaNota.tipo === 'fallito' ? 'non ottenuto (' + tsaNota.motivo + ')'
        : 'non richiesto (TSA non configurata)';
    const tsaLines = [
      'Timestamp esterno: ' + motivo + '. Finche\u2019 non e\u2019 riportato un ancoraggio verificabile,',
      'la data ha valore indicativo e non di data certa.'
    ];
    for (const ln of tsaLines) {
      page.drawText(ln, { x: M, y, size: 7.6, color: MUTED });
      y -= 11;
    }
  }
  y -= 6;

  /* 4. impronta del certificato */
  section('4. IMPRONTA DEL CERTIFICATO');
  const rootLabel = 'Hash radice del certificato (SHA-256 di: hash documento + ultimo hash firma + data di emissione + numero certificato)';
  const labelLines = wrapTesto(rootLabel, (t) => tw(t, 7.4), W - M * 2 - 20);
  const rootBoxH = 12 + labelLines.length * 9 + wrapHex(root, 32).length * 9 + 8;
  if (y < M + rootBoxH + 40) newPage();
  page.drawRectangle({ x: M, y: y - rootBoxH, width: W - M * 2, height: rootBoxH, borderColor: NAVY, borderWidth: 1, color: BOXBG });
  let ry = y - 12;
  for (const ln of labelLines) {
    page.drawText(ln, { x: M + 10, y: ry, size: 7.4, color: MUTED });
    ry -= 9;
  }
  for (const riga of wrapHex(root, 32)) {
    page.drawText(riga, { x: M + 10, y: ry, size: 7.6, font: bold, color: NAVY });
    ry -= 9;
  }
  y = y - rootBoxH - 10;

  /* 5. verifica */
  section('5. VERIFICA');
  const qrPayload = qrPayloadConBase(qrPayloadFirma(cid, root), cid, opts.baseUrl);
  let qrDrawn = false;
  try {
    const qrcode = qrcodeLib();
    if (qrcode) {
      const qr = qrcode(0, 'L');
      qr.addData(qrPayload);
      qr.make();
      const qrSize = 74;
      drawQrOnPage(page, qr, M, y, qrSize, INK);
      qrDrawn = true;
    }
  } catch (_) { /* senza QR restano le istruzioni testuali */ }
  const verifySteps = [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. calcola lo SHA-256 del file PDF firmato e confrontalo con l\u2019hash del punto 1;',
    '2. confronta l\u2019hash radice del punto 4 con quello del QR;',
    '3. il timestamp RFC 3161 (se presente) si verifica con openssl contro la TSA indicata.'
  ];
  const vx = qrDrawn ? M + 84 + 14 : M;
  let vy = y - 2;
  for (let i = 0; i < verifySteps.length; i++) {
    page.drawText(verifySteps[i], { x: vx, y: vy, size: 7.6, font: i === 0 ? bold : helv, color: i === 0 ? INK : MUTED });
    vy -= 10;
  }
  y = Math.min(y - 74 - 8, vy - 8);

  /* nota giuridica */
  const legalLines = [
    'Il presente certificato riporta le registrazioni del sistema V6 Sign. La qualificazione giuridica',
    'della firma dipende dal metodo indicato per ciascun firmatario; la data ha valore di data certa',
    'soltanto se e\u2019 riportato un ancoraggio temporale qualificato o verificabile (es. marca temporale',
    'qualificata, OpenTimestamps).'
  ];
  if (y < M + legalLines.length * 10 + 26) newPage();
  page.drawRectangle({ x: M, y: y - legalLines.length * 10 - 8, width: W - M * 2, height: legalLines.length * 10 + 8, borderColor: GOLD, borderWidth: 1, color: GOLD_BG });
  let ly = y - 12;
  for (const ln of legalLines) {
    page.drawText(ln, { x: M + 8, y: ly, size: 7.2, color: INK });
    ly -= 10;
  }

  return { cid, issued, genesis, evHash, root };
}

/* Pagina di certificato di DEPOSITO (data certa): la stessa grafica del
 * certificato di firma (logo, intestazione navy, sezioni numerate, riquadro
 * dell'impronta, QR di verifica, nota giuridica oro) con i dati del sigillo
 * del deposito (app-depositi.js): impronta SHA-256, marca temporale RFC 3161,
 * catena dei depositi. Viene chiamata in due modi: su un documento vuoto per
 * il certificato standalone, e sulla pagina caricata del documento depositato
 * per unire il certificato al documento scaricato. L'impronta radice usa una
 * formula propria del deposito (hash documento + ingresso catena + data di
 * deposito + numero certificato): e' un certificato nuovo, senza vincoli di
 * compatibilita' con quelli gia' emessi. Ritorna { cid, root }. */
async function aggiungiPaginaCertificatoDeposito(opts) {
  const doc = opts.doc;
  const { rgb, StandardFonts } = opts.pdfLib;
  const d = opts.deposito || {};
  const cid = String(d.cid || 'V6D');
  const nome = String(d.nome || 'documento.pdf');
  const depositatoAt = String(d.depositatoAt || '');
  const shaOk = /^[0-9a-fA-F]{64}$/.test(String(d.sha256)) ? String(d.sha256).toLowerCase()
    : crypto.createHash('sha256').update(String(d.sha256 || '')).digest('hex');
  const ingresso = (d.catena && d.catena.entry) ? String(d.catena.entry) : '';
  const root = crypto.createHash('sha256').update(shaOk + ingresso + depositatoAt + cid).digest('hex');
  const issued = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  const pagine = Number(opts.pagine) > 0 ? Number(opts.pagine) : null;

  const NAVY = rgb(0.051, 0.137, 0.278);
  const GOLD = rgb(0.788, 0.541, 0.235);
  const INK = rgb(0.106, 0.122, 0.114);
  const MUTED = rgb(0.42, 0.478, 0.451);
  const LINE = rgb(0.788, 0.827, 0.804);
  const BOXBG = rgb(0.957, 0.965, 0.961);
  const GOLD_BG = rgb(0.996, 0.973, 0.929);

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const tw = (t, s, f) => (f || helv).widthOfTextAtSize(String(t), s);
  const pulito = (t) => String(t || '').replace(/[^\x20-\x7E]/g, '?');

  const page = doc.addPage([W, H]);
  let y = H - M;

  /* intestazione: logo a sinistra, numero certificato a destra, filetto navy */
  const logo = logoV6Sign();
  if (logo) {
    try {
      const img = await doc.embedPng(logo);
      page.drawImage(img, { x: M, y: y - 34, width: 34, height: 34 });
    } catch (_) { /* senza logo l'intestazione resta pulita */ }
  }
  const headR = 'CERTIFICATO DI DEPOSITO N. ' + cid;
  page.drawText(headR, { x: W - M - tw(headR, 8, bold), y: y - 14, size: 8, font: bold, color: NAVY });
  page.drawText('Emesso il ' + issued + ' (UTC) dal server V6', { x: W - M - tw('Emesso il ' + issued + ' (UTC) dal server V6', 7.5), y: y - 26, size: 7.5, color: MUTED });
  y -= 42;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: NAVY });
  y -= 20;

  page.drawText('Certificato di deposito', { x: M, y, size: 16, font: bold, color: NAVY });
  y -= 15;
  page.drawText('Attestazione di esistenza, integrit\u00e0 e data certa del documento depositato tramite V6 Sign', { x: M, y, size: 8.5, color: MUTED });
  y -= 17;
  pillMarcaTemporale(page, { rgb, bold, x: M, y, ok: !!(d.tsa && d.tsa.ok) });
  y -= 18;

  const section = (title) => {
    y -= 4;
    page.drawText(title, { x: M, y, size: 8.5, font: bold, color: NAVY });
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINE });
    y -= 12;
  };
  const kv = (label, value, small) => {
    page.drawText(pulito(label), { x: M, y, size: 8, color: MUTED });
    const righe = wrapTesto(pulito(value), (t) => tw(t, small ? 7.5 : 8, small ? helv : bold), W - M * 2 - 118);
    for (const ln of righe) {
      page.drawText(ln, { x: M + 110, y, size: small ? 7.5 : 8, font: small ? helv : bold, color: INK });
      y -= small ? 10.5 : 13;
    }
    if (!righe.length) y -= small ? 10.5 : 13;
  };

  /* 1. documento */
  section('1. DOCUMENTO');
  kv('Nome file', nome);
  kv('Depositato da', d.azienda || d.tenant || '-');
  kv('Dimensione', (d.dimensione != null ? d.dimensione : (d.bytes ? d.bytes.length : 0)) + ' byte');
  if (pagine) kv('Pagine', String(pagine));
  kv('Hash del documento (SHA-256)', '');
  y += 5;
  for (const riga of wrapHex(shaOk, 32)) {
    page.drawText(riga, { x: M + 110, y, size: 7.5, color: INK });
    y -= 11;
  }
  y -= 6;

  /* 2. data certa */
  section('2. DATA CERTA');
  kv('Registrato il', depositatoAt + ' (UTC)');
  if (d.tsa && d.tsa.ok) {
    kv('Marca temporale', 'RFC 3161 confermata da ' + (d.tsa.tsaUrl || 'gestore TSA') + ' il ' + d.tsa.at, true);
  } else {
    const motivo = d.tsa && d.tsa.reason ? ' (' + d.tsa.reason + ')' : '';
    kv('Marca temporale', 'Non disponibile' + motivo + ': la data resta quella del registro V6', true);
    page.drawText('Finche\u2019 non e\u2019 riportato un ancoraggio verificabile, la data ha valore indicativo e non di data certa.', { x: M + 110, y, size: 7.2, color: MUTED });
    y -= 11;
  }
  y -= 6;

  /* 3. catena dei depositi */
  section('3. CATENA DEI DEPOSITI');
  kv('Ingresso precedente', (d.catena && d.catena.prev) ? d.catena.prev : '(primo deposito della catena)', true);
  kv('Ingresso del deposito', ingresso || '-', true);
  y -= 6;

  /* 4. impronta del certificato */
  section('4. IMPRONTA DEL CERTIFICATO');
  const rootLabel = 'Hash radice del certificato (SHA-256 di: hash documento + ingresso catena + data di deposito + numero certificato)';
  const labelLines = wrapTesto(rootLabel, (t) => tw(t, 7.4), W - M * 2 - 20);
  const rootBoxH = 12 + labelLines.length * 9 + wrapHex(root, 32).length * 9 + 8;
  page.drawRectangle({ x: M, y: y - rootBoxH, width: W - M * 2, height: rootBoxH, borderColor: NAVY, borderWidth: 1, color: BOXBG });
  let ry = y - 12;
  for (const ln of labelLines) {
    page.drawText(ln, { x: M + 10, y: ry, size: 7.4, color: MUTED });
    ry -= 9;
  }
  for (const riga of wrapHex(root, 32)) {
    page.drawText(riga, { x: M + 10, y: ry, size: 7.6, font: bold, color: NAVY });
    ry -= 9;
  }
  y = y - rootBoxH - 10;

  /* 5. verifica */
  section('5. VERIFICA');
  const qrPayload = qrPayloadConBase(qrPayloadDeposito(cid, root), cid, opts.baseUrl);
  let qrDrawn = false;
  try {
    const qrcode = qrcodeLib();
    if (qrcode) {
      const qr = qrcode(0, 'L');
      qr.addData(qrPayload);
      qr.make();
      const qrSize = 74;
      drawQrOnPage(page, qr, M, y, qrSize, INK);
      qrDrawn = true;
    }
  } catch (_) { /* senza QR restano le istruzioni testuali */ }
  const verifySteps = [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. calcola lo SHA-256 del documento ricevuto e confrontalo con l\u2019hash del punto 1;',
    '2. confronta l\u2019hash radice del punto 4 con quello del QR;',
    '3. la marca temporale (se presente) si verifica con openssl contro la TSA indicata.'
  ];
  const vx = qrDrawn ? M + 84 + 14 : M;
  let vy = y - 2;
  for (let i = 0; i < verifySteps.length; i++) {
    page.drawText(verifySteps[i], { x: vx, y: vy, size: 7.6, font: i === 0 ? bold : helv, color: i === 0 ? INK : MUTED });
    vy -= 10;
  }
  y = Math.min(y - 74 - 8, vy - 8);

  /* nota giuridica */
  const legalLines = [
    'Il presente certificato attesta che il documento con l\u2019impronta indicata esisteva in data certa',
    'presso V6 Sign e che ogni modifica successiva al contenuto e\u2019 rilevabile ricalcolando l\u2019hash.',
    'NON attesta l\u2019autenticita\u2019 delle firme eventualmente apposte a penna sul documento, ne\u2019 la',
    'veridicita\u2019 del contenuto. Copie verificabili e il registro a catena di hash sono conservati da V6 Sign.'
  ];
  page.drawRectangle({ x: M, y: y - legalLines.length * 10 - 8, width: W - M * 2, height: legalLines.length * 10 + 8, borderColor: GOLD, borderWidth: 1, color: GOLD_BG });
  let ly = y - 12;
  for (const ln of legalLines) {
    page.drawText(ln, { x: M + 8, y: ly, size: 7.2, color: INK });
    ly -= 10;
  }

  return { cid, root };
}

module.exports = { aggiungiPaginaCertificato, aggiungiPaginaCertificatoDeposito, qrPayloadFirma, qrPayloadDeposito, qrPayloadConBase };
