'use strict';

const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const FOLDER = 'application/vnd.google-apps.folder';

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function blocco(tipo, flags, corpo) {
  const h = Buffer.alloc(7);
  h.writeUInt8(tipo, 2);
  h.writeUInt16LE(flags, 3);
  h.writeUInt16LE(7 + corpo.length, 5);
  h.writeUInt16LE(crc32(Buffer.concat([Buffer.from([tipo]), h.subarray(3), corpo])) & 0xffff, 0);
  return Buffer.concat([h, corpo]);
}

function creaRar(files) {
  const parti = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), blocco(0x73, 0, Buffer.alloc(6))];
  for (const f of files) {
    const nome = Buffer.from(f.nome);
    const corpo = Buffer.alloc(25 + nome.length);
    corpo.writeUInt32LE(f.dati.length, 0);
    corpo.writeUInt32LE(f.dati.length, 4);
    corpo.writeUInt8(3, 8);
    corpo.writeUInt32LE(crc32(f.dati), 9);
    corpo.writeUInt32LE(0x4d000000, 13);
    corpo.writeUInt8(20, 17);
    corpo.writeUInt8(0x30, 18);
    corpo.writeUInt16LE(nome.length, 19);
    corpo.writeUInt32LE(0x20, 21);
    nome.copy(corpo, 25);
    parti.push(blocco(0x74, 0x8000, corpo), f.dati);
  }
  parti.push(blocco(0x7b, 0x4000, Buffer.alloc(0)));
  return Buffer.concat(parti);
}

function json(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
  res.end(body);
}

async function avviaDriveFinto() {
  const cartelle = new Map([['root-folder', { id: 'root-folder', name: 'Root', mimeType: FOLDER, parents: [] }]]);
  const files = new Map();
  let sequence = 0;
  let uploadCount = 0;
  let extractionUploadCount = 0;
  let downloadCount = 0;
  const vistaCartella = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents || [] });
  const vistaFile = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: String(f.bytes.length), parents: f.parents, md5Checksum: f.md5Checksum, description: f.description });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const u = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'POST' && u.pathname === '/token') return json(res, 200, { access_token: 'fake-token', expires_in: 3600 });
      if (req.method === 'GET' && u.pathname === '/userinfo') return json(res, 200, { email: 'sintetico@example.it' });
      if (req.method === 'POST' && u.pathname === '/ocr') return json(res, 200, { pages: [{ markdown: 'VISURA CAMERALE — ROSSI COSTRUZIONI SRL — P.IVA 01234567890' }] });
      if (req.method === 'GET' && u.pathname === '/drive/v3/files') {
        const q = u.searchParams.get('q') || '';
        const parent = / '([^']+)' in parents/.exec(q) || /'([^']+)' in parents/.exec(q);
        const parentId = parent ? parent[1] : null;
        const name = /name='([^']*)'/.exec(q);
        const soloCartelle = q.includes("mimeType='" + FOLDER + "'");
        const elementi = [...cartelle.values()].map(vistaCartella).concat([...files.values()].map(vistaFile))
          .filter((f) => !parentId || (f.parents || []).includes(parentId))
          .filter((f) => !name || f.name === name[1])
          .filter((f) => !soloCartelle || f.mimeType === FOLDER);
        return json(res, 200, { files: elementi });
      }
      if (req.method === 'POST' && u.pathname === '/drive/v3/files') {
        const dati = JSON.parse(body.toString('utf8') || '{}');
        const id = 'folder-' + (++sequence);
        const cartella = { id, name: dati.name, mimeType: FOLDER, parents: dati.parents || ['root'] };
        cartelle.set(id, cartella);
        return json(res, 200, vistaCartella(cartella));
      }
      if (req.method === 'POST' && u.pathname === '/upload/drive/v3/files') {
        const tipo = String(req.headers['content-type'] || '');
        const boundary = /boundary=([^;]+)/.exec(tipo);
        if (!boundary) return json(res, 400, { error: { message: 'boundary mancante' } });
        const testo = body.toString('latin1');
        const metadataMatch = /Content-Type: application\/json; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--/.exec(testo);
        if (!metadataMatch) return json(res, 400, { error: { message: 'metadata mancanti' } });
        const metadata = JSON.parse(metadataMatch[1]);
        const marker = Buffer.from('Content-Type: application/octet-stream\r\n\r\n', 'latin1');
        const inizio = body.indexOf(marker) + marker.length;
        const fine = body.indexOf(Buffer.from('\r\n--' + boundary[1] + '--', 'latin1'), inizio);
        const bytes = body.subarray(inizio, fine);
        const id = 'file-' + (++sequence);
        const file = { id, name: metadata.name, mimeType: 'application/octet-stream', parents: metadata.parents || [], description: metadata.description || '', bytes, md5Checksum: crypto.createHash('md5').update(bytes).digest('hex') };
        files.set(id, file);
        uploadCount++;
        if (file.description.includes('estrazione RAR')) extractionUploadCount++;
        return json(res, 200, vistaFile(file));
      }
      const fileMatch = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(u.pathname);
      if (fileMatch) {
        const id = fileMatch[1];
        if (cartelle.has(id)) return json(res, 200, vistaCartella(cartelle.get(id)));
        const file = files.get(id);
        if (!file) return json(res, 404, { error: { message: 'non trovato' } });
        if (req.method === 'GET' && u.searchParams.get('alt') === 'media') {
          downloadCount++;
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.bytes.length });
          return res.end(file.bytes);
        }
        if (req.method === 'GET') return json(res, 200, vistaFile(file));
        if (req.method === 'DELETE') {
          files.delete(id);
          res.writeHead(204);
          return res.end();
        }
      }
      return json(res, 404, { error: { message: 'route non implementata: ' + req.method + ' ' + u.pathname } });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port, files, cartelle, uploadCount: () => uploadCount, extractionUploadCount: () => extractionUploadCount, downloadCount: () => downloadCount };
}

