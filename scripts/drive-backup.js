#!/usr/bin/env node
'use strict';

const path = require('path');
const persist = require('../server/store-persist.js');
const driveMod = require('../server/app-drive.js');
const driveBackup = require('../server/app-drive-backup.js');
const driveBackupSettingsMod = require('../server/app-drive-backup-settings.js');

function usage() {
  console.log('Uso: node scripts/drive-backup.js lista');
  console.log('    node scripts/drive-backup.js ripristina <directory> [nome-backup]');
}

async function main() {
  const comando = process.argv[2] || 'lista';
  const credenziali = driveMod.createDriveCredentialsStore({ persist, env: process.env });
  const impostazioni = driveBackupSettingsMod.createDriveBackupSettings({ persist, env: process.env });
  const client = driveMod.createDriveClient({ credenziali: credenziali.valori() });
  driveBackup.configura({
    getClient: () => client,
    attivo: () => impostazioni.stato(credenziali.valori().rootFolderId).backupAttivo,
    cartellaId: () => impostazioni.valori(credenziali.valori().rootFolderId).folderId
  });
  if (comando === 'lista') {
    const esito = await driveBackup.elencaSnapshot();
    if (!esito.ok) throw new Error(esito.motivo);
    console.log(JSON.stringify(esito, null, 2));
    return;
  }
  if (comando === 'ripristina') {
    const destDir = process.argv[3];
    if (!destDir) {
      usage();
      process.exitCode = 1;
      return;
    }
    const esito = await driveBackup.ripristinaSnapshot({ destDir: path.resolve(destDir), nome: process.argv[4] || null });
    if (!esito.ok) throw new Error(esito.motivo);
    console.log(JSON.stringify(esito, null, 2));
    return;
  }
  usage();
  process.exitCode = 1;
}

main().catch((err) => {
  const testo = String(err && err.message ? err.message : err || '?')
    .replace(/((?:client_secret|refresh_token|access_token|token)["']?\s*[:=]\s*["']?)[^\s,"'&;]+/gi, '$1[riservato]')
    .replace(/https?:\/\/\S+/gi, '[URL riservati]');
  console.error(testo.slice(0, 300));
  process.exitCode = 1;
});
