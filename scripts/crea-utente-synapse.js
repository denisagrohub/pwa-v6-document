/* Crea un utente su Synapse (bot o persona) usando il registration secret
 * condiviso e stampa i valori per le env di Render.
 *
 * Uso:
 *   node scripts/crea-utente-synapse.js <homeserver> <secret> <utente> <password> [--admin]
 *
 * Esempi:
 *   node scripts/crea-utente-synapse.js https://v6chat-synapse.onrender.com SEGRETO v6bot 'Pass-Forte-1' --admin
 *   node scripts/crea-utente-synapse.js https://v6chat-synapse.onrender.com SEGRETO denis 'Pass-Forte-2'
 *
 * --admin server SOLO per il bot (deve poter usare le admin API Synapse:
 * reset password, statistiche organizzazione). Gli utenti umani NON vanno
 * creati admin: i ruoli arrivano da V6CHAT_ADMIN_UTENTI e dal registro.
 *
 * Dove trovare il secret: su Render, servizio v6chat-synapse -> tab
 * Environment (se l'hai messo in env), oppure apri la Shell del servizio e
 * cerca:  grep registration_shared_secret /data/homeserver.yaml
 * (il percorso puo' essere /data, /config o homeserver.yaml secondo l'immagine).
 *
 * Nessuna dipendenza: solo moduli Node.
 */
'use strict';

const chat = require('../server/app-chat.js');

async function main() {
  const args = process.argv.slice(2);
  const [homeserver, secret, username, password] = args.filter((a) => a !== '--admin');
  const isAdmin = args.includes('--admin');

  if (!homeserver || !secret || !username || !password) {
    console.error('Uso: node scripts/crea-utente-synapse.js <homeserver> <secret> <utente> <password> [--admin]');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('Password troppo corta: servono almeno 8 caratteri.');
    process.exit(1);
  }

  process.stdout.write('Contatto ' + homeserver + ' ...\n');
  /* Render free si addormenta: il primo tentativo serve solo a svegliarlo.
   * Ritentiamo fino a 2 minuti prima di dichiarare fallimento. */
  let nonceRes = null;
  for (let i = 0; i < 12; i++) {
    nonceRes = await chat.richiestaJson(new URL('/_synapse/admin/v1/register', homeserver).toString(), { method: 'GET', timeoutMs: 20000 });
    if (nonceRes.ok && nonceRes.json && nonceRes.json.nonce) break;
    if (i === 0) process.stdout.write('  Synapse non risponde (forse si sta svegliando): attendo e riprovo...\n');
    await new Promise((r) => setTimeout(r, 10000));
  }
  if (!nonceRes || !nonceRes.ok || !nonceRes.json || !nonceRes.json.nonce) {
    console.error('\nImpossibile ottenere il nonce da Synapse.');
    console.error('Cause tipiche: homeserver sbagliato o spento (verifica che il servizio Render esista e sia attivo),');
    console.error("oppure il server non ha 'registration_shared_secret' configurato: quel valore e' il <secret> di questo script.");
    process.exit(1);
  }

  const mac = chat.macRegistrazione(nonceRes.json.nonce, username, password, isAdmin, secret);
  const regRes = await chat.richiestaJson(
    new URL('/_synapse/admin/v1/register', homeserver).toString(),
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, timeoutMs: 20000 },
    JSON.stringify({
      nonce: nonceRes.json.nonce,
      username: String(username).trim().toLowerCase(),
      password,
      admin: isAdmin ? 'true' : 'false',
      mac
    })
  );

  if (!regRes.ok) {
    const errore = regRes.json && (regRes.json.error || regRes.json.errcode);
    console.error('\nRegistrazione rifiutata (' + (regRes.status || '?') + '): ' + (errore || 'errore sconosciuto'));
    if (String(errore).indexOf('HMAC') !== -1 || String(errore).indexOf('mac') !== -1) {
      console.error('Il MAC non combacia: il <secret> passato non e\' il registration_shared_secret di quel server.');
    }
    if (String(errore).indexOf('in use') !== -1 || String(errore).indexOf('M_USER_IN_USE') !== -1) {
      console.error("L'utente esiste gia': Synapse non puo' cambiare la password da qui.");
      console.error("Se hai perso la sua password, usa un nome nuovo (es. " + username + "2) oppure resetta");
      console.error("la password dall'app V6 Chat col codice TOTP dell'amministrazione.");
    }
    process.exit(1);
  }

  const j = regRes.json || {};
  console.log('\nUtente creato: ' + (j.user_id || '?' + (isAdmin ? ' (admin del server)' : '')));
  console.log('');
  console.log('=== VALORI DA METTERE SU RENDER (servizio v6-document-api) ===');
  console.log('');
  console.log('V6CHAT_HOMESERVER=' + homeserver.replace(/\/$/, ''));
  console.log('V6CHAT_REGISTRATION_SECRET=' + secret);
  if (isAdmin) {
    console.log('V6CHAT_BOT_TOKEN=' + (j.access_token || '(MANCA! vedi sotto)'));
    if (!j.access_token) {
      console.log('Synapse non ha restituito un access_token: accedi una volta con');
      console.log('questo utente dall\'app V6 Chat e copia il token dal login.');
    }
  } else {
    console.log('');
    console.log('Questo e\' un utente umano: NON metterlo nelle env. Accedi nell\'app');
    console.log('con utente "' + username + '" e questa password.');
    console.log('Per renderlo superadmin, aggiungi il nome a V6CHAT_ADMIN_UTENTI');
    console.log('(separati da virgola o spazio se piu\' di uno).');
  }
  console.log('');
  console.log('Dopo aver salvato le env: Render riavvia il servizio da solo (~15 s).');
}

main().catch((err) => {
  console.error('Errore:', err && err.message ? err.message : err);
  process.exit(1);
});
