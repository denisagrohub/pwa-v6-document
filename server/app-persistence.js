'use strict';

async function preparaPersistenza({ mirror, persist, dopoIdratazione }) {
  let esito = null;
  if (mirror.attivo()) {
    esito = await mirror.idrata(persist.dataDir());
    if (esito.errori || esito.scartati) return { ok: false, esito };
  }
  if (typeof dopoIdratazione === 'function') await dopoIdratazione();
  return { ok: true, esito };
}

async function arrestaServer({ server, mirror }) {
  const chiusa = new Promise((resolve) => {
    server.close(resolve);
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  });
  await chiusa;
  try {
    const esito = await mirror.attesa();
    if (esito && esito.ok === false) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      return 1;
    }
  } catch (_) {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    return 1;
  }
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  return 0;
}

module.exports = { preparaPersistenza, arrestaServer };
