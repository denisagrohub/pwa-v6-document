# V6 Sign & V6 Attend — piano di capacità

Come si comporta il servizio sotto carico reale, quali sono i limiti di
progetto e come riprodurre le misure. Da tenere aggiornato a ogni rilascio
importante.

## 1. Metodo

I test di carico sono script che avviano **due server reali** (Sign e Attend)
su porte locali con dati effimeri e li saturano con worker senza pause:

| Script | Scenario |
|---|---|
| `tests/carico-massimo.js` | 20 aziende Sign (ciclo firma completo) + 10 corsi Attend Meet/Zoom (ICS → presenze video → chiusura → catena) + 10 corsi API, 60 s senza sosta |
| `tests/carico-api.js` | API SaaS Sign sotto raffica |
| `tests/carico-attend.js [N]` | N aziende Attend via API |
| `tests/carico-aziende.js` | dashboard aziende in contemporanea |
| `tests/carico-combinato.js` | Sign + Attend insieme, miscela realistica |
| `tests/carico-registro.js` | generazione registro presenze audit-ready (CPU + TSA) |

Misurazioni: latenze per endpoint (p50/p95), errori, CPU/RAM del processo
(`process.memoryUsage`, `os.loadavg`), coerenza post-carico (verifica catena
di hash su tutte le sessioni/documenti creati).

## 2. Limiti di progetto (hard, configurati a codice)

| Limite | Valore | Effetto |
|---|---|---|
| `MAX_BODY` | ~8–20 MB per endpoint foto/frame | le evidenze multi-frame non saturano la RAM |
| Rate limit corsista | per token, finestra fissa | un corsista non può martellare `/evidenza` |
| Rate limit API | per chiave piattaforma | retry bug di un LMS non degrada gli altri |
| Eventi per documento | `EVENTS_MAX_PER_DOC` (429 oltre) | protezione anti-abuso sull'append |
| Quota sessioni/mese | per piano azienda (Stripe) | crescita economica allineata al carico |
| Foto retention | 90 giorni da chiusura (+ elimina subito da dashboard) | il disco dati non cresce senza fine |

## 3. Profilo di scala osservato (Render, singola istanza)

Valori di riferimento dell'ultimo giro di test di carico (ambiente CI-like,
singola istanza Render free/standard):

- **Sign**: il ciclo completo firma (create → invito → firma → poll → PDF
  certificato) regge decine di aziende contemporanee; il collo di bottiglia
  è la generazione PDF (CPU), non I/O.
- **Attend**: il flusso ICS → presenze → chiusura → resoconto è I/O leggero;
  il carico pesante è `generaRegistroPdf` con marca TSA (chiamata di rete
  esterna, best-effort con timeout).
- **Catena di hash**: verifica post-carico su tutti gli oggetti creati verde —
  nessuna scrittura persa sotto saturazione.

Il carico massimo simultaneo testato: **20 aziende Sign + 20 sessioni Attend
(10 Zoom + 10 API) per 60 s senza pausa**, degrado di latenza graduale senza
errori 5xx né incoerenze.

## 4. Righe di intervento (quando agire)

| Segnale | Soglia | Azione |
|---|---|---|
| p95 firma > 2 s | costante per 15 min | passare a istanza Render superiore |
| RSS > 70% della RAM dell'istanza | costante | scala verticale; verificare retention foto |
| Errori 429 in crescita | > 5% delle chiamate | un partner sta abusando: revisore chiavi |
| Disco `/data` > 75% | — | retention foto + backup fuori macchina |
| TSA lenta/irraggiungibile | marca assente nel registro | la funzionalità degrada a best-effort, nessun blocco; verificare `V6_TSA_URL` |

## 5. Riprodurre le misure

```bash
cd server && node ../tests/carico-massimo.js        # massimo simultaneo
cd server && node ../tests/carico-combinato.js      # miscela realistica
```

Ogni script stampa la sintesi (latenze, errori, memoria) e si pulisce da solo
(dati effimeri in tmpdir). Eseguirli prima di ogni rilascio che tocca
`app-send`, `app-attend`, `app-pdfpool` o la persistenza.

## 6. Backup e continuità

- Backup a freddo: `node scripts/backup.js backup` (file unico JSON con
  impronte SHA-256); ripristino verificato: `node scripts/backup.js ripristina`.
- Il disco dati (`V6_DATA_DIR`, volume persistente Render) è l'unico stato:
  salvarlo fuori macchina su schedule è la prima azione di DR.
- Mirror Supabase Storage (consigliato su Render senza disco persistente):
  con `V6_MIRROR_URL` + `V6_MIRROR_KEY` (e `V6_MIRROR_BUCKET`, default
  `v6-sign-data`) ogni file dello store viene rispecchiato su un bucket
  Supabase e all'avvio l'idratazione ricostruisce i file mancanti: un deploy
  o un riavvio di Render non perde più registrazioni, inviti, envelope,
  documenti firmati o audit. I file sensibili arrivano sul bucket già
  cifrati (AES-256-GCM), la service key resta solo in env server-side.
- Test di round-trip backup/ripristino incluso nella suite (`run-tests.js`),
  con sezione dedicata al mirror (scrittura, idratazione, rimozione).
