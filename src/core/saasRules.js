const { decryptSecret } = require('../security/cryptoVault');

const PLAN_CATALOG = {
  basic: {
    tier: 'basic',
    label: 'Básico',
    monthlyUsd: 1,
    annualUsd: 7,
    aiEnabled: false,
    description: 'Panel web bimoneda completo, cuentas y categorías propias, gráficos, bot con comandos rápidos y check-in diario.'
  },
  pro_byok: {
    tier: 'pro_byok',
    label: 'Pro (Tu API Gemini)',
    monthlyUsd: 2,
    annualUsd: 12,
    aiEnabled: true,
    byok: true,
    description: 'Todo el plan Básico + lectura IA de fotos (Pago Móvil, facturas, Cashea), lenguaje natural y asesor IA usando tu clave gratuita de Google AI Studio.'
  },
  pro_managed: {
    tier: 'pro_managed',
    label: 'Pro Todo Incluido',
    monthlyUsd: 3,
    annualUsd: 20,
    aiEnabled: true,
    byok: false,
    dailyAiLimit: 15,
    description: 'Todo el plan Pro con IA lista sin configurar claves (hasta 15 análisis IA por día).'
  }
};

const PACKAGE_CATALOG = {
  personal: {
    packageType: 'personal',
    label: 'Pack Personal',
    shortLabel: 'Personal',
    tagline: 'Para tu día a día y hogar',
    description: 'Cuentas $ / Bs, ingresos, egresos, cambios entre cuentas, Cashea/créditos, compromisos fijos, metas y cuentas por cobrar.',
    features: [
      'Cuentas $ / Bs y cambios entre cuentas propias',
      'Obligaciones Cashea / Krece y compromisos fijos',
      'Planificación de cobros, metas y cuentas por cobrar'
    ],
    allowedModules: {
      creditsEnabled: true,
      businessEnabled: false,
      planningEnabled: true,
      goalsEnabled: true,
      fixedEnabled: true
    },
    defaultModules: {
      creditsEnabled: true,
      creditLabel: 'Créditos / Cashea',
      businessEnabled: false,
      planningEnabled: true
    },
    pricing: {
      basic: { monthlyUsd: 1, annualUsd: 7 },
      pro_byok: { monthlyUsd: 2, annualUsd: 12 },
      pro_managed: { monthlyUsd: 3, annualUsd: 20 }
    }
  },
  business: {
    packageType: 'business',
    label: 'Pack Negocio',
    shortLabel: 'Negocio',
    tagline: 'Para ventas, stock y cobranza',
    description: 'Caja comercial $ / Bs, inversión de capital y stock, ventas contado o fiadas, cobranza de clientes y ganancia neta.',
    features: [
      'Caja comercial $ / Bs y traspasos entre cuentas',
      'Ventas de contado y fiadas, inventario y ganancia neta',
      'Cuentas por cobrar de clientes y egresos operativos'
    ],
    allowedModules: {
      creditsEnabled: false,
      businessEnabled: true,
      planningEnabled: false,
      goalsEnabled: false,
      fixedEnabled: false
    },
    defaultModules: {
      creditsEnabled: false,
      creditLabel: 'Créditos / Cashea',
      businessEnabled: true,
      planningEnabled: false
    },
    pricing: {
      basic: { monthlyUsd: 2, annualUsd: 12 },
      pro_byok: { monthlyUsd: 3, annualUsd: 18 },
      pro_managed: { monthlyUsd: 4, annualUsd: 26 }
    }
  },
  full: {
    packageType: 'full',
    label: 'Suite Completa',
    shortLabel: 'Completa',
    tagline: 'Personal + Negocio juntos',
    description: 'Combina tus finanzas personales (Cashea, compromisos fijos, metas) con todo el control de tu negocio o emprendimiento.',
    features: [
      'Todo el Pack Personal (Cashea, fijos, metas)',
      'Todo el Pack Negocio (ventas, stock, capital, fiados)',
      'Panel y Bot de Telegram unificados en $ / Bs'
    ],
    allowedModules: {
      creditsEnabled: true,
      businessEnabled: true,
      planningEnabled: true,
      goalsEnabled: true,
      fixedEnabled: true
    },
    defaultModules: {
      creditsEnabled: true,
      creditLabel: 'Créditos / Cashea',
      businessEnabled: true,
      planningEnabled: true
    },
    pricing: {
      basic: { monthlyUsd: 3, annualUsd: 18 },
      pro_byok: { monthlyUsd: 4, annualUsd: 24 },
      pro_managed: { monthlyUsd: 5, annualUsd: 32 }
    }
  }
};

