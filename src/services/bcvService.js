const https = require('https');

/**
 * Consulta una tasa en ve.dolarapi.com con timeout corto y manejo seguro de errores.
 */
function fetchDolarApiRate(url, sourceName, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve({ ok: false, error: `HTTP ${res.statusCode}` });
      }

      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });

      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          const rate = Number(parsed && (parsed.promedio || parsed.venta || parsed.compra));
          if (!Number.isFinite(rate) || rate <= 0) {
            return resolve({ ok: false, error: 'Respuesta sin tasa numérica válida' });
          }
          return resolve({
            ok: true,
            rate: Math.round((rate + Number.EPSILON) * 100) / 100,
            source: sourceName,
            updatedAt: parsed.fechaActualizacion || new Date().toISOString()
          });
        } catch (err) {
          return resolve({ ok: false, error: `Error parseando JSON: ${err.message}` });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: `Tiempo de espera agotado consultando ${sourceName}` });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
  });
}

function fetchBcvRate(timeoutMs = 3500) {
  return fetchDolarApiRate('https://ve.dolarapi.com/v1/dolares/oficial', 've.dolarapi.com', timeoutMs);
}

function fetchParallelRate(timeoutMs = 3500) {
  return fetchDolarApiRate('https://ve.dolarapi.com/v1/dolares/paralelo', 've.dolarapi.com/paralelo', timeoutMs);
}

async function fetchExchangeRates(timeoutMs = 3500) {
  const [bcv, parallel] = await Promise.all([
    fetchBcvRate(timeoutMs),
    fetchParallelRate(timeoutMs)
  ]);
  return { bcv, parallel };
}

module.exports = {
  fetchBcvRate,
  fetchParallelRate,
  fetchExchangeRates
};
