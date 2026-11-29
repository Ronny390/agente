const fs = require('fs');
const path = require('path');
const { createDefaultLedger, normalizeLedger } = require('../core/financeEngine');
const { DEFAULT_DATA_PATH, loadLedger, saveLedger } = require('./ledgerStore');
const firestore = require('./firestoreStore');

const LEDGER_COLLECTION = 'ledgers';
const LEDGER_DOC_ID = 'primary';
const DRAFTS_COLLECTION = 'pending_confirmations';

function isFirestoreEnabled() {
  return Boolean(firestore.loadFirebaseCredentials());
}

function getLocalDraftsPath(localLedgerPath = DEFAULT_DATA_PATH) {
  return path.join(path.dirname(localLedgerPath), 'pending_confirmations.json');
}

function readLocalDrafts(draftsPath) {
  if (!fs.existsSync(draftsPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(draftsPath, 'utf8'));
  } catch (_) {
    return {};
  }
}

function writeLocalDrafts(draftsPath, map) {
  const dir = path.dirname(draftsPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(draftsPath, JSON.stringify(map, null, 2), 'utf8');
}

async function loadLedgerAsync(localPath = DEFAULT_DATA_PATH) {
  const creds = firestore.loadFirebaseCredentials();
  if (!creds) {
    return normalizeLedger(loadLedger(localPath));
  }

  const remote = await firestore.getDocument(creds, LEDGER_COLLECTION, LEDGER_DOC_ID);
  if (remote && remote.state) {
    return normalizeLedger(remote.state);
  }

  const initial = fs.existsSync(localPath) ? loadLedger(localPath) : createDefaultLedger();
  await firestore.setDocument(creds, LEDGER_COLLECTION, LEDGER_DOC_ID, {
    state: initial,
    updatedAt: new Date().toISOString()
  });
  return initial;
}

async function saveLedgerAsync(state, localPath = DEFAULT_DATA_PATH) {
  const creds = firestore.loadFirebaseCredentials();
  if (!creds) {
    saveLedger(state, localPath);
    return state;
  }

  await firestore.setDocument(creds, LEDGER_COLLECTION, LEDGER_DOC_ID, {
    state,
    updatedAt: new Date().toISOString()
  });
  return state;
}

async function saveDraftAsync(draft, localLedgerPath = DEFAULT_DATA_PATH) {
  const creds = firestore.loadFirebaseCredentials();
  if (!creds) {
    const draftsPath = getLocalDraftsPath(localLedgerPath);
    const map = readLocalDrafts(draftsPath);
    map[draft.id] = draft;
    writeLocalDrafts(draftsPath, map);
    return draft;
  }

  await firestore.setDocument(creds, DRAFTS_COLLECTION, draft.id, draft);
  return draft;
}

async function getDraftAsync(draftId, localLedgerPath = DEFAULT_DATA_PATH) {
  const creds = firestore.loadFirebaseCredentials();
  if (!creds) {
    const draftsPath = getLocalDraftsPath(localLedgerPath);
    const map = readLocalDrafts(draftsPath);
    return map[draftId] || null;
  }

  return firestore.getDocument(creds, DRAFTS_COLLECTION, draftId);
}

async function deleteDraftAsync(draftId, localLedgerPath = DEFAULT_DATA_PATH) {
  const creds = firestore.loadFirebaseCredentials();
  if (!creds) {
    const draftsPath = getLocalDraftsPath(localLedgerPath);
    const map = readLocalDrafts(draftsPath);
    if (!map[draftId]) return false;
    delete map[draftId];
    writeLocalDrafts(draftsPath, map);
    return true;
  }

  return firestore.deleteDocument(creds, DRAFTS_COLLECTION, draftId, { requireExisting: true });
}

module.exports = {
  isFirestoreEnabled,
  loadLedgerAsync,
  saveLedgerAsync,
  saveDraftAsync,
  getDraftAsync,
  deleteDraftAsync
};