function normalizePackageType(pkg, fallback = 'full') {
  const raw = String(pkg || '').trim().toLowerCase();
  if (raw === 'personal' || raw === 'hogar') return 'personal';
  if (raw === 'business' || raw === 'negocio' || raw === 'emprendimiento') return 'business';
  if (raw === 'full' || raw === 'completa' || raw === 'suite' || raw === 'ambos' || raw === 'all') return 'full';
  return fallback;
}

function getPackageCatalog() {
  return JSON.parse(JSON.stringify(PACKAGE_CATALOG));
}

function getPackageInfo(pkg) {
  return PACKAGE_CATALOG[normalizePackageType(pkg, 'full')];
}

function getPackageAllowedModules(pkg) {
  return { ...getPackageInfo(pkg).allowedModules };
}

function computeSubscriptionPriceUsd({ tier = 'basic', packageType = 'personal', billingCycle = 'monthly' } = {}) {
  const normPkg = normalizePackageType(packageType, 'personal');
  const normTier = PLAN_CATALOG[String(tier || '').toLowerCase()] ? String(tier).toLowerCase() : 'basic';
  const cycleKey = String(billingCycle || '').toLowerCase() === 'annual' ? 'annualUsd' : 'monthlyUsd';
  const pkg = PACKAGE_CATALOG[normPkg] || PACKAGE_CATALOG.personal;
  const priceRow = (pkg.pricing && pkg.pricing[normTier]) || PLAN_CATALOG[normTier] || PLAN_CATALOG.basic;
  return Number(priceRow[cycleKey]) || 1;
}

function checkPackageFeatureAccess(packageType, featureKey) {
  const normPkg = normalizePackageType(packageType, 'full');
  const allowed = getPackageAllowedModules(normPkg);
  if (featureKey === 'business' && !allowed.businessEnabled) {
    return {
      allowed: false,
      code: 'PACKAGE_UPGRADE_REQUIRED',
      packageType: normPkg,
      message: 'El módulo de Negocio / Ventas no está incluido en tu Pack Personal. Solicita cambio a Pack Negocio o Suite Completa.'
    };
  }
  if (featureKey === 'credits' && !allowed.creditsEnabled) {
    return {
      allowed: false,
      code: 'PACKAGE_UPGRADE_REQUIRED',
      packageType: normPkg,
      message: 'Las cuotas y créditos personales (Cashea / Krece) no están incluidos en el Pack Negocio. Solicita Suite Completa.'
    };
  }
  if (featureKey === 'planning' && !allowed.planningEnabled) {
    return {
      allowed: false,
      code: 'PACKAGE_UPGRADE_REQUIRED',
      packageType: normPkg,
      message: 'La planificación automática de cobros del hogar no está incluida en el Pack Negocio. Solicita Suite Completa.'
    };
  }
  if (featureKey === 'goals' && !allowed.goalsEnabled) {
    return {
      allowed: false,
      code: 'PACKAGE_UPGRADE_REQUIRED',
      packageType: normPkg,
      message: 'Las metas personales de ahorro no están incluidas en el Pack Negocio. Solicita Suite Completa.'
    };
  }
  if (featureKey === 'fixed' && !allowed.fixedEnabled) {
    return {
      allowed: false,
      code: 'PACKAGE_UPGRADE_REQUIRED',
      packageType: normPkg,
      message: 'Los compromisos fijos personales no están incluidos en el Pack Negocio. Solicita Suite Completa.'
    };
  }
  return { allowed: true, packageType: normPkg };
}

