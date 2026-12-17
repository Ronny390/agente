const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('../core/financeEngine');
const { normalizeTier, normalizePackageType, getPackageInfo, isLicenseActive, todayCaracasISO } = require('../core/saasRules');
const {
  hashPassword,
  verifyPassword,
  encryptSecret,
  decryptSecret,
  maskApiKey,
  generateLinkCode
} = require('../security/cryptoVault');
const firestore = require('./firestoreStore');

const DEFAULT_SAAS_DIR = path.join(__dirname, '..', '..', 'data', 'saas');

const COLLECTIONS = {
  users: 'saas_users',
  ledgers: 'ledgers',
  loginLookup: 'saas_login_lookup',
  passkeyLookup: 'saas_passkey_lookup',
  telegramLinks: 'telegram_links',
  linkCodes: 'link_codes',
  payments: 'payment_requests',
  accessRequests: 'access_requests',
  settings: 'saas_settings',
  drafts: 'pending_confirmations'
};

function getCreds(opts = {}) {
  if (opts.forceLocal) return null;
  return firestore.loadFirebaseCredentials();
}

function getBaseDir(opts = {}) {
  return opts.baseDir || DEFAULT_SAAS_DIR;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath, fallback = {}) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function getLocalCollectionPath(collection, opts) {
  return path.join(getBaseDir(opts), `${collection}.json`);
}

function getLocalLedgerPath(userId, opts) {
  const safeId = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(getBaseDir(opts), 'ledgers', `${safeId}.json`);
}

function createStoreAdapter(opts = {}) {
  const creds = getCreds(opts);
  if (!creds) {
    return {
      isFirestore: false,
      async getDoc(collection, docId) {
        if (collection === COLLECTIONS.ledgers) {
          const p = getLocalLedgerPath(docId, opts);
          return fs.existsSync(p) ? readJsonSafe(p, null) : null;
        }
        const map = readJsonSafe(getLocalCollectionPath(collection, opts), {});
        return map[docId] || null;
      },
      async setDoc(collection, docId, data) {
        if (collection === COLLECTIONS.ledgers) {
          writeJsonAtomic(getLocalLedgerPath(docId, opts), data);
          return data;
        }
        const filePath = getLocalCollectionPath(collection, opts);
        const map = readJsonSafe(filePath, {});
        map[docId] = data;
        writeJsonAtomic(filePath, map);
        return data;
      },
      async deleteDoc(collection, docId, { requireExisting = false } = {}) {
        if (collection === COLLECTIONS.ledgers) {
          const p = getLocalLedgerPath(docId, opts);
          if (!fs.existsSync(p)) return false;
          fs.unlinkSync(p);
          return true;
        }
        const filePath = getLocalCollectionPath(collection, opts);
        const map = readJsonSafe(filePath, {});
        if (requireExisting && !map[docId]) return false;
        delete map[docId];
        writeJsonAtomic(filePath, map);
        return true;
      },
      async listDocs(collection) {
        const map = readJsonSafe(getLocalCollectionPath(collection, opts), {});
        return Object.entries(map).map(([id, doc]) => ({ _docId: id, ...doc }));
      }
    };
  }

  return {
    isFirestore: true,
    getDoc: (col, id) => firestore.getDocument(creds, col, id),
    setDoc: (col, id, data) => firestore.setDocument(creds, col, id, data),
    deleteDoc: (col, id, delOpts) => firestore.deleteDocument(creds, col, id, delOpts),
    listDocs: (col) => firestore.listDocuments(creds, col)
  };
}

function normalizeEmail(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    const err = new Error('El correo electrónico no tiene un formato válido.');
    err.code = 'INVALID_EMAIL';
    throw err;
  }
  return clean;
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('0') && digits.length === 11) {
    return `58${digits.slice(1)}`;
  }
  if (digits.length < 7 || digits.length > 15) {
    const err = new Error('El teléfono debe tener entre 7 y 15 dígitos.');
    err.code = 'INVALID_PHONE';
    throw err;
  }
  return digits;
}

function lookupDocId(kind, normalizedValue) {
  const digest = crypto.createHash('sha256').update(`${kind}:${normalizedValue}`).digest('hex').slice(0, 32);
  return `${kind}_${digest}`;
}

function sanitizeUser(user) {
  if (!user) return null;
  const license = isLicenseActive(user);
  const packageType = normalizePackageType(user.packageType, 'full');
  const pkgInfo = getPackageInfo(packageType);
  return {
    id: user.id,
    name: user.name,
    email: user.email || '',
    phone: user.phone || '',
    role: user.role || 'user',
    planTier: normalizeTier(user.planTier),
    packageType,
    packageLabel: pkgInfo.label,
    planStatus: user.planStatus || 'trial',
    expiresAt: user.expiresAt || null,
    license,
    linkCode: user.linkCode || '',
    telegramChatIds: Array.isArray(user.telegramChatIds) ? user.telegramChatIds : [],
    hasGeminiKey: Boolean(user.geminiApiKeyEnc),
    geminiKeyMask: user.geminiKeyMask || '',
    passkeys: Array.isArray(user.passkeys)
      ? user.passkeys.map(p => ({ id: p.id, label: p.label || 'Dispositivo biométrico', createdAt: p.createdAt }))
      : [],
    aiUsage: user.aiUsage || { date: '', count: 0 },
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt || null
  };
}

