/* Parser posizionale del cassetto fiscale della Piattaforma cessione
 * crediti (Agenzia delle Entrate, pagina «Monitoraggio crediti tracciabili»).
 * Il PDF esportato dal portale ha un layer di testo: niente OCR. Le tabelle
 * hanno 13 colonne numeriche con importi ALLINEATI A DESTRA per colonna:
 * l'assegnazione usa il bordo destro dell'importo (x + larghezza), non
 * l'ordine di disegno del testo, che nel PDF della piattaforma non segue
 * l'ordine visivo. Ogni sezione (codice tributo) e' validata contro la sua
 * riga «Totale» e le sezioni contro la riga «Totali»; ogni riga e'
 * riconciliata col suo residuo (accettati meno ceduti). Il parser PROPONE:
 * la conferma resta all'operatore. */
'use strict';

const MONEY_RE = /^\d{1,3}(?:\.\d{3})*,\d{2}$/;
const ANNO_RE = /^20[2-3]\d$/;
const GAP_COLONNA = 8;

const COLONNE = [
  'ricevutiInAttesa', 'ricevutiAccettati', 'ricevutiRifiutati',
  'cedutiInAttesa', 'cedutiAccettati', 'cedutiRifiutati',
  'fruibiliF24',
  'cedibileChiunquePoiTre', 'cedibileTreVolte', 'cedibileDueVolte', 'cedibileUnaVolta', 'cedibileSoloCorrentisti', 'nonCedibile'
];

/* Posizioni (x, y, larghezza) di ogni frammento di testo, per pagina. */
async function estraiPosizioniPdf(bytes, opzioni) {
  const maxPagine = Math.max(1, Math.min(Number((opzioni || {}).pagine) || 20, 60));
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true
  }).promise;
  const items = [];
  for (let i = 1; i <= Math.min(pdf.numPages, maxPagine); i++) {
    const pagina = await pdf.getPage(i);
    const tc = await pagina.getTextContent();
    for (const it of tc.items) {
      const str = String(it.str || '');
      if (!str.trim()) continue;
      items.push({ str, x: it.transform[4], y: it.transform[5], w: it.width || 0, pagina: i });
    }
  }
  return items;
}

/* Righe logiche: frammenti sulla stessa y (tolleranza 2.5pt) ordinati per x;
 * i frammenti attigui (gap < 2pt) si fondono in un'unica cella, cosi' un
 * importo spezzato dal PDF resta un solo numero. */
function righeLogiche(items) {
  const perPagina = new Map();
  for (const it of items) {
    if (!perPagina.has(it.pagina)) perPagina.set(it.pagina, []);
    perPagina.get(it.pagina).push(it);
  }
  const righe = [];
  for (const pagina of Array.from(perPagina.keys()).sort((a, b) => a - b)) {
    const gruppi = new Map();
    for (const it of perPagina.get(pagina)) {
      let trovata = null;
      for (const [ky, celle] of gruppi) { void celle; if (Math.abs(ky - it.y) <= 2.5) { trovata = ky; break; } }
      if (trovata === null) gruppi.set(it.y, [it]);
      else gruppi.get(trovata).push(it);
    }
    const ys = Array.from(gruppi.keys()).sort((a, b) => b - a);
    for (const y of ys) {
      const celle = gruppi.get(y)
        .map((it) => ({ str: it.str, x: it.x, dx: it.x + it.w }))
        .sort((a, b) => a.x - b.x);
      const fuse = [];
      for (const c of celle) {
        const prev = fuse[fuse.length - 1];
        if (prev && c.x - prev.dx < 2) {
          prev.str += (/\s$/.test(prev.str) || /^\s/.test(c.str) ? '' : '') + c.str;
          prev.dx = Math.max(prev.dx, c.dx);
        } else fuse.push({ str: c.str, x: c.x, dx: c.dx });
      }
      righe.push({ pagina, y, celle: fuse.map((c) => ({ str: c.str.trim(), x: c.x, dx: c.dx })).filter((c) => c.str) });
    }
  }
  return righe;
}

function testoRiga(ln) {
  return ln.celle.map((c) => c.str).join(' ');
}

function importoDa(str) {
  if (!MONEY_RE.test(str)) return null;
  return Number(str.replace(/\./g, '').replace(',', '.'));
}

/* Profilo colonne di una sezione: i bordi destri degli importi si raggruppano
 * in 13 colonne (allineamento a destra). Se le colonne trovate non sono 13,
 * la sezione e' comunque restituita ma le righe restano senza importi. */
function profiloColonne(righe) {
  const dx = [];
  for (const ln of righe) for (const c of ln.celle) if (MONEY_RE.test(c.str)) dx.push(c.dx);
  dx.sort((a, b) => a - b);
  const cluster = [];
  for (const v of dx) {
    const last = cluster[cluster.length - 1];
    if (last && v - last.dxMax <= GAP_COLONNA) {
      last.valori.push(v);
      last.dxMax = Math.max(last.dxMax, v);
    } else cluster.push({ dxMax: v, valori: [v] });
  }
  const centri = cluster.map((c) => c.valori.reduce((s, v) => s + v, 0) / c.valori.length).sort((a, b) => a - b);
  return centri.length === COLONNE.length ? centri : null;
}