function getPlanCatalog() {
  const basicMonthly = Number(process.env.PLAN_PRICE_BASIC_MONTHLY_USD) || PLAN_CATALOG.basic.monthlyUsd;
  const basicPrice = Number(process.env.PLAN_PRICE_BASIC_USD) || PLAN_CATALOG.basic.annualUsd;
  const byokMonthly = Number(process.env.PLAN_PRICE_PRO_BYOK_MONTHLY_USD) || PLAN_CATALOG.pro_byok.monthlyUsd;
  const byokPrice = Number(process.env.PLAN_PRICE_PRO_BYOK_USD) || PLAN_CATALOG.pro_byok.annualUsd;
  const managedMonthly = Number(process.env.PLAN_PRICE_PRO_MANAGED_MONTHLY_USD) || PLAN_CATALOG.pro_managed.monthlyUsd;
  const managedPrice = Number(process.env.PLAN_PRICE_PRO_MANAGED_USD) || PLAN_CATALOG.pro_managed.annualUsd;
  const dailyLimit = Number(process.env.PRO_MANAGED_DAILY_LIMIT) || PLAN_CATALOG.pro_managed.dailyAiLimit;
  return {
    basic: { ...PLAN_CATALOG.basic, monthlyUsd: basicMonthly, annualUsd: basicPrice },
    pro_byok: { ...PLAN_CATALOG.pro_byok, monthlyUsd: byokMonthly, annualUsd: byokPrice },
    pro_managed: { ...PLAN_CATALOG.pro_managed, monthlyUsd: managedMonthly, annualUsd: managedPrice, dailyAiLimit: dailyLimit }
  };
}

function normalizeTier(tier) {
  const clean = String(tier || 'basic').trim().toLowerCase();
  if (clean === 'pro_byok' || clean === 'pro_managed' || clean === 'basic') return clean;
  return 'basic';
}

function isLicenseActive(user, nowMs = Date.now()) {
  if (!user) {
    return { active: false, reason: 'NO_USER', effectiveStatus: 'none', daysRemaining: 0 };
  }
  const status = String(user.planStatus || 'trial').toLowerCase();
  if (status === 'suspended') {
    return { active: false, reason: 'ACCOUNT_SUSPENDED', effectiveStatus: 'suspended', daysRemaining: 0 };
  }
  if (status === 'expired') {
    return { active: false, reason: 'LICENSE_EXPIRED', effectiveStatus: 'expired', daysRemaining: 0 };
  }
  if (status === 'pending_payment') {
    if (user.expiresAt && new Date(user.expiresAt).getTime() > nowMs) {
      const days = Math.max(1, Math.ceil((new Date(user.expiresAt).getTime() - nowMs) / 86400000));
      return { active: true, reason: null, effectiveStatus: 'trial', daysRemaining: days };
    }
    return { active: false, reason: 'PENDING_PAYMENT', effectiveStatus: 'pending_payment', daysRemaining: 0 };
  }

  if (user.expiresAt) {
    const expMs = new Date(user.expiresAt).getTime();
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      return { active: false, reason: 'LICENSE_EXPIRED', effectiveStatus: 'expired', daysRemaining: 0 };
    }
    if (!Number.isNaN(expMs)) {
      const days = Math.max(1, Math.ceil((expMs - nowMs) / 86400000));
      return { active: true, reason: null, effectiveStatus: status, daysRemaining: days };
    }
  }

  return { active: true, reason: null, effectiveStatus: status, daysRemaining: 365 };
}

