'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const cryptoData = require('./app-crypto.js');

const PREFISSO = 'v6-backup-';
let configurazione = { getClient: null, cartellaId: null, attivo: null };

function configura(valori) {
  const v = valori || {};
  configurazione = {
    getClient: typeof v.getClient === 'function' ? v.getClient : null,
    cartellaId: typeof v.cartellaId === 'function' ? v.cartellaId : v.cartellaId || null,
    attivo: typeof v.attivo === 'function' ? v.attivo : null
  };
}

function attivo() {
  if (typeof configurazione.attivo === 'function') return !!configurazione.attivo();
  return String(process.env.V6_DRIVE_BACKUP || '').trim() === '1';
}

function messaggio(err) {
  return String(err && err.message ? err.message : err || '?')
    .replace(/((?:client_secret|refresh_token|access_token|token)["']?\s*[:=]\s*["']?)[^\s,"'&;]+/gi, '$1[riservato]')
    .replace(/https?:\/\/\S+/gi, '[URL riservati]')
    .slice(0, 300);
}

function clientCorrente() {
  const client = typeof configurazione.getClient === 'function' ? configurazione.getClient() : configurazione.getClient;
  if (!client) throw new Error('Credenziali Drive non configurate');
  return client;
}

function cartellaCorrente() {
  const id = typeof configurazione.cartellaId === 'function' ? configurazione.cartellaId() : configurazione.cartellaId;
  if (!id) throw new Error('Scegli una cartella backup nelle Impostazioni o configura V6_DRIVE_BACKUP_FOLDER_ID');
  return String(id);
}

function limiteByte() {
  const mb = Number(process.env.V6_DRIVE_BACKUP_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 500) * 1024 * 1024;
}

function massimoBackup() {
  const n = parseInt(process.env.V6_DRIVE_BACKUP_MAX, 10);
  return n > 0 ? n : 5;
}

function retryMs() {
  const n = Number(process.env.V6_DRIVE_BACKUP_RETRY_MS);
  return Number.isFinite(n) && n >= 0 ? n : 250;
}

async function conRetry(operazione) {
  let ultimo;
  for (let tentativo = 0; tentativo < 3; tentativo++) {
    try {
      return await operazione();
    } catch (err) {
      ultimo = err;
      if (err && (err.status === 401 || err.status === 403)) throw err;
      if (tentativo < 2) await new Promise((resolve) => setTimeout(resolve, retryMs() * (tentativo + 1)));
    }
  }
  throw ultimo;
}

async function leggiResponse(response, limite) {
  if (!response || response.ok === false) throw new Error('Download Drive non riuscito');
  if (Buffer.isBuffer(response)) return response;
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const parti = [];
    let totale = 0;
    for (;;) {
      const passo = await reader.read();
      if (passo.done) break;
      if (passo.value && passo.value.length) {
        totale += passo.value.length;
        if (totale > limite) throw new Error('Backup Drive supera il limite di dimensione');
        parti.push(Buffer.from(passo.value));
      }
    }
    return Buffer.concat(parti, totale);
  }
  if (typeof response.arrayBuffer === 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > limite) throw new Error('Backup Drive supera il limite di dimensione');
    return buffer;
  }
  if (Buffer.isBuffer(body)) {
    if (body.length > limite) throw new Error('Backup Drive supera il limite di dimensione');
    return body;
  }
  throw new Error('Risposta Drive non leggibile');
}

function contieneControlli(nome) {
  for (let i = 0; i < nome.length; i++) {
    const code = nome.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function nomeSicuro(nome) {
  return typeof nome === 'string' && nome.length > 0 && nome.length <= 240 &&
    nome !== '.' && nome !== '..' && !nome.includes('/') && !nome.includes('\\') &&
    !contieneControlli(nome) && path.basename(nome) === nome;
}

async function elenco(client) {
  const dati = await client.elencaFileCartella(cartellaCorrente());
  return (dati && Array.isArray(dati.files) ? dati.files : [])
    .filter((file) => file && typeof file.name === 'string' && file.name.startsWith(PREFISSO))
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));
}

async function sweep(client) {
  const files = await elenco(client);
  let rimossi = 0;
  for (const file of files.slice(massimoBackup())) {
    await conRetry(() => client.eliminaFile(file.id));
    rimossi += 1;
  }
  return rimossi;
}