async function allocateUniqueLinkCode(store) {
  for (let i = 0; i < 8; i += 1) {
    const candidate = generateLinkCode(6);
    const existing = await store.getDoc(COLLECTIONS.linkCodes, candidate);
    if (!existing) return candidate;
  }
  return `${generateLinkCode(4)}${Date.now().toString(36).slice(-2).toUpperCase()}`;
}

async function createUser(input = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const name = String(input.name || '').trim();
  if (!name) {
    const err = new Error('Debes indicar tu nombre o negocio.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const email = input.email ? normalizeEmail(input.email) : '';
  const phone = input.phone ? normalizePhone(input.phone) : '';
  if (!email && !phone) {
    const err = new Error('Debes indicar un teléfono o correo electrónico para ingresar.');
    err.code = 'MISSING_IDENTIFIER';
    throw err;
  }

  if (email) {
    const exEmail = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('email', email));
    if (exEmail) {
      const err = new Error('Ya existe una cuenta registrada con ese correo.');
      err.code = 'DUPLICATE_USER';
      throw err;
    }
  }
  if (phone) {
    const exPhone = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('phone', phone));
    if (exPhone) {
      const err = new Error('Ya existe una cuenta registrada con ese teléfono.');
      err.code = 'DUPLICATE_USER';
      throw err;
    }
  }

  const pinHash = input.pinHash ? String(input.pinHash) : hashPassword(input.pin);
  const userId = `usr_${crypto.randomBytes(6).toString('hex')}`;
  const linkCode = await allocateUniqueLinkCode(store);
  const now = new Date();
  const days = Number(input.activeDays) > 0 ? Number(input.activeDays) : (Number(input.trialDays) || 7);
  const expiresAt = new Date(now.getTime() + days * 86400000).toISOString();

  const packageType = normalizePackageType(input.packageType, 'full');
  const pkgInfo = getPackageInfo(packageType);
  const starterMode = input.starterMode !== false;

  const user = {
    id: userId,
    name: name.slice(0, 50),
    email,
    phone,
    pinHash,
    role: input.role === 'admin' ? 'admin' : 'user',
    planTier: normalizeTier(input.planTier || 'basic'),
    packageType,
    planStatus: input.planStatus || (Number(input.activeDays) > 0 ? 'active' : 'trial'),
    expiresAt,
    linkCode,
    telegramChatIds: [],
    geminiApiKeyEnc: null,
    geminiKeyMask: '',
    aiUsage: { date: '', count: 0 },
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    lastLoginAt: null
  };

  const starterState = engine.createDefaultLedger({
    starterMode,
    bcvRate: Number(input.bcvRate) || 0,
    parallelRate: Number(input.parallelRate) || 0,
    creditsEnabled: pkgInfo.defaultModules.creditsEnabled,
    businessEnabled: pkgInfo.defaultModules.businessEnabled,
    planningEnabled: pkgInfo.allowedModules.planningEnabled ? !starterMode : false
  });

  await store.setDoc(COLLECTIONS.users, userId, user);
  await store.setDoc(COLLECTIONS.ledgers, userId, {
    state: starterState,
    userId,
    updatedAt: now.toISOString()
  });
  await store.setDoc(COLLECTIONS.linkCodes, linkCode, {
    userId,
    createdAt: now.toISOString()
  });
  if (email) {
    await store.setDoc(COLLECTIONS.loginLookup, lookupDocId('email', email), { userId, kind: 'email' });
  }
  if (phone) {
    await store.setDoc(COLLECTIONS.loginLookup, lookupDocId('phone', phone), { userId, kind: 'phone' });
  }

  return sanitizeUser(user);
}

async function resolveIdentifierLookup(store, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;
  if (raw.includes('@')) {
    try {
      const email = normalizeEmail(raw);
      return await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('email', email));
    } catch (_) {
      return null;
    }
  }
  try {
    const phone = normalizePhone(raw);
    return await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('phone', phone));
  } catch (_) {
    return null;
  }
}

async function authenticateUser({ identifier, pin } = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const lookup = await resolveIdentifierLookup(store, identifier);
  if (!lookup || !lookup.userId) return null;
  const user = await store.getDoc(COLLECTIONS.users, lookup.userId);
  if (!user || !verifyPassword(pin, user.pinHash)) return null;

  user.lastLoginAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  return sanitizeUser(user);
}

async function getRawUserByIdentifier(identifier, opts = {}) {
  const store = createStoreAdapter(opts);
  const lookup = await resolveIdentifierLookup(store, identifier);
  if (!lookup || !lookup.userId) return null;
  return store.getDoc(COLLECTIONS.users, lookup.userId);
}

