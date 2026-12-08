const crypto = require('crypto');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function hashPassword(secret, { skipStrengthCheck = false } = {}) {
  const raw = String(secret || '');
  if (!skipStrengthCheck && (raw.length < 6 || !/[^a-zA-Z0-9\s]/.test(raw))) {
    const err = new Error('La clave debe tener al menos 6 caracteres e incluir un carácter especial (ej. / * - + @ # !).');
    err.code = 'WEAK_PIN';
    throw err;
  }
  if (!raw) {
    const err = new Error('La clave no puede estar vacía.');
    err.code = 'WEAK_PIN';
    throw err;
  }
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(raw, salt, 32).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(candidate, storedHash) {
  if (!candidate || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedB64] = parts;
  if (!salt || !expectedB64) return false;
  try {
    const derivedBuf = crypto.scryptSync(String(candidate), salt, 32);
    const expectedBuf = Buffer.from(expectedB64, 'base64url');
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch (_) {
    return false;
  }
}

function deriveAesKey(secret) {
  const clean = String(secret || '').trim();
  if (!clean) {
    const err = new Error('Falta ENCRYPTION_SECRET para cifrar claves de API.');
    err.code = 'MISSING_ENCRYPTION_SECRET';
    throw err;
  }
  return crypto.createHash('sha256').update(clean).digest();
}

function encryptSecret(plaintext, secret) {
  const raw = String(plaintext || '').trim();
  if (!raw) return null;
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

function decryptSecret(payload, secret) {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    const err = new Error('Formato de secreto cifrado inválido.');
    err.code = 'INVALID_ENCRYPTED_PAYLOAD';
    throw err;
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveAesKey(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

function maskApiKey(apiKey) {
  const clean = String(apiKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return '••••';
  return `••••${clean.slice(-4)}`;
}

function signSessionToken(payload, authSecret, ttlSec = 60 * 60 * 24 * 14) {
  const secret = String(authSecret || '').trim();
  if (!secret) {
    const err = new Error('Falta AUTH_SECRET para firmar sesiones.');
    err.code = 'MISSING_AUTH_SECRET';
    throw err;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iat: nowSec,
    exp: nowSec + Number(ttlSec || 86400)
  };
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token, authSecret) {
  const secret = String(authSecret || '').trim();
  if (!token || !secret || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed.exp || Number(parsed.exp) < nowSec) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function generateLinkCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function generateChallenge(byteLen = 32) {
  return crypto.randomBytes(byteLen).toString('base64url');
}

function parseClientDataJson(clientDataB64Url, expectedType, expectedChallenge, expectedOrigin) {
  let clientData;
  try {
    const jsonStr = Buffer.from(String(clientDataB64Url || ''), 'base64url').toString('utf8');
    clientData = JSON.parse(jsonStr);
  } catch (_) {
    const err = new Error('clientDataJSON biométrico inválido.');
    err.code = 'INVALID_WEBAUTHN';
    throw err;
  }
  if (clientData.type !== expectedType) {
    const err = new Error('Tipo de operación biométrica inválido.');
    err.code = 'INVALID_WEBAUTHN_TYPE';
    throw err;
  }
  if (clientData.challenge !== expectedChallenge) {
    const err = new Error('Desafío biométrico expirado o no coincide.');
    err.code = 'INVALID_WEBAUTHN_CHALLENGE';
    throw err;
  }
  if (expectedOrigin && clientData.origin !== expectedOrigin) {
    const err = new Error('Origen de petición biométrica no coincide.');
    err.code = 'INVALID_WEBAUTHN_ORIGIN';
    throw err;
  }
  return clientData;
}

function verifyWebAuthnRegistration({ clientDataJSON, publicKeySpki, credentialId, expectedChallenge, expectedOrigin }) {
  if (!credentialId || !publicKeySpki) {
    const err = new Error('Tu navegador no envió la llave pública biométrica. Usa una versión reciente o ingresa con tu clave.');
    err.code = 'UNSUPPORTED_WEBAUTHN';
    throw err;
  }
  parseClientDataJson(clientDataJSON, 'webauthn.create', expectedChallenge, expectedOrigin);
  try {
    const spkiBuf = Buffer.from(String(publicKeySpki), 'base64url');
    crypto.createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });
  } catch (_) {
    const err = new Error('Llave pública biométrica inválida.');
    err.code = 'INVALID_PUBLIC_KEY';
    throw err;
  }
  return {
    credentialId: String(credentialId),
    publicKeySpki: String(publicKeySpki)
  };
}

function verifyWebAuthnAssertion({
  clientDataJSON,
  authenticatorData,
  signature,
  publicKeySpki,
  expectedChallenge,
  expectedOrigin,
  expectedRpId,
  previousCounter = 0
}) {
  const clientBuf = Buffer.from(String(clientDataJSON || ''), 'base64url');
  parseClientDataJson(clientDataJSON, 'webauthn.get', expectedChallenge, expectedOrigin);

  const authBuf = Buffer.from(String(authenticatorData || ''), 'base64url');
  if (authBuf.length < 37) {
    const err = new Error('Datos del autenticador biométrico incompletos.');
    err.code = 'INVALID_WEBAUTHN_AUTH';
    throw err;
  }

  if (expectedRpId) {
    const rpHash = authBuf.subarray(0, 32);
    const expectedHash = crypto.createHash('sha256').update(String(expectedRpId)).digest();
    if (!crypto.timingSafeEqual(rpHash, expectedHash)) {
      const err = new Error('El dominio biométrico (rpId) no coincide.');
      err.code = 'INVALID_WEBAUTHN_RP';
      throw err;
    }
  }

  const flags = authBuf[32];
  const userPresent = Boolean(flags & 0x01);
  if (!userPresent) {
    const err = new Error('No se confirmó presencia de usuario en el dispositivo.');
    err.code = 'WEBAUTHN_NO_UP';
    throw err;
  }

  const counter = authBuf.readUInt32BE(33);
  if (previousCounter > 0 && counter > 0 && counter <= previousCounter) {
    const err = new Error('Contador biométrico sospechoso (posible clonación).');
    err.code = 'WEBAUTHN_REPLAY';
    throw err;
  }

  const clientHash = crypto.createHash('sha256').update(clientBuf).digest();
  const signedData = Buffer.concat([authBuf, clientHash]);
  const sigBuf = Buffer.from(String(signature || ''), 'base64url');
  const keyObj = crypto.createPublicKey({
    key: Buffer.from(String(publicKeySpki), 'base64url'),
    format: 'der',
    type: 'spki'
  });

  const valid = crypto.verify('sha256', signedData, keyObj, sigBuf);
  if (!valid) {
    const err = new Error('Firma biométrica inválida.');
    err.code = 'INVALID_WEBAUTHN_SIG';
    throw err;
  }

  return { ok: true, counter };
}

module.exports = {
  hashPassword,
  verifyPassword,
  encryptSecret,
  decryptSecret,
  maskApiKey,
  signSessionToken,
  verifySessionToken,
  generateLinkCode,
  generateChallenge,
  verifyWebAuthnRegistration,
  verifyWebAuthnAssertion
};
