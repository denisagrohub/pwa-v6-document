'use strict';

const FILE = 'v6-crediti-drive-backup.json';

function contieneControlli(value) {
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function createDriveBackupSettings({ persist, env } = {}) {
  if (!persist) throw new Error('Persistenza mancante');
  const ambiente = env || process.env;

  function leggi() {
    try {
      const value = persist.leggiJsonCifrato(FILE, null);
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (_) {
      return {};
    }
  }

  function scrivi(next) {
    next.aggiornatoAt = new Date().toISOString();
    if (!persist.salvaJsonCifrato(FILE, next)) return { ok: false, stato: 503, error: 'Salvataggio cifrato non disponibile: configura APP_TOKEN_SECRET o V6_DATA_ENC_KEY' };
    return { ok: true };
  }

  function valori(rootFolderId) {
    const salvato = leggi();
    const attivoSalvato = typeof salvato.attivo === 'boolean';
    const attivo = attivoSalvato ? salvato.attivo : String(ambiente.V6_DRIVE_BACKUP || '').trim() === '1';
    const folderSalvato = String(salvato.folderId || '').trim();
    const folderAmbiente = String(ambiente.V6_DRIVE_BACKUP_FOLDER_ID || '').trim();
    const folderId = String(folderSalvato || folderAmbiente || rootFolderId || '').trim();
    return {
      attivo,
      folderId,
      folderNome: String(salvato.folderNome || '').trim(),
      attivoFonte: attivoSalvato ? 'dashboard' : (attivo ? 'ambiente' : null),
      folderFonte: folderSalvato ? 'dashboard' : (folderAmbiente ? 'ambiente' : (rootFolderId ? 'radice' : null))
    };
  }

  function stato(rootFolderId) {
    const values = valori(rootFolderId);
    return {
      backupAttivo: values.attivo,
      backupFolderId: values.folderId || null,
      backupFolderNome: values.folderNome || null,
      backupAttivoFonte: values.attivoFonte,
      backupFolderIdFonte: values.folderFonte
    };
  }

  function aggiorna(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || typeof patch.attivo !== 'boolean') return { ok: false, error: 'Stato backup non valido' };
    const next = leggi();
    next.attivo = patch.attivo;
    const result = scrivi(next);
    if (result.ok) result.campi = ['attivo'];
    return result;
  }

  function impostaCartella(id, nome) {
    const folderId = String(id || '').trim();
    const folderNome = String(nome || '').trim();
    if (!folderId || !folderNome || folderId.length > 512 || folderNome.length > 240 || contieneControlli(folderId + folderNome)) return { ok: false, error: 'Cartella backup Drive non valida' };
    const next = leggi();
    next.folderId = folderId;
    next.folderNome = folderNome;
    const result = scrivi(next);
    if (result.ok) result.campi = ['folderId', 'folderNome'];
    return result;
  }

  function rimuovi() {
    return persist.rimuovi(FILE);
  }

  return { stato, valori, aggiorna, impostaCartella, rimuovi };
}

module.exports = { FILE, createDriveBackupSettings };
