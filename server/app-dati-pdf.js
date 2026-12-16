/* Controllo dei dati azienda scritti DENTRO un PDF in arrivo: estrazione del
 * testo con pdfjs (best-effort: PDF senza layer di testo, tipicamente
 * scansioni, dichiarati "non controllabili"), riconoscimento di P.IVA,
 * codice fiscale e ragione sociale, verifica formale dei checksum e
 * confronto con i dati registrati dall'azienda mittente nella sua scheda
 * ("Dati azienda" nelle impostazioni). Il confronto P.IVA <-> ragione sociale
 * nel mondo reale richiederebbe un registro esterno (API camerali): qui si
 * verificano la validita' formale e la coerenza con i dati V6 noti.
 * Fail-open: qualunque problema di estrazione non blocca la firma. */
'use strict';

const PIVA_LABEL = /(?:p\.\s?iva|p\.\s?i\.|partita\s+iva|vat(?:\s+(?:no\.?|nr\.?|number))?)\s*[:.\-]?\s*(?:it)?\s*([0-9]{11})/gi;
const PIVA_IT = /\bIT\s*([0-9]{11})\b/g;
const CF_RE = /\b([A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z])\b/g;
const RAGIONE_LABEL = /(?:ragione\s+sociale|denominazione(?:\s+sociale)?|societa\u0300|societ\u00e0)\s*[:\-]?\s*([^\n\r]{2,120})/gi;

/* Checksum della P.IVA italiana: posizioni dispari sommate, pari raddoppiate
 * con eventuale -9; il cifro di controllo e' (10 - somma % 10) % 10. */
function pivaValida(piva) {
  const p = String(piva || '').trim();
  if (!/^[0-9]{11}$/.test(p)) return false;
  let somma = 0;
  for (let i = 0; i < 10; i++) {
    let d = Number(p[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    somma += d;
  }
  return ((10 - (somma % 10)) % 10) === Number(p[10]);
}

/* Checksum del codice fiscale: tabella dei valori nelle posizioni dispari e
 * pari, il carattere di controllo e' la lettera (somma % 26). */
const CF_DISPARI = { 0: 1, 1: 0, 2: 5, 3: 7, 4: 9, 5: 13, 6: 15, 7: 17, 8: 19, 9: 21, A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21, K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14, U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23 };
function cfValido(cf) {
  const c = String(cf || '').toUpperCase();
  if (!/^[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]$/.test(c)) return false;
  let somma = 0;
  for (let i = 0; i < 15; i++) {
    const carattere = c[i];
    if (i % 2 === 0) {
      if (!(carattere in CF_DISPARI)) return false;
      somma += CF_DISPARI[carattere];
    } else {
      somma += /[0-9]/.test(carattere) ? Number(carattere) : carattere.charCodeAt(0) - 65;
    }
  }
  return String.fromCharCode(65 + (somma % 26)) === c[15];
}

/* Testo delle prime pagine (limitate per tempo di CPU): giuntura con a-capo
 * dove pdfjs segnala fine riga (hasEOL), cosi' le etichette restano leggibili. */
async function estraiTestoPdf(bytes, opzioni) {
  const maxPagine = Math.max(1, Math.min(Number((opzioni || {}).pagine) || 3, 10));
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true
  }).promise;
  let testo = '';
  for (let i = 1; i <= Math.min(pdf.numPages, maxPagine); i++) {
    const pagina = await pdf.getPage(i);
    const contenuto = await pagina.getTextContent();
    testo += contenuto.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  return testo;
}

function distinte(valori) {
  return Array.from(new Set(valori.map((v) => String(v || '').trim()).filter(Boolean)));
}

/* VIES (VAT Information Exchange System, UE): dice se una P.IVA ESISTE ed e'
 * attiva nel registro IVA europeo. Gratis e senza chiave, ma non restituisce
 * la ragione sociale (tolta nel 2020 per privacy): colma il buio del checksum,
 * che una P.IVA inventata puo' superare. Fail-open completo: rete lenta o
 * servizio giu' -> 'non-disponibile' e nessun giudizio. Disattivabile con
 * V6_VIES_OFF=1 (test). */
async function verificaVies(piva, opzioni) {
  const f = (opzioni && opzioni.fetchImpl) || (typeof fetch === 'function' ? fetch : null);
  if (!f) return { stato: 'non-disponibile' };
  if (!opzioni || !opzioni.fetchImpl) {
    if (process.env.V6_VIES_OFF === '1') return { stato: 'non-disponibile' };
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const r = await f('https://ec.europa.eu/taxation_customs/vies/rest-api/ms/IT/vat/' + encodeURIComponent(piva), { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) return { stato: 'non-disponibile' };
    const dati = await r.json();
    if (dati && typeof dati.isValid === 'boolean') return { stato: dati.isValid ? 'valida' : 'non-valida' };
    return { stato: 'non-disponibile' };
  } catch (_) {
    return { stato: 'non-disponibile' };
  }
}

/* Riconoscimento dei dati azienda nel testo: P.IVA (per etichetta o prefisso
 * IT), codici fiscali, ragione sociale per etichetta. Ritorna anche la
 * validita' formale di cio' che trova. */
function trovaDatiAzienda(testo) {
  const t = String(testo || '');
  const piva = [];
  for (const rx of [PIVA_LABEL, PIVA_IT]) {
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(t)) !== null) piva.push(m[1]);
  }
  const cf = [];
  CF_RE.lastIndex = 0;
  let m;
  while ((m = CF_RE.exec(t)) !== null) cf.push(m[1]);
  const ragioni = [];
  RAGIONE_LABEL.lastIndex = 0;
  while ((m = RAGIONE_LABEL.exec(t)) !== null) {
    const valore = m[1].replace(/\s{2,}/g, ' ').trim();
    if (valore) ragioni.push(valore);
  }
  return {
    piva: distinte(piva).slice(0, 3),
    cf: distinte(cf).slice(0, 3),
    ragione_sociale: ragioni[0] || ''
  };
}