async function salvaSnapshot({ nome, bytes } = {}) {
  if (!attivo()) return { ok: true, saltato: true };
  if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, motivo: 'Snapshot vuoto' };
  if (bytes.length > limiteByte()) return { ok: false, motivo: 'Snapshot supera il limite di dimensione' };
  try {
    const cifrato = cryptoData.cifraBuffer(bytes);
    if (!cifrato) return { ok: false, motivo: 'Chiave di cifratura mancante' };
    if (cifrato.length > limiteByte()) return { ok: false, motivo: 'Blob cifrato supera il limite di dimensione' };
    const client = clientCorrente();
    const nomeBackup = PREFISSO + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.v6enc';
    const dati = await conRetry(() => client.caricaFile({
      nome: nomeBackup,
      bytes: cifrato,
      cartellaId: cartellaCorrente(),
      mimeType: 'application/octet-stream',
      descrizione: 'V6 snapshot cifrato'
    }));
    if (!dati || !dati.id) throw new Error('Upload Drive non riuscito');
    let rimossi = 0;
    let avviso = null;
    try { rimossi = await sweep(client); } catch (err) { avviso = messaggio(err); }
    return { ok: true, nome: nomeBackup, snapshot: nome || null, fileId: dati.id, byte: cifrato.length, rimossi, avviso };
  } catch (err) {
    return { ok: false, motivo: messaggio(err) };
  }
}

async function elencaSnapshot() {
  try {
    const files = await elenco(clientCorrente());
    return { ok: true, files: files.map((file) => ({ id: file.id, nome: file.name, size: file.size || null })) };
  } catch (err) {
    return { ok: false, motivo: messaggio(err) };
  }
}

async function ripristinaSnapshot({ nome, destDir } = {}) {
  if (!destDir) return { ok: false, motivo: 'Directory di ripristino mancante' };
  const temporanei = [];
  try {
    const client = clientCorrente();
    const files = await elenco(client);
    const scelto = nome ? files.find((file) => file.name === nome) : files[0];
    if (!scelto) return { ok: false, motivo: 'Snapshot Drive non trovato' };
    const response = await client.scaricaFile(scelto.id, scelto.mimeType || 'application/octet-stream');
    const cifrato = await leggiResponse(response, limiteByte());
    const chiaro = cryptoData.decifraBuffer(cifrato);
    if (!chiaro) return { ok: false, motivo: 'Decifratura non riuscita: chiave errata o file manomesso' };
    let manifest;
    try {
      manifest = JSON.parse(zlib.gunzipSync(chiaro, { maxOutputLength: limiteByte() }).toString('utf8'));
    } catch (_) {
      return { ok: false, motivo: 'Snapshot compresso non valido' };
    }
    if (!manifest || manifest.servizio !== 'v6-sign' || !Array.isArray(manifest.file)) {
      return { ok: false, motivo: 'Manifest snapshot non valido' };
    }
    const file = [];
    const visti = new Set();
    let totale = 0;
    for (const item of manifest.file) {
      if (!item || !nomeSicuro(item.nome) || typeof item.dati !== 'string' ||
          !Number.isSafeInteger(item.byte) || item.byte < 0 || !/^[0-9a-f]{64}$/.test(String(item.sha256 || ''))) {
        return { ok: false, motivo: 'Manifest contiene un nome o metadato non valido' };
      }
      if (visti.has(item.nome)) return { ok: false, motivo: 'Manifest contiene nomi duplicati' };
      visti.add(item.nome);
      const bytes = Buffer.from(item.dati, 'base64');
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== item.byte || hash !== item.sha256) return { ok: false, motivo: 'Hash snapshot non valido' };
      totale += bytes.length;
      if (totale > limiteByte()) return { ok: false, motivo: 'Snapshot supera il limite di dimensione' };
      file.push({ nome: item.nome, bytes });
    }
    fs.mkdirSync(destDir, { recursive: true });
    for (const item of file) {
      const destinazione = path.join(destDir, item.nome);
      const temporaneo = path.join(destDir, '.' + item.nome + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
      fs.writeFileSync(temporaneo, item.bytes);
      temporanei.push({ temporaneo, destinazione });
    }
    for (const item of temporanei) fs.renameSync(item.temporaneo, item.destinazione);
    return { ok: true, nome: scelto.name, file: file.length, dir: destDir };
  } catch (err) {
    for (const item of temporanei) {
      try { fs.unlinkSync(item.temporaneo); } catch (_) { void 0; }
    }
    return { ok: false, motivo: messaggio(err) };
  }
}

module.exports = { PREFISSO, configura, attivo, salvaSnapshot, elencaSnapshot, ripristinaSnapshot };
