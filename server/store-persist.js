/* Persistenza durabile degli store di V6 Sign.
 *
 * Fino ad agora partner, modelli e inviti vivevano su /tmp (perso a ogni
 * riavvio su Render free) e l'archivio dei documenti firmati e le envelope
 * SaaS vivevano solo in RAM: un riavvio cancellava l'archivio di un cliente.
 * Questo modulo centralizza la scrittura su disco con:
 *  - directory dati configurabile con V6_DATA_DIR (su Render: il mount del
 *    disco persistente, es. /var/data); default resta /tmp per compatibilita';
 *  - scritture atomiche (file temporaneo + rename: un crash a meta' scrittura
 *    non corrompe mai il file precedente);
 *  - fallback di lettura sul vecchio percorso /tmp: un deploy che attiva il
 *    disco persistente recupera i dati scritti prima della migrazione.
 * Le scritture restano best-effort (mai lanciare per un errore disco), ma con
 * V6_DATA_DIR su disco persistente sopravvivono al riavvio. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cryptoData = require('./app-crypto.js');
const mirror = require('./store-mirror.js');

let dirPronta = '';

/* Verifica che la directory sia davvero scrivibile: su Render free una
 * V6_DATA_DIR tipo /data (senza disco montato) esiste solo come idea: mkdir
 * sulla root fallisce con EACCES e ogni scrittura fallirebbe in silenzio. */
function scrivibile(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const prova = path.join(dir, '.v6-test-scrittura');
    fs.writeFileSync(prova, 'ok');
    fs.unlinkSync(prova);
    return true;
  } catch (_) {
    return false;
  }
}

function dataDir() {
  let dir = String(process.env.V6_DATA_DIR || '').trim() || os.tmpdir();
  if (dirPronta !== dir) {
    if (!scrivibile(dir)) {
      const alternativa = path.join(os.tmpdir(), 'v6-dati');
      console.error('V6_DATA_DIR "' + dir + '" non scrivibile: uso "' + alternativa + '" (la durabilita\u2019 resta garantita dal mirror Supabase)');
      dir = alternativa;
    }
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* la scrittura fallira' e viene ignorata */ }
    dirPronta = dir;
  }
  return dir;
}

function percorso(nome) {
  return path.join(dataDir(), String(nome || '').replace(/[^a-zA-Z0-9._-]/g, '_'));
}

function leggiJson(nome) {
  try {
    return JSON.parse(fs.readFileSync(percorso(nome), 'utf8'));
  } catch (_) {
    return null;
  }
}

/* Legge dal percorso nuovo; se assente prova il fallback (/tmp della v0):
 * chi migra a V6_DATA_DIR non perde i dati scritti prima. */
function leggiJsonConFallback(nome, fallbackPath) {
  const nuovo = leggiJson(nome);
  if (nuovo !== null) return nuovo;
  try {
    return JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function salvaJsonAtomico(nome, obj) {
  try {
    const dest = percorso(nome);
    const tmp = dest + '.tmp-' + process.pid;
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
    mirror.specchia(nome, buf);
    return true;
  } catch (err) {
    console.error('Scrittura locale fallita (' + nome + '):', err && err.message ? err.message : err);
    return false;
  }
}

/* Versione sincrona con fallback (le API del server sono sincrone qui). */
function leggiBufferSync(nome, fallbackPath, maxBytes) {
  for (const p of [percorso(nome), fallbackPath]) {
    if (!p) continue;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || (maxBytes && st.size > maxBytes)) continue;
      return fs.readFileSync(p);
    } catch (_) { /* prova il prossimo */ }
  }
  return null;
}

function salvaBufferAtomico(nome, buf) {
  try {
    const dest = percorso(nome);
    const tmp = dest + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
    mirror.specchia(nome, buf);
    return true;
  } catch (err) {
    console.error('Scrittura locale fallita (' + nome + '):', err && err.message ? err.message : err);
    return false;
  }
}

/* Varianti cifrate (AES-256-GCM): per i documenti (PDF), le envelope (link
 * di firma e token) e il registro partner (webhook secret). In lettura un
 * file plaintext (scritto prima del modulo) viene accettato e restituito
 * cosi' com'e': la migrazione a cifratura avviene alla prossima scrittura. */
function salvaBufferAtomicoCifrato(nome, buf) {
  const blob = cryptoData.cifraBuffer(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  if (!blob) return false;
  return salvaBufferAtomico(nome, blob);
}

function leggiBufferCifratoSync(nome, fallbackPath, maxBytes) {
  const blob = leggiBufferSync(nome, fallbackPath, maxBytes);
  if (!blob) return null;
  if (!cryptoData.eCifrato(blob)) return blob;
  return cryptoData.decifraBuffer(blob);
}

function salvaJsonCifrato(nome, obj) {
  return salvaBufferAtomicoCifrato(nome, Buffer.from(JSON.stringify(obj), 'utf8'));
}

function leggiJsonCifrato(nome, fallbackPath) {
  const buf = leggiBufferCifratoSync(nome, fallbackPath, 0);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (_) {
    return null;
  }
}

function rimuovi(nome) {
  try {
    fs.unlinkSync(percorso(nome));
    mirror.rimuovi(nome);
    return true;
  } catch (_) {
    return false;
  }
}

/* Nomi dei file nella directory dati che iniziano col prefisso (gia'
 * sanificato): serve per la retention delle foto e per le diagnosi. */
function elencoFile(prefisso) {
  try {
    const p = String(prefisso || '').replace(/[^a-zA-Z0-9._-]/g, '_');
    return fs.readdirSync(dataDir()).filter((f) => f.startsWith(p)).sort();
  } catch (_) {
    return [];
  }
}

module.exports = {
  dataDir,
  percorso,
  leggiJson,
  leggiJsonConFallback,
  salvaJsonAtomico,
  leggiBufferSync,
  salvaBufferAtomico,
  salvaBufferAtomicoCifrato,
  leggiBufferCifratoSync,
  salvaJsonCifrato,
  leggiJsonCifrato,
  rimuovi,
  elencoFile
};
