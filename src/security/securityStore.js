const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const firestore = require('../storage/firestoreStore');

const SECURITY_COLLECTION = 'security_meta';
const AUDIT_DOC_ID = 'audit_log';
const RATE_LIMIT_DOC_ID = 'pin_rate_limit';
const MAX_LOGS = 100;
const MAX_PIN_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;

const DEFAULT_SECURITY_DIR = path.join(__dirname, '..', '..', 'data');

function hashClientKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || 'global')).digest('hex').slice(0, 16);
}

function readLocalJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeLocalJson(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function getStoreContext(options = {}) {
  const forceLocal = Boolean(options.securityDir || options.forceLocal);
  const creds = forceLocal ? null : firestore.loadFirebaseCredentials();
  const baseDir = options.securityDir || DEFAULT_SECURITY_DIR;
  return {
    creds,
    auditPath: path.join(baseDir, 'security_logs.json'),
    ratePath: path.join(baseDir, 'pin_rate_limit.json')
  };
}

async function loadSecurityDoc(ctx, docId, localPath, fallback) {
  if (ctx.creds) {
    try {
      const doc = await firestore.getDocument(ctx.creds, SECURITY_COLLECTION, docId);
      return doc || fallback;
    } catch (_) {
      return fallback;
    }
  }
  return readLocalJson(localPath, fallback);
}

async function saveSecurityDoc(ctx, docId, localPath, data) {
  if (ctx.creds) {
    try {
      await firestore.setDocument(ctx.creds, SECURITY_COLLECTION, docId, data);
    } catch (_) {
      // No interrumpir el flujo principal si falla la escritura de auditoría
    }
    return;
  }
  writeLocalJson(localPath, data);
}

async function appendSecurityLog(type, detail = '', options = {}) {
  const ctx = getStoreContext(options);
  const doc = await loadSecurityDoc(ctx, AUDIT_DOC_ID, ctx.auditPath, { events: [] });
  const events = Array.isArray(doc.events) ? doc.events : [];
  events.unshift({
    id: `sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    type: String(type),
    detail: String(detail || '').slice(0, 240)
  });
  await saveSecurityDoc(ctx, AUDIT_DOC_ID, ctx.auditPath, {
    events: events.slice(0, MAX_LOGS),
    updatedAt: new Date().toISOString()
  });
}

async function getSecurityLogs(options = {}) {
  const ctx = getStoreContext(options);
  const doc = await loadSecurityDoc(ctx, AUDIT_DOC_ID, ctx.auditPath, { events: [] });
  return Array.isArray(doc.events) ? doc.events : [];
}

async function checkPinRateLimit(clientKey, options = {}) {
  const ctx = getStoreContext(options);
  const now = options.nowMs || Date.now();
  const key = hashClientKey(clientKey);
  const doc = await loadSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets: {} });
  const buckets = doc.buckets && typeof doc.buckets === 'object' ? doc.buckets : {};
  const entry = buckets[key];
  if (entry && entry.lockedUntil && entry.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((entry.lockedUntil - now) / 1000)
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

async function recordPinFailure(clientKey, options = {}) {
  const ctx = getStoreContext(options);
  const now = options.nowMs || Date.now();
  const key = hashClientKey(clientKey);
  const doc = await loadSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets: {} });
  const buckets = doc.buckets && typeof doc.buckets === 'object' ? doc.buckets : {};
  const prev = buckets[key];

  let count = 1;
  if (prev && prev.firstAttemptAt && (now - prev.firstAttemptAt) < WINDOW_MS) {
    count = (Number(prev.count) || 0) + 1;
  }

  const firstAttemptAt = (prev && prev.firstAttemptAt && (now - prev.firstAttemptAt) < WINDOW_MS)
    ? prev.firstAttemptAt
    : now;

  let lockedUntil = 0;
  if (count >= MAX_PIN_ATTEMPTS) {
    lockedUntil = now + LOCK_DURATION_MS;
  }

  buckets[key] = { count, firstAttemptAt, lockedUntil };
  await saveSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets, updatedAt: new Date().toISOString() });

  await appendSecurityLog(
    lockedUntil > 0 ? 'PIN_LOCKED' : 'PIN_FAIL',
    lockedUntil > 0
      ? `Bloqueo 15 min activado tras ${count} intentos fallidos.`
      : `Intento fallido de PIN (${count}/${MAX_PIN_ATTEMPTS}).`,
    options
  );

  return {
    locked: lockedUntil > 0,
    attempts: count,
    remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - count),
    retryAfterSec: lockedUntil > 0 ? Math.ceil(LOCK_DURATION_MS / 1000) : 0
  };
}

async function resetPinFailures(clientKey, options = {}) {
  const ctx = getStoreContext(options);
  const key = hashClientKey(clientKey);
  const doc = await loadSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets: {} });
  const buckets = doc.buckets && typeof doc.buckets === 'object' ? doc.buckets : {};
  if (buckets[key]) {
    delete buckets[key];
    await saveSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets, updatedAt: new Date().toISOString() });
  }
}

async function checkAndRecordRequestRate(clientKey, options = {}) {
  const ctx = getStoreContext(options);
  const now = options.nowMs || Date.now();
  const maxAttempts = Number(options.maxAttempts) > 0 ? Number(options.maxAttempts) : MAX_PIN_ATTEMPTS;
  const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : WINDOW_MS;
  const key = hashClientKey(clientKey);
  const doc = await loadSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets: {} });
  const buckets = doc.buckets && typeof doc.buckets === 'object' ? doc.buckets : {};
  const prev = buckets[key];

  if (prev && prev.lockedUntil && prev.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((prev.lockedUntil - now) / 1000)
    };
  }

  const inWindow = prev && prev.firstAttemptAt && (now - prev.firstAttemptAt) < windowMs;
  const count = inWindow ? (Number(prev.count) || 0) + 1 : 1;
  const firstAttemptAt = inWindow ? prev.firstAttemptAt : now;

  if (count > maxAttempts) {
    const lockedUntil = now + LOCK_DURATION_MS;
    buckets[key] = { count, firstAttemptAt, lockedUntil };
    await saveSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets, updatedAt: new Date().toISOString() });
    await appendSecurityLog('REQUEST_RATE_LIMITED', `Límite de solicitudes alcanzado (${count}).`, options);
    return {
      allowed: false,
      retryAfterSec: Math.ceil(LOCK_DURATION_MS / 1000)
    };
  }

  buckets[key] = { count, firstAttemptAt, lockedUntil: 0 };
  await saveSecurityDoc(ctx, RATE_LIMIT_DOC_ID, ctx.ratePath, { buckets, updatedAt: new Date().toISOString() });
  return { allowed: true, retryAfterSec: 0 };
}

module.exports = {
  MAX_PIN_ATTEMPTS,
  LOCK_DURATION_MS,
  appendSecurityLog,
  getSecurityLogs,
  checkPinRateLimit,
  recordPinFailure,
  resetPinFailures,
  checkAndRecordRequestRate
};
