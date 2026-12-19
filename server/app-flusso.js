'use strict';

const FLUSSI_PRATICA = ['raccolta', 'da_validare', 'da_integrare', 'validata', 'disamina_manuale'];
const ESITI_VALIDAZIONE = ['ok', 'da-approfondire', 'bloccante'];

function normalizzaFlusso(p) {
  if (!p || typeof p !== 'object') return p;
  if (!FLUSSI_PRATICA.includes(p.flussoStato)) p.flussoStato = p.reportCid ? 'da_validare' : 'raccolta';
  if (!p.ambitoValidazione) p.ambitoValidazione = p.flussoStato === 'da_integrare' ? 'integrazione' : 'iniziale';
  if (!Array.isArray(p.reportVersioni)) p.reportVersioni = [];
  if (!p.validazione || typeof p.validazione !== 'object') p.validazione = null;
  return p;
}

function activeVoci(p, template, voceAttiva) {
  const t = template(p.tipologia);
  if (!t) return [];
  return t.checklist.filter((item) => item.obbligatoria && voceAttiva(item, p)).map((item) => ({
    item,
    voce: (p.voci || []).find((v) => v.codice === item.codice)
  })).filter((x) => x.voce);
}

function firmaFile(f) {
  const verifica = f && f.verifica ? f.verifica : {};
  return JSON.stringify([
    f && f.spedizioneId || '',
    f && f.fileId || '',
    f && f.entry || '',
    f && f.sha256 || '',
    verifica.esito || '',
    verifica.ocrDaRevisionare === true
  ]);
}

function firmeDi(v) {
  return (v && v.files || []).map(firmaFile).sort();
}

function snapshotDi(p) {
  const snapshot = {};
  for (const v of p.voci || []) {
    if (!v || v.esito !== 'ok' || v.esitoAuto === true || !(v.files || []).length) continue;
    if (!v.riconfermatoAt && !(v.files || []).every((f) => f.validazioneOperatore && f.validazioneOperatore.esito === 'ok')) continue;
    snapshot[v.codice] = firmeDi(v);
  }
  return snapshot;
}

function refusiDi(p) {
  const snapshot = p && p.validazione && p.validazione.snapshot;
  if (!snapshot || typeof snapshot !== 'object') return [];
  const refusi = [];
  for (const [codice, vecchia] of Object.entries(snapshot)) {
    const v = (p.voci || []).find((x) => x.codice === codice);
    const nuova = firmeDi(v);
    if (JSON.stringify(vecchia) !== JSON.stringify(nuova)) refusi.push({ codice, motivo: 'documenti_modificati' });
  }
  return refusi;
}

function revisionataManualmente(v) {
  if (!v || v.esitoAuto !== false || !(v.files || []).length) return false;
  if (v.riconfermatoAt) return true;
  return v.files.every((f) => f.validazioneOperatore && f.validazioneOperatore.esito);
}

function voceValitata(p, v) {
  if (!v || v.esito !== 'ok' || v.esitoAuto === true || !(v.files || []).length) return false;
  const snapshot = p.validazione && p.validazione.snapshot && p.validazione.snapshot[v.codice];
  if (snapshot) return JSON.stringify(firmeDi(v)) === JSON.stringify(snapshot) && revisionataManualmente(v);
  return revisionataManualmente(v);
}

function pendingValidazione(p, voci) {
  normalizzaFlusso(p);
  const integration = p.ambitoValidazione === 'integrazione' && p.validazione && p.validazione.snapshot;
  const pending = [];
  for (const { item, voce: v } of voci) {
    if (!(v.files || []).length) continue;
    if (integration) {
      const snapshot = p.validazione.snapshot[item.codice];
      if (snapshot && JSON.stringify(snapshot) !== JSON.stringify(firmeDi(v))) {
        pending.push(item.codice);
        continue;
      }
      if (!snapshot && voceValitata(p, v)) continue;
    }
    const revisionataNonOk = v.esitoAuto === false && revisionataManualmente(v) && (v.esito === 'bloccante' || v.esito === 'da-approfondire');
    if (!voceValitata(p, v) && !revisionataNonOk) pending.push(item.codice);
  }
  return pending;
}

function preparaDopoAnalisi(p, voci, val, now) {
  normalizzaFlusso(p);
  const prima = p.flussoStato;
  const refusi = refusiDi(p);
  const timestamp = typeof now === 'function' ? now() : Date.now();
  if (refusi.length) {
    p.flussoStato = 'disamina_manuale';
    p.ambitoValidazione = 'manuale';
    p.validazione = Object.assign({}, p.validazione || {}, { refusi, ultimaAnalisiAt: timestamp });
  } else if (prima === 'disamina_manuale') {
    p.validazione = Object.assign({}, p.validazione || {}, { ultimaAnalisiAt: timestamp, refusi: [] });
  } else if (prima === 'da_integrare') {
    if (!val.senzaDocumento.length) {
      p.flussoStato = 'da_validare';
      p.ambitoValidazione = 'integrazione';
    }
  } else if (prima === 'validata') {
    if (val.senzaDocumento.length) {
      p.flussoStato = 'da_integrare';
      p.ambitoValidazione = 'integrazione';
    } else if (pendingValidazione(p, voci).length) {
      p.flussoStato = 'da_validare';
      p.ambitoValidazione = 'integrazione';
    }
  } else {
    const haDocumenti = voci.some(({ voce: v }) => (v.files || []).length);
    p.flussoStato = haDocumenti ? 'da_validare' : 'da_integrare';
    p.ambitoValidazione = haDocumenti ? (prima === 'da_validare' ? p.ambitoValidazione : 'iniziale') : 'integrazione';
  }
  p.aggiornataAt = timestamp;
  return { ok: true, stato: p.flussoStato, refusi, pending: pendingValidazione(p, voci) };
}