async function getRawUserById(userId, opts = {}) {
  if (!userId) return null;
  const store = createStoreAdapter(opts);
  return store.getDoc(COLLECTIONS.users, userId);
}

async function getUserById(userId, opts = {}) {
  const user = await getRawUserById(userId, opts);
  return sanitizeUser(user);
}

async function listUsers(opts = {}) {
  const store = createStoreAdapter(opts);
  const docs = await store.listDocs(COLLECTIONS.users);
  return docs
    .map(sanitizeUser)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function loadUserLedger(userId, opts = {}) {
  if (!userId) {
    const err = new Error('Usuario requerido para cargar el ledger.');
    err.code = 'MISSING_USER';
    throw err;
  }
  const store = createStoreAdapter(opts);
  const doc = await store.getDoc(COLLECTIONS.ledgers, userId);
  if (doc && doc.state) {
    return engine.normalizeLedger(doc.state);
  }
  const fresh = engine.createDefaultLedger({ starterMode: true });
  await store.setDoc(COLLECTIONS.ledgers, userId, {
    state: fresh,
    userId,
    updatedAt: new Date().toISOString()
  });
  return fresh;
}

async function saveUserLedger(userId, state, opts = {}) {
  if (!userId) {
    const err = new Error('Usuario requerido para guardar el ledger.');
    err.code = 'MISSING_USER';
    throw err;
  }
  const store = createStoreAdapter(opts);
  const normalized = engine.normalizeLedger(state);
  await store.setDoc(COLLECTIONS.ledgers, userId, {
    state: normalized,
    userId,
    updatedAt: new Date().toISOString()
  });
  return normalized;
}

async function regenerateLinkCode(userId, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  if (user.linkCode) {
    await store.deleteDoc(COLLECTIONS.linkCodes, user.linkCode, { requireExisting: false });
  }
  const newCode = await allocateUniqueLinkCode(store);
  user.linkCode = newCode;
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.linkCodes, newCode, {
    userId: user.id,
    createdAt: new Date().toISOString()
  });
  await store.setDoc(COLLECTIONS.users, user.id, user);
  return sanitizeUser(user);
}

async function linkTelegramChatByCode(rawCode, chatId, opts = {}) {
  const store = createStoreAdapter(opts);
  const code = String(rawCode || '').trim().toUpperCase();
  const cleanChatId = String(chatId || '').trim();
  if (!code || !cleanChatId) {
    const err = new Error('Código de vinculación o chat inválido.');
    err.code = 'INVALID_LINK_CODE';
    throw err;
  }
  const codeDoc = await store.getDoc(COLLECTIONS.linkCodes, code);
  if (!codeDoc || !codeDoc.userId) {
    const err = new Error('Código de vinculación inválido o expirado.');
    err.code = 'INVALID_LINK_CODE';
    throw err;
  }
  const user = await store.getDoc(COLLECTIONS.users, codeDoc.userId);
  if (!user) {
    const err = new Error('La cuenta asociada a este código no existe.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }

  // Si ese chatId estaba vinculado a otra cuenta antes, lo limpiamos de la anterior
  const prevLink = await store.getDoc(COLLECTIONS.telegramLinks, cleanChatId);
  if (prevLink && prevLink.userId && prevLink.userId !== user.id) {
    const prevUser = await store.getDoc(COLLECTIONS.users, prevLink.userId);
    if (prevUser) {
      prevUser.telegramChatIds = (prevUser.telegramChatIds || []).filter(id => String(id) !== cleanChatId);
      prevUser.updatedAt = new Date().toISOString();
      await store.setDoc(COLLECTIONS.users, prevUser.id, prevUser);
    }
  }

  const list = Array.isArray(user.telegramChatIds) ? user.telegramChatIds.map(String) : [];
  if (!list.includes(cleanChatId)) list.push(cleanChatId);
  user.telegramChatIds = list;
  user.updatedAt = new Date().toISOString();

  await store.setDoc(COLLECTIONS.telegramLinks, cleanChatId, {
    userId: user.id,
    linkedAt: new Date().toISOString()
  });
  await store.setDoc(COLLECTIONS.users, user.id, user);
  return sanitizeUser(user);
}

async function unlinkTelegramChat(userId, chatId, opts = {}) {
  const store = createStoreAdapter(opts);
  const cleanChatId = String(chatId || '').trim();
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  user.telegramChatIds = (user.telegramChatIds || []).filter(id => String(id) !== cleanChatId);
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);

  const linkDoc = await store.getDoc(COLLECTIONS.telegramLinks, cleanChatId);
  if (linkDoc && linkDoc.userId === user.id) {
    await store.deleteDoc(COLLECTIONS.telegramLinks, cleanChatId, { requireExisting: false });
  }
  return sanitizeUser(user);
}

async function getRawUserByChatId(chatId, opts = {}) {
  const cleanChatId = String(chatId || '').trim();
  if (!cleanChatId) return null;
  const store = createStoreAdapter(opts);
  const linkDoc = await store.getDoc(COLLECTIONS.telegramLinks, cleanChatId);
  if (!linkDoc || !linkDoc.userId) return null;
  return store.getDoc(COLLECTIONS.users, linkDoc.userId);
}

async function setUserGeminiKey(userId, apiKey, encryptionSecret, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  const clean = String(apiKey || '').trim();
  if (!clean) {
    user.geminiApiKeyEnc = null;
    user.geminiKeyMask = '';
  } else {
    if (clean.length < 20) {
      const err = new Error('La API Key de Gemini parece incompleta (debe ser válida de Google AI Studio).');
      err.code = 'INVALID_GEMINI_KEY';
      throw err;
    }
    user.geminiApiKeyEnc = encryptSecret(clean, encryptionSecret);
    user.geminiKeyMask = maskApiKey(clean);
  }
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  return sanitizeUser(user);
}

function decryptUserGeminiKey(rawUser, encryptionSecret) {
  if (!rawUser || !rawUser.geminiApiKeyEnc) return null;
  return decryptSecret(rawUser.geminiApiKeyEnc, encryptionSecret);
}

async function incrementUserAiUsage(userId, dateIso = todayCaracasISO(), opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) return null;
  const prev = user.aiUsage || {};
  const count = prev.date === dateIso ? Number(prev.count || 0) + 1 : 1;
  user.aiUsage = { date: dateIso, count };
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  return user.aiUsage;
}

