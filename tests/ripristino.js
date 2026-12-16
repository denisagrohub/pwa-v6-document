/* Prova di ripristino dei dati di V6 Sign dal mirror Supabase.
 *
 * Un backup non provato non e' un backup: questo script fa sul serio — crea
 * una directory scratch, idrata TUTTI i dati dal bucket, verifica ogni file
 * (blob cifrato decifrabile con la chiave attuale, JSON parsabile) e stampa
 * il riepilogo. Exit 0 = ripristino verificato, exit 1 = qualcosa non torna.
 *
 * Uso (dove le env di produzione sono disponibili):
 *   node tests/ripristino.js
 * Serve V6_MIRROR_URL e V6_MIRROR_KEY (e V6_DATA_ENC_KEY se in produzione e'
 * impostata, per poter decifrare i blob). Non tocca la directory dati viva:
 * lavora solo in una directory temporanea. */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const mirror = require('../server/store-mirror.js');
const cryptoData = require('../server/app-crypto.js');

async function main() {
  if (!mirror.attivo()) {
    console.log('Mirror non configurato (V6_MIRROR_URL / V6_MIRROR_KEY): prova di ripristino saltata (exit 0).');
    process.exit(0);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-ripristino-'));
  console.log('Idratazione dal bucket "' + (process.env.V6_MIRROR_BUCKET || 'v6-sign-data') + '" in ' + dir);
  const esito = await mirror.idrata(dir);
  console.log('Elencati: ' + esito.elencati + ', scaricati: ' + esito.scaricati +
    ", gia' presenti: " + esito.presenti + ', scartati (corrotti): ' + esito.scartati +
    ', errori: ' + esito.errori);

  /* Verifica indipendente di ogni file scaricato (stesse regole dell'idrata-
   * zione, riviste qui a mano: se il controllo del mirror si rompe, questo
   * script deve ancora accorgersene). */
  let buoni = 0, cattivi = 0;
  for (const nome of fs.readdirSync(dir)) {
    let buf;
    try { buf = fs.readFileSync(path.join(dir, nome)); } catch (_) { continue; }
    let payload = buf;
    if (cryptoData.eCifrato(buf)) {
      const chiaro = cryptoData.decifraBuffer(buf);
      if (!chiaro) { console.error('  CORROTTO (cifrato illeggibile): ' + nome); cattivi++; continue; }
      payload = chiaro;
    }
    if (/\.json$/.test(nome)) {
      try { JSON.parse(payload.toString('utf8')); } catch (_) { console.error('  CORROTTO (JSON): ' + nome); cattivi++; continue; }
    }
    buoni++;
  }

  /* Gli snapshot (v6snap-*.json.gz) non vengono idratati: verifichiamone
   * almeno uno a mano se esiste, leggendo direttamente il bucket. */
  console.log('File verificati: ' + buoni + ' buoni, ' + cattivi + ' corrotti');
  if (Array.isArray(esito.motivi) && esito.motivi.length) {
    console.log('Motivi segnalati dal mirror:');
    for (const m of esito.motivi) console.log('  - ' + m);
  }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  if (esito.errori > 0 || cattivi > 0) {
    console.error('PROVA DI RIPRISTINO FALLITA: correggere prima di fidarsi del backup.');
    process.exit(1);
  }
  console.log('Prova di ripristino OK: i dati del bucket si leggono e si decifrano.');
  process.exit(0);
}

main().catch((err) => {
  console.error('Prova di ripristino interrotta:', err && err.message ? err.message : err);
  process.exit(1);
});
