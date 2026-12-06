/* Genera il segreto TOTP per l'accesso con l'app authenticator.
 * Uso: node scripts/generate-totp.js [issuer]
 * Stampa il segreto base32 e l'URI otpauth:// da mettere in TOTP_SECRET
 * su Render; la chiave si aggiunge nell'app authenticator con
 * "Inserisci una chiave di configurazione" (o scansionando il QR generato
 * dall'URI con un qualunque convertitore offline). Nessuna dipendenza. */
'use strict';

const login = require('../server/app-login.js');

const issuer = process.argv[2] || 'V6 Impresa';
const secret = login.generateTotpSecret(20);
const uri = login.otpauthUri(secret, issuer, 'admin');
const verifier = login.createTotpVerifier(secret);

console.log('Segreto TOTP generato (base32):');
console.log('');
console.log('  ' + secret);
console.log('');
console.log('URI otpauth (equivalente al QR):');
console.log('');
console.log('  ' + uri);
console.log('');
console.log('Codice corrente (per verifica rapida): ' + verifier.currentCode());
console.log('');
console.log('Prossimi passi:');
console.log('  1. Su Render imposta TOTP_SECRET = il segreto base32 qui sopra');
console.log('     (vale anche l\'URI otpauth:// completo, viene accettato).');
console.log('  2. Nell\'app authenticator: aggiungi account ->');
console.log('     "Inserisci una chiave di configurazione" -> incolla il segreto');
console.log('     (tipo: basato sul tempo, 6 cifre).');
console.log('  3. Verifica: il codice dell\'app deve combaciare con quello stampato.');
console.log('  4. Conserva il segreto in un gestore di password: serve per');
console.log('     ri-configurare l\'app se perdi il telefono.');
