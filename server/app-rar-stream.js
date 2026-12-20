'use strict';

const crypto = require('crypto');
const { Extractor } = require('node-unrar-js/dist/js/Extractor');

let fabbricaPredefinita = null;

function normaleNome(nome) {
  return String(nome || '').replace(/\\/g, '/');
}

class ExtractorDrive extends Extractor {
  constructor(mod, lettura, limiteByte) {
    super(mod, '');
    this.lettura = lettura;
    this.limiteByte = limiteByte;
    this.handles = new Map();
    this.outputs = new Map();
    this.prossimoFd = 1;
    this._filePath = 'v6-dataroom.rar';
  }

  open() {
    const fd = this.prossimoFd++;
    this.handles.set(fd, { tipo: 'input', pos: 0 });
    return fd;
  }

  create(filename) {
    const fd = this.prossimoFd++;
    const nome = normaleNome(filename);
    const handle = { tipo: 'output', nome, chunks: [], size: 0, pos: 0, chiuso: false, consumato: false };
    this.handles.set(fd, handle);
    if (!this.outputs.has(nome)) this.outputs.set(nome, []);
    this.outputs.get(nome).push(handle);
    return fd;
  }

  closeFile(fd) {
    const handle = this.handles.get(fd);
    if (handle) handle.chiuso = true;
    this.handles.delete(fd);
  }

  read(fd, out, size) {
    const handle = this.handles.get(fd);
    if (!handle || handle.tipo !== 'input') return -1;
    const quanti = Math.min(size, 1024 * 1024, this.lettura.dimensione - handle.pos);
    if (quanti <= 0) return -1;
    const dati = this.lettura.leggi(handle.pos, quanti);
    if (!dati || !dati.length) return -1;
    this.unrar.HEAPU8.set(dati, out);
    handle.pos += dati.length;
    return dati.length;
  }

  write(fd, buf, size) {
    const handle = this.handles.get(fd);
    if (!handle || handle.tipo !== 'output') return false;
    if (this.limiteByte && handle.size + size > this.limiteByte) {
      const err = new Error('Voce RAR oltre il limite di dimensione decompresso');
      err.codice = 'LIMITE_BYTE';
      throw err;
    }
    const dati = Buffer.from(this.unrar.HEAPU8.subarray(buf, buf + size));
    handle.chunks.push(dati);
    handle.size += dati.length;
    handle.pos = handle.size;
    return true;
  }

  tell(fd) {
    const handle = this.handles.get(fd);
    return handle ? handle.pos : -1;
  }

  seek(fd, pos, method) {
    const handle = this.handles.get(fd);
    if (!handle) return false;
    const size = handle.tipo === 'input' ? this.lettura.dimensione : handle.size;
    const next = method === 'SET' ? pos : method === 'END' ? size + pos : handle.pos + pos;
    if (!Number.isFinite(next) || next < 0 || next > size) return false;
    handle.pos = next;
    return true;
  }

  chiudi() {
    this.handles.clear();
    if (this._archive && typeof this.closeArc === 'function') {
      try { this.closeArc(); } catch (_) { void 0; }
    }
  }
}

async function estraiRarInStream({ fabbrica, lettura, caricaFile, eliminaFile, maxByte, maxVoci, onVoce } = {}) {
  if (!lettura || typeof lettura.leggi !== 'function' || !Number.isFinite(lettura.dimensione)) {
    return { ok: false, error: 'Lettura a chunk dell’archivio mancante' };
  }
  if (typeof caricaFile !== 'function') return { ok: false, error: 'Upload Drive non configurato' };
  const limiteByte = Number(maxByte) || 2048 * 1024 * 1024;
  const limiteVoci = Number(maxVoci) || 2000;
  const notify = (evento) => {
    if (typeof onVoce !== 'function') return;
    try { onVoce(evento); } catch (_) { void 0; }
  };
  let extractor = null;
  let iterator = null;
  const entries = [];
  const fallite = [];
  const caricati = [];
  let totale = 0;
  try {
    let factory = fabbrica;
    if (typeof factory !== 'function') {
      if (fabbricaPredefinita === null) {
        try { fabbricaPredefinita = require('node-unrar-js/dist/js/unrar'); } catch (_) { fabbricaPredefinita = false; }
      }
      if (!fabbricaPredefinita) return { ok: false, error: 'Lettore RAR non installato sul server (manca node-unrar-js)' };
      factory = fabbricaPredefinita;
    }
    const mod = await factory();
    extractor = new ExtractorDrive(mod, lettura, limiteByte);
    mod.extractor = extractor;
    iterator = extractor.extract().files[Symbol.iterator]();
    for (;;) {
      const passo = iterator.next();
      if (passo.done) break;
      const header = passo.value.fileHeader || {};
      const nome = normaleNome(header.name);
      if (!nome || nome.endsWith('/') || (header.flags && header.flags.directory)) continue;
      if (entries.length >= limiteVoci) {
        const err = new Error('Archivio con troppe voci (oltre ' + limiteVoci + ')');
        err.codice = 'LIMITE_VOCI';
        throw err;
      }
      const outputs = extractor.outputs.get(nome) || [];
      const output = outputs.find((x) => x.chiuso && !x.consumato) || outputs[outputs.length - 1];
      if (!output || !output.chiuso) {
        fallite.push({ nome, motivo: 'File non estratto' });
        notify({ voci: entries.length + fallite.length, byte: totale, errore: true });
        continue;
      }
      output.consumato = true;
      const bytes = Buffer.concat(output.chunks, output.size);
      output.chunks = [];
      totale += bytes.length;
      if (totale > limiteByte) {
        const err = new Error('Archivio troppo grande (oltre ' + Math.round(limiteByte / 1024 / 1024) + ' MB decompressi)');
        err.codice = 'LIMITE_BYTE';
        throw err;
      }
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const uploaded = await caricaFile({ nome, bytes, sha256 });
      const id = typeof uploaded === 'string' ? uploaded : uploaded && (uploaded.id || uploaded.fileId || (uploaded.file && uploaded.file.id));
      if (!id) throw new Error('Upload Drive non ha restituito un ID file');
      if (!uploaded || uploaded.riuso !== true) caricati.push(id);
      entries.push({ nome, driveFileId: String(id), sha256, byte: bytes.length, dimensione: bytes.length });
      notify({ voci: entries.length + fallite.length, byte: totale, errore: false });
    }
    if (!entries.length && !fallite.length) return { ok: false, error: 'Archivio vuoto' };
    return { ok: true, entries, fallite };
  } catch (err) {
    if (typeof eliminaFile === 'function') {
      for (const id of caricati.reverse()) {
        try { await eliminaFile(id); } catch (_) { void 0; }
      }
    }
    return { ok: false, error: 'Archivio RAR non leggibile: ' + (err && err.message ? err.message : String(err)), codice: err && (err.codice || err.code || err.reason) || null };
  } finally {
    if (iterator && typeof iterator.return === 'function') {
      try { iterator.return(); } catch (_) { void 0; }
    }
    if (extractor) extractor.chiudi();
    if (lettura && typeof lettura.chiudi === 'function') lettura.chiudi();
  }
}

module.exports = { ExtractorDrive, estraiRarInStream };
