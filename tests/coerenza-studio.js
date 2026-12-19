'use strict';

const assert = require('assert');
const { createCreditiStore } = require('../server/app-crediti.js');

const tempo = 1750000000000;
const store = createCreditiStore({ clock: () => tempo });
const creata = store.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'Test studio' });
assert.strictEqual(creata.ok, true);
const id = creata.pratica.id;
const risultato = { schema: 'v6-coerenza-1.0', esiti: [], controlli_non_eseguibili: [{ regola: 'R01', motivo: 'campo mancante' }] };
assert.strictEqual(store.salvaCoerenzaStudio(id, 't1', risultato).ok, true);
assert.strictEqual(store.salvaCoerenzaStudio(id, 'altro', {}).ok, false);
assert.strictEqual(store.salvaCoerenzaStudio(id, 't1', null).ok, false);
assert.strictEqual(store.registraCoerenzaStudioExecution(id, 't1', 'exec-123').ok, true);
const letto = store.coerenzaStudio(id, 't1');
assert.strictEqual(letto.ok, true);
assert.strictEqual(letto.executionId, 'exec-123');
assert.deepStrictEqual(letto.risultato, risultato);
const clonata = createCreditiStore({ clock: () => tempo });
clonata.hydrate(store.serialize());
assert.strictEqual(clonata.coerenzaStudio(id, 't1').risultato.schema, 'v6-coerenza-1.0');
assert.strictEqual(clonata.coerenzaStudio(id, 't1').executionId, 'exec-123');
console.log('coerenza-studio: test persistenza superati');
