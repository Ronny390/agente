const engine = require('../src/core/financeEngine');
const { loadEnvFile } = require('../src/config/env');
const repo = require('../src/storage/ledgerRepository');
const tenantStore = require('../src/storage/tenantStore');
const { isLicenseActive } = require('../src/core/saasRules');
const { fetchBcvRate, fetchParallelRate } = require('../src/services/bcvService');
const { buildDailyCheckInMessage, sendTelegramMessage } = require('../src/bot/telegramScaffold');
const { appendSecurityLog } = require('../src/security/securityStore');

function todayCaracasISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

function buildScheduledMessageForState(state, today) {
  const normalized = engine.normalizeLedger(state);
  const prefs = normalized.botPreferences || { dailyCheckinEnabled: true, reminderAlertsEnabled: true };
  if (prefs.dailyCheckinEnabled !== false) {
    return buildDailyCheckInMessage(normalized, today);
  }
  if (prefs.reminderAlertsEnabled !== false) {
    return buildDailyCheckInMessage(normalized, today, { alertsOnly: true });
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
  if (!botToken || (!multiTenant && !chatId)) {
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

          const message = buildScheduledMessageForState(state, today);
          if (!message) {
            return { sentOk: 0, skipped: true };
          }
          const sendResults = await Promise.all(
            chats.map(targetChatId => deps.sendTelegramMessage(botToken, targetChatId, message))
          );
          const sentOk = sendResults.filter(s => s && s.ok).length;
          return { sentOk };
        }));

        results.forEach((r, idx) => {
          if (r.status === 'fulfilled') {
            processedUsers += 1;
            sentMessagesCount += r.value.sentOk;
          } else {
            console.error(`Error en cron para usuario ${batch[idx].id}:`, r.reason && r.reason.message);
          }
        });
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({
        ok: true,
        multiTenant: true,
        bcvSynced: Boolean(bcv && bcv.ok),
        processedUsers,
        sentMessagesCount
      }));
      return;
    }

    let state = await deps.storage.loadLedgerAsync();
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

    const message = buildScheduledMessageForState(state, todayCaracasISO());
    const sent = message ? await deps.sendTelegramMessage(botToken, chatId, message) : { ok: false, skipped: true };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      ok: true,
      bcvSynced: Boolean(bcv && bcv.ok),
      sent: Boolean(sent && sent.ok),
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
