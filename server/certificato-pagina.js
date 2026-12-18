/* Pagina di certificato del documento finale (V6 Sign): lo stesso layout del
 * certificato che il firmatario vede nella sua copia (logo, intestazione navy,
 * sezioni numerate, catena di hash, QR di verifica, nota giuridica), disegnato
 * sul PDF con pdf-lib. Un solo disegno per due percorsi di assemblaggio:
 * server.js (inline) e pdf-assemblaggio-worker.js (pool worker).
 * Gli hash (genesis, catena eventi, radice) usano le stesse formule di prima:
 * stessi input, stessi valori, catena invariata rispetto ai certificati gia'
 * emessi. Tutto il disegno e' best-effort: chi chiama gestisce gli errori.
 *
 * La grafica e' UNA SOLA: creaLayoutCertificato disegna intestazione, titolo e
 * pill della marca temporale e restituisce le primitive (sezioni, righe
 * etichetta/valore, impronta in riquadro, blocco QR di verifica, nota legale
 * oro) usate da tutti i certificati (firma, deposito, lotti): le versioni non
 * possono piu' divergere. */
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

/* Il prodotto affianca il metodo: V6crediti accanto a V6 Sign in ogni
 * intestazione dei report di due diligence. */
let logoCreditiCache;
function logoV6crediti() {
  if (logoCreditiCache !== undefined) return logoCreditiCache;
  try {
    logoCreditiCache = fs.readFileSync(path.join(__dirname, 'assets', 'logo_v6crediti.png'));
  } catch (_) {
    logoCreditiCache = false;
  }
  return logoCreditiCache;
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
function qrPayloadLotto(cid, root) {
  return 'V6SIGN-LOTTO|' + cid + '|' + root;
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
  const parole = String(testo).split(/\s+/).filter(Boolean);
  for (const parola of parole) {
    if (misura(parola) > larghezza) {
      if (cur) { righe.push(cur); cur = ''; }
      let frammento = '';
      for (const carattere of parola) {
        if (frammento && misura(frammento + carattere) > larghezza) {
          righe.push(frammento);
          frammento = '';
        }
        frammento += carattere;
      }
      cur = frammento;
      continue;
    }
    const cand = cur ? cur + ' ' + parola : parola;
    if (cur && misura(cand) > larghezza) { righe.push(cur); cur = parola; } else { cur = cand; }
  }
  if (cur || !righe.length) righe.push(cur);
  return righe;
}

/* Pill di stato della marca temporale sotto il titolo: pallino verde +
 * 'MARCA TEMPORALE OTTENUTA' quando c'e' l'ancoraggio RFC 3161, pallino
 * ambra + 'MARCA TEMPORALE ASSENTE' quando il certificato porta solo la
 * data del registro (indicativa, non certa). La scritta si vede subito anche
 * sfogliando il PDF, senza leggere la sezione ancoraggio.
 * NB: pdf-lib vuole drawCircle({ x, y, size }): drawEllipse con xSize/ySize
 * non esiste e i parametri sconosciuti vengono ignorati, con il raggio
 * predefinito di 100 punti: una palla enorme che copre la pagina. */
function pillMarcaTemporale(page, opts) {
  const { rgb, bold, x, y, ok, qualificata } = opts;
  const colore = ok && qualificata ? rgb(0.05, 0.45, 0.25) : rgb(0.72, 0.45, 0.05);
  const testo = ok
    ? (qualificata ? 'MARCA TEMPORALE QUALIFICATA \u00b7 DATA CERTA (ART. 41 EIDAS)' : 'MARCA TEMPORALE OTTENUTA \u00b7 DATA NON QUALIFICATA')
    : 'MARCA TEMPORALE ASSENTE \u00b7 DATA INDICATIVA DEL REGISTRO';
  page.drawCircle({ x: x + 3.5, y: y + 3, size: 3.5, color: colore });
  page.drawText(testo, { x: x + 12, y, size: 8, font: bold, color: colore });
}

/* Scheletro grafico comune a tutti i certificati V6 Sign: intestazione (logo,
 * numero certificato, emissione, filetto navy), titolo, sottotitolo e pill
 * della marca temporale. Ritorna le primitive di disegno; i chiamanti non
 * toccano font, colori o coordinate di intestazione: la grafica resta una. */
async function creaLayoutCertificato(doc, pdfLib, o) {
  const { rgb, StandardFonts } = pdfLib;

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
  /* I font standard usano WinAnsi: apici, virgolette, tratti e le lettere
   * accentate di \u00A1-\u00FF esistono e passano; solo i glifi davvero
   * assenti (es. emoji, CJK) diventano '?'. */
  const pulito = (t) => String(t || '').replace(/[^\x20-\x7E\u00A1-\u00FF\u2018\u2019\u201A\u201C\u201D\u201E\u2013\u2014\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u20AC\u2122\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC]/g, '?');

  const page = doc.addPage([W, H]);
  const L = {
    doc, pdfLib, rgb, NAVY, GOLD, INK, MUTED, LINE, BOXBG, GOLD_BG, WHITE,
    helv, bold, tw, pulito, wrapTesto, wrapHex,
    page, y: H - M, pageList: [page],
  };
  L.newPage = () => {
    L.page = doc.addPage([W, H]);
    L.pageList.push(L.page);
    L.y = H - M;
  };

  /* intestazione: logo a sinistra, numero certificato a destra, filetto navy */
  const logo = logoV6Sign();
  if (logo) {
    try {
      const img = await doc.embedPng(logo);
      L.page.drawImage(img, { x: M, y: L.y - 34, width: 34, height: 34 });
      const logoC = logoV6crediti();
      if (logoC) {
        const imgC = await doc.embedPng(logoC);
        L.page.drawImage(imgC, { x: M + 40, y: L.y - 34, width: imgC.width / imgC.height * 34, height: 34 });
      }
    } catch (_) { /* senza logo l'intestazione resta pulita */ }
  }
  L.page.drawText(o.intestazione, { x: W - M - tw(o.intestazione, 8, bold), y: L.y - 14, size: 8, font: bold, color: NAVY });
  const emissione = 'Emesso il ' + o.issued + ' (UTC) dal server V6';
  L.page.drawText(emissione, { x: W - M - tw(emissione, 7.5), y: L.y - 26, size: 7.5, color: MUTED });
  L.y -= 42;
  L.page.drawLine({ start: { x: M, y: L.y }, end: { x: W - M, y: L.y }, thickness: 1.2, color: NAVY });
  L.y -= 20;

  /* titolo, sottotitolo e pill della marca temporale */
  L.page.drawText(o.titolo, { x: M, y: L.y, size: 16, font: bold, color: NAVY });
  L.y -= 15;
  L.page.drawText(o.sottotitolo, { x: M, y: L.y, size: 8.5, color: MUTED });
  L.y -= 17;
  pillMarcaTemporale(L.page, { rgb, bold, x: M, y: L.y, ok: !!o.tsaOk, qualificata: !!o.qualificata });
  L.y -= 18;

  /* sezione numerata: titolo navy, filetto sottile */
  L.section = (title) => {
    if (L.y < M + 90) L.newPage();
    L.y -= 4;
    L.page.drawText(title, { x: M, y: L.y, size: 8.5, font: bold, color: NAVY });
    L.y -= 6;
    L.page.drawLine({ start: { x: M, y: L.y }, end: { x: W - M, y: L.y }, thickness: 0.5, color: LINE });
    L.y -= 12;
  };

  /* riga etichetta/valore: il valore va a capo da solo (Helv non ha i glifi
   * fuori da WinAnsi: i caratteri estranei diventano '?'). */
  L.kv = (label, value, small) => {
    if (L.y < M + 60) L.newPage();
    L.page.drawText(pulito(label), { x: M, y: L.y, size: 8, color: MUTED });
    const righe = wrapTesto(pulito(value), (t) => tw(t, small ? 7.5 : 8, small ? helv : bold), W - M * 2 - 118);
    for (const ln of righe) {
      L.page.drawText(ln, { x: M + 110, y: L.y, size: small ? 7.5 : 8, font: small ? helv : bold, color: INK });
      L.y -= small ? 10.5 : 13;
    }
    if (!righe.length) L.y -= small ? 10.5 : 13;
  };

  /* impronta SHA-256 su piu' righe sotto l'etichetta */
  L.hash = (hex) => {
    L.y += 5;
    for (const riga of wrapHex(hex, 32)) {
      L.page.drawText(riga, { x: M + 110, y: L.y, size: 7.5, color: INK });
      L.y -= 11;
    }
    L.y -= 6;
  };

  /* riquadro dell'impronta radice del certificato */
  L.impronta = (root, rootLabel) => {
    const labelLines = wrapTesto(rootLabel, (t) => tw(t, 7.4), W - M * 2 - 20);
    const rootBoxH = 12 + labelLines.length * 9 + wrapHex(root, 32).length * 9 + 8;
    if (L.y < M + rootBoxH + 40) L.newPage();
    L.page.drawRectangle({ x: M, y: L.y - rootBoxH, width: W - M * 2, height: rootBoxH, borderColor: NAVY, borderWidth: 1, color: BOXBG });
    let ry = L.y - 12;
    for (const ln of labelLines) {
      L.page.drawText(ln, { x: M + 10, y: ry, size: 7.4, color: MUTED });
      ry -= 9;
    }
    for (const riga of wrapHex(root, 32)) {
      L.page.drawText(riga, { x: M + 10, y: ry, size: 7.6, font: bold, color: NAVY });
      ry -= 9;
    }
    L.y = L.y - rootBoxH - 10;
  };

  /* blocco verifica: QR a sinistra, istruzioni a destra */
  L.verifica = (qrPayload, verifySteps) => {
    let qrDrawn = false;
    try {
      const qrcode = qrcodeLib();
      if (qrcode) {
        const qr = qrcode(0, 'L');
        qr.addData(qrPayload);
        qr.make();
        const qrSize = 74;
        drawQrOnPage(L.page, qr, M, L.y, qrSize, INK);
        qrDrawn = true;
      }
    } catch (_) { /* senza QR restano le istruzioni testuali */ }
    const vx = qrDrawn ? M + 84 + 14 : M;
    let vy = L.y - 2;
    for (let i = 0; i < verifySteps.length; i++) {
      L.page.drawText(verifySteps[i], { x: vx, y: vy, size: 7.6, font: i === 0 ? bold : helv, color: i === 0 ? INK : MUTED });
      vy -= 10;
    }
    L.y = Math.min(L.y - 74 - 8, vy - 8);
  };

  /* nota giuridica in riquadro oro */
  L.notaLegale = (legalLines) => {
    if (L.y < M + legalLines.length * 10 + 26) L.newPage();
    L.page.drawRectangle({ x: M, y: L.y - legalLines.length * 10 - 8, width: W - M * 2, height: legalLines.length * 10 + 8, borderColor: GOLD, borderWidth: 1, color: GOLD_BG });
    let ly = L.y - 12;
    for (const ln of legalLines) {
      L.page.drawText(ln, { x: M + 8, y: ly, size: 7.2, color: INK });
      ly -= 10;
    }
  };

  return L;
}

/* Aggiunge al documento la pagina (o le pagine) di certificato con i dati del
 * documento finale appena assemblato. Ritorna { cid, issued, genesis, evHash,
 * root }: il chiamante usa cid nella notifica email, come prima. */
async function aggiungiPaginaCertificato(opts) {
  const doc = opts.doc;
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

  const L = await creaLayoutCertificato(doc, opts.pdfLib, {
    intestazione: 'CERTIFICATO N. ' + cid,
    titolo: 'Certificato delle evidenze di firma',
    sottotitolo: 'Registrazione di integrit\u00e0 del documento e delle firme apposte tramite V6 Sign',
    issued,
    tsaOk: !!tsaInfo,
    qualificata: !!(tsaNota && tsaNota.qualificata),
  });
  const { tw, wrapTesto } = L;

  /* 1. documento */
  L.section('1. DOCUMENTO');
  L.kv('Nome file', docName);
  L.kv('Codice documento', codice || '-');
  if (revisione && revisione.esito) {
    L.kv('Revisione professionale', revisione.esito + ' \u2014 ' + (revisione.ruolo || 'professionista') + ' ' + (revisione.nome || '')
      + (revisione.pacchetto ? ' (pacchetto ' + revisione.pacchetto + ')' : ''));
    L.page.drawText('del ' + new Date(Number(revisione.il) || Date.now()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', { x: M + 110, y: L.y, size: 7.5, color: L.MUTED });
    L.y -= 11;
    if (revisione.note) {
      L.page.drawText('nota: ' + String(revisione.note).slice(0, 200), { x: M + 110, y: L.y, size: 7.5, color: L.MUTED });
      L.y -= 11;
    }
  }
  L.kv('Pagine', String(doc.getPageCount()));
  L.kv('Hash del documento (SHA-256)', '');
  L.hash(signedShaOk);

  /* 2. firmatari e hash degli eventi */
  L.section('2. FIRMATARI E HASH DEGLI EVENTI DI FIRMA');
  const colX = [M, M + 18, M + 168, M + 318];
  const colW = [18, 150, 150, W - M * 2 - 318];
  const tableRow = (cells, o) => {
    if (L.y < M + 70) { L.newPage(); tableHead(); }
    let cx = M;
    for (let i = 0; i < cells.length; i++) {
      L.page.drawText(cells[i], { x: cx + 3, y: L.y, size: 7.6, font: (o && o.bold) ? L.bold : L.helv, color: (o && o.white) ? L.WHITE : L.INK });
      cx += colW[i];
    }
    L.y -= (o && o.tall) ? 12 : 15;
  };
  const tableHead = () => {
    if (L.y < M + 70) L.newPage();
    L.page.drawRectangle({ x: M, y: L.y - 4, width: W - M * 2, height: 16, color: L.NAVY });
    tableRow(['#', 'Firmatario', 'Evento e metodo', 'Data e ora (UTC)'], { bold: true, white: true });
    L.y += 4;
  };
  tableHead();
  const tall = (txt, x, size, color, font) => {
    for (const ln of wrapTesto(txt, (t) => tw(t, size, font), colW[x - M] - 8)) {
      L.page.drawText(ln, { x, y: L.y, size, font: font || L.helv, color });
      L.y -= 9.5;
    }
  };
  let chainPrev = genesis;
  for (let ei = 0; ei < eventi.length; ei++) {
    const ev = eventi[ei];
    if (L.y < M + 70) L.newPage();
    const evHashRiga = eventHashes[ei];
    L.y += 2;
    L.page.drawText(String(ev.n || ei + 1), { x: colX[0] + 3, y: L.y, size: 7.6, font: L.bold, color: L.GOLD });
    tall((ev.name || ev.email || 'Invitato V6 Sign'), colX[1], 7.6, L.INK, L.bold);
    tall('Firma del documento', colX[2], 7.6, L.INK);
    L.page.drawText(String(ev.signed_at || '').replace('T', ' ').slice(0, 19) + ' UTC', { x: colX[3] + 3, y: L.y, size: 7.6, color: L.INK });
    L.y -= 10;
    L.page.drawText('metodo: ' + (ev.method || 'firma elettronica'), { x: colX[2] + 3, y: L.y, size: 6.8, color: L.MUTED });
    if (ev.ip) L.page.drawText('IP: ' + ev.ip, { x: colX[1] + 3, y: L.y, size: 6.8, color: L.MUTED });
    if (ev.via === 'v6chat') {
      L.y -= 9.5;
      L.page.drawText('via V6 Chat' + (ev.mxid ? ' \u00b7 ' + ev.mxid : '') + (ev.azienda ? ' \u00b7 per ' + ev.azienda : ''), { x: colX[2] + 3, y: L.y, size: 6.8, color: L.MUTED });
    }
    if (ev.auth) {
      L.y -= 9.5;
      L.page.drawText('identit\u00e0: ' + ev.auth.schema + ' livello ' + ev.auth.level + ' (' + ev.auth.idp + '), autenticato il ' + String(ev.auth.auth_at).slice(0, 19) + ' UTC', { x: colX[2] + 3, y: L.y, size: 6.8, color: L.MUTED });
    }
    L.y -= 14;
    L.page.drawText('Hash evento ' + (ev.n || ei + 1) + ' (SHA-256) \u00b7 precedente: ' + chainPrev.slice(0, 12) + '\u2026', { x: M + 21, y: L.y, size: 7, color: L.MUTED });
    L.y -= 11;
    for (const riga of L.wrapHex(evHashRiga, 32)) {
      L.page.drawText(riga, { x: M + 21, y: L.y, size: 7, color: L.INK });
      L.y -= 9.5;
    }
    L.y -= 8;
    chainPrev = evHashRiga;
  }
  const esitoLines = [
    'Esito: ' + eventi.length + ' eventi di firma registrati per questo documento - catena completa',
    'con firmatari, IP e ordine di firma forniti dal server V6.'
  ];
  for (const ln of esitoLines) {
    L.page.drawText(ln, { x: M, y: L.y, size: 7.4, color: L.INK });
    L.y -= 9.5;
  }
  L.y -= 3;
  const chainLines = [
    'Ogni hash e\u2019 lo SHA-256 della registrazione canonica dell\u2019evento (firmatario, metodo, data e hash',
    'del documento) concatenata con l\u2019hash dell\u2019evento precedente. La catena parte da: ' + genesis.slice(0, 32) + '\u2026',
    'Una modifica a qualunque evento cambia tutti gli hash successivi.'
  ];
  for (const ln of chainLines) {
    L.page.drawText(ln, { x: M, y: L.y, size: 7, color: L.MUTED });
    L.y -= 9;
  }
  L.y -= 6;

  /* 3. ancoraggio temporale */
  L.section('3. ANCORAGGIO TEMPORALE');
  if (tsaInfo) {
    L.kv('Tipo', 'Timestamp RFC 3161 (TSA esterna)');
    L.kv('Riferimento', tsaInfo.tsaUrl || 'TSA');
    L.kv('Stato', 'Token DER conservato nel registro del server');
    if (tsaNota && tsaNota.qualificata) {
      L.kv('Qualificazione', 'Prestatore qualificato QTST: data certa legale (art. 41 eIDAS)');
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
      L.page.drawText(ln, { x: M, y: L.y, size: 7.6, color: L.MUTED });
      L.y -= 11;
    }
  }
  L.y -= 6;

  /* 4. impronta del certificato */
  L.section('4. IMPRONTA DEL CERTIFICATO');
  L.impronta(root, 'Hash radice del certificato (SHA-256 di: hash documento + ultimo hash firma + data di emissione + numero certificato)');

  /* 5. verifica */
  L.section('5. VERIFICA');
  L.verifica(qrPayloadConBase(qrPayloadFirma(cid, root), cid, opts.baseUrl), [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. calcola lo SHA-256 del file PDF firmato e confrontalo con l\u2019hash del punto 1;',
    '2. confronta l\u2019hash radice del punto 4 con quello del QR;',
    '3. il timestamp RFC 3161 (se presente) si verifica con openssl contro la TSA indicata.'
  ]);

  /* nota giuridica */
  L.notaLegale([
    'Il presente certificato riporta le registrazioni del sistema V6 Sign. La qualificazione giuridica',
    'della firma dipende dal metodo indicato per ciascun firmatario; la data ha valore di data certa',
    'soltanto se e\u2019 riportato un ancoraggio temporale qualificato o verificabile (es. marca temporale',
    'qualificata, OpenTimestamps).'
  ]);

  return { cid, issued, genesis, evHash, root };
}

/* Pagina di certificato di DEPOSITO (data certa): la STESSA grafica del
 * certificato di firma (creaLayoutCertificato: logo, intestazione navy,
 * sezioni numerate, riquadro dell'impronta, QR di verifica, nota giuridica
 * oro) con i dati del sigillo del deposito (app-depositi.js): impronta
 * SHA-256, marca temporale RFC 3161, catena dei depositi. Viene chiamata in
 * due modi: su un documento vuoto per il certificato standalone, e sulla
 * pagina caricata del documento depositato per unire il certificato al
 * documento scaricato. L'impronta radice usa una formula propria del deposito
 * (hash documento + ingresso catena + data di deposito + numero certificato):
 * e' un certificato nuovo, senza vincoli di compatibilita' con quelli gia'
 * emessi. Ritorna { cid, root }. */
async function aggiungiPaginaCertificatoDeposito(opts) {
  const doc = opts.doc;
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
  const qualificataDeposito = !!(d.tsa && d.tsa.ok && d.tsa.qualificata);

  const L = await creaLayoutCertificato(doc, opts.pdfLib, {
    intestazione: 'CERTIFICATO DI DEPOSITO N. ' + cid,
    titolo: 'Certificato di deposito',
    sottotitolo: qualificataDeposito
      ? 'Attestazione di esistenza, integrit\u00e0 e data certa del documento depositato tramite V6 Sign'
      : 'Attestazione di esistenza e integrit\u00e0 del documento; la data ha valore secondo la marca temporale indicata',
    issued,
    tsaOk: !!(d.tsa && d.tsa.ok),
    qualificata: !!(d.tsa && d.tsa.qualificata),
  });

  /* 1. documento */
  L.section('1. DOCUMENTO');
  L.kv('Nome file', nome);
  L.kv('Depositato da', d.azienda || d.tenant || '-');
  L.kv('Dimensione', (d.dimensione != null ? d.dimensione : (d.bytes ? d.bytes.length : 0)) + ' byte');
  if (pagine) L.kv('Pagine', String(pagine));
  L.kv('Hash del documento (SHA-256)', '');
  L.hash(shaOk);

  /* 2. data certa */
  L.section(qualificataDeposito ? '2. DATA CERTA' : '2. ANCORAGGIO TEMPORALE');
  L.kv('Registrato il', depositatoAt + ' (UTC)');
  if (d.tsa && d.tsa.ok) {
    L.kv('Marca temporale', 'RFC 3161 confermata da ' + (d.tsa.tsaUrl || 'gestore TSA') + ' il ' + d.tsa.at + (qualificataDeposito ? ' (prestatore qualificato: data certa eIDAS)' : ' (TSA non qualificata: data indicativa, non data certa eIDAS)'), true);
  } else {
    const motivo = d.tsa && d.tsa.reason ? ' (' + d.tsa.reason + ')' : '';
    L.kv('Marca temporale', 'Non disponibile' + motivo + ': la data resta quella del registro V6', true);
    L.page.drawText('Finche\u2019 non e\u2019 riportato un ancoraggio verificabile, la data ha valore indicativo e non di data certa.', { x: M + 110, y: L.y, size: 7.2, color: L.MUTED });
    L.y -= 11;
  }
  L.y -= 6;

  /* 3. catena dei depositi */
  L.section('3. CATENA DEI DEPOSITI');
  L.kv('Ingresso precedente', (d.catena && d.catena.prev) ? d.catena.prev : '(primo deposito della catena)', true);
  L.kv('Ingresso del deposito', ingresso || '-', true);
  L.y -= 6;

  /* 4. impronta del certificato */
  L.section('4. IMPRONTA DEL CERTIFICATO');
  L.impronta(root, 'Hash radice del certificato (SHA-256 di: hash documento + ingresso catena + data di deposito + numero certificato)');

  /* 5. verifica */
  L.section('5. VERIFICA');
  L.verifica(qrPayloadConBase(qrPayloadDeposito(cid, root), cid, opts.baseUrl), [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. calcola lo SHA-256 del documento ricevuto e confrontalo con l\u2019hash del punto 1;',
    '2. confronta l\u2019hash radice del punto 4 con quello del QR;',
    '3. la marca temporale (se presente) si verifica con openssl contro la TSA indicata.'
  ]);

  /* nota giuridica */
  L.notaLegale(qualificataDeposito ? [
    'Il presente certificato attesta che il documento con l\u2019impronta indicata esisteva in data certa',
    'presso V6 Sign e che ogni modifica successiva al contenuto e\u2019 rilevabile ricalcolando l\u2019hash.',
    'NON attesta l\u2019autenticit\u00e0 delle firme eventualmente apposte a penna sul documento, ne\u2019 la',
    'veridicit\u00e0 del contenuto. Copie verificabili e il registro a catena di hash sono conservati da V6 Sign.'
  ] : [
    'Il presente certificato attesta l\u2019esistenza del documento con l\u2019impronta indicata nel registro V6 Sign',
    'e che ogni modifica successiva al contenuto e\u2019 rilevabile ricalcolando l\u2019hash. La data e\u2019 indicativa:',
    'senza marca temporale qualificata non ha valore di data certa eIDAS. NON attesta l\u2019autenticit\u00e0 delle',
    'firme apposte a penna ne\u2019 la veridicit\u00e0 del contenuto.'
  ]);

  return { cid, root };
}

/* Pagina di certificato di un LOTTO di deposito (attestazione di ricevimento
 * di piu' file): la STESSA grafica di tutti i certificati V6 Sign
 * (creaLayoutCertificato) con l'elenco dei file (nome, dimensione, SHA-256),
 * l'impronta del manifesto (hash del JSON canonico dei file), la dichiarazione
 * di arrivo (dichiarati dal mittente vs ricevuti e registrati) e la nota
 * legale adattata: attesta che i file elencati sono arrivati con quel
 * contenuto in data certa; i contenuti NON sono conservati dal server.
 * Ritorna { cid, root }. */
async function aggiungiPaginaCertificatoLotto(opts) {
  const doc = opts.doc;
  const l = opts.lotto || {};
  const cid = String(l.cid || 'V6L');
  const depositatoAt = String(l.depositatoAt || '');
  const files = Array.isArray(l.files) ? l.files : [];
  const manifestHash = /^[0-9a-fA-F]{64}$/.test(String(l.manifestHash)) ? String(l.manifestHash).toLowerCase()
    : crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const ingresso = (l.catena && l.catena.entry) ? String(l.catena.entry) : '';
  const root = crypto.createHash('sha256').update(manifestHash + ingresso + depositatoAt + cid).digest('hex');
  const issued = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  const dimensioneTotale = files.reduce((s, f) => s + (Number(f.dimensione) || 0), 0);
  const qualificataLotto = !!(l.tsa && l.tsa.ok && l.tsa.qualificata);

  const L = await creaLayoutCertificato(doc, opts.pdfLib, {
    intestazione: l.intestazione || ('CERTIFICATO DI DEPOSITO N. ' + cid),
    titolo: l.titolo || 'Certificato di ricevimento (lotto di documenti)',
    sottotitolo: l.sottotitolo || (qualificataLotto
      ? 'Attestazione di arrivo, integrit\u00e0 e data certa dell\u2019insieme di file elencato, depositato tramite V6 Sign'
      : 'Attestazione di arrivo e integrit\u00e0 dell\u2019insieme di file; la data ha valore secondo la marca temporale indicata'),
    issued,
    tsaOk: !!(l.tsa && l.tsa.ok),
    qualificata: !!(l.tsa && l.tsa.qualificata),
  });
  const { rgb } = L;
  const { tw, wrapTesto } = L;

  /* 1. lotto */
  L.section('1. IL LOTTO');
  L.kv('Nome del lotto', l.nome || 'lotto');
  L.kv('Depositato da', l.azienda || l.tenant || '-');
  L.kv('Registrato il', depositatoAt + ' (UTC)');
  L.kv('File dichiarati dal mittente', String(Number(l.dichiarati) || files.length));
  L.kv('File ricevuti e registrati', String(files.length));
  if ((Number(l.dichiarati) || files.length) !== files.length) {
    L.page.drawText('ATTENZIONE: il numero dichiarato non corrisponde ai file effettivamente arrivati.', { x: M + 110, y: L.y, size: 7.4, font: L.bold, color: rgb(0.72, 0.2, 0.05) });
    L.y -= 12;
  }
  L.kv('Dimensione totale', dimensioneTotale + ' byte');
  if (l.note) L.kv('Nota del mittente', l.note, true);
  L.y -= 6;

  /* 2. elenco dei file con hash */
  L.section('2. FILE DEL LOTTO (NOME, DIMENSIONE, SHA-256)');
  const colX = [M, M + 214, M + 274];
  const colW = [214, 60, W - M * 2 - 274];
  const colHead = () => {
    if (L.y < M + 70) L.newPage();
    L.page.drawRectangle({ x: M, y: L.y - 4, width: W - M * 2, height: 16, color: L.NAVY });
    let cx = M;
    for (const [i, t] of ['File', 'Byte', 'SHA-256'].entries()) {
      L.page.drawText(t, { x: cx + 3, y: L.y, size: 7.6, font: L.bold, color: L.WHITE });
      cx += colW[i];
    }
    L.y += 4;
  };
  colHead();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const righeNome = wrapTesto(L.pulito(String(f.nome || 'file')), (t) => tw(t, 7.4), colW[0] - 10);
    const alto = Math.max(righeNome.length, 4) * 9.5 + 8;
    if (L.y < M + alto) { L.newPage(); colHead(); }
    L.y -= 2;
    L.page.drawText(String(i + 1) + '.', { x: M + 3, y: L.y, size: 7.4, color: L.MUTED });
    for (const ln of righeNome) {
      L.page.drawText(ln, { x: M + 16, y: L.y, size: 7.4, color: L.INK });
      L.y -= 9.5;
    }
    L.page.drawText(String(f.dimensione || 0), { x: colX[1] + 3, y: L.y + (righeNome.length - 1) * 9.5, size: 7.4, color: L.INK });
    for (const riga of wrapHex(String(f.sha256 || ''), 32)) {
      L.page.drawText(riga, { x: colX[2] + 3, y: L.y, size: 7, color: L.INK });
      L.y -= 9.5;
    }
    L.y -= 6;
  }
  L.y -= 4;

  /* 3. impronta del manifesto */
  L.section('3. MANIFESTO DEL LOTTO');
  L.kv('Che cos\u2019\u00e8', 'L\u2019elenco dei file (nome, dimensione, hash) in forma canonica: cambia un file e cambia l\u2019impronta.', true);
  L.kv('Impronta del manifesto (SHA-256)', '');
  L.hash(manifestHash);

  /* 4. data certa */
  L.section(qualificataLotto ? '4. DATA CERTA' : '4. ANCORAGGIO TEMPORALE');
  if (l.tsa && l.tsa.ok) {
    L.kv('Marca temporale', 'RFC 3161 confermata da ' + (l.tsa.tsaUrl || 'gestore TSA') + ' il ' + l.tsa.at + (qualificataLotto ? ' (prestatore qualificato: data certa eIDAS)' : ' (TSA non qualificata: data indicativa, non data certa eIDAS)'), true);
  } else {
    const motivo = l.tsa && l.tsa.reason ? ' (' + l.tsa.reason + ')' : '';
    L.kv('Marca temporale', 'Non disponibile' + motivo + ': la data resta quella del registro V6', true);
    L.page.drawText('Finche\u2019 non e\u2019 riportato un ancoraggio verificabile, la data ha valore indicativo e non di data certa.', { x: M + 110, y: L.y, size: 7.2, color: L.MUTED });
    L.y -= 11;
  }
  L.y -= 6;

  /* 5. catena dei depositi */
  L.section('5. CATENA DEI DEPOSITI');
  L.kv('Ingresso precedente', (l.catena && l.catena.prev) ? l.catena.prev : '(primo deposito della catena)', true);
  L.kv('Ingresso del lotto', ingresso || '-', true);
  L.y -= 6;

  /* 6. impronta del certificato */
  L.section('6. IMPRONTA DEL CERTIFICATO');
  L.impronta(root, 'Hash radice del certificato (SHA-256 di: impronta manifesto + ingresso catena + data di deposito + numero certificato)');

  /* 7. verifica */
  L.section('7. VERIFICA');
  L.verifica(qrPayloadConBase(qrPayloadLotto(cid, root), cid, opts.baseUrl), [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. per ogni file che hai ricevuto, calcola lo SHA-256 e confrontalo con l\u2019elenco al punto 2;',
    '2. confronta l\u2019hash radice del punto 6 con quello del QR;',
    '3. la marca temporale (se presente) si verifica con openssl contro la TSA indicata.'
  ]);

  /* nota giuridica */
  L.notaLegale(qualificataLotto ? [
    'Il presente certificato attesta che i file elencati al punto 2, con le impronte indicate, sono',
    'arrivati al destinatario del deposito in data certa tramite V6 Sign: \u00e8 l\u2019attestazione di cosa',
    '\u00e8 arrivato (e di cosa eventualmente non \u00e8 arrivato). I CONTENUTI non sono conservati dal',
    'servizio: conservali tu. NON attesta l\u2019autenticit\u00e0 delle firme a penna ne\u2019 la veridicit\u00e0 dei',
    'contenuti; ogni modifica successiva a un file \u00e8 rilevabile ricalcolandone l\u2019hash.'
  ] : [
    'Il presente certificato attesta che i file elencati al punto 2, con le impronte indicate, sono',
    'arrivati al destinatario del deposito tramite V6 Sign. La data e\u2019 indicativa: senza marca',
    'temporale qualificata non ha valore di data certa eIDAS. I CONTENUTI non sono conservati dal',
    'servizio: conservali tu. NON attesta l\u2019autenticit\u00e0 delle firme a penna ne\u2019 la veridicit\u00e0 dei',
    'contenuti; ogni modifica successiva a un file \u00e8 rilevabile ricalcolandone l\u2019hash.'
  ]);

  return { cid, root };
}

module.exports = { aggiungiPaginaCertificato, aggiungiPaginaCertificatoDeposito, aggiungiPaginaCertificatoLotto, creaLayoutCertificato, qrPayloadFirma, qrPayloadDeposito, qrPayloadLotto, qrPayloadConBase };