function validaDocumento(p, codice, ref, now) {
  normalizzaFlusso(p);
  const v = (p.voci || []).find((x) => x.codice === String(codice || ''));
  if (!v) return { ok: false, error: 'Voce di checklist non trovata' };
  const files = v.files || [];
  if (!files.length) return { ok: false, error: 'Voce senza documento da validare' };
  let file = null;
  if (ref && ref.fileId) file = files.find((f) => String(f.fileId) === String(ref.fileId) && (!ref.spedizioneId || f.spedizioneId === ref.spedizioneId));
  else if (files.length === 1) file = files[0];
  if (!file) return { ok: false, error: 'Seleziona il documento da validare' };
  const esito = String((ref && ref.esito) || '');
  if (!ESITI_VALIDAZIONE.includes(esito)) return { ok: false, error: 'Esito di validazione non valido' };
  const timestamp = typeof now === 'function' ? now() : Date.now();
  file.validazioneOperatore = {
    esito,
    note: String((ref && ref.note) || '').trim().slice(0, 300) || null,
    operatore: String((ref && ref.operatore) || 'operatore').trim().slice(0, 120) || 'operatore',
    at: timestamp
  };
  const tuttiRevisionati = files.every((f) => f.validazioneOperatore && f.validazioneOperatore.esito);
  if (!tuttiRevisionati) {
    v.esito = '';
    v.stato = 'caricata';
    v.esitoAuto = true;
    v.riconfermatoAt = null;
  } else if (files.some((f) => f.validazioneOperatore.esito === 'bloccante')) {
    v.esito = 'bloccante';
    v.stato = 'caricata';
    v.esitoAuto = false;
    v.riconfermatoAt = timestamp;
  } else if (files.some((f) => f.validazioneOperatore.esito === 'da-approfondire')) {
    v.esito = 'da-approfondire';
    v.stato = 'caricata';
    v.esitoAuto = false;
    v.riconfermatoAt = timestamp;
  } else {
    v.esito = 'ok';
    v.stato = 'certificata';
    v.esitoAuto = false;
    v.riconfermatoAt = timestamp;
  }
  v.aggiornataAt = timestamp;
  p.aggiornataAt = timestamp;
  return { ok: true, voce: v, file };
}

function finalizzaValidazione(p, voci, val, now, operatore) {
  normalizzaFlusso(p);
  const timestamp = typeof now === 'function' ? now() : Date.now();
  const refusi = refusiDi(p);
  const refusiAperti = refusi.filter(({ codice }) => {
    const v = (p.voci || []).find((x) => x.codice === codice);
    return !v || v.esito !== 'ok' || !revisionataManualmente(v);
  });
  if (refusiAperti.length) {
    p.flussoStato = 'disamina_manuale';
    p.ambitoValidazione = 'manuale';
    p.validazione = Object.assign({}, p.validazione || {}, { at: timestamp, operatore: String(operatore || 'operatore').slice(0, 120), refusi: refusiAperti });
    return { ok: true, stato: p.flussoStato, refusi: refusiAperti, pending: [], mancanti: val.senzaDocumento };
  }
  const pending = pendingValidazione(p, voci).filter((codice) => !refusi.some((r) => r.codice === codice));
  if (pending.length) return { ok: false, error: 'Validare prima i documenti ancora in attesa', codici: pending };
  const bloccati = voci.filter(({ voce: v }) => (v.files || []).length && revisionataManualmente(v) && (v.esito === 'bloccante' || v.esito === 'da-approfondire')).map(({ item }) => item.codice);
  if (bloccati.length) {
    p.flussoStato = 'disamina_manuale';
    p.ambitoValidazione = 'manuale';
    p.validazione = Object.assign({}, p.validazione || {}, { at: timestamp, operatore: String(operatore || 'operatore').slice(0, 120), refusi: [], bloccati, snapshot: snapshotDi(p) });
    return { ok: true, stato: p.flussoStato, refusi: [], pending: [], bloccati, mancanti: val.senzaDocumento };
  }
  const mancanti = val.senzaDocumento.slice();
  p.flussoStato = mancanti.length ? 'da_integrare' : 'validata';
  p.ambitoValidazione = mancanti.length ? 'integrazione' : 'completa';
  p.validazione = {
    at: timestamp,
    operatore: String(operatore || 'operatore').slice(0, 120),
    ambito: p.ambitoValidazione,
    snapshot: snapshotDi(p),
    mancanti,
    refusi: [],
    pending: []
  };
  p.aggiornataAt = timestamp;
  return { ok: true, stato: p.flussoStato, refusi: [], pending: [], mancanti };
}

module.exports = {
  FLUSSI_PRATICA,
  ESITI_VALIDAZIONE,
  normalizzaFlusso,
  activeVoci,
  firmaFile,
  firmeDi,
  snapshotDi,
  refusiDi,
  pendingValidazione,
  preparaDopoAnalisi,
  validaDocumento,
  finalizzaValidazione
};