function assegnaValori(ln, centri) {
  const valori = {};
  let resto = 0;
  for (const c of ln.celle) {
    const v = importoDa(c.str);
    if (v === null) continue;
    if (!centri) { resto += 1; continue; }
    let migliore = 0;
    for (let i = 1; i < centri.length; i++) if (Math.abs(c.dx - centri[i]) < Math.abs(c.dx - centri[migliore])) migliore = i;
    valori[COLONNE[migliore]] = v;
  }
  return { valori, celleNumeriche: Object.keys(valori).length + resto };
}

function rigaDa(ln, sezione, centri) {
  const { valori } = assegnaValori(ln, centri);
  const g = (k) => (valori[k] !== undefined ? valori[k] : null);
  const ricevuti = { inAttesa: g('ricevutiInAttesa'), accettati: g('ricevutiAccettati'), rifiutati: g('ricevutiRifiutati') };
  const ceduti = { inAttesa: g('cedutiInAttesa'), accettati: g('cedutiAccettati'), rifiutati: g('cedutiRifiutati') };
  const cedibilita = {
    aChiunquePoiTreVolte: g('cedibileChiunquePoiTre'),
    treVolteQualificati: g('cedibileTreVolte'),
    dueVolteQualificati: g('cedibileDueVolte'),
    unaVoltaQualificati: g('cedibileUnaVolta'),
    soloCorrentisti: g('cedibileSoloCorrentisti'),
    nonCedibile: g('nonCedibile')
  };
  const fruibiliF24 = g('fruibiliF24');
  const sommaCedibile = Object.values(cedibilita).reduce((s, v) => s + (v || 0), 0);
  const residuo = Math.max(0, (ricevuti.accettati || 0) - (ceduti.inAttesa || 0) - (ceduti.accettati || 0));
  const riga = {
    codiceTributo: sezione.codiceTributo,
    descrizione: sezione.descrizione,
    anno: Number(ln.celle[0].str),
    valori,
    creditiRicevuti: ricevuti,
    creditiCeduti: ceduti,
    fruibiliF24,
    cedibilita,
    residuoCedibile: Math.max(0, residuo - (fruibiliF24 || 0)),
    residuo: Number(residuo.toFixed(2)),
    completa: Object.keys(valori).length === COLONNE.length
  };
  if (riga.completa && Math.abs((fruibiliF24 || 0) + sommaCedibile - residuo) > 0.02) {
    riga.segnalazione = 'Residuo incoerente: accettati ' + residuo.toFixed(2)
      + ' ma fruibili F24 + cedibilita\u2019 = ' + ((fruibiliF24 || 0) + sommaCedibile).toFixed(2);
  }
  return riga;
}

