'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

module.exports = async function driveBackupTests(ok) {
  const driveBackup = require('../server/app-drive-backup.js');
  const cryptoData = require('../server/app-crypto.js');
  const nomiEnv = ['V6_DATA_ENC_KEY', 'V6_DRIVE_BACKUP', 'V6_DRIVE_BACKUP_FOLDER_ID', 'V6_DRIVE_BACKUP_MAX', 'V6_DRIVE_BACKUP_RETRY_MS'];
  const precedente = {};
  for (const nome of nomiEnv) precedente[nome] = process.env[nome];
  const directory = [];
  const nuovaDirectory = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-drive-backup-test-'));
    directory.push(dir);
    return dir;
  };
  try {
    process.env.V6_DATA_ENC_KEY = Buffer.alloc(32, 11).toString('base64');
    process.env.V6_DRIVE_BACKUP = '1';
    process.env.V6_DRIVE_BACKUP_FOLDER_ID = 'backup-finto';
    process.env.V6_DRIVE_BACKUP_MAX = '2';
    process.env.V6_DRIVE_BACKUP_RETRY_MS = '1';

    const fileDrive = new Map();
    let sequence = 0;
    let tentativiUpload = 0;
    const rispostaBinaria = (bytes) => ({
      ok: true,
      status: 200,
      body: { getReader: () => {
        let done = false;
        return { read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }) };
      } }
    });
    const client = {
      async caricaFile({ nome, bytes, cartellaId, mimeType }) {
        tentativiUpload += 1;
        if (tentativiUpload === 1) {
          const err = new Error('errore temporaneo finto');
          err.status = 500;
          throw err;
        }
        const id = 'backup-' + (++sequence);
        fileDrive.set(id, { id, name: nome, cartellaId, mimeType, bytes: Buffer.from(bytes) });
        return { id, name: nome };
      },
      async elencaFileCartella(cartellaId) {
        return { files: [...fileDrive.values()].filter((file) => file.cartellaId === cartellaId).map((file) => ({ id: file.id, name: file.name, mimeType: file.mimeType, size: String(file.bytes.length) })) };
      },
      async scaricaFile(id) {
        const file = fileDrive.get(id);
        if (!file) throw new Error('file finto assente');
        return rispostaBinaria(file.bytes);
      },
      async eliminaFile(id) {
        fileDrive.delete(id);
        return { ok: true };
      }
    };
    driveBackup.configura({ getClient: () => client, cartellaId: () => 'backup-finto' });

    const contenuto = Buffer.from('dato-sintetico-per-il-backup-drive');
    const manifest = {
      creatoIl: Date.now(),
      servizio: 'v6-sign',
      file: [{ nome: 'dato.txt', sha256: crypto.createHash('sha256').update(contenuto).digest('hex'), byte: contenuto.length, dati: contenuto.toString('base64') }]
    };
    const gzip = zlib.gzipSync(Buffer.from(JSON.stringify(manifest)));
    const salvato = await driveBackup.salvaSnapshot({ nome: 'v6snap-test.json.gz', bytes: gzip });
    if (!salvato.ok) {
      ok(false, 'drive backup: upload cifrato non riuscito: ' + salvato.motivo);
      return;
    }
    ok(tentativiUpload === 2, 'drive backup: upload ritentato dopo un errore temporaneo');
    const memorizzato = [...fileDrive.values()][0];
    ok(cryptoData.eCifrato(memorizzato.bytes) && !memorizzato.bytes.toString('utf8').includes('dato-sintetico'), 'drive backup: il blob su Drive e cifrato e non contiene il dato in chiaro');

    const elenco = await driveBackup.elencaSnapshot();
    ok(elenco.ok && elenco.files.length === 1 && elenco.files[0].nome === salvato.nome, 'drive backup: elenco dei snapshot versionati');

    const destination = nuovaDirectory();
    const ripristinato = await driveBackup.ripristinaSnapshot({ destDir: destination });
    ok(ripristinato.ok && fs.readFileSync(path.join(destination, 'dato.txt')).equals(contenuto), 'drive backup: ripristino integro dopo decifratura');

    const integro = memorizzato.bytes;
    const manomesso = Buffer.from(integro);
    manomesso[manomesso.length - 1] ^= 1;
    memorizzato.bytes = manomesso;
    const destinationCorrotta = nuovaDirectory();
    const esitoCorrotto = await driveBackup.ripristinaSnapshot({ destDir: destinationCorrotta });
    ok(!esitoCorrotto.ok && (!fs.existsSync(destinationCorrotta) || fs.readdirSync(destinationCorrotta).length === 0), 'drive backup: payload manomesso rifiutato senza scrittura');
    memorizzato.bytes = integro;

    await new Promise((resolve) => setTimeout(resolve, 5));
    await driveBackup.salvaSnapshot({ nome: 'v6snap-test-2.json.gz', bytes: gzip });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await driveBackup.salvaSnapshot({ nome: 'v6snap-test-3.json.gz', bytes: gzip });
    const retention = await driveBackup.elencaSnapshot();
    ok(retention.ok && retention.files.length <= 2, 'drive backup: retention mantiene un numero limitato di versioni');

    const fuori = 'fuori-' + process.pid + '.txt';
    const datoMalevolo = Buffer.from('x');
    const manifestMalevolo = {
      creatoIl: Date.now(),
      servizio: 'v6-sign',
      file: [{ nome: '../' + fuori, sha256: crypto.createHash('sha256').update(datoMalevolo).digest('hex'), byte: datoMalevolo.length, dati: datoMalevolo.toString('base64') }]
    };
    const malevoloSalvato = await driveBackup.salvaSnapshot({ nome: 'manifest-malicious', bytes: zlib.gzipSync(Buffer.from(JSON.stringify(manifestMalevolo))) });
    if (!malevoloSalvato.ok) {
      ok(false, 'drive backup: impossibile preparare il test path traversal');
      return;
    }
    const destinationMalevola = nuovaDirectory();
    const esitoMalevolo = await driveBackup.ripristinaSnapshot({ nome: malevoloSalvato.nome, destDir: destinationMalevola });
    ok(!esitoMalevolo.ok && !fs.existsSync(path.join(path.dirname(destinationMalevola), fuori)), 'drive backup: path traversal nel manifest rifiutato');

    const settingsMod = require('../server/app-drive-backup-settings.js');
    let settingsValue = null;
    const settingsPersist = {
      leggiJsonCifrato: () => settingsValue ? JSON.parse(JSON.stringify(settingsValue)) : null,
      salvaJsonCifrato: (_file, value) => { settingsValue = JSON.parse(JSON.stringify(value)); return true; },
      rimuovi: () => { settingsValue = null; return true; }
    };
    const settings = settingsMod.createDriveBackupSettings({ persist: settingsPersist, env: {} });
    const settingsLetti = settingsMod.createDriveBackupSettings({ persist: settingsPersist, env: {} });
    ok(settings.aggiorna({ attivo: true }).ok && settings.impostaCartella('folder-ui', 'Cartella UI').ok, 'drive backup settings: salvataggio flag e cartella');
    ok(settingsLetti.stato().backupAttivo === true && settingsLetti.stato().backupFolderId === 'folder-ui' && settingsLetti.stato().backupFolderNome === 'Cartella UI', 'drive backup settings: lettura lazy condiviso senza reload manuale');
    ok(settingsLetti.aggiorna({ attivo: false }).ok && settings.stato().backupAttivo === false && !settingsLetti.aggiorna({ attivo: 'sì' }).ok, 'drive backup settings: flag booleano e disattivabile');
    settingsValue = null;
    const settingsEnv = settingsMod.createDriveBackupSettings({ persist: settingsPersist, env: { V6_DRIVE_BACKUP: '1', V6_DRIVE_BACKUP_FOLDER_ID: 'folder-env' } });
    ok(settingsEnv.stato().backupAttivo === true && settingsEnv.stato().backupFolderId === 'folder-env' && settingsEnv.stato().backupAttivoFonte === 'ambiente', 'drive backup settings: environment resta fallback');
  } finally {
    driveBackup.configura({ getClient: null, cartellaId: null });
    for (const nome of nomiEnv) {
      if (precedente[nome] === undefined) delete process.env[nome];
      else process.env[nome] = precedente[nome];
    }
    for (const dir of directory) fs.rmSync(dir, { recursive: true, force: true });
  }
};
