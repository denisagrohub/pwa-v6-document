#!/usr/bin/env node
'use strict';

const path = require('path');
const driveMod = require('../server/app-drive.js');
const driveBackup = require('../server/app-drive-backup.js');

function usage() {
  console.log('Uso: node scripts/drive-backup.js lista');
  console.log('    node scripts/drive-backup.js ripristina <directory> [nome-backup]');
}

async function main() {
  const comando = process.argv[2] || 'lista';
  const client = driveMod.createDriveClient({
    credenziali: {
      clientId: process.env.V6_DRIVE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.V6_DRIVE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET,
      refreshToken: process.env.V6_DRIVE_REFRESH_TOKEN,
      rootFolderId: process.env.V6_DRIVE_ROOT_FOLDER_ID
    }
  });
  driveBackup.configura({
    getClient: () => client,
    cartellaId: () => process.env.V6_DRIVE_BACKUP_FOLDER_ID || process.env.V6_DRIVE_ROOT_FOLDER_ID || ''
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
