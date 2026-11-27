const https = require('https');

/**
 * Consulta la tasa oficial del BCV usando API gratuita pública (ve.dolarapi.com).
 * Si la red está bloqueada o falla, devuelve un fallo controlado sin romper la app.
 */
function fetchBcvRate(timeoutMs = 3500) {
  const url = 'https://ve.dolarapi.com/v1/dolares/oficial';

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
            source: 've.dolarapi.com',
            updatedAt: parsed.fechaActualizacion || new Date().toISOString()
          });
        } catch (err) {
          return resolve({ ok: false, error: `Error parseando JSON: ${err.message}` });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'Tiempo de espera agotado consultando API BCV' });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
  });
}

module.exports = { fetchBcvRate };
