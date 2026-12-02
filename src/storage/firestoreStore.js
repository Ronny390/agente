const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const tokenCache = new Map();

/**
 * Lee credenciales de Firebase desde variables de entorno o archivo JSON local.
 * Retorna null si no hay configuración de Firebase activa.
 */
function loadFirebaseCredentials() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          projectId: parsed.project_id,
          clientEmail: parsed.client_email,
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n')
        };
      }
    } catch (_) {
      return null;
    }
  }

  const envProjectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const envClientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const envPrivateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (envProjectId && envClientEmail && envPrivateKey) {
    return {
      projectId: envProjectId,
      clientEmail: envClientEmail,
      privateKey: envPrivateKey
    };
  }

  const saPathRaw = (process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim();
  if (!saPathRaw) return null;

  const resolvedPath = path.isAbsolute(saPathRaw)
    ? saPathRaw
    : path.join(__dirname, '..', '..', saPathRaw);
  if (!fs.existsSync(resolvedPath)) return null;

  const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;

  return {
    projectId: parsed.project_id,
    clientEmail: parsed.client_email,
    privateKey: String(parsed.private_key).replace(/\\n/g, '\n')
  };
}

function httpsJsonRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch (_) {
            parsed = { raw };
          }
        }
        resolve({ statusCode: res.statusCode, data: parsed, raw });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout en petición a ${url}`));
    });
    req.on('error', reject);

    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function base64UrlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function getAccessToken(creds) {
  const cacheKey = `${creds.projectId}:${creds.clientEmail}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60000) {
    return cached.accessToken;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlJson({ alg: 'RS256', typ: 'JWT' });
  const claim = base64UrlJson({
    iss: creds.clientEmail,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  });
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(`${header}.${claim}`)
    .sign(creds.privateKey, 'base64url');

  const formBody = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${header}.${claim}.${signature}`;
  const res = await httpsJsonRequest('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(formBody)
    },
    body: formBody
  });

  if (res.statusCode !== 200 || !res.data || !res.data.access_token) {
    throw new Error(`Error autenticando con Firebase OAuth2 (HTTP ${res.statusCode})`);
  }

  const expiresInMs = (Number(res.data.expires_in) || 3600) * 1000;
  tokenCache.set(cacheKey, {
    accessToken: res.data.access_token,
    expiresAt: Date.now() + expiresInMs
  });
  return res.data.access_token;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(fsVal) {
  if (!fsVal || typeof fsVal !== 'object') return null;
  if ('nullValue' in fsVal) return null;
  if ('booleanValue' in fsVal) return Boolean(fsVal.booleanValue);
  if ('integerValue' in fsVal) return Number(fsVal.integerValue);
  if ('doubleValue' in fsVal) return Number(fsVal.doubleValue);
  if ('stringValue' in fsVal) return fsVal.stringValue;
  if ('timestampValue' in fsVal) return fsVal.timestampValue;
  if ('arrayValue' in fsVal) {
    const values = (fsVal.arrayValue && fsVal.arrayValue.values) || [];
    return values.map(fromFirestoreValue);
  }
  if ('mapValue' in fsVal) {
    const fields = (fsVal.mapValue && fsVal.mapValue.fields) || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function encodeDocument(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return { fields };
}

function decodeDocument(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function buildDocUrl(creds, collection, docId) {
  const safeCol = encodeURIComponent(collection);
  const safeDoc = encodeURIComponent(docId);
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/databases/(default)/documents/${safeCol}/${safeDoc}`;
}

async function getDocument(creds, collection, docId) {
  const token = await getAccessToken(creds);
  const res = await httpsJsonRequest(buildDocUrl(creds, collection, docId), {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });

  if (res.statusCode === 404) return null;
  if (res.statusCode !== 200) {
    throw new Error(`Error leyendo Firestore (${collection}/${docId}): HTTP ${res.statusCode}`);
  }
  return decodeDocument(res.data);
}

async function setDocument(creds, collection, docId, data) {
  const token = await getAccessToken(creds);
  const payload = JSON.stringify(encodeDocument(data));
  const res = await httpsJsonRequest(buildDocUrl(creds, collection, docId), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    },
    body: payload
  });

  if (res.statusCode !== 200) {
    const msg = res.data && res.data.error && res.data.error.message ? res.data.error.message : `HTTP ${res.statusCode}`;
    throw new Error(`Error guardando en Firestore (${collection}/${docId}): ${msg}`);
  }
  return decodeDocument(res.data);
}

async function deleteDocument(creds, collection, docId, { requireExisting = true } = {}) {
  const token = await getAccessToken(creds);
  const baseUrl = buildDocUrl(creds, collection, docId);
  const url = requireExisting ? `${baseUrl}?currentDocument.exists=true` : baseUrl;
  const res = await httpsJsonRequest(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (res.statusCode === 404 || res.statusCode === 412 || res.statusCode === 400) {
    return false;
  }
  if (res.statusCode !== 200) {
    throw new Error(`Error eliminando en Firestore (${collection}/${docId}): HTTP ${res.statusCode}`);
  }
  return true;
}

async function listDocuments(creds, collection, pageSize = 100) {
  const token = await getAccessToken(creds);
  const safeCol = encodeURIComponent(collection);
  const out = [];
  let pageToken = '';
  let pages = 0;

  do {
    const query = pageToken
      ? `?pageSize=${encodeURIComponent(pageSize)}&pageToken=${encodeURIComponent(pageToken)}`
      : `?pageSize=${encodeURIComponent(pageSize)}`;
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/databases/(default)/documents/${safeCol}${query}`;
    const res = await httpsJsonRequest(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.statusCode === 404) return [];
    if (res.statusCode !== 200) {
      throw new Error(`Error listando Firestore (${collection}): HTTP ${res.statusCode}`);
    }
    const docs = (res.data && Array.isArray(res.data.documents)) ? res.data.documents : [];
    for (const d of docs) {
      const decoded = decodeDocument(d);
      if (decoded) {
        const nameParts = String(d.name || '').split('/');
        decoded._docId = nameParts[nameParts.length - 1] || '';
        out.push(decoded);
      }
    }
    pageToken = (res.data && res.data.nextPageToken) || '';
    pages += 1;
  } while (pageToken && pages < 10);

  return out;
}

module.exports = {
  loadFirebaseCredentials,
  toFirestoreValue,
  fromFirestoreValue,
  encodeDocument,
  decodeDocument,
  getDocument,
  setDocument,
  deleteDocument,
  listDocuments
};
