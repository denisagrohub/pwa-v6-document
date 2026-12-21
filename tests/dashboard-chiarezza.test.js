'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

module.exports = function dashboardChiarezzaTests(ok) {
  const root = path.join(__dirname, '..');
  const pagine = [
    'dashboardcrediti.html',
    'dashboardcrediti-pratiche.html',
    'dashboardcrediti-disamine.html',
    'dashboardcrediti-validazione.html',
    'dashboardcrediti-coerenza.html',
    'dashboardcrediti-impostazioni.html',
    'dashboardcrediti-sviluppo.html'
  ];
  let unaNav = true, unaPaginaAttiva = true, cssCollegato = true, doctypeValido = true;
  for (const pagina of pagine) {
    const html = fs.readFileSync(path.join(root, pagina), 'utf8');
    unaNav = unaNav && (html.match(/<nav class="dashboard-nav"/g) || []).length === 1;
    unaPaginaAttiva = unaPaginaAttiva && (html.match(/aria-current="page"/g) || []).length === 1;
    cssCollegato = cssCollegato && html.includes('/dashboardcrediti-nav.css');
    doctypeValido = doctypeValido && html.startsWith('<!DOCTYPE html>');
    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
    for (const script of scripts) {
      const controllo = spawnSync(process.execPath, ['--check'], { input: script, encoding: 'utf8' });
      ok(controllo.status === 0, 'dashboard: JavaScript valido in ' + pagina + (controllo.status === 0 ? '' : ' — ' + String(controllo.stderr || '').split('\n')[0]));
    }
  }
  ok(unaNav, 'dashboard: una sola barra di navigazione per pagina');
  ok(unaPaginaAttiva, 'dashboard: una sola sezione attiva per pagina');
  ok(cssCollegato, 'dashboard: stile di navigazione collegato in tutte le pagine');
  ok(doctypeValido, 'dashboard: doctypes HTML validi');
  const pratiche = fs.readFileSync(path.join(root, 'dashboardcrediti-pratiche.html'), 'utf8');
  const disamine = fs.readFileSync(path.join(root, 'dashboardcrediti-disamine.html'), 'utf8');
  ok(['dataroom-stato-file', 'dataroom-stato-chiusura', 'dataroom-stato-disamina'].every((id) => pratiche.includes('id="' + id + '"')), 'dashboard: riquadri di file, chiusura e disamina separati');
  ok(!pratiche.includes('Dataroom in preparazione') && !pratiche.includes('in preparazione'), 'dashboard: eliminato lo stato ambiguo in preparazione');
  ok(pratiche.includes('jobDataroom') && pratiche.includes('aggiornaDisamine'), 'dashboard: stato disamina collegato ai job persistenti');
  ok(pratiche.includes('await chiudiDataroom();') && pratiche.includes('/chiudi?asincrono=1'), 'dashboard: import cartella mantiene la catena automatica di chiusura e disamina');
  ok(!pratiche.includes('Disamina avviata dopo'), 'dashboard: nessun esito di disamina dato per certo senza il job');
  ok(pratiche.includes("job.stato === 'errore' && job.error") && disamine.includes('j.error || j.dettaglio'), 'dashboard: gli errori di estrazione sono visibili nel job e nel dataroom');
  ok(disamine.includes('renderRisultato') && disamine.includes('Documenti da revisione') && disamine.includes('archiviConAmbigui'), 'dashboard: il dettaglio del job mostra documenti, ambigui e archivi da rileggere');
  const panoramica = fs.readFileSync(path.join(root, 'dashboardcrediti.html'), 'utf8');
  ok(panoramica.includes('data-archivia') && panoramica.includes('data-ripristina') && panoramica.includes('/archivia') && panoramica.includes('/ripristina'), 'dashboard: archiviazione e ripristino pratica sono presenti nell’interfaccia');
  ok(pratiche.includes('data-eldataroom') && pratiche.includes('window.confirm') && pratiche.includes("method: 'DELETE'"), 'dashboard: eliminazione dataroom con conferma esplicita');
  const sviluppo = fs.readFileSync(path.join(root, 'dashboardcrediti-sviluppo.html'), 'utf8');
  ok(sviluppo.includes('sviluppo-copia') && sviluppo.includes('navigator.clipboard') && sviluppo.includes('copiaFallback'), 'dashboard: la pagina Sviluppo include il pulsante Copia log con fallback');
};
