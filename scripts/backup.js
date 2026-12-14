/*
 * Backup e ripristino di V6_DATA_DIR (default /data).
 *
 * Formato: un unico file JSON `v6-backup-<ts>.json` con una voce per file
 * (base64) e l'impronta SHA-256 di ciascuno. Il ripristino ricrea l'albero
 * e verifica ogni impronta: un backup corrotto si rifiuta, non ripristina
 * a meta'. Scrittura atomica (tmp + rename) sia del backup che di ogni file
 * ripristinato: un crash non lascia meta' dati.
 *
 * Uso:  node scripts/backup.js backup  [datadir] [destfile]
 *       node scripts/backup.js ripristina  [backupfile] [datadir]
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function elencoFile(root, base) {
  base = base || root;
  const out = [];
  for (const nome of fs.readdirSync(root)) {
    const p = path.join(root, nome);
    const st = fs.lstatSync(p);
    if (st.isDirectory()) out.push(...elencoFile(p, base));
    else if (st.isFile()) out.push(p);
  }
  return out;
}

function creaBackup(dataDir, destFile) {
  if (!fs.existsSync(dataDir)) throw new Error('Directory dati inesistente: ' + dataDir);
  const file = destFile || path.join(dataDir + '-backup', 'v6-backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const voci = {};
  for (const p of elencoFile(dataDir)) {
    const rel = path.relative(dataDir, p).split(path.sep).join('/');
    if (rel.startsWith('v6-backup-')) continue;
    const bytes = fs.readFileSync(p);
    voci[rel] = { sha256: sha256(bytes), base64: bytes.toString('base64') };
  }
  const backup = { formato: 'v6-backup-1', creatoIl: Date.now(), file: voci };
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(backup));
  fs.renameSync(tmp, file);
  return { file, voci: Object.keys(voci).length, byte: fs.statSync(file).size };
}

function ripristinaBackup(backupFile, dataDir) {
  const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
  if (backup.formato !== 'v6-backup-1') throw new Error('Formato backup non riconosciuto: ' + backup.formato);
  fs.mkdirSync(dataDir, { recursive: true });
  const nomi = Object.keys(backup.file);
  for (const rel of nomi) {
    const voce = backup.file[rel];
    const bytes = Buffer.from(voce.base64, 'base64');
    if (sha256(bytes) !== voce.sha256) {
      throw new Error('Backup corrotto: impronta non corrispondente per ' + rel);
    }
    const root = path.resolve(dataDir);
    const dest = path.resolve(path.join(dataDir, rel));
    if (!dest.startsWith(root + path.sep)) {
      throw new Error('Percorso non sicuro nel backup: ' + rel);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.ripristino-tmp';
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, dest);
  }
  return { file: nomi.length, verificati: nomi.length };
}

module.exports = { creaBackup, ripristinaBackup, sha256 };

if (require.main === module) {
  const [comando, a, b] = process.argv.slice(2);
  const dataDir = process.env.V6_DATA_DIR || path.join(__dirname, '..', 'data');
  try {
    if (comando === 'backup') {
      const r = creaBackup(a || dataDir, b);
      console.log('Backup completato: ' + r.voci + ' file, ' + Math.round(r.byte / 1024) + ' KB -> ' + r.file);
    } else if (comando === 'ripristina') {
      const r = ripristinaBackup(a || findUltimoBackup(dataDir + '-backup'), b || dataDir);
      console.log('Ripristino completato: ' + r.file + ' file verificati in ' + (b || dataDir));
    } else {
      console.log('Uso: node scripts/backup.js backup|ripristina [percorso] [destinazione]');
      process.exit(2);
    }
  } catch (e) {
    console.error('Errore: ' + e.message);
    process.exit(1);
  }
}

function findUltimoBackup(dir) {
  const file = fs.readdirSync(dir).filter((f) => /^v6-backup-.*\.json$/.test(f)).sort();
  if (!file.length) throw new Error('Nessun backup in ' + dir);
  return path.join(dir, file[file.length - 1]);
}