async function createPaymentRequest(input = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, input.userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  const reference = String(input.reference || '').trim();
  const paymentMethod = String(input.paymentMethod || '').trim();
  if (!reference) {
    const err = new Error('Indica el número de referencia o comprobante del pago.');
    err.code = 'MISSING_REFERENCE';
    throw err;
  }
  const reqId = `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const billingCycle = ['trial_7d', 'monthly', 'annual'].includes(String(input.billingCycle || '').toLowerCase())
    ? String(input.billingCycle).toLowerCase()
    : 'annual';
  const defaultDays = billingCycle === 'monthly' ? 30 : (billingCycle === 'trial_7d' ? 7 : 365);
  const doc = {
    id: reqId,
    userId: user.id,
    userName: user.name,
    userPhone: user.phone || '',
    userEmail: user.email || '',
    requestedTier: normalizeTier(input.requestedTier || 'basic'),
    requestedPackage: normalizePackageType(input.requestedPackage, normalizePackageType(user.packageType, 'full')),
    billingCycle,
    requestedDays: Number(input.requestedDays) || defaultDays,
    amountUsd: Number(input.amountUsd) || 7,
    amountBs: Number(input.amountBs) || 0,
    bcvRate: Number(input.bcvRate) || 0,
    paymentMethod: paymentMethod || 'Pago Móvil / Transferencia',
    reference: reference.slice(0, 60),
    note: String(input.note || '').trim().slice(0, 200),
    status: 'pending',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    adminNote: ''
  };
  await store.setDoc(COLLECTIONS.payments, reqId, doc);
  return doc;
}

function sanitizeAccessRequest(reqDoc) {
  if (!reqDoc) return null;
  const { pinHash, ...rest } = reqDoc;
  return { ...rest, hasChosenPin: Boolean(pinHash) };
}

async function createAccessRequest(input = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const name = String(input.name || '').trim();
  if (!name) {
    const err = new Error('Debes indicar tu nombre o negocio.');
    err.code = 'MISSING_NAME';
    throw err;
  }
  const email = input.email ? normalizeEmail(input.email) : '';
  const phone = input.phone ? normalizePhone(input.phone) : '';
  if (!email && !phone) {
    const err = new Error('Debes indicar un teléfono o correo electrónico.');
    err.code = 'MISSING_IDENTIFIER';
    throw err;
  }

  if (email) {
    const exEmail = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('email', email));
    if (exEmail) {
      const err = new Error('Ya existe una cuenta registrada con ese correo. Usa Ingresar.');
      err.code = 'DUPLICATE_USER';
      throw err;
    }
  }
  if (phone) {
    const exPhone = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('phone', phone));
    if (exPhone) {
      const err = new Error('Ya existe una cuenta registrada con ese teléfono. Usa Ingresar.');
      err.code = 'DUPLICATE_USER';
      throw err;
    }
  }

  const existingReqs = await store.listDocs(COLLECTIONS.accessRequests);
  const dupPending = existingReqs.find(r => r.status === 'pending' && (
    (phone && r.phone && r.phone === phone) ||
    (email && r.email && r.email === email)
  ));
  if (dupPending) {
    const err = new Error('Ya tienes una solicitud pendiente por aprobación con ese teléfono o correo.');
    err.code = 'PENDING_EXISTS';
    throw err;
  }

  const pinHash = hashPassword(input.pin);
  const requestedCycle = ['trial_7d', 'monthly', 'annual'].includes(String(input.requestedCycle || '').toLowerCase())
    ? String(input.requestedCycle).toLowerCase()
    : 'trial_7d';
  const reqId = `req_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const doc = {
    id: reqId,
    name: name.slice(0, 50),
    phone,
    email,
    pinHash,
    requestedTier: normalizeTier(input.requestedTier || 'basic'),
    requestedPackage: normalizePackageType(input.requestedPackage, 'personal'),
    requestedCycle,
    paymentMethod: String(input.paymentMethod || '').trim().slice(0, 40),
    reference: String(input.reference || '').trim().slice(0, 60),
    note: String(input.note || '').trim().slice(0, 200),
    status: 'pending',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    approvedDays: 0,
    createdUserId: null,
    adminNote: ''
  };
  await store.setDoc(COLLECTIONS.accessRequests, reqId, doc);
  return sanitizeAccessRequest(doc);
}

