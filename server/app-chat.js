/*
 * Ruoli e identita' di V6 Chat (chat agenti).
 *
 * Modello richiesto dall'amministrazione:
 *  - admin    (l'amministrazione): vede tutto, crea account, crea tavoli,
 *             gestisce i livelli;
 *  - chief    (chief agent, livello assegnato dall'amministrazione): puo'
 *             creare tavoli, anche "tavoli bianchi" per le trattative, e
 *             creare/invitare le controparti esterne;
 *  - agente   (tutti gli altri account): partecipa ai tavoli dove e' stato
 *             invitato e crea chat di lavoro dentro i tavoli, ma non crea
 *             tavoli e non invita nessuno.
 *
 * I livelli vivono nelle env del servizio (V6CHAT_ADMIN_UTENTI,
 * V6CHAT_CHIEF_UTENTI, lista di ID Matrix separati da virgole/spazi): nessun
 * database, nessuna UI per assegnarli — l'amministratore li cambia dal
 * pannello Render e il riavvio li applica. La verifica dell'utente avviene
 * chiedendo all'homeserver chi possiede il token di sessione (whoami), quindi
 * l'endpoint non si fida mai del nome dichiarato dal client.
 *
 * Gli account esterni (controparti) non possono autoregistrarsi: la
 * registrazione Synapse e' chiusa. Un admin o un chief li crea al volo con
 * lo shared secret di registrazione (env V6CHAT_REGISTRATION_SECRET) e li
 * invita solo nel tavolo della trattativa.
 */
'use strict';

const crypto = require('crypto');
const https = require('https');
const { URL } = require('url');

const RUOLI = { ADMIN: 'admin', CHIEF: 'chief', AGENTE: 'agente' };

const NOME_UTENTE_MAX = 40;
const NOME_UTENTE_RE = /^[a-z0-9._-]{2,40}$/;

function normalizzaUtente(u) {
  return String(u || '').trim().toLowerCase();
}

function nomeUtenteValido(nome) {
  return typeof nome === 'string' && NOME_UTENTE_RE.test(nome.trim());
}

/* Lista completa {utente, ruolo}: gli admin vincono sui chief in caso di
 * doppia attribuzione, gli sconosciuti sono agenti. */
function listaUtenti(env) {
  const visti = new Set();
  const out = [];
  const aggiungi = (raw, ruolo) => {
    for (const pezzo of String(raw || '').split(/[\s,;]+/)) {
      const u = normalizzaUtente(pezzo);
      if (!u || visti.has(u)) continue;
      visti.add(u);
      out.push({ utente: u, ruolo });
    }
  };
  aggiungi(env.V6CHAT_ADMIN_UTENTI, RUOLI.ADMIN);
  aggiungi(env.V6CHAT_CHIEF_UTENTI, RUOLI.CHIEF);
  return out;
}

function ruoloDi(env, utente) {
  const u = normalizzaUtente(utente);
  const hit = listaUtenti(env).find((x) => x.utente === u);
  return hit ? hit.ruolo : RUOLI.AGENTE;
}

function puoCreareTavolo(ruolo) {
  return ruolo === RUOLI.ADMIN || ruolo === RUOLI.CHIEF;
}

function puoCreareEsterni(ruolo) {
  return ruolo === RUOLI.ADMIN || ruolo === RUOLI.CHIEF;
}

function puoGestireRuoli(ruolo) {
  return ruolo === RUOLI.ADMIN;
}

/* Chi possiede questo token di sessione Matrix? (whoami sull'homeserver). */
function verificaTokenMatrix(homeserver, accessToken, timeoutMs) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL('/_matrix/client/v3/account/whoami', homeserver);
    } catch (_) {
      return resolve({ ok: false, motivo: 'url' });
    }
    const req = https.request(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + String(accessToken || '') },
      timeout: timeoutMs || 8000
    }, (res) => {
      let body = '';
      res.on('data', (c) => {
        body += c;
        if (body.length > 64 * 1024) req.destroy();
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          if (res.statusCode === 200 && data.user_id) {
            return resolve({ ok: true, utente: normalizzaUtente(data.user_id) });
          }
          resolve({ ok: false, motivo: 'token' });
        } catch (_) {
          resolve({ ok: false, motivo: 'risposta' });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, motivo: 'timeout' }); });
    req.on('error', () => resolve({ ok: false, motivo: 'rete' }));
    req.end();
  });
}

/* MAC dello shared-secret registration (stesso schema di create_user.sh). */
function macRegistrazione(nonce, username, password, isAdmin, secret) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(String(nonce) + '\x00' + String(username) + '\x00' + String(password) + '\x00' + (isAdmin ? 'true' : 'false'))
    .digest('hex');
}

function richiestaJson(url, options, body) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      return resolve({ ok: false, motivo: 'url' });
    }
    const req = https.request(parsed, { method: options.method || 'GET', headers: options.headers || {}, timeout: options.timeoutMs || 10000 }, (res) => {
      let data = '';
      res.on('data', (c) => {
        data += c;
        if (data.length > 256 * 1024) req.destroy();
      });
      res.on('end', () => {
        try { resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: JSON.parse(data || '{}') }); }
        catch (_) { resolve({ ok: false, status: res.statusCode, motivo: 'risposta' }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, motivo: 'timeout' }); });
    req.on('error', () => resolve({ ok: false, motivo: 'rete' }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/* Crea un account sull'homeserver via shared secret (registrazione chiusa). */
async function creaUtenteMatrix(homeserver, sharedSecret, username, password, isAdmin) {
  if (!sharedSecret) return { ok: false, motivo: 'non-configurato' };
  const nome = normalizzaUtente(username);
  if (!nomeUtenteValido(nome)) return { ok: false, motivo: 'nome-non-valido' };
  if (typeof password !== 'string' || password.length < 8) return { ok: false, motivo: 'password-corta' };

  const nonceRes = await richiestaJson(new URL('/_synapse/admin/v1/register', homeserver).toString(), { method: 'GET' });
  if (!nonceRes.ok || !nonceRes.json || !nonceRes.json.nonce) return { ok: false, motivo: 'nonce' };

  const admin = isAdmin ? 'true' : 'false';
  const mac = macRegistrazione(nonceRes.json.nonce, nome, password, isAdmin, sharedSecret);
  const regRes = await richiestaJson(
    new URL('/_synapse/admin/v1/register', homeserver).toString(),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 15000
    },
    JSON.stringify({ nonce: nonceRes.json.nonce, username: nome, password, admin, mac })
  );
  const utente = regRes.json && regRes.json.user_id ? normalizzaUtente(regRes.json.user_id) : '@' + nome + ':' + String(homeserver).replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!regRes.ok) {
    return { ok: false, motivo: (regRes.json && regRes.json.error) ? String(regRes.json.error) : 'registrazione', status: regRes.status };
  }
  return { ok: true, utente };
}

module.exports = {
  RUOLI,
  NOME_UTENTE_RE,
  NOME_UTENTE_MAX,
  listaUtenti,
  ruoloDi,
  nomeUtenteValido,
  puoCreareTavolo,
  puoCreareEsterni,
  puoGestireRuoli,
  verificaTokenMatrix,
  macRegistrazione,
  creaUtenteMatrix
};