/* Confronto tollerante di nomi di societa': minuscolo, senza punteggiatura e
 * senza le forme giuridiche piu' comuni (S.r.l., S.p.A., snc...). */
function nomiCompatibili(a, b) {
  const pulisci = (s) => String(s || '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(srl|spa|sapa|snc|sas|ssa|soc|coop|societa|cooperativa|azienda|individuale|semplice|risposta|responsabilita|limitata|per|azioni|in|collettivo|accomandita)\b/g, ' ')
    .replace(/\s{2,}/g, ' ').trim();
  const x = pulisci(a);
  const y = pulisci(b);
  if (!x || !y) return true;
  return x.includes(y) || y.includes(x);
}

/* Verifica completa: esiti formali (checksum) + coerenza con i dati registrati
 * del mittente (se la scheda "Dati azienda" e' compilata). Ritorna
 * { esito: 'ok'|'warn'|'err'|'non-controllabile', messaggi: [{livello, testo}] }. */
function valutaDati(trovati, datiMittente, opzioni) {
  const messaggi = [];
  let livello = 'ok';
  const alza = (l) => {
    if (l === 'err' || (l === 'warn' && livello === 'ok')) livello = l;
  };
  /* Switch per azienda: controllo.piva=false spegne tutto il blocco P.IVA
   * (checksum, confronto col mittente), controllo.vies=false le query VIES. */
  const ctrl = (opzioni && opzioni.controllo && typeof opzioni.controllo === 'object') ? opzioni.controllo : {};
  const pivaOn = ctrl.piva !== false;
  const pivaEffettive = pivaOn ? trovati.piva : [];
  if (!pivaEffettive.length && !trovati.cf.length && !trovati.ragione_sociale) {
    messaggi.push({ livello: 'warn', testo: 'Nel documento non sono stati trovati dati azienda riconoscibili (P.IVA, codice fiscale o ragione sociale): controlla a mano.' });
    alza('warn');
    return { esito: livello, messaggi };
  }
  const vies = (opzioni && opzioni.vies && ctrl.vies !== false && typeof opzioni.vies === 'object') ? opzioni.vies : {};
  if (pivaOn) {
  for (const p of trovati.piva) {
    if (pivaValida(p)) {
      messaggi.push({ livello: 'ok', testo: 'P.IVA ' + p + ': formalmente valida (checksum corretto).' });
      const v = vies[p];
      if (v && v.stato === 'valida') {
        messaggi.push({ livello: 'ok', testo: 'P.IVA ' + p + ': risulta attiva a VIES, il registro IVA europeo.' });
      } else if (v && v.stato === 'non-valida') {
        messaggi.push({ livello: 'err', testo: 'P.IVA ' + p + ': NON risulta attiva a VIES (registro IVA europeo): potrebbe essere inesistente o cessata.' });
        alza('err');
      }
    } else {
      messaggi.push({ livello: 'err', testo: 'P.IVA ' + p + ': FORMALMENTE NON VALIDA (checksum errato): e\u2019 un segnale classico di documento contraffatto.' });
      alza('err');
    }
  }
  if (trovati.piva.length > 1) {
    messaggi.push({ livello: 'warn', testo: 'Nel documento compaiono P.IVA diverse (' + trovati.piva.join(', ') + '): verifica quale sia quella giusta.' });
    alza('warn');
  }
  }
  for (const c of trovati.cf) {
    if (!cfValido(c)) {
      messaggi.push({ livello: 'warn', testo: 'Codice fiscale ' + c + ': formalmente non valido (checksum errato).' });
      alza('warn');
    }
  }
  const mitt = datiMittente && typeof datiMittente === 'object' ? datiMittente : {};
  if (pivaOn && mitt.piva && trovati.piva.length && !trovati.piva.includes(String(mitt.piva).trim())) {
    messaggi.push({ livello: 'err', testo: 'La P.IVA nel documento (' + trovati.piva.join(', ') + ') \u00e8 DIVERSA da quella registrata dall\u2019azienda mittente (' + String(mitt.piva).trim() + ').' });
    alza('err');
  } else if (pivaOn && mitt.piva && trovati.piva.includes(String(mitt.piva).trim())) {
    messaggi.push({ livello: 'ok', testo: 'P.IVA coerente con i dati registrati dall\u2019azienda mittente.' });
  }
  if (mitt.ragione_sociale && trovati.ragione_sociale && !nomiCompatibili(trovati.ragione_sociale, mitt.ragione_sociale)) {
    messaggi.push({ livello: 'warn', testo: 'La ragione sociale nel documento ("' + trovati.ragione_sociale + '") non corrisponde a quella registrata dall\u2019azienda mittente ("' + String(mitt.ragione_sociale).trim() + '").' });
    alza('warn');
  }
  if (mitt.cf && trovati.cf.length && !trovati.cf.includes(String(mitt.cf).trim().toUpperCase())) {
    messaggi.push({ livello: 'warn', testo: 'Il codice fiscale nel documento (' + trovati.cf.join(', ') + ') \u00e8 diverso da quello registrato dall\u2019azienda mittente (' + String(mitt.cf).trim() + ').' });
    alza('warn');
  }
  if (!messaggi.some((x) => x.livello !== 'ok')) {
    messaggi.push({ livello: 'ok', testo: 'Nessuna anomalia nei dati azienda trovati nel documento.' });
  }
  return { esito: livello, messaggi };
}

/* Orchestrazione: estrazione + riconoscimento + verifica, con query VIES per
 * le P.IVA formalmente valide (max 2, in serie, 4s l'una). Mai un throw. */
async function controllaDocumento(bytes, datiMittente, opzioni) {
  try {
    const testo = await estraiTestoPdf(bytes, { pagine: 3 });
    if (!String(testo).trim()) {
      return { esito: 'non-controllabile', messaggi: [{ livello: 'warn', testo: 'Il PDF non ha un layer di testo (probabile scansione): il controllo automatico non puo\u2019 leggere i dati. Verifica a mano.' }] };
    }
    const trovati = trovaDatiAzienda(testo);
    const ctrl = (opzioni && opzioni.controllo && typeof opzioni.controllo === 'object') ? opzioni.controllo : {};
    const vies = {};
    if (ctrl.piva !== false && ctrl.vies !== false && process.env.V6_VIES_OFF !== '1') {
      for (const p of trovati.piva.filter((x) => pivaValida(x)).slice(0, 2)) {
        vies[p] = await verificaVies(p, opzioni);
      }
    }
    return valutaDati(trovati, datiMittente, { vies, controllo: ctrl });
  } catch (err) {
    return { esito: 'non-controllabile', messaggi: [{ livello: 'warn', testo: 'Lettura del PDF non riuscita: controllo automatico saltato. Verifica a mano.' }] };
  }
}

module.exports = {
  pivaValida,
  cfValido,
  verificaVies,
  estraiTestoPdf,
  trovaDatiAzienda,
  valutaDati,
  controllaDocumento
};
