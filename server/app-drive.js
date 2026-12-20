'use strict';

const crypto = require('crypto');
const cryptoData = require('./app-crypto.js');

const FILE = 'v6-crediti-drive.json';
const OBBLIGATORI = ['clientId', 'clientSecret', 'refreshToken'];
const CAMPI = [...OBBLIGATORI, 'rootFolderId', 'rootFolderNome'];
const LIMITE = { clientId: 512, clientSecret: 2048, refreshToken: 4096, rootFolderId: 512, rootFolderNome: 240 };
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_CARTELLA_FILE = 1000;
const MAX_CARTELLA_CARTELLE = 100;

function contieneControlli(value) {
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function idDriveValido(value) {
  const id = String(value || '').trim();
  return id && id.length <= 512 && !contieneControlli(id) && /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
}

function queryDrive(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function hostDriveAmmesso(host, apiHost) {
  const h = String(host || '').toLowerCase();
  const a = String(apiHost || '').toLowerCase();
  return h === a || h === 'www.googleapis.com' || h === 'drive.google.com' || h === 'docs.google.com'
    || h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com');
}

function senzaControlli(value) {
  return Array.from(String(value || '')).map((c) => {
    const code = c.charCodeAt(0);
    return code <= 31 || code === 127 ? '_' : c;
  }).join('');
}

function valoreAmbiente(env, campo) {
  const nomi = {
    clientId: ['V6_DRIVE_CLIENT_ID', 'GOOGLE_CLIENT_ID'],
    clientSecret: ['V6_DRIVE_CLIENT_SECRET', 'GOOGLE_CLIENT_SECRET'],
    refreshToken: ['V6_DRIVE_REFRESH_TOKEN'],
    rootFolderId: ['V6_DRIVE_ROOT_FOLDER_ID'],
    rootFolderNome: ['V6_DRIVE_ROOT_FOLDER_NOME']
  };
  for (const nome of nomi[campo] || []) {
    const value = String((env && env[nome]) || '').trim();
    if (value) return value;
  }
  return '';
}

function leggeCifrato(persist) {
  const raw = persist.leggiBufferSync(FILE, null, 0);
  if (!raw || !cryptoData.eCifrato(raw)) return {};
  const decoded = cryptoData.decifraBuffer(raw);
  if (!decoded) return {};
  try {
    const value = JSON.parse(decoded.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (_) {
    return {};
  }
}

function createDriveCredentialsStore({ persist, env, clock } = {}) {
  if (!persist) throw new Error('Persistenza mancante');
  const now = typeof clock === 'function' ? clock : Date.now;
  let salvato = leggeCifrato(persist);

  function scrivi(next) {
    next.aggiornatoAt = new Date(now()).toISOString();
    if (!persist.salvaJsonCifrato(FILE, next)) return { ok: false, stato: 503, error: 'Salvataggio cifrato non disponibile: configura APP_TOKEN_SECRET o V6_DATA_ENC_KEY' };
    salvato = next;
    return { ok: true, drive: stato() };
  }

  function valori() {
    const result = {};
    for (const campo of CAMPI) result[campo] = String(salvato[campo] || valoreAmbiente(env, campo) || '').trim();
    return result;
  }

  function stato() {
    const values = valori();
    const campi = {};
    const fonti = {};
    for (const campo of CAMPI) {
      campi[campo] = !!values[campo];
      fonti[campo] = salvato[campo] ? 'dashboard' : values[campo] ? 'ambiente' : null;
    }
    const mancanti = OBBLIGATORI.filter((campo) => !campi[campo]);
    return {
      configurato: mancanti.length === 0,
      parziale: Object.values(campi).some(Boolean) && mancanti.length > 0,
      mancanti,
      campi,
      fonti,
      rootFolderId: values.rootFolderId || null,
      rootFolderNome: values.rootFolderNome || null,
      rootFolderIdConfigurato: campi.rootFolderId,
      salvatoInDashboard: Object.keys(salvato).some((campo) => CAMPI.includes(campo)),
      aggiornatoAt: salvato.aggiornatoAt || null,
      ultimaConnessione: salvato.ultimaConnessione || null
    };
  }

  function aggiorna(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, error: 'Credenziali non valide' };
    const next = Object.assign({}, salvato);
    const toccati = [];
    for (const campo of CAMPI) {
      if (patch[campo] === undefined) continue;
      const value = String(patch[campo] == null ? '' : patch[campo]).trim();
      if (!value) continue;
      if (value.length > LIMITE[campo] || contieneControlli(value)) return { ok: false, error: 'Valore non valido per ' + campo };
      next[campo] = value;
      toccati.push(campo);
    }
    if (!toccati.length) return { ok: false, error: 'Inserisci almeno un valore da salvare; i campi vuoti conservano quelli esistenti' };
    const result = scrivi(next);
    if (result.ok) result.campi = toccati;
    return result;
  }

  function impostaCartella(id, nome) {
    const rootFolderId = String(id || '').trim();
    const rootFolderNome = String(nome || '').trim();
    if (!rootFolderId || !rootFolderNome || rootFolderId.length > LIMITE.rootFolderId || rootFolderNome.length > LIMITE.rootFolderNome || contieneControlli(rootFolderId + rootFolderNome)) return { ok: false, error: 'Cartella Drive non valida' };
    return scrivi(Object.assign({}, salvato, { rootFolderId, rootFolderNome }));
  }

  function registraVerifica(esito) {
    const connessione = {
      ok: esito && esito.ok === true,
      at: new Date(now()).toISOString(),
      email: String((esito && esito.email) || '').slice(0, 240) || null,
      error: esito && !esito.ok ? String(esito.error || 'Connessione non riuscita').slice(0, 300) : null
    };
    return scrivi(Object.assign({}, salvato, { ultimaConnessione: connessione }));
  }

  function rimuovi() {
    persist.rimuovi(FILE);
    salvato = {};
    return stato();
  }

  function idrata() {
    salvato = leggeCifrato(persist);
    return stato();
  }

  return { stato, aggiorna, rimuovi, valori, impostaCartella, registraVerifica, idrata };
}

function erroreGoogle(err) {
  const message = String(err && err.message || 'Errore Drive').slice(0, 300);
  return message.replace(/((?:client_secret|refresh_token|access_token)=)[^\s&]+/gi, '$1[rimosso]');
}

function createDriveClient({ credenziali, env, fetchFn, clock } = {}) {
  const values = Object.assign({}, credenziali || {});
  const configuration = env || process.env;
  const faiFetch = typeof fetchFn === 'function' ? fetchFn : (url, options) => fetch(url, options);
  const now = typeof clock === 'function' ? clock : Date.now;
  const tokenUrl = String(configuration.V6_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token');
  const apiBase = String(configuration.V6_DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3').replace(/\/$/, '');
  const uploadBase = String(configuration.V6_DRIVE_UPLOAD_BASE || 'https://www.googleapis.com/upload/drive/v3').replace(/\/$/, '');
  const userInfoUrl = String(configuration.V6_GOOGLE_USERINFO_URL || 'https://www.googleapis.com/oauth2/v3/userinfo');
  let token = null;
  let tokenScadenza = 0;

  async function richiesta(url, options) {
    const opts = Object.assign({}, options || {});
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(configuration.V6_DRIVE_TIMEOUT_MS) || 20000);
    opts.signal = controller.signal;
    try {
      const response = await faiFetch(url, opts);
      const text = await response.text();
      let data = {};
      if (text) {
        try { data = JSON.parse(text); } catch (_) { data = { raw: text.slice(0, 300) }; }
      }
      if (!response.ok) {
        const detail = data && data.error && (data.error.message || data.error_description) || data.error_description || data.error || `HTTP ${response.status}`;
        const err = new Error(String(detail).slice(0, 300));
        err.status = response.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function accessToken() {
    if (token && now() < tokenScadenza) return token;
    if (!values.clientId || !values.clientSecret || !values.refreshToken) throw new Error('Credenziali Google Drive incomplete');
    const body = new URLSearchParams({
      client_id: values.clientId,
      client_secret: values.clientSecret,
      refresh_token: values.refreshToken,
      grant_type: 'refresh_token'
    });
    const data = await richiesta(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    if (!data.access_token) throw new Error('Google non ha restituito un access token');
    token = data.access_token;
    tokenScadenza = now() + Math.max(60, (Number(data.expires_in) || 3600) - 60) * 1000;
    return token;
  }

  async function drive(path, options) {
    const access = await accessToken();
    const opts = Object.assign({}, options || {});
    opts.headers = Object.assign({ Authorization: 'Bearer ' + access }, opts.headers || {});
    return richiesta(apiBase + path, opts);
  }

  async function verificaConnessione() {
    try {
      const access = await accessToken();
      const [driveInfo, account] = await Promise.all([
        richiesta(apiBase + '/files?pageSize=1&fields=files(id,name)', { headers: { Authorization: 'Bearer ' + access } }),
        richiesta(userInfoUrl, { headers: { Authorization: 'Bearer ' + access } }).catch(() => ({}))
      ]);
      return { ok: true, email: account && account.email || null, drive: !!driveInfo };
    } catch (err) {
      return { ok: false, error: erroreGoogle(err) };
    }
  }

  async function elencaCartelle() {
    const q = `mimeType='${FOLDER_MIME}' and trashed=false`;
    const data = await drive('/files?' + new URLSearchParams({ q, fields: 'files(id,name,parents)', pageSize: '100', orderBy: 'name' }).toString());
    return Array.isArray(data.files) ? data.files : [];
  }

  async function ottieniCartella(id) {
    const data = await drive('/files/' + encodeURIComponent(String(id)) + '?' + new URLSearchParams({ fields: 'id,name,mimeType,parents' }).toString());
    if (data.mimeType !== FOLDER_MIME) throw new Error('L\u2019ID indicato non è una cartella Drive');
    return data;
  }

  async function elencaFileCartella(id) {
    const rootId = idDriveValido(id);
    if (!rootId) throw new Error('ID cartella Drive non valido');
    const root = await ottieniCartella(rootId);
    const files = [];
    const viste = new Set();
    let numeroCartelle = 0;

    async function visita(folderId, prefisso) {
      if (viste.has(folderId)) return;
      viste.add(folderId);
      numeroCartelle += 1;
      if (numeroCartelle > MAX_CARTELLA_CARTELLE) throw new Error('La cartella contiene troppe sotto-cartelle');
      let pageToken = '';
      do {
        const params = new URLSearchParams({
          q: `'${queryDrive(folderId)}' in parents and trashed=false`,
          fields: 'nextPageToken,files(id,name,mimeType,size,parents,md5Checksum,description)',
          pageSize: '1000',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true'
        });
        if (pageToken) params.set('pageToken', pageToken);
        const data = await drive('/files?' + params.toString());
        for (const item of Array.isArray(data.files) ? data.files : []) {
          if (!item || !item.id) continue;
          if (item.mimeType === FOLDER_MIME) {
            await visita(String(item.id), prefisso + String(item.name || 'cartella') + '/');
          } else {
            files.push(Object.assign({}, item, { nome: prefisso + String(item.name || 'file') }));
            if (files.length > MAX_CARTELLA_FILE) throw new Error('La cartella contiene più di ' + MAX_CARTELLA_FILE + ' file');
          }
        }
        pageToken = data.nextPageToken || '';
      } while (pageToken);
    }

    await visita(rootId, '');
    return { id: root.id, nome: root.name, files };
  }

  async function scaricaFile(id, mimeType) {
    const fileId = idDriveValido(id);
    if (!fileId) throw new Error('ID file Drive non valido');
    const access = await accessToken();
    const nativa = String(mimeType || '').indexOf('application/vnd.google-apps.') === 0;
    const percorso = nativa
      ? '/files/' + encodeURIComponent(fileId) + '/export?' + new URLSearchParams({ mimeType: 'application/pdf', supportsAllDrives: 'true' }).toString()
      : '/files/' + encodeURIComponent(fileId) + '?' + new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' }).toString();
    const apiHost = new URL(apiBase).hostname;
    let url = apiBase + percorso;
    for (let hop = 0; hop < 6; hop++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(configuration.V6_DRIVE_TIMEOUT_MS) || 20000);
      const host = new URL(url).hostname;
      const headers = host === apiHost || host === 'www.googleapis.com' ? { Authorization: 'Bearer ' + access } : {};
      let response;
      try {
        response = await faiFetch(url, { headers, signal: controller.signal, redirect: 'manual' });
      } catch (err) {
        throw new Error(erroreGoogle(err), { cause: err });
      } finally {
        clearTimeout(timer);
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : null;
        if (location) {
          let next;
          try { next = new URL(location, url); } catch (err) { throw new Error('Redirect Drive non valido', { cause: err }); }
          if (next.protocol !== 'https:' || !hostDriveAmmesso(next.hostname, apiHost)) throw new Error('Redirect Drive non ammesso');
          if (response.body && typeof response.body.cancel === 'function') {
            try { await response.body.cancel(); } catch (_) { void 0; }
          }
          url = next.toString();
          continue;
        }
      }
      if (!response.ok) {
        let detail = 'HTTP ' + response.status;
        try {
          const data = JSON.parse(await response.text());
          detail = data && data.error && data.error.message || detail;
        } catch (_) { void 0; }
        const err = new Error(String(detail).slice(0, 300));
        err.status = response.status;
        throw err;
      }
      return response;
    }
    throw new Error('Troppi redirect Drive');
  }

  async function creaCartella(nome, parentId) {
    const data = await drive('/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: String(nome || '').trim(), mimeType: FOLDER_MIME, parents: [parentId || 'root'] })
    });
    if (!data.id) throw new Error('Creazione cartella Drive non riuscita');
    return data;
  }

  async function aggiornaCartella(id, nome) {
    return drive('/files/' + encodeURIComponent(String(id)), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: String(nome).trim() })
    });
  }

  async function trovaOCreaCartella(nome, parentId) {
    const safeName = String(nome).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const parent = String(parentId || 'root').replace(/'/g, "\\'");
    const q = `name='${safeName}' and '${parent}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const data = await drive('/files?' + new URLSearchParams({ q, fields: 'files(id,name,parents)', pageSize: '10' }).toString());
    if (data.files && data.files.length) return data.files[0];
    return creaCartella(nome, parentId);
  }

  async function caricaFile({ nome, bytes, cartellaId, descrizione, mimeType, consentiVuoto }) {
    if (!Buffer.isBuffer(bytes) || (!bytes.length && !consentiVuoto)) throw new Error('File vuoto');
    const tipo = String(mimeType || 'application/octet-stream').trim();
    if (!/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(tipo)) throw new Error('Tipo MIME non valido');
    const access = await accessToken();
    const boundary = '----V6Drive' + crypto.randomBytes(12).toString('hex');
    const metadata = Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({
      name: senzaControlli(String(nome || 'file.bin').replace(/[\\/]/g, '_')).slice(0, 240),
      parents: [cartellaId],
      description: String(descrizione || '').slice(0, 1000)
    }) + '\r\n', 'utf8');
    const media = Buffer.from('--' + boundary + '\r\nContent-Type: ' + tipo + '\r\n\r\n', 'utf8');
    const footer = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
    const body = Buffer.concat([metadata, media, bytes, footer]);
    const data = await richiesta(uploadBase + '/files?' + new URLSearchParams({ uploadType: 'multipart', fields: 'id,name,webViewLink,webContentLink,parents,modifiedTime' }).toString(), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'multipart/related; boundary=' + boundary, 'Content-Length': String(body.length) },
      body
    });
    if (!data.id) throw new Error('Upload Drive non riuscito');
    return data;
  }

  async function caricaPDF(args) {
    if (!Buffer.isBuffer(args.bytes) || !args.bytes.length) throw new Error('PDF vuoto');
    return caricaFile(Object.assign({}, args, { nome: args.nome || 'report.pdf', mimeType: 'application/pdf' }));
  }

  async function eliminaFile(id) {
    const fileId = idDriveValido(id);
    if (!fileId) throw new Error('ID file Drive non valido');
    await drive('/files/' + encodeURIComponent(fileId) + '?' + new URLSearchParams({ supportsAllDrives: 'true' }).toString(), { method: 'DELETE' });
    return { ok: true };
  }

  function emojiStato(stato) {
    if (stato === 'validato') return '🟢';
    if (stato === 'disamina_manuale' || stato === 'da_rivalutare' || stato === 'errore') return '🔴';
    return '🟠';
  }

  function normale(nome) {
    return String(nome || '').replace(/^(?:🟢|🟠|🔴)\s*/u, '').trim().toLowerCase();
  }

  async function salvaReport({ azienda, tenant, codice, stato, pdf, nomeFile, versione }) {
    let radice = values.rootFolderId ? await ottieniCartella(values.rootFolderId) : null;
    let radiceDaSalvare = null;
    if (!radice) {
      radice = await trovaOCreaCartella('V6crediti', 'root');
      radiceDaSalvare = { id: radice.id, nome: radice.name || 'V6crediti' };
    }
    const desired = emojiStato(stato) + ' ' + senzaControlli(String(azienda || tenant || 'Azienda').slice(0, 180)).trim();
    const q = `'${String(radice.id).replace(/'/g, "\\'")}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const liste = await drive('/files?' + new URLSearchParams({ q, fields: 'files(id,name,parents)', pageSize: '100' }).toString());
    const esistente = (liste.files || []).find((f) => normale(f.name) === normale(azienda || tenant));
    const cartella = esistente && esistente.name !== desired ? await aggiornaCartella(esistente.id, desired) : esistente || await creaCartella(desired, radice.id);
    const file = await caricaPDF({
      nome: nomeFile || `${String(codice || 'report').replace(/[^a-zA-Z0-9_-]/g, '_')}-${versione || now()}.pdf`,
      bytes: pdf,
      cartellaId: cartella.id,
      descrizione: `V6crediti · ${tenant || ''} · ${codice || ''} · ${stato || ''} · versione ${versione || ''}`
    });
    return { ok: true, file, cartella, radice, radiceDaSalvare };
  }

  return { verificaConnessione, elencaCartelle, elencaFileCartella, ottieniCartella, scaricaFile, creaCartella, aggiornaCartella, trovaOCreaCartella, caricaFile, caricaPDF, eliminaFile, salvaReport, accessToken };
}

module.exports = { FILE, CAMPI, OBBLIGATORI, MAX_CARTELLA_FILE, MAX_CARTELLA_CARTELLE, createDriveCredentialsStore, createDriveClient, erroreGoogle };