async function listAccessRequests(opts = {}) {
  const store = createStoreAdapter(opts);
  const docs = await store.listDocs(COLLECTIONS.accessRequests);
  return docs
    .map(sanitizeAccessRequest)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function findLatestAccessRequestByIdentifier(identifier, opts = {}) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;
  let normEmail = '';
  let normPhone = '';
  if (raw.includes('@')) {
    try { normEmail = normalizeEmail(raw); } catch (_) {}
  } else {
    try { normPhone = normalizePhone(raw); } catch (_) {}
  }
  if (!normEmail && !normPhone) return null;
  const list = await listAccessRequests(opts);
  return list.find(r =>
    (normPhone && r.phone && r.phone === normPhone) ||
    (normEmail && r.email && r.email.toLowerCase() === normEmail.toLowerCase())
  ) || null;
}

async function approveAccessRequest(requestId, { days, planTier, packageType, adminNote = '' } = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const reqDoc = await store.getDoc(COLLECTIONS.accessRequests, requestId);
  if (!reqDoc) {
    const err = new Error('Solicitud de acceso no encontrada.');
    err.code = 'REQUEST_NOT_FOUND';
    throw err;
  }
  if (reqDoc.status === 'approved') {
    const err = new Error('Esta solicitud ya fue aprobada anteriormente.');
    err.code = 'ALREADY_APPROVED';
    throw err;
  }
  const resolvedDays = Math.max(1, Math.round(Number(days) || (reqDoc.requestedCycle === 'annual' ? 365 : (reqDoc.requestedCycle === 'monthly' ? 30 : 7))));
  const tier = normalizeTier(planTier || reqDoc.requestedTier || 'basic');
  const pkgType = normalizePackageType(packageType || reqDoc.requestedPackage, 'full');
  const isTrial = resolvedDays <= 7 && reqDoc.requestedCycle === 'trial_7d';

  const user = await createUser({
    name: reqDoc.name,
    email: reqDoc.email,
    phone: reqDoc.phone,
    pinHash: reqDoc.pinHash,
    planTier: tier,
    packageType: pkgType,
    planStatus: isTrial ? 'trial' : 'active',
    activeDays: isTrial ? 0 : resolvedDays,
    trialDays: isTrial ? resolvedDays : 7,
    starterMode: true
  }, opts);

  reqDoc.status = 'approved';
  reqDoc.resolvedAt = new Date().toISOString();
  reqDoc.approvedDays = resolvedDays;
  reqDoc.createdUserId = user.id;
  reqDoc.adminNote = String(adminNote || '').trim().slice(0, 160);
  await store.setDoc(COLLECTIONS.accessRequests, reqDoc.id, reqDoc);
  return { request: sanitizeAccessRequest(reqDoc), user };
}

async function rejectAccessRequest(requestId, { adminNote = '' } = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const reqDoc = await store.getDoc(COLLECTIONS.accessRequests, requestId);
  if (!reqDoc) {
    const err = new Error('Solicitud de acceso no encontrada.');
    err.code = 'REQUEST_NOT_FOUND';
    throw err;
  }
  reqDoc.status = 'rejected';
  reqDoc.resolvedAt = new Date().toISOString();
  reqDoc.adminNote = String(adminNote || '').trim().slice(0, 160);
  await store.setDoc(COLLECTIONS.accessRequests, reqDoc.id, reqDoc);
  return sanitizeAccessRequest(reqDoc);
}