function richiesta(port, method, route, body, token, raw) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : raw ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: Object.assign(data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {}, token ? { Authorization: 'Bearer ' + token } : {}) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status: res.statusCode, buf: buffer, json: () => { try { return JSON.parse(buffer.toString('utf8')); } catch (_) { return {}; } } });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  const drive = await avviaDriveFinto();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-rar-drive-e2e-'));
  const tmpNonScrivibile = path.join(root, 'non-una-directory');
  fs.writeFileSync(tmpNonScrivibile, 'x');
  const port = 4101;
  const base = 'http://127.0.0.1:' + drive.port;
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(port),
      APP_ACCESS_CODE: 'codice-test',
      APP_TOKEN_SECRET: 'segreto-sintetico',
      APP_LOGIN_EMAIL: 'denis@e2e.it',
      V6_DATA_DIR: path.join(root, 'data'),
      V6_DATA_ENC_KEY: 'chiave-sintetica',
      V6_RAR_TMP_DIR: tmpNonScrivibile,
      V6_CREDITI_DRIVE_OFF: '0',
      V6_CREDITI_OCR: 'on',
      MISTRAL_API_KEY: 'ocr-sintetico',
      V6_OCR_ENDPOINT: base + '/ocr',
      V6_OCR_LOCAL: 'off',
      V6_DRIVE_CLIENT_ID: 'id-sintetico',
      V6_DRIVE_CLIENT_SECRET: 'secret-sintetico',
      V6_DRIVE_REFRESH_TOKEN: 'refresh-sintetico',
      V6_DRIVE_ROOT_FOLDER_ID: 'root-folder',
      V6_GOOGLE_TOKEN_URL: base + '/token',
      V6_GOOGLE_USERINFO_URL: base + '/userinfo',
      V6_DRIVE_API_BASE: base + '/drive/v3',
      V6_DRIVE_UPLOAD_BASE: base + '/upload/drive/v3',
      V6_MIRROR_URL: '',
      V6_MIRROR_KEY: '',
      V6_SNAPSHOT_OFF: '1',
      V6_DRIVE_BACKUP: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    let pronto = false;
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        const health = await richiesta(port, 'GET', '/api/health');
        if (health.status === 200) { pronto = true; break; }
      } catch (_) { void 0; }
    }
    assert.equal(pronto, true, 'server non avviato: ' + log.slice(-2000));
    const login = await richiesta(port, 'POST', '/api/app/login', { method: 'code', code: 'codice-test' });
    assert.equal(login.status, 200, JSON.stringify(login.json()));
    const token = login.json().token;
    const tenant = 'email:cedente@e2e.it';
    const pratica = await richiesta(port, 'POST', '/api/app/gestione/crediti', { tenant, tipologia: 'superbonus110', etichetta: 'Fallback Rossi', multiutenza: false, annoCredito: 2023, importi: { snRiconosciuto: 60000, prezzoRichiesto: 48000 } }, token);
    assert.equal(pratica.status, 200, JSON.stringify(pratica.json()));
    const created = await richiesta(port, 'POST', '/api/app/gestione/spedizioni', { nome: 'Fallback sintetico', conservazione: true, tenant }, token);
    assert.equal(created.status, 200, JSON.stringify(created.json()));
    const spedizione = created.json().spedizione;
    const rar = creaRar([{ nome: 'Visura pre intervento.pdf', dati: Buffer.from('%PDF synthetic visura') }, { nome: 'fattura.pdf', dati: Buffer.from('%PDF synthetic fattura') }]);
    const registered = await richiesta(port, 'POST', '/api/app/gestione/spedizioni/' + spedizione.id + '/files', { nome: 'synthetic.rar', dimensione: rar.length }, token);
    assert.equal(registered.status, 200, JSON.stringify(registered.json()));
    const fileId = registered.json().file.id;
    const chunk = await richiesta(port, 'POST', '/api/app/gestione/spedizioni/' + spedizione.id + '/files/' + fileId + '/0', rar, token, true);
    assert.equal(chunk.status, 200, JSON.stringify(chunk.json()));
    const closed = await richiesta(port, 'POST', '/api/app/gestione/spedizioni/' + spedizione.id + '/chiudi?asincrono=1', {}, token);
    assert.equal(closed.status, 202, JSON.stringify(closed.json()));
    const jobId = closed.json().job.id;
    let job = null;
    for (let i = 0; i < 80; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const detail = await richiesta(port, 'GET', '/api/app/gestione/crediti-disamine/' + jobId, null, token);
      if (detail.status === 200 && ['completata', 'errore'].includes(detail.json().job.stato)) { job = detail.json().job; break; }
    }
    assert.ok(job, 'job non completato: ' + log.slice(-3000));
    assert.equal(job.stato, 'completata', JSON.stringify(job));
    const estratti = [...drive.files.values()].filter((f) => f.description.includes('estrazione RAR'));
    assert.equal(estratti.length, 2);
    assert.deepEqual(estratti.map((f) => f.bytes.toString()).sort(), ['%PDF synthetic fattura', '%PDF synthetic visura']);
    assert.ok(drive.downloadCount() > 0, 'l’OCR deve rileggere il file estratto da Drive');
    const interno = await richiesta(port, 'GET', '/api/app/gestione/spedizioni/' + spedizione.id + '/files/' + fileId + '?entry=' + encodeURIComponent('Visura pre intervento.pdf'), null, token);
    assert.equal(interno.status, 200, JSON.stringify(interno.json()));
    assert.equal(interno.buf.toString(), '%PDF synthetic visura', 'il download interno deve leggere il file estratto da Drive');
    const aperta = await richiesta(port, 'POST', '/api/app/gestione/spedizioni', { nome: 'Dataroom ancora aperto', conservazione: true, tenant }, token);
    assert.equal(aperta.status, 200, JSON.stringify(aperta.json()));
    const apertaFile = await richiesta(port, 'POST', '/api/app/gestione/spedizioni/' + aperta.json().spedizione.id + '/files', { nome: 'aperto.rar', dimensione: rar.length }, token);
    assert.equal(apertaFile.status, 200, JSON.stringify(apertaFile.json()));
    const apertaChunk = await richiesta(port, 'POST', '/api/app/gestione/spedizioni/' + aperta.json().spedizione.id + '/files/' + apertaFile.json().file.id + '/0', rar, token, true);
    assert.equal(apertaChunk.status, 200, JSON.stringify(apertaChunk.json()));
    const mirato = await richiesta(port, 'POST', '/api/app/gestione/crediti/analizza', { tenant, tutto: true, spedizioneId: aperta.json().spedizione.id }, token);
    assert.equal(mirato.status, 400, JSON.stringify(mirato.json()));
    assert.match(mirato.json().error, /Dataroom non chiuso/, 'il job mirato deve spiegare che il dataroom non è chiuso');
    const uploadPrima = drive.extractionUploadCount();
    const seconda = await richiesta(port, 'POST', '/api/app/gestione/crediti/analizza', { tenant, tutto: true }, token);
    assert.equal(seconda.status, 200, JSON.stringify(seconda.json()));
    assert.equal(drive.extractionUploadCount(), uploadPrima, 'il secondo passaggio deve riusare i file Drive');
    console.log('RAR Drive E2E OK: fallback, upload uno a uno e riuso');
  } finally {
    child.kill();
    drive.server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

module.exports = main;
