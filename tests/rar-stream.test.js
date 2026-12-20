'use strict';

const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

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

function letturaDaBuffer(dati, pezzo) {
  let chiusa = false;
  return {
    reader: {
      dimensione: dati.length,
      leggi(pos, lunghezza) {
        const parti = [];
        const fine = Math.min(dati.length, pos + lunghezza);
        for (let p = pos; p < fine; p += pezzo) parti.push(dati.subarray(p, Math.min(p + pezzo, fine)));
        return Buffer.concat(parti);
      },
      chiudi() { chiusa = true; }
    },
    chiusa: () => chiusa
  };
}

module.exports = async function rarStreamTests(ok) {
  const { estraiRarInStream } = require('../server/app-rar-stream');
  const crediti = require('../server/app-crediti');
  const dati = creaRar([
    { nome: 'a.txt', dati: Buffer.from('hello') },
    { nome: 'dir/b.txt', dati: Buffer.from('world') },
    { nome: 'empty.txt', dati: Buffer.alloc(0) }
  ]);
  try {
    const lettura = letturaDaBuffer(dati, 5);
    const uploads = [];
    let attivi = 0;
    let massimoAttivi = 0;
    const risultato = await estraiRarInStream({
      lettura: lettura.reader,
      caricaFile: async ({ nome, bytes }) => {
        attivi++;
        massimoAttivi = Math.max(massimoAttivi, attivi);
        await new Promise((resolve) => setTimeout(resolve, 2));
        uploads.push({ nome, bytes });
        attivi--;
        return { id: 'drive-' + uploads.length, riuso: false };
      }
    });
    assert.equal(risultato.ok, true, risultato.error);
    assert.equal(risultato.entries.length, 3);
    assert.equal(uploads.length, 3);
    assert.equal(uploads[0].bytes.toString(), 'hello');
    assert.equal(uploads[1].bytes.toString(), 'world');
    assert.equal(uploads[2].bytes.length, 0);
    assert.equal(massimoAttivi, 1);
    assert.equal(lettura.chiusa(), true);
    assert.equal(risultato.entries[0].sha256, crypto.createHash('sha256').update('hello').digest('hex'));
    ok(true, 'rar stream: estrazione a chunk, un upload alla volta, file vuoti e hash corretti');
  } catch (err) {
    ok(false, 'rar stream: estrazione a chunk — ' + err.message);
  }

  try {
    const deleted = [];
    let chiamate = 0;
    const risultato = await estraiRarInStream({
      lettura: letturaDaBuffer(dati, 7).reader,
      caricaFile: async () => {
        chiamate++;
        if (chiamate === 1) return { id: 'nuovo', riuso: false };
        if (chiamate === 2) return { id: 'esistente', riuso: true };
        throw new Error('upload sintetico fallito');
      },
      eliminaFile: async (id) => { deleted.push(id); }
    });
    assert.equal(risultato.ok, false);
    assert.deepEqual(deleted, ['nuovo']);
    ok(true, 'rar stream: cleanup elimina solo i nuovi upload, non quelli riutilizzati');
  } catch (err) {
    ok(false, 'rar stream: cleanup selettivo — ' + err.message);
  }

  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-rar-stream-test-'));
    const input = path.join(dir, 'input.rar');
    const target = path.join(dir, 'out');
    fs.writeFileSync(input, dati);
    fs.mkdirSync(target);
    const risultato = await crediti.leggiRarDaFile(input, { targetPath: target });
    assert.equal(risultato.ok, true, risultato.error);
    assert.equal(risultato.entries.length, 3);
    assert.equal(fs.readFileSync(risultato.entries[0].percorso).toString(), 'hello');
    assert.ok(risultato.entries.every((entry) => entry.percorso.startsWith(target + path.sep)));
    ok(true, 'rar file: estrazione su disco con path confinati e contenuto identico');
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    ok(false, 'rar file: estrazione su disco — ' + err.message);
  }

  try {
    const store = crediti.createCreditiStore({
      spedizioni: { mio: (id) => ({ id, nome: 'archivio', cid: 'cid', files: [{ id: 'f1', nome: 'archivio.rar', sha256: 'a'.repeat(64), dimensione: 10 }] }) },
      tsa: async () => ({ ok: false })
    });
    const pratica = store.creaPratica({ tenant: 't', tipologia: 'superbonus110', etichetta: 'Test Rossi', multiutenza: false, annoCredito: 2024 });
    assert.equal(pratica.ok, true);
    const analisi = store.proponiAnalisi('t', [{
      spedizioneId: 's', spedizioneNome: 'archivio', fileId: 'f1',
      nome: 'archivio.rar/Visura pre intervento.pdf', entry: 'Visura pre intervento.pdf',
      sha256: 'b'.repeat(64), driveFileId: 'drive-1'
    }]);
    assert.equal(analisi.ok, true);
    assert.ok(analisi.analisi.associazioni.every((a) => a.driveFileId === 'drive-1'));
    const verifica = store.registraVerifica('t', 's', 'f1', { esito: 'ok' }, { entry: 'Visura pre intervento.pdf', driveFileId: 'drive-1' });
    assert.equal(verifica.ok, true);
    const salvato = store.listaPratiche('t')[0].voci.find((v) => v.codice === 'sb-visura-pre').files[0];
    assert.equal(salvato.driveFileId, 'drive-1');
    assert.equal(salvato.verifica.esito, 'ok');
    ok(true, 'rar drive: driveFileId persiste su associazione e verifica OCR');
  } catch (err) {
    ok(false, 'rar drive: mapping driveFileId — ' + err.message);
  }
};