async function listPaymentRequests(opts = {}) {
  const store = createStoreAdapter(opts);
  const docs = await store.listDocs(COLLECTIONS.payments);
  return docs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function adminUpdateUser(userId, patch = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  if (patch.name !== undefined) {
    const nextName = String(patch.name || '').trim();
    if (!nextName) {
      const err = new Error('El nombre del cliente no puede quedar vacío.');
      err.code = 'MISSING_NAME';
      throw err;
    }
    user.name = nextName.slice(0, 50);
  }
  const prevEmail = user.email || '';
  const prevPhone = user.phone || '';
  const nextEmail = patch.email !== undefined ? (patch.email ? normalizeEmail(patch.email) : '') : prevEmail;
  const nextPhone = patch.phone !== undefined ? (patch.phone ? normalizePhone(patch.phone) : '') : prevPhone;
  if (!nextEmail && !nextPhone) {
    const err = new Error('El cliente debe conservar al menos un teléfono o un correo.');
    err.code = 'MISSING_IDENTIFIER';
    throw err;
  }
  if (nextEmail !== prevEmail) {
    if (nextEmail) {
      const exEmail = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('email', nextEmail));
      if (exEmail && exEmail.userId !== user.id) {
        const err = new Error('Ya existe otra cuenta con ese correo electrónico.');
        err.code = 'DUPLICATE_USER';
        throw err;
      }
    }
    if (prevEmail) {
      await store.deleteDoc(COLLECTIONS.loginLookup, lookupDocId('email', prevEmail), { requireExisting: false });
    }
    if (nextEmail) {
      await store.setDoc(COLLECTIONS.loginLookup, lookupDocId('email', nextEmail), { userId: user.id, kind: 'email' });
    }
    user.email = nextEmail;
  }
  if (nextPhone !== prevPhone) {
    if (nextPhone) {
      const exPhone = await store.getDoc(COLLECTIONS.loginLookup, lookupDocId('phone', nextPhone));
      if (exPhone && exPhone.userId !== user.id) {
        const err = new Error('Ya existe otra cuenta con ese teléfono.');
        err.code = 'DUPLICATE_USER';
        throw err;
      }
    }
    if (prevPhone) {
      await store.deleteDoc(COLLECTIONS.loginLookup, lookupDocId('phone', prevPhone), { requireExisting: false });
    }
    if (nextPhone) {
      await store.setDoc(COLLECTIONS.loginLookup, lookupDocId('phone', nextPhone), { userId: user.id, kind: 'phone' });
    }
    user.phone = nextPhone;
  }
  if (patch.role !== undefined) {
    const nextRole = String(patch.role || '').toLowerCase();
    if (nextRole !== 'admin' && nextRole !== 'user') {
      const err = new Error('Rol inválido (debe ser admin o user).');
      err.code = 'INVALID_ROLE';
      throw err;
    }
    user.role = nextRole;
  }
  if (patch.planTier !== undefined) {
    user.planTier = normalizeTier(patch.planTier);
  }
  let syncLedgerModulesForPackage = null;
  if (patch.packageType !== undefined) {
    user.packageType = normalizePackageType(patch.packageType, normalizePackageType(user.packageType, 'full'));
    syncLedgerModulesForPackage = user.packageType;
  }
  if (patch.planStatus !== undefined) {
    const allowed = ['trial', 'active', 'pending_payment', 'suspended', 'expired'];
    const st = String(patch.planStatus).toLowerCase();
    if (!allowed.includes(st)) {
      const err = new Error('Estado de plan inválido.');
      err.code = 'INVALID_STATUS';
      throw err;
    }
    user.planStatus = st;
  }
  const rawAddDays = patch.addDays !== undefined ? Math.round(Number(patch.addDays)) : 0;
  if (rawAddDays > 0) {
    const curMs = user.expiresAt ? new Date(user.expiresAt).getTime() : 0;
    const baseMs = Math.max(Date.now(), Number.isNaN(curMs) ? 0 : curMs);
    user.expiresAt = new Date(baseMs + rawAddDays * 86400000).toISOString();
    if (user.planStatus === 'trial' || user.planStatus === 'expired' || user.planStatus === 'pending_payment') {
      user.planStatus = 'active';
    }
  } else if (rawAddDays < 0) {
    const curMs = user.expiresAt ? new Date(user.expiresAt).getTime() : Date.now();
    const baseMs = Number.isNaN(curMs) ? Date.now() : curMs;
    const nextMs = baseMs + rawAddDays * 86400000;
    user.expiresAt = new Date(nextMs).toISOString();
    if (nextMs <= Date.now() && user.planStatus !== 'suspended') {
      user.planStatus = 'expired';
    }
  }
  if (patch.expiresAt !== undefined && patch.expiresAt) {
    user.expiresAt = new Date(patch.expiresAt).toISOString();
  }
  if (patch.newPin) {
    user.pinHash = hashPassword(patch.newPin);
  }
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  if (syncLedgerModulesForPackage) {
    try {
      const ledgerState = await loadUserLedger(user.id, opts);
      const pkgInfo = getPackageInfo(syncLedgerModulesForPackage);
      const allowed = pkgInfo.allowedModules;
      let nextLedger = engine.setModulesConfig(ledgerState, {
        creditsEnabled: allowed.creditsEnabled ? (syncLedgerModulesForPackage === 'personal' ? true : ledgerState.modulesConfig && ledgerState.modulesConfig.creditsEnabled !== false) : false,
        businessEnabled: allowed.businessEnabled ? (syncLedgerModulesForPackage === 'business' ? true : ledgerState.modulesConfig && ledgerState.modulesConfig.businessEnabled !== false) : false
      });
      if (!allowed.planningEnabled) {
        nextLedger = engine.setPlanningConfig(nextLedger, { enabled: false });
      }
      await saveUserLedger(user.id, nextLedger, opts);
    } catch (_) {}
  }
  return sanitizeUser(user);
}

