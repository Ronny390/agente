const fs = require('fs');
const path = require('path');
const { createDefaultLedger } = require('../core/financeEngine');

const DEFAULT_DATA_PATH = path.join(__dirname, '..', '..', 'data', 'ledger.json');

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadLedger(filePath = DEFAULT_DATA_PATH) {
  ensureDir(filePath);
  if (!fs.existsSync(filePath)) {
    const initial = createDefaultLedger();
    saveLedger(initial, filePath);
    return initial;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function saveLedger(state, filePath = DEFAULT_DATA_PATH) {
  ensureDir(filePath);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

module.exports = {
  DEFAULT_DATA_PATH,
  loadLedger,
  saveLedger
};
