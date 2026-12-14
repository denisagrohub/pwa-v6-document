/* Web Push per V6 Attend (checkpoint aperto, sessione attiva).
 *
 * Stessa architettura di app-push.js (Chat): la PWA corsista si iscrive a
 * PushManager con la chiave VAPID del servizio, manda l'abbonamento a
 * POST /api/v1/attend/corsista/:token/push; lo scanner, quando la finestra
 * di un checkpoint si apre, spinge la notifica con web-push. La chiave
 * VAPID e' dedicata (V6_ATTEND_VAPID_*) con fallback sulle chiavi della
 * famiglia (V6CHAT_VAPID_*): le notifiche non dipendono da Matrix. */
'use strict';

/* web-push richiesto pigramente: se manca la dipendenza il servizio
 * continua a girare, solo le notifiche push restano disattive. */
let webpush = null;
try { webpush = require('web-push'); } catch (_) { webpush = null; }

const MAX_ABBONAMENTI = 3;
const SUBJECT_DEFAULT = 'mailto:info@v6impresa.it';

function chiavePubblica(env) {
  return String((env && (env.V6_ATTEND_VAPID_PUBLIC_KEY || env.V6CHAT_VAPID_PUBLIC_KEY)) || '').trim() || null;
}

function chiavePrivata(env) {
  return String((env && (env.V6_ATTEND_VAPID_PRIVATE_KEY || env.V6CHAT_VAPID_PRIVATE_KEY)) || '').trim() || null;
}

function configurato(env) {
  return !!(webpush && chiavePubblica(env) && chiavePrivata(env));
}

/* Abbonamento valido: endpoint https e le due chiavi di cifratura. */
function validaAbbonamento(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const endpoint = typeof a.endpoint === 'string' ? a.endpoint.trim() : '';
  if (endpoint.slice(0, 8) !== 'https://') return null;
  if (endpoint.length > 1200) return null;
  const keys = a.keys && typeof a.keys === 'object' ? a.keys : {};
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (!p256dh || p256dh.length > 400 || !auth || auth.length > 200) return null;
  return { endpoint, keys: { p256dh, auth } };
}

/* Aggiorna gli abbonamenti di un corsista: dedupe per endpoint, tetto 3.
 * Ritorna { ok, abbonamenti } o { ok: false, codice }. */
function aggiornaAbbonamenti(list, corsistaId, raw) {
  const ab = validaAbbonamento(raw);
  if (!ab) return { ok: false, codice: 'abbonamento_non_valido' };
  const mie = (list || []).filter((x) => x.corsistaId === corsistaId);
  if (!mie.some((x) => x.endpoint === ab.endpoint)) {
    if (mie.length >= MAX_ABBONAMENTI) return { ok: false, codice: 'troppi_dispositivi' };
    list.push(Object.assign({ corsistaId, createdAt: Date.now() }, ab));
  }
  return { ok: true, abbonamenti: list };
}

/* Spinge a tutti gli abbonamenti di una sessione. Le voci con endpoint
 * gone/410 si tolgono: l'abbonamento morto non si riprova a vita. */
async function inviaASessione(env, sessione, titolo, corpo, url, inviaMod) {
  if (!sessione || !Array.isArray(sessione.pushAbbonamenti) || !sessione.pushAbbonamenti.length) {
    return { ok: true, inviati: 0, rimossi: 0 };
  }
  if (!webpush) return { ok: false, motivo: 'dipendenza' };
  if (!chiavePubblica(env) || !chiavePrivata(env)) return { ok: false, motivo: 'vapid' };
  const invia = inviaMod || defaultInvia;
  let inviati = 0;
  const rimossi = [];
  for (const ab of sessione.pushAbbonamenti) {
    const esito = await invia(env, ab, { titolo, corpo, url });
    if (esito.ok) inviati++;
    else if (esito.morto) rimossi.push(ab);
  }
  if (rimossi.length) {
    sessione.pushAbbonamenti = sessione.pushAbbonamenti.filter((x) => !rimossi.includes(x));
  }
  return { ok: true, inviati, rimossi: rimossi.length };
}

async function defaultInvia(env, abbonamento, msg) {
  try {
    await webpush.sendNotification(
      { endpoint: abbonamento.endpoint, keys: abbonamento.keys },
      JSON.stringify(msg),
      {
        vapidDetails: {
          subject: String(env.V6_ATTEND_VAPID_SUBJECT || SUBJECT_DEFAULT),
          publicKey: chiavePubblica(env),
          privateKey: chiavePrivata(env)
        },
        TTL: 3600
      }
    );
    return { ok: true };
  } catch (e) {
    const stato = e && e.statusCode;
    if (stato === 404 || stato === 410) return { ok: false, morto: true, motivo: 'abbonamento_scaduto' };
    return { ok: false, motivo: 'push_non_inviata' };
  }
}

module.exports = {
  chiavePubblica,
  chiavePrivata,
  configurato,
  validaAbbonamento,
  aggiornaAbbonamenti,
  inviaASessione,
  MAX_ABBONAMENTI
};