function parsaCassettoPiattaforma(items) {
  const linee = righeLogiche(items);
  const intestazione = { utenza: null, ragioneSociale: null, utente: null, dataStampa: null };
  const sezioni = [];
  const controlli = [];
  let totaliGenerali = null;
  let corrente = null;
  let attesaRagione = false;

  for (const ln of linee) {
    const testo = testoRiga(ln);

    const mData = /(\d{2}\/\d{2}\/\d{2,4}),\s*(\d{1,2}:\d{2})/.exec(testo);
    if (mData && !intestazione.dataStampa) intestazione.dataStampa = mData[1] + ' ' + mData[2];

    const mUtenza = /utenza di lavoro\s*:?\s*([0-9]{6,15})/i.exec(testo);
    if (mUtenza) { intestazione.utenza = mUtenza[1]; attesaRagione = true; continue; }
    const mUtente = /utente\s*:?\s*([A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z])/.exec(testo);
    if (mUtente) intestazione.utente = mUtente[1];

    if (attesaRagione) {
      const soloMaiuscole = /^[A-Z0-9][A-Z0-9 .,'"&-]{4,99}$/.test(testo)
        && !/esci|portale|piattaforma|monitoraggio|utenza|utente|home/i.test(testo);
      if (soloMaiuscole) { intestazione.ragioneSociale = testo; attesaRagione = false; }
    }

    const mCodice = /Codice tributo (\d{4})\s*-\s*(.+)/.exec(testo);
    if (mCodice) {
      /* La piattaforma ripete l'intestazione della sezione a ogni cambio
       * pagina: se l'ultimo codice e' lo stesso, la tabella continua. */
      const ultima = sezioni[sezioni.length - 1];
      if (ultima && ultima.codiceTributo === mCodice[1]) corrente = ultima;
      else {
        corrente = { codiceTributo: mCodice[1], descrizione: mCodice[2].trim(), righe: [], totale: null, righeLogiche: [] };
        sezioni.push(corrente);
      }
      continue;
    }
    if (!corrente) continue;

    const prima = ln.celle[0];
    if (!prima) continue;
    if (/^total[ei]$/i.test(prima.str)) {
      const centri = profiloColonne(corrente.righeLogiche.concat([ln]));
      const { valori } = assegnaValori(ln, centri);
      if (Object.keys(valori).length === COLONNE.length) {
        if (/^totali$/i.test(prima.str)) totaliGenerali = valori;
        else corrente.totale = valori;
      } else {        controlli.push('Riga ' + prima.str + ' del codice ' + corrente.codiceTributo + ' con ' + Object.keys(valori).length + ' importi invece di ' + COLONNE.length + ': non usata per la validazione.');
      }
      if (/^totali$/i.test(prima.str)) corrente = null;
      continue;
    }
    if (ANNO_RE.test(prima.str) && prima.x < 80) {
      corrente.righeLogiche.push(ln);
      continue;
    }
  }

  const righe = [];
  for (const sezione of sezioni) {
    const centri = profiloColonne(sezione.righeLogiche);
    if (!centri) {
      controlli.push('Codice ' + sezione.codiceTributo + ': colonne non riconoscibili (' + new Set(sezione.righeLogiche.map((l) => l.celle.filter((c) => MONEY_RE.test(c.str)).length)).size + ' larghezze di riga diverse), righe riportate senza importi.');
    }
    for (const ln of sezione.righeLogiche) {
      const r = rigaDa(ln, sezione, centri);
      if (!r.completa) r.segnalazione = r.segnalazione || 'Riga con meno di ' + COLONNE.length + ' importi riconosciuti: da controllare a mano.';
      if (r.segnalazione) controlli.push('Codice ' + sezione.codiceTributo + ' anno ' + r.anno + ': ' + r.segnalazione);
      righe.push(r);
    }
    sezione.righe = sezione.righeLogiche.map((ln) => rigaDa(ln, sezione, centri));
    delete sezione.righeLogiche;
    if (!sezione.totale) controlli.push('Codice ' + sezione.codiceTributo + ': riga Totale non trovata, somma non verificabile.');
  }

  /* Validazione: somma delle righe contro la riga Totale di ogni sezione,
   * e somma delle sezioni contro la riga Totali generale. */
  for (const sezione of sezioni) {
    if (!sezione.totale) continue;
    for (const col of COLONNE) {
      const somma = Number(sezione.righe.reduce((s, r) => s + (r.valori[col] || 0), 0).toFixed(2));
      const atteso = sezione.totale[col] || 0;
      if (Math.abs(somma - atteso) > 0.02) {
        controlli.push('Codice ' + sezione.codiceTributo + ': la somma delle annualita\u2019 di ' + col + ' (' + somma.toFixed(2) + ') non torna con il Totale (' + atteso.toFixed(2) + ').');
      }
    }
  }
  if (totaliGenerali) {
    for (const col of COLONNE) {
      const somma = Number(sezioni.reduce((s, sez) => s + ((sez.totale || {})[col] || 0), 0).toFixed(2));
      const atteso = totaliGenerali[col] || 0;
      if (Math.abs(somma - atteso) > 0.02) {
        controlli.push('Totali generali: ' + col + ' somma delle sezioni ' + somma.toFixed(2) + ' invece di ' + atteso.toFixed(2) + '.');
      }
    }
  }

  return {
    ok: sezioni.length > 0,
    intestazione,
    sezioni,
    totali: totaliGenerali,
    controlli,
    righe
  };
}

/* Aggregazione per anno (la chiave delle quote della pratica): somma degli
 * accettati di tutti i codici tributo, stato cassetto proposto dal residuo
 * (tutto ceduto -> 'ceduto', residuo presente -> 'attivo') e il dettaglio
 * per codice tributo, che l'operatore vede prima di confermare. */
function aggregaPerAnno(righe) {
  const perAnno = new Map();
  for (const r of righe) {
    if (!perAnno.has(r.anno)) perAnno.set(r.anno, { anno: r.anno, importoNominale: 0, importoCedibile: null, statoCassetto: null, dettaglio: [] });
    const a = perAnno.get(r.anno);
    a.importoNominale = Number((a.importoNominale + (r.creditiRicevuti.accettati || 0)).toFixed(2));
    a.statoCassetto = r.residuo > 0.01 ? 'attivo' : (r.creditiCeduti.accettati || 0) > 0 ? 'ceduto' : a.statoCassetto;
    a.dettaglio.push({
      codiceTributo: r.codiceTributo,
      descrizione: r.descrizione,
      accettati: r.creditiRicevuti.accettati,
      ceduti: r.creditiCeduti.accettati,
      residuo: r.residuo,
      residuoCedibile: r.residuoCedibile,
      fruibiliF24: r.fruibiliF24
    });
  }
  return Array.from(perAnno.values()).sort((a, b) => a.anno - b.anno);
}

module.exports = { estraiPosizioniPdf, parsaCassettoPiattaforma, aggregaPerAnno, righeLogiche };
