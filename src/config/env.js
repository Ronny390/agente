const fs = require('fs');
const path = require('path');

/**
 * Carga variables desde un archivo .env local sin depender de paquetes externos.
 */
function loadEnvFile(envPath = path.join(__dirname, '..', '..', '.env')) {
  if (!fs.existsSync(envPath)) return {};
  const loaded = {};
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }

    loaded[key] = val;
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return loaded;
}

module.exports = { loadEnvFile };