function todayCaracasISO(nowMs = Date.now()) {
  return new Date(nowMs - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

function resolveAiAccess(user, options = {}) {
  const {
    serverGeminiKey = '',
    encryptionSecret = '',
    todayIso = todayCaracasISO(),
    dailyLimit = Number(process.env.PRO_MANAGED_DAILY_LIMIT) || 15
  } = options;

  const license = isLicenseActive(user);
  if (!license.active) {
    return {
      allowed: false,
      reason: license.reason,
      countTowardsManagedQuota: false,
      message: 'Tu suscripción no está activa o venció. Renueva desde el Panel Web para seguir usando la IA.'
    };
  }

  const tier = normalizeTier(user && user.planTier);
  if (tier === 'basic') {
    return {
      allowed: false,
      reason: 'PLAN_BASIC_NO_AI',
      countTowardsManagedQuota: false,
      message: [
        'Tu cuenta está en *Plan Básico*. Sin API puedes escribir indicando cuenta, por ejemplo:',
        '• `gaste 500bs bdv almuerzo`',
        '• `ingreso 20$ binance venta`',
        '• `cambiar 20$ binance a bdv`',
        '• `egresos del mes` o `saldo`',
        '',
        'Para fotos de Pago Móvil/facturas y frases sin cuenta, activa *Plan Pro* o tu clave gratuita de Gemini en *Bot Telegram & Mi Plan*.'
      ].join('\n')
    };
  }

  if (tier === 'pro_byok') {
    if (!user.geminiApiKeyEnc) {
      return {
        allowed: false,
        reason: 'MISSING_USER_GEMINI_KEY',
        countTowardsManagedQuota: false,
        message: [
          'Tienes *Plan Pro (Tu API Gemini)*, pero aún no pegaste tu clave de Google AI Studio.',
          'Entra al Panel Web → *Bot Telegram / Mi Plan*, pega tu clave gratuita de Gemini y listo. Mientras tanto puedes usar comandos como `/gasto`, `/ingreso` o `/ayuda`.'
        ].join('\n')
      };
    }
    try {
      const key = decryptSecret(user.geminiApiKeyEnc, encryptionSecret);
      if (!key) {
        return {
          allowed: false,
          reason: 'MISSING_USER_GEMINI_KEY',
          countTowardsManagedQuota: false,
          message: 'Tu clave de Gemini está vacía. Configúrala en el Panel Web.'
        };
      }
      return {
        allowed: true,
        apiKey: key,
        isOwnKey: true,
        countTowardsManagedQuota: false
      };
    } catch (_) {
      return {
        allowed: false,
        reason: 'INVALID_USER_GEMINI_KEY',
        countTowardsManagedQuota: false,
        message: 'No se pudo leer tu clave de Gemini guardada. Vuelve a guardarla en el Panel Web.'
      };
    }
  }

  // tier === 'pro_managed'
  const cleanServerKey = String(serverGeminiKey || '').trim();
  if (!cleanServerKey) {
    return {
      allowed: false,
      reason: 'SERVER_GEMINI_UNAVAILABLE',
      countTowardsManagedQuota: false,
      message: 'El servicio de IA administrado no tiene GEMINI_API_KEY configurada en el servidor.'
    };
  }

  const usage = (user && user.aiUsage) || {};
  const countToday = usage.date === todayIso ? Number(usage.count || 0) : 0;
  if (countToday >= dailyLimit) {
    return {
      allowed: false,
      reason: 'DAILY_AI_QUOTA_REACHED',
      countTowardsManagedQuota: false,
      message: `Alcanzaste el límite diario de ${dailyLimit} análisis con IA de tu plan. Mañana se reinicia; mientras tanto puedes escribir directo indicando cuenta (ej: \`gaste 500bs bdv cafe\`, \`ingreso 20$ binance venta\`) o usar /ayuda.`
    };
  }

  return {
    allowed: true,
    apiKey: cleanServerKey,
    isOwnKey: false,
    countTowardsManagedQuota: true,
    remainingToday: dailyLimit - countToday
  };
}

module.exports = {
  PLAN_CATALOG,
  PACKAGE_CATALOG,
  getPlanCatalog,
  getPackageCatalog,
  getPackageInfo,
  getPackageAllowedModules,
  computeSubscriptionPriceUsd,
  checkPackageFeatureAccess,
  normalizeTier,
  normalizePackageType,
  isLicenseActive,
  resolveAiAccess,
  todayCaracasISO
};
