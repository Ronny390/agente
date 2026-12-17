const engine = require('../src/core/financeEngine');
const { loadEnvFile } = require('../src/config/env');
const repo = require('../src/storage/ledgerRepository');
const tenantStore = require('../src/storage/tenantStore');
const { isLicenseActive, normalizePackageType, getPackageAllowedModules } = require('../src/core/saasRules');
const { fetchBcvRate, fetchParallelRate } = require('../src/services/bcvService');
const { buildDailyCheckInMessage, sendTelegramMessage } = require('../src/bot/telegramScaffold');
const { appendSecurityLog } = require('../src/security/securityStore');

function todayCaracasISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

function buildScheduledMessageForState(state, today, extraOpts = {}) {
  const pkgType = extraOpts.packageType ? normalizePackageType(extraOpts.packageType, 'full') : 'full';
  const normalized = extraOpts.packageType
    ? engine.applyPackageConstraints(state, getPackageAllowedModules(pkgType))
    : engine.normalizeLedger(state);
  const prefs = normalized.botPreferences || { dailyCheckinEnabled: true, reminderAlertsEnabled: true };
  if (prefs.dailyCheckinEnabled !== false) {
    return buildDailyCheckInMessage(normalized, today, { packageType: pkgType });
  }
  if (prefs.reminderAlertsEnabled !== false) {
    return buildDailyCheckInMessage(normalized, today, { alertsOnly: true, packageType: pkgType });
  }
  return '';
}

async function cronHandler(req, res, customDeps = {}) {
  loadEnvFile();

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (cronSecret) {
    const authHeader = (req.headers && req.headers.authorization) || '';
    if (authHeader !== `Bearer ${cronSecret}`) {
      if (!customDeps.skipSecurityLog) {
        await appendSecurityLog('CRON_UNAUTHORIZED', 'Petición a /api/cron sin CRON_SECRET válido.');
      }
      res.statusCode = 401;
      res.end('Unauthorized');
      return;
    }
  }

  const multiTenant = customDeps.multiTenant !== undefined
    ? Boolean(customDeps.multiTenant)
    : String(process.env.SAAS_MODE || '').trim().toLowerCase() === 'true';

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const dryRun = customDeps.dryRun !== undefined
    ? Boolean(customDeps.dryRun)
    : /[?&]dryRun=(1|true)/i.test(String(req.url || ''));
  if (!dryRun && (!botToken || (!multiTenant && !chatId))) {
    res.statusCode = 500;
    res.end('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
    return;
  }

  const deps = {
    storage: customDeps.storage || repo,
    tenantStore: customDeps.tenantStore || tenantStore,
    tenantOpts: customDeps.tenantOpts || {},
    fetchBcvRate: customDeps.fetchBcvRate || fetchBcvRate,
    fetchParallelRate: customDeps.fetchParallelRate || fetchParallelRate,
    sendTelegramMessage: customDeps.sendTelegramMessage || sendTelegramMessage
  };

  try {
    const bcv = await deps.fetchBcvRate();
    const par = deps.fetchParallelRate ? await deps.fetchParallelRate() : null;

    if (multiTenant) {
      const users = await deps.tenantStore.listUsers(deps.tenantOpts);
      let processedUsers = 0;
      let sentMessagesCount = 0;
      let skippedCount = 0;
      const today = todayCaracasISO();
      const activeUsers = users.filter((u) => {
        const license = isLicenseActive(u);
        const chats = Array.isArray(u.telegramChatIds) ? u.telegramChatIds : [];
        return license.active && chats.length > 0;
      });

      const BATCH_SIZE = 5;
      for (let i = 0; i < activeUsers.length; i += BATCH_SIZE) {
        const batch = activeUsers.slice(i, i + BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(async (user) => {
          const chats = Array.isArray(user.telegramChatIds) ? user.telegramChatIds : [];
          let state = await deps.tenantStore.loadUserLedger(user.id, deps.tenantOpts);
          if (!dryRun) {
            let changed = false;
            if (bcv && bcv.ok) {
              state = engine.setBcvRate(state, bcv.rate, bcv.source);
              changed = true;
            }
            if (Number(state.parallelRate) > 0 && par && par.ok) {
              state = engine.setParallelRate(state, par.rate, par.source);
              changed = true;
            }
            if (changed) {
              await deps.tenantStore.saveUserLedger(user.id, state, deps.tenantOpts);
            }
          } else if (bcv && bcv.ok) {
            state = engine.setBcvRate(state, bcv.rate, bcv.source);
          }

          const message = buildScheduledMessageForState(state, today, { packageType: user.packageType });
          if (!message) {
            return { sentOk: 0, skipped: true };
          }
          if (dryRun) {
            return { sentOk: chats.length, skipped: false };
          }
          const sendResults = await Promise.all(
            chats.map(targetChatId => deps.sendTelegramMessage(botToken, targetChatId, message))
          );
          const sentOk = sendResults.filter(s => s && s.ok).length;
          return { sentOk, skipped: false };
        }));

        results.forEach((r, idx) => {
          if (r.status === 'fulfilled') {
            processedUsers += 1;
            sentMessagesCount += r.value.sentOk;
            if (r.value.skipped) skippedCount += 1;
          } else {
            console.error(`Error en cron para usuario ${batch[idx].id}:`, r.reason && r.reason.message);
          }
        });
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({
        ok: true,
        dryRun,
        multiTenant: true,
        bcvSynced: Boolean(bcv && bcv.ok),
        bcvRate: bcv && bcv.ok ? bcv.rate : 0,
        processedUsers,
        sentMessagesCount: dryRun ? 0 : sentMessagesCount,
        wouldSendCount: sentMessagesCount,
        skippedCount
      }));
      return;
    }

    let state = await deps.storage.loadLedgerAsync();
    if (!dryRun) {
      let changed = false;
      if (bcv && bcv.ok) {
        state = engine.setBcvRate(state, bcv.rate, bcv.source);
        changed = true;
      }
      if (Number(state.parallelRate) > 0 && par && par.ok) {
        state = engine.setParallelRate(state, par.rate, par.source);
        changed = true;
      }
      if (changed) {
        await deps.storage.saveLedgerAsync(state);
      }
    } else if (bcv && bcv.ok) {
      state = engine.setBcvRate(state, bcv.rate, bcv.source);
    }

    const message = buildScheduledMessageForState(state, todayCaracasISO());
    const sent = (!dryRun && message)
      ? await deps.sendTelegramMessage(botToken, chatId, message)
      : { ok: false, skipped: !message };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      ok: true,
      dryRun,
      bcvSynced: Boolean(bcv && bcv.ok),
      bcvRate: bcv && bcv.ok ? bcv.rate : 0,
      sent: Boolean(!dryRun && sent && sent.ok),
      wouldSend: Boolean(message),
      skipped: !message
    }));
  } catch (err) {
    console.error('Error en cron diario:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
}

module.exports = cronHandler;
