/*
 * Autorizzazione e anti-abuso per POST /api/send.
 *
 * L'endpoint fa partire email con allegati dal server: senza credenziale
 * sarebbe un relay aperto. Due identita' ammesse:
 *  - token admin (tip v6-app, come la gestione): invio aziendale, destinatari liberi;
 *  - token invito (tip v6-invite, V6 Sign): solo i destinatari dell'invito
 *    (il firmatario, `to` del payload, e l'amministrazione in copia), cosi'
 *    la copia firmata arriva al firmatario senza aprire la porta a tutti.
 *
 * In piu' un tetto per IP (finestra scorrevole in memoria, sufficiente su
 * Render free a singola istanza) contro script che martellano l'endpoint.
 */
'use strict';

const auth = require('./app-auth.js');
const invite = require('./app-invite.js');

const SEND_WINDOW_MS = 60 * 60 * 1000;
const SEND_MAX = 12;

function createSendLimiter(clock) {
  const now = typeof clock === 'function' ? clock : Date.now;
  const counters = new Map();
  function sweep() {
    const t = now();
    for (const [ip, rec] of counters) if (t > rec.resetAt) counters.delete(ip);
  }
  return {
    blocked(ip) {
      const rec = counters.get(String(ip || '?'));
      if (!rec) return false;
      if (now() > rec.resetAt) { counters.delete(String(ip || '?')); return false; }
      return rec.count >= SEND_MAX;
    },
    record(ip) {
      const key = String(ip || '?');
      const rec = counters.get(key);
      if (!rec || now() > rec.resetAt) {
        counters.set(key, { count: 1, resetAt: now() + SEND_WINDOW_MS });
      } else {
        rec.count += 1;
      }
    }
  };
}

/*
 * Ritorna:
 *  - { ok: true, scope: 'admin' }                          token admin valido
 *  - { ok: true, scope: 'invite', ammessi: Set<string> }   token invito valido
 *  - { ok: false, error }                                  nessuna credenziale valida
 */
function verifySendAuth(payload, secret, notifyEmail) {
  const token = payload && typeof payload.token === 'string' ? payload.token.trim() : '';
  if (!token) return { ok: false, error: 'Token mancante: invio non autorizzato' };
  if (!secret) return { ok: false, error: 'Server non configurato per la verifica dei token' };
  if (auth.verifyToken(token, secret).ok) return { ok: true, scope: 'admin' };
  const inv = invite.verifyInviteToken(token, secret);
  if (inv.ok) {
    const ammessi = new Set([String(inv.payload.to || '').trim().toLowerCase()]);
    if (notifyEmail) ammessi.add(String(notifyEmail).trim().toLowerCase());
    return { ok: true, scope: 'invite', ammessi };
  }
  return { ok: false, error: 'Token non valido o scaduto' };
}

/* True se ogni destinatario della lista e' tra quelli previsti dall'invito. */
function destinatariAmmessi(to, ammessi) {
  return Array.isArray(to) && to.every((e) => ammessi.has(String(e || '').trim().toLowerCase()));
}

module.exports = {
  SEND_WINDOW_MS,
  SEND_MAX,
  createSendLimiter,
  verifySendAuth,
  destinatariAmmessi
};