async function approvePaymentRequest(requestId, { adminNote = '', days = 365 } = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const reqDoc = await store.getDoc(COLLECTIONS.payments, requestId);
  if (!reqDoc) {
    const err = new Error('Solicitud de pago no encontrada.');
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  if (reqDoc.status === 'approved') {
    const err = new Error('Este pago ya fue aprobado anteriormente.');
    err.code = 'ALREADY_APPROVED';
    throw err;
  }
  const updatedUser = await adminUpdateUser(reqDoc.userId, {
    planTier: reqDoc.requestedTier || 'basic',
    ...(reqDoc.requestedPackage ? { packageType: reqDoc.requestedPackage } : {}),
    planStatus: 'active',
    addDays: Number(days) || 365
  }, opts);

  reqDoc.status = 'approved';
  reqDoc.resolvedAt = new Date().toISOString();
  reqDoc.adminNote = String(adminNote || '').trim().slice(0, 160);
  await store.setDoc(COLLECTIONS.payments, reqDoc.id, reqDoc);
  return { payment: reqDoc, user: updatedUser };
}

async function rejectPaymentRequest(requestId, { adminNote = '' } = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const reqDoc = await store.getDoc(COLLECTIONS.payments, requestId);
  if (!reqDoc) {
    const err = new Error('Solicitud de pago no encontrada.');
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  reqDoc.status = 'rejected';
  reqDoc.resolvedAt = new Date().toISOString();
  reqDoc.adminNote = String(adminNote || '').trim().slice(0, 160);
  await store.setDoc(COLLECTIONS.payments, reqDoc.id, reqDoc);
  return reqDoc;
}

async function deleteUser(userId, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  if (user.email) {
    await store.deleteDoc(COLLECTIONS.loginLookup, lookupDocId('email', user.email), { requireExisting: false });
  }
  if (user.phone) {
    await store.deleteDoc(COLLECTIONS.loginLookup, lookupDocId('phone', user.phone), { requireExisting: false });
  }
  if (user.linkCode) {
    await store.deleteDoc(COLLECTIONS.linkCodes, user.linkCode, { requireExisting: false });
  }
  for (const cid of (user.telegramChatIds || [])) {
    await store.deleteDoc(COLLECTIONS.telegramLinks, String(cid), { requireExisting: false });
  }
  for (const pk of (user.passkeys || [])) {
    if (pk && pk.id) {
      await store.deleteDoc(COLLECTIONS.passkeyLookup, passkeyLookupDocId(pk.id), { requireExisting: false });
    }
  }
  await store.deleteDoc(COLLECTIONS.ledgers, user.id, { requireExisting: false });
  await store.deleteDoc(COLLECTIONS.users, user.id, { requireExisting: false });
  return sanitizeUser(user);
}

async function deleteAccessRequest(requestId, opts = {}) {
  const store = createStoreAdapter(opts);
  const deleted = await store.deleteDoc(COLLECTIONS.accessRequests, requestId, { requireExisting: true });
  if (!deleted) {
    const err = new Error('Solicitud de acceso no encontrada.');
    err.code = 'REQUEST_NOT_FOUND';
    throw err;
  }
  return true;
}

async function deletePaymentRequest(paymentId, opts = {}) {
  const store = createStoreAdapter(opts);
  const deleted = await store.deleteDoc(COLLECTIONS.payments, paymentId, { requireExisting: true });
  if (!deleted) {
    const err = new Error('Registro de pago no encontrado.');
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  return true;
}

async function saveTenantDraft(draft, opts = {}) {
  const store = createStoreAdapter(opts);
  await store.setDoc(COLLECTIONS.drafts, draft.id, draft);
  return draft;
}

async function getTenantDraft(draftId, opts = {}) {
  const store = createStoreAdapter(opts);
  return store.getDoc(COLLECTIONS.drafts, draftId);
}

async function deleteTenantDraft(draftId, opts = {}) {
  const store = createStoreAdapter(opts);
  return store.deleteDoc(COLLECTIONS.drafts, draftId, { requireExisting: true });
}

function passkeyLookupDocId(credentialId) {
  return `pk_${crypto.createHash('sha256').update(String(credentialId || '')).digest('hex').slice(0, 40)}`;
}

async function addUserPasskey(userId, { credentialId, publicKeySpki, label = '' }, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  const list = Array.isArray(user.passkeys) ? user.passkeys : [];
  const filtered = list.filter(p => p.id !== credentialId);
  filtered.push({
    id: String(credentialId),
    publicKeySpki: String(publicKeySpki),
    counter: 0,
    label: String(label || 'Huella / Face ID').trim().slice(0, 40),
    createdAt: new Date().toISOString()
  });
  user.passkeys = filtered.slice(-5);
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  await store.setDoc(COLLECTIONS.passkeyLookup, passkeyLookupDocId(credentialId), {
    userId: user.id,
    credentialId: String(credentialId),
    createdAt: new Date().toISOString()
  });
  return sanitizeUser(user);
}

async function removeUserPasskey(userId, credentialId, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) {
    const err = new Error('Usuario no encontrado.');
    err.code = 'USER_NOT_FOUND';
    throw err;
  }
  user.passkeys = (user.passkeys || []).filter(p => p.id !== credentialId);
  user.updatedAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
  await store.deleteDoc(COLLECTIONS.passkeyLookup, passkeyLookupDocId(credentialId), { requireExisting: false });
  return sanitizeUser(user);
}

async function getPasskeyOwnerAndRecord(credentialId, opts = {}) {
  if (!credentialId) return null;
  const store = createStoreAdapter(opts);
  const lookup = await store.getDoc(COLLECTIONS.passkeyLookup, passkeyLookupDocId(credentialId));
  if (!lookup || !lookup.userId) return null;
  const user = await store.getDoc(COLLECTIONS.users, lookup.userId);
  if (!user) return null;
  const passkey = (user.passkeys || []).find(p => p.id === credentialId);
  if (!passkey) return null;
  return { user, passkey };
}

async function updatePasskeyCounter(userId, credentialId, counter, opts = {}) {
  const store = createStoreAdapter(opts);
  const user = await store.getDoc(COLLECTIONS.users, userId);
  if (!user) return;
  user.passkeys = (user.passkeys || []).map(p => (p.id === credentialId ? { ...p, counter } : p));
  user.lastLoginAt = new Date().toISOString();
  await store.setDoc(COLLECTIONS.users, user.id, user);
}

async function getBillingSettings(opts = {}) {
  const store = createStoreAdapter(opts);
  const saved = await store.getDoc(COLLECTIONS.settings, 'billing');
  return {
    telegramHandle: (saved && saved.telegramHandle !== undefined) ? saved.telegramHandle : (process.env.BILLING_TELEGRAM || '').trim().replace(/^@+/, ''),
    whatsapp: (saved && saved.whatsapp !== undefined) ? saved.whatsapp : (process.env.BILLING_WHATSAPP || '').trim(),
    pagoMovil: (saved && saved.pagoMovil !== undefined) ? saved.pagoMovil : (process.env.BILLING_PAGOMOVIL || '').trim(),
    binance: (saved && saved.binance !== undefined) ? saved.binance : (process.env.BILLING_BINANCE || '').trim(),
    zelle: (saved && saved.zelle !== undefined) ? saved.zelle : (process.env.BILLING_ZELLE || '').trim(),
    instructions: (saved && saved.instructions !== undefined) ? saved.instructions : (process.env.BILLING_NOTE || '').trim(),
    updatedAt: (saved && saved.updatedAt) || null
  };
}

async function saveBillingSettings(input = {}, opts = {}) {
  const store = createStoreAdapter(opts);
  const cleanHandle = String(input.telegramHandle || '').trim().replace(/^@+/, '').replace(/\s+/g, '').slice(0, 40);
  const cleanPhone = String(input.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 20);
  const doc = {
    telegramHandle: cleanHandle,
    whatsapp: cleanPhone,
    pagoMovil: String(input.pagoMovil || '').trim().slice(0, 180),
    binance: String(input.binance || '').trim().slice(0, 140),
    zelle: String(input.zelle || '').trim().slice(0, 140),
    instructions: String(input.instructions || '').trim().slice(0, 240),
    updatedAt: new Date().toISOString()
  };
  await store.setDoc(COLLECTIONS.settings, 'billing', doc);
  return doc;
}

module.exports = {
  COLLECTIONS,
  normalizeEmail,
  normalizePhone,
  sanitizeUser,
  createUser,
  authenticateUser,
  getRawUserByIdentifier,
  getRawUserById,
  getUserById,
  listUsers,
  loadUserLedger,
  saveUserLedger,
  regenerateLinkCode,
  linkTelegramChatByCode,
  unlinkTelegramChat,
  getRawUserByChatId,
  setUserGeminiKey,
  decryptUserGeminiKey,
  incrementUserAiUsage,
  createPaymentRequest,
  listPaymentRequests,
  createAccessRequest,
  listAccessRequests,
  findLatestAccessRequestByIdentifier,
  approveAccessRequest,
  rejectAccessRequest,
  deleteAccessRequest,
  deletePaymentRequest,
  adminUpdateUser,
  deleteUser,
  approvePaymentRequest,
  rejectPaymentRequest,
  addUserPasskey,
  removeUserPasskey,
  getPasskeyOwnerAndRecord,
  updatePasskeyCounter,
  getBillingSettings,
  saveBillingSettings,
  saveTenantDraft,
  getTenantDraft,
  deleteTenantDraft
};
