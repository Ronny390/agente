let currentData = null;
let lastAddedCategory = '';
const PIN_STORAGE_KEY = 'fin_dashboard_pin';
const THEME_STORAGE_KEY = 'fin_theme';
const CATEGORIES = [
  'Casa', 'Moto / Gasolina', 'Comida', 'Gastos discrecionales', 'Personal / Salidas',
  'Cuotas Cashea', 'Capital Emprendimiento', 'Cuentas por cobrar',
  'Salud / Imprevistos', 'Suscripciones / Cloud'
];
const numFmt = new Intl.NumberFormat('es-VE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const VIEW_TITLES = {
  home: 'Billetera $ / Bs',
  operate: 'Movimientos rápidos',
  accounts: 'Cuentas y Saldos',
  charts: 'Gráficos y Metas',
  tables: 'Historial y Cuotas',
  bot: 'Bot Telegram & Mi Plan',
  config: 'Configuración'
};

const ORDER_DEFAULTS = {
  home: ['home_kpis', 'home_accounts', 'home_quick'],
  charts: ['chart_weekly', 'chart_daily', 'chart_categories', 'chart_monthly'],
  tables: ['tbl_cashea', 'tbl_planned', 'tbl_loans', 'tbl_tx']
};

const ORDER_LABELS = {
  home_kpis: 'Saldo disponible (KPIs)',
  home_accounts: 'Mis Cuentas Reales',
  home_quick: 'Atajos',
  chart_weekly: 'Esta semana (Lun–Dom)',
  chart_daily: 'Egresos por día (mes actual)',
  chart_categories: 'Egresos por categoría',
  chart_monthly: 'Ingresos vs Egresos (6 meses)',
  tbl_cashea: 'Obligaciones Pendientes',
  tbl_planned: 'Compromisos Pendientes',
  tbl_loans: 'Préstamos, Fiados y Deudas',
  tbl_tx: 'Últimos Movimientos'
};

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ACCENT_STORAGE_KEY = 'fin_accent_color';
function applyAccentColor(accent) {
  const allowed = ['crimson', 'blue', 'purple', 'emerald', 'gold'];
  const chosen = allowed.includes(accent) ? accent : 'emerald';
  document.documentElement.setAttribute('data-accent', chosen);
  localStorage.setItem(ACCENT_STORAGE_KEY, chosen);
  document.querySelectorAll('#accentSwatchRow .swatch-btn').forEach(btn => {
    const isSel = btn.getAttribute('data-accent') === chosen;
    btn.classList.toggle('selected', isSel);
    btn.textContent = isSel ? '✓' : '';
  });
}

function setAccentColor(accent) {
  applyAccentColor(accent);
  showToast('Color de tema actualizado.', 'success');
}

function applyTheme(theme) {
  const dark = theme === 'dark';
  if (dark) {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
  const meta = document.getElementById('metaThemeColor');
  if (meta) meta.setAttribute('content', dark ? '#09090b' : '#ffffff');
  const toggle = document.getElementById('cfgDarkModeToggle');
  if (toggle) toggle.checked = dark;
}

function toggleDarkTheme(isDark) {
  applyTheme(isDark ? 'dark' : 'light');
  if (currentData && currentData.charts) renderCharts(currentData.charts);
  showToast(isDark ? 'Modo oscuro activado.' : 'Fondo blanco (claro) activado.', 'success');
}

function getOrderStorageKey() {
  const uid = (saasState && saasState.user && saasState.user.id) ? saasState.user.id : 'local';
  return `fin_order_v2_${uid}`;
}

function getSavedOrders() {
  try {
    const raw = localStorage.getItem(getOrderStorageKey());
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        home: Array.isArray(parsed.home) ? parsed.home : [...ORDER_DEFAULTS.home],
        charts: Array.isArray(parsed.charts) ? parsed.charts : [...ORDER_DEFAULTS.charts],
        tables: Array.isArray(parsed.tables) ? parsed.tables : [...ORDER_DEFAULTS.tables]
      };
    }
  } catch (_) {}
  return {
    home: [...ORDER_DEFAULTS.home],
    charts: [...ORDER_DEFAULTS.charts],
    tables: [...ORDER_DEFAULTS.tables]
  };
}

function saveOrders(orders) {
  localStorage.setItem(getOrderStorageKey(), JSON.stringify(orders));
}

function applyDomOrderForGroup(group) {
  const mapIds = {
    home: 'homeCardsContainer',
    charts: 'chartsGridContainer',
    tables: 'tablesCardsContainer'
  };
  const container = document.getElementById(mapIds[group]);
  if (!container) return;
  const saved = getSavedOrders()[group] || ORDER_DEFAULTS[group];
  const byId = {};
  Array.from(container.children).forEach(el => {
    const id = el.getAttribute('data-card-id');
    if (id) byId[id] = el;
  });
  const finalOrder = [...saved];
  ORDER_DEFAULTS[group].forEach(id => {
    if (!finalOrder.includes(id)) finalOrder.push(id);
  });
  const existingOrder = Array.from(container.children).map(el => el.getAttribute('data-card-id')).filter(Boolean);
  const targetOrder = finalOrder.filter(id => Boolean(byId[id]));
  const alreadySame = existingOrder.length === targetOrder.length && existingOrder.every((id, i) => id === targetOrder[i]);
  if (alreadySame) return;
  targetOrder.forEach(id => {
    container.appendChild(byId[id]);
  });
}

function applyAllDomOrders() {
  applyDomOrderForGroup('home');
  applyDomOrderForGroup('charts');
  applyDomOrderForGroup('tables');
  renderConfigOrderLists();
}

function moveOrderItem(group, itemId, delta) {
  const orders = getSavedOrders();
  const base = orders[group] ? [...orders[group]] : [...ORDER_DEFAULTS[group]];
  ORDER_DEFAULTS[group].forEach(id => { if (!base.includes(id)) base.push(id); });
  const idx = base.indexOf(itemId);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= base.length) return;
  [base[idx], base[nextIdx]] = [base[nextIdx], base[idx]];
  orders[group] = base;
  saveOrders(orders);
  applyDomOrderForGroup(group);
  renderConfigOrderLists();
}

function resetAllOrder() {
  localStorage.removeItem(getOrderStorageKey());
  applyAllDomOrders();
  showToast('Orden original restablecido.', 'success');
}

function toggleReorderMode(group, btn) {
  const containerId = group === 'home' ? 'homeCardsContainer' : (group === 'charts' ? 'chartsGridContainer' : 'tablesCardsContainer');
  const el = document.getElementById(containerId);
  if (!el) return;
  const active = el.classList.toggle('reorder-active');
  if (btn) btn.textContent = active ? 'Listo' : (group === 'charts' ? 'Ordenar gráficas' : (group === 'tables' ? 'Ordenar tablas' : 'Ordenar tarjetas'));
}

function renderConfigOrderLists() {
  const host = document.getElementById('cfgOrderLists');
  if (!host) return;
  const orders = getSavedOrders();
  const sections = [
    { key: 'charts', title: 'Orden en Gráficos' },
    { key: 'tables', title: 'Orden en Tablas y Movimientos' },
    { key: 'home', title: 'Orden en Inicio' }
  ];
  host.innerHTML = sections.map(sec => {
    const list = orders[sec.key] || ORDER_DEFAULTS[sec.key];
    return `
      <div class="order-group-card">
        <div class="order-group-head">
          <span>${escHtml(sec.title)}</span>
          <span class="order-group-count">${list.length} bloques</span>
        </div>
        <div class="order-group-list">
          ${list.map((id, i) => `
            <div class="account-row">
              <span style="font-size:0.86rem;"><span class="order-num">${i + 1}</span>${escHtml(ORDER_LABELS[id] || id)}</span>
              <div style="display:flex; gap:4px; flex-shrink:0;">
                <button type="button" class="small secondary" onclick="moveOrderItem('${sec.key}','${id}',-1)" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="small secondary" onclick="moveOrderItem('${sec.key}','${id}',1)" ${i === list.length - 1 ? 'disabled' : ''}>↓</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');
}

function toggleSideDrawer(forceOpen) {
  const drawer = document.getElementById('sideDrawer');
  const backdrop = document.getElementById('drawerBackdrop');
  if (!drawer || !backdrop) return;
  const open = forceOpen !== undefined ? Boolean(forceOpen) : !drawer.classList.contains('open');
  drawer.classList.toggle('open', open);
  backdrop.classList.toggle('open', open);
}

function openAppView(viewName, navBtn = null) {
  document.querySelectorAll('.app-view').forEach(v => { v.style.display = 'none'; });
  const target = document.getElementById('view-' + viewName);
  if (target) target.style.display = 'block';

  document.querySelectorAll('.side-drawer .nav-item').forEach(b => b.classList.remove('active'));
  const matched = navBtn || document.querySelector(`.side-drawer .nav-item[data-view="${viewName}"]`);
  if (matched) matched.classList.add('active');

  document.querySelectorAll('#mobileBottomNav .mbn-item').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-view') === viewName);
  });

  const titleEl = document.getElementById('activeViewTitle');
  if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || 'Billetera $ / Bs';
  toggleSideDrawer(false);
}

function openOperateSubtab(subName) {
  openAppView('operate');
  const mapBtn = {
    expense: document.getElementById('tabBtnExpense') || document.querySelector('#view-operate .tab-btn[onclick*="expense"]'),
    income: document.getElementById('tabBtnIncome') || document.querySelector('#view-operate .tab-btn[onclick*="income"]'),
    transfer: document.getElementById('tabBtnTransfer'),
    cashea: document.getElementById('tabBtnCredits'),
    chpa: document.getElementById('tabBtnBusiness'),
    loans: document.getElementById('tabBtnLoans')
  };
  showTab(subName, mapBtn[subName]);
  if (subName === 'transfer') updateTransferPreview();
}

function openBusinessQuickAction(mode = 'sale_now', productId = '') {
  openOperateSubtab('chpa');
  const sub = mode === 'invest' ? 'invest' : (mode === 'inventory' ? 'inventory' : 'sale');
  setChpaSubView(sub);
  if (sub === 'inventory') {
    document.querySelectorAll('#mobileBottomNav .mbn-item').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-view') === 'inventory');
    });
    document.querySelectorAll('.side-drawer .nav-item').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-view') === 'inventory');
    });
    const titleEl = document.getElementById('activeViewTitle');
    if (titleEl) titleEl.textContent = 'Inventario y Stock';
  }
  if (mode !== 'inventory') {
    const modeEl = document.getElementById('chpaMode');
    if (modeEl) modeEl.value = mode;
    if (productId) {
      const prodEl = document.getElementById('chpaProductSelect');
      if (prodEl) prodEl.value = productId;
    }
    toggleChpaMode();
    onChpaProductChange();
  }
}

function openPrimaryRegister() {
  if (getActivePackageType() === 'business') {
    openBusinessQuickAction('sale_now');
    return;
  }
  openQuickExpense();
}

function openQuickExpense() {
  openOperateSubtab('expense');
  setTimeout(() => {
    const el = document.getElementById('expAmount');
    if (el) el.focus();
  }, 60);
}

function openRateModal() {
  const modal = document.getElementById('rateModal');
  if (modal) modal.style.display = 'flex';
}
function closeRateModal() {
  const modal = document.getElementById('rateModal');
  if (modal) modal.style.display = 'none';
}

function openSecurityModal() {
  const modal = document.getElementById('securityModal');
  if (modal) {
    modal.style.display = 'flex';
    loadSecurityLogs();
  }
}

function todayCaracasISO() {
  return new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}

function formatDateVE(iso) {
  if (!iso) return '—';
  const s = String(iso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return escHtml(iso);
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}

function formatDateTimeVE(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  }).format(dt);
}

function formatTimeVE(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas', hour: '2-digit', minute: '2-digit'
  }).format(dt);
}

function initDefaultDates() {
  const today = todayCaracasISO();
  document.getElementById('todayDisplay').textContent = `Hoy: ${formatDateVE(today)}`;
  ['expDate', 'incDate', 'trfDate', 'chpaDate', 'loanDate'].forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = today;
  });
}

function setGoalYears(years) {
  const today = todayCaracasISO();
  const [y, m, d] = today.split('-').map(Number);
  document.getElementById('goalDeadline').value = `${y + years}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function fmtNum(val) {
  return numFmt.format(Number(val) || 0);
}

function parseMoneyInput(value) {
  const raw = String(value == null ? '' : value).trim().replace(/\s+/g, '');
  if (!raw) return NaN;
  let normalized = raw;
  const hasDot = raw.includes('.');
  const hasComma = raw.includes(',');
  if (hasDot && hasComma) {
    normalized = raw.lastIndexOf(',') > raw.lastIndexOf('.')
      ? raw.replace(/\./g, '').replace(',', '.')
      : raw.replace(/,/g, '');
  } else if (hasComma) {
    normalized = (raw.match(/,/g) || []).length > 1 ? raw.replace(/,/g, '') : raw.replace(',', '.');
  } else if (hasDot && /^-?\d{1,3}(\.\d{3})+$/.test(raw)) {
    normalized = raw.replace(/\./g, '');
  }
  return Number(normalized);
}

function clearInputs(ids) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = false;
    else el.value = '';
  }
}

let toastTimer = null;
function showToast(msg, type) {
  const el = document.getElementById('toast');
  if (toastTimer) clearTimeout(toastTimer);
  el.style.display = '';
  el.className = 'toast ' + type;
  el.textContent = msg;
  toastTimer = setTimeout(() => {
    el.style.display = 'none';
    el.className = 'toast';
    toastTimer = null;
  }, 4500);
}

function getStoredPin() {
  return localStorage.getItem(PIN_STORAGE_KEY) || '';
}

function hideBootSplash() {
  const s = document.getElementById('appBootSplash');
  if (s) s.style.display = 'none';
}

function showPinOverlay(errorMsg = '') {
  hideBootSplash();
  const mainEl = document.getElementById('mainAppContainer');
  if (mainEl) mainEl.style.display = 'none';
  const overlay = document.getElementById('pinOverlay');
  const errEl = document.getElementById('pinError');
  overlay.style.display = 'flex';
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.style.display = 'block';
  } else {
    errEl.style.display = 'none';
  }
  setTimeout(() => document.getElementById('pinInput').focus(), 50);
}

function hidePinOverlay() {
  document.getElementById('pinOverlay').style.display = 'none';
  document.getElementById('pinError').style.display = 'none';
}

function lockDashboard() {
  localStorage.removeItem(PIN_STORAGE_KEY);
  document.getElementById('pinInput').value = '';
  toggleSideDrawer(false);
  showPinOverlay();
}

async function unlockDashboard() {
  const pin = document.getElementById('pinInput').value;
  if (!pin) {
    showPinOverlay('Escribe tu clave primero.');
    return;
  }
  try {
    const res = await fetch('/api/auth/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const data = await res.json();
    if (!res.ok) {
      showPinOverlay(data.error || 'PIN incorrecto.');
      return;
    }
    localStorage.setItem(PIN_STORAGE_KEY, pin);
    document.getElementById('lockBtn').style.display = 'inline-flex';
    hidePinOverlay();
    const stateData = await api('/api/state');
    document.getElementById('mainAppContainer').style.display = 'flex';
    render(stateData);
    openAppView('home');
    maybeAutoStartTour();
  } catch (err) {
    showPinOverlay(err.message);
  }
}

const SESSION_STORAGE_KEY = 'fin_session_token';
const saasState = {
  saasMode: false,
  allowPublicRegister: false,
  user: null,
  isAdmin: false,
  plans: {},
  packages: {},
  botUsername: '',
  billingInfo: {}
};

function getPackageCatalogSafe() {
  return (saasState && saasState.packages && Object.keys(saasState.packages).length > 0)
    ? saasState.packages
    : {
        personal: {
          packageType: 'personal',
          label: 'Pack Personal',
          shortLabel: 'Personal',
          allowedModules: { creditsEnabled: true, businessEnabled: false, planningEnabled: true, goalsEnabled: true, fixedEnabled: true },
          pricing: { basic: { monthlyUsd: 1, annualUsd: 7 }, pro_byok: { monthlyUsd: 2, annualUsd: 12 }, pro_managed: { monthlyUsd: 3, annualUsd: 20 } }
        },
        business: {
          packageType: 'business',
          label: 'Pack Negocio',
          shortLabel: 'Negocio',
          allowedModules: { creditsEnabled: false, businessEnabled: true, planningEnabled: false, goalsEnabled: false, fixedEnabled: false },
          pricing: { basic: { monthlyUsd: 2, annualUsd: 12 }, pro_byok: { monthlyUsd: 3, annualUsd: 18 }, pro_managed: { monthlyUsd: 4, annualUsd: 26 } }
        },
        full: {
          packageType: 'full',
          label: 'Suite Completa',
          shortLabel: 'Completa',
          allowedModules: { creditsEnabled: true, businessEnabled: true, planningEnabled: true, goalsEnabled: true, fixedEnabled: true },
          pricing: { basic: { monthlyUsd: 3, annualUsd: 18 }, pro_byok: { monthlyUsd: 4, annualUsd: 24 }, pro_managed: { monthlyUsd: 5, annualUsd: 32 } }
        }
      };
}

function getActivePackageType() {
  if (!saasState.saasMode) return 'full';
  return (saasState.user && saasState.user.packageType)
    || (currentData && currentData.packageType)
    || 'full';
}

function getPackageInfoClient(pkg) {
  const cat = getPackageCatalogSafe();
  return cat[pkg] || cat.full;
}

function formatPackageLabel(pkg) {
  return getPackageInfoClient(pkg || 'full').label;
}

function formatPackageShortLabel(pkg) {
  return getPackageInfoClient(pkg || 'full').shortLabel || formatPackageLabel(pkg);
}

function getPackagePriceUsd(tier, pkg, cycle) {
  const cat = getPackageCatalogSafe();
  const pkgRow = cat[pkg] || cat.personal || cat.full;
  const pricing = (pkgRow && pkgRow.pricing) || {};
  const row = pricing[tier] || pricing.basic || { monthlyUsd: 1, annualUsd: 7 };
  return cycle === 'annual' ? Number(row.annualUsd || 7) : Number(row.monthlyUsd || 1);
}

function applyPackageUiVisibility(data) {
  const pkg = getActivePackageType();
  const pkgInfo = getPackageInfoClient(pkg);
  const allowed = (pkgInfo && pkgInfo.allowedModules) || {
    creditsEnabled: true, businessEnabled: true, planningEnabled: true, goalsEnabled: true, fixedEnabled: true
  };
  const modules = (data && data.summary && data.summary.modulesConfig) || {};
  const creditsVisible = allowed.creditsEnabled && modules.creditsEnabled !== false;
  const bizVisible = allowed.businessEnabled && modules.businessEnabled !== false;

  const setDisp = (id, show, disp = 'block') => {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? disp : 'none';
  };

  const heroBadge = document.getElementById('heroPackageBadge');
  if (heroBadge) {
    heroBadge.textContent = saasState.saasMode
      ? (pkg === 'business' ? 'Negocio $ / Bs' : (pkg === 'personal' ? 'Billetera Personal' : 'Suite Completa'))
      : 'Billetera $ / Bs';
  }
  const heroLabel = document.getElementById('heroBalanceLabel');
  if (heroLabel) heroLabel.textContent = pkg === 'business' ? 'Caja disponible' : 'Saldo disponible';

  setDisp('kpiCasheaCard', creditsVisible, 'block');
  setDisp('kpiCommittedCard', allowed.goalsEnabled || allowed.planningEnabled, 'block');
  setDisp('kpiBizCard', true, 'block');
  setDisp('heroBtnSell', bizVisible, 'inline-flex');
  setDisp('heroBtnInv', bizVisible, 'inline-flex');
  const heroExpBtn = document.getElementById('heroBtnExpense');
  const heroSellBtn = document.getElementById('heroBtnSell');
  if (heroExpBtn && heroSellBtn) {
    const isBizPrimary = pkg === 'business' && bizVisible;
    heroExpBtn.classList.toggle('hero-btn-primary', !isBizPrimary);
    heroSellBtn.classList.toggle('hero-btn-primary', isBizPrimary);
  }
  setDisp('quickBtnCharts', allowed.goalsEnabled || pkg !== 'business', 'block');
  setDisp('quickBtnCredits', creditsVisible, 'block');
  setDisp('quickBtnBusiness', bizVisible, 'block');
  setDisp('quickBtnBuyStock', bizVisible, 'block');
  setDisp('quickBtnInventory', bizVisible, 'block');

  const isBizPack = pkg === 'business';
  const lowCount = Number((data && data.summary && data.summary.lowStockCount) || 0);
  setDisp('navInventoryBtn', bizVisible, 'flex');
  setDisp('mbnInventoryBtn', isBizPack && bizVisible, 'flex');
  setDisp('mbnAccountsBtn', !(isBizPack && bizVisible), 'flex');

  const setText = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setText('navOperateLabel', isBizPack ? 'Vender / Registrar' : 'Movimientos rápidos');
  setText('navChartsLabel', isBizPack ? 'Reportes y Gráficos' : 'Gráficos y Metas');
  setText('navTablesLabel', isBizPack ? 'Historial y Fiados' : 'Historial y Cuotas');
  setText('navInventoryLabel', lowCount > 0 ? `Inventario (${lowCount} alerta${lowCount === 1 ? '' : 's'})` : 'Inventario y Stock');
  setText('mbnInventoryLabel', 'Inventario');
  setText('mbnRegisterLabel', isBizPack ? 'Vender' : 'Registrar');
  setText('mbnTablesLabel', isBizPack ? 'Fiados' : 'Historial');
  setText('quickBtnTables', isBizPack ? 'Historial y Fiados' : 'Movimientos y Cuotas');
  setText('quickBtnCharts', isBizPack ? 'Reportes y Gráficos' : 'Gráficos y Metas');
  setText('projSectionTitle', isBizPack ? 'Resumen Comercial del Período' : 'Proyección del Período, Compromisos Fijos y Metas');
  VIEW_TITLES.charts = isBizPack ? 'Reportes y Gráficos' : 'Gráficos y Metas';
  VIEW_TITLES.tables = isBizPack ? 'Historial y Fiados' : 'Historial y Cuotas';
  VIEW_TITLES.operate = isBizPack ? 'Vender / Caja del Negocio' : 'Movimientos rápidos';

  const priTabs = document.getElementById('operatePrimaryTabs');
  const secTabs = document.getElementById('operateSecondaryTabs');
  const moreBtn = document.getElementById('btnToggleMoreOperate');
  const bizBtn = document.getElementById('tabBtnBusiness');
  const loanBtn = document.getElementById('tabBtnLoans');
  const expBtn = document.getElementById('tabBtnExpense');
  if (priTabs && secTabs && bizBtn && loanBtn) {
    priTabs.classList.toggle('has-more', pkg === 'business' && bizVisible);
    if (pkg === 'business' && bizVisible) {
      if (bizBtn.parentElement !== priTabs) priTabs.insertBefore(bizBtn, priTabs.firstChild);
      if (loanBtn.parentElement !== priTabs) priTabs.appendChild(loanBtn);
      if (moreBtn) moreBtn.style.display = 'none';
      secTabs.style.display = 'none';
    } else {
      const plannedBtn = document.getElementById('tabBtnPlanned');
      const goalsBtn = document.getElementById('tabBtnGoals');
      if (bizBtn.parentElement !== secTabs) secTabs.insertBefore(bizBtn, goalsBtn || null);
      if (loanBtn.parentElement !== secTabs) secTabs.insertBefore(loanBtn, goalsBtn || null);
      if (plannedBtn && bizBtn.previousElementSibling !== plannedBtn && secTabs.contains(plannedBtn)) {
        secTabs.insertBefore(bizBtn, plannedBtn.nextSibling);
        secTabs.insertBefore(loanBtn, bizBtn.nextSibling);
      }
      if (moreBtn) moreBtn.style.display = 'inline-flex';
    }
    if (pkg === 'business' && expBtn && expBtn.classList.contains('active') && bizVisible && !window._chpaTabInitialized) {
      window._chpaTabInitialized = true;
      showTab('chpa', bizBtn);
    } else if (pkg !== 'business') {
      window._chpaTabInitialized = false;
      const chpaPane = document.getElementById('tab-chpa');
      if (!bizVisible && chpaPane && chpaPane.style.display === 'block' && expBtn) {
        showTab('expense', expBtn);
      }
    }
  }

  setDisp('tabBtnCredits', creditsVisible, 'inline-flex');
  setDisp('tabBtnPlanned', allowed.planningEnabled, 'inline-flex');
  setDisp('tabBtnBusiness', bizVisible, 'inline-flex');
  setDisp('tabBtnGoals', allowed.goalsEnabled, 'inline-flex');
  setDisp('tabBtnFixed', allowed.fixedEnabled, 'inline-flex');

  setDisp('creditsListSection', creditsVisible, 'block');
  setDisp('plannedListSection', allowed.planningEnabled, 'block');
  setDisp('incIsChpaWrap', bizVisible, 'block');
  if (!bizVisible) {
    const isChpaEl = document.getElementById('incIsChpa');
    if (isChpaEl) isChpaEl.checked = false;
  }

  const txBizOpt = document.getElementById('txFilterBizOpt');
  if (txBizOpt) {
    txBizOpt.disabled = !bizVisible;
    txBizOpt.hidden = !bizVisible;
  }

  setDisp('subtabBtnPlanning', allowed.planningEnabled, 'block');
  setDisp('cfgCreditsRow', allowed.creditsEnabled, 'flex');
  setDisp('cfgBusinessRow', allowed.businessEnabled, 'flex');
  setDisp('cfgPlanningRow', allowed.planningEnabled, 'flex');
  setDisp('cfgCreditLabelWrap', creditsVisible, 'grid');
  setDisp('cfgBusinessCard', bizVisible, 'block');

  const cfgCredChk = document.getElementById('cfgCreditsEnabled');
  const cfgBizChk = document.getElementById('cfgBusinessEnabled');
  const cfgPlanChk = document.getElementById('cfgPlanEnabled');
  if (cfgCredChk) cfgCredChk.disabled = !allowed.creditsEnabled;
  if (cfgBizChk) cfgBizChk.disabled = !allowed.businessEnabled;
  if (cfgPlanChk) cfgPlanChk.disabled = !allowed.planningEnabled;

  const pkgBanner = document.getElementById('cfgPackageBanner');
  if (pkgBanner) {
    if (saasState.saasMode) {
      pkgBanner.style.display = 'block';
      pkgBanner.innerHTML = pkg === 'full'
        ? `Tu paquete activo es <strong>${escHtml(pkgInfo.label)}</strong>: tienes todos los módulos personales y de negocio habilitados.`
        : `Tu paquete activo es <strong>${escHtml(pkgInfo.label)}</strong>. ${pkg === 'personal' ? 'El módulo de Negocio/Ventas está reservado para Pack Negocio o Suite Completa.' : 'Los módulos personales (Cashea, Metas y Compromisos del hogar) están ocultos para enfocarte en tu negocio.'} <a href="#" onclick="event.preventDefault(); openBotAndPlanTab();" style="font-weight:700; color:var(--accent);">Cambiar paquete →</a>`;
    } else {
      pkgBanner.style.display = 'none';
    }
  }
}

function getStoredToken() {
  return localStorage.getItem(SESSION_STORAGE_KEY) || '';
}

async function fetchWithWakeRetry(url, fetchOpts, allowRetry = false) {
  try {
    return await fetch(url, fetchOpts);
  } catch (err) {
    const isNetErr = err && err.name !== 'AbortError';
    if (allowRetry && isNetErr) {
      await new Promise(r => setTimeout(r, 1500));
      return fetch(url, fetchOpts);
    }
    throw err;
  }
}

async function api(url, method = 'GET', body = null) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const pin = getStoredPin();
  if (pin) headers['x-dashboard-pin'] = pin;
  const tok = getStoredToken();
  if (tok) headers['Authorization'] = `Bearer ${tok}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const canRetry = method === 'GET' || url === '/api/auth/login';
  let res;
  try {
    res = await fetchWithWakeRetry(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null,
      signal: controller.signal
    }, canRetry);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const e = new Error('El servidor tardó demasiado en responder. Intenta de nuevo.');
      e.isNetworkError = true;
      throw e;
    }
    if (err && (err.name === 'TypeError' || String(err.message || '').toLowerCase().includes('fetch'))) {
      const e = new Error('Sin conexión o el servidor está despertando. Espera unos segundos e intenta otra vez.');
      e.isNetworkError = true;
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const data = await res.json();
  if (res.status === 401) {
    if (saasState.saasMode) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      showSaasAuthOverlay(data.error || 'Inicia sesión para continuar.');
      throw new Error(data.error || 'Sesión requerida');
    }
    localStorage.removeItem(PIN_STORAGE_KEY);
    showPinOverlay(data.error || 'Ingresa tu PIN para continuar.');
    throw new Error(data.error || 'PIN requerido');
  }
  if (!res.ok) throw new Error(data.error || 'Error en la operación');
  return data;
}

function toggleOperateMoreTabs(forceOpen) {
  const sec = document.getElementById('operateSecondaryTabs');
  const btn = document.getElementById('btnToggleMoreOperate');
  if (!sec) return;
  const open = forceOpen !== undefined ? Boolean(forceOpen) : sec.style.display === 'none';
  sec.style.display = open ? 'flex' : 'none';
  if (btn) btn.textContent = open ? 'Menos ▴' : 'Más ▾';
}

function showTab(name, btn) {
  document.querySelectorAll('.tab-pane').forEach(p => { p.style.display = 'none'; });
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  const pane = document.getElementById('tab-' + name);
  if (pane) pane.style.display = 'block';
  if (btn) btn.classList.add('active');
  const inSecondary = Boolean(btn && btn.closest && btn.closest('#operateSecondaryTabs'));
  if (getActivePackageType() === 'business') {
    toggleOperateMoreTabs(false);
  } else {
    toggleOperateMoreTabs(inSecondary);
  }
  if (name === 'chpa' && currentData) {
    renderBusinessInventoryUI(currentData);
    updateChpaPreview();
  }
}

function showConfigSubtab(name, btn) {
  document.querySelectorAll('.cfg-subpane').forEach(p => { p.style.display = 'none'; });
  document.querySelectorAll('#view-config .subtab-btn').forEach(b => b.classList.remove('active'));
  const pane = document.getElementById('cfg-sub-' + name);
  if (pane) pane.style.display = 'block';
  if (btn) btn.classList.add('active');
}

function showAdminTab(name, btn) {
  document.querySelectorAll('.adm-pane').forEach(p => { p.style.display = 'none'; });
  document.querySelectorAll('#adminSubtabs .subtab-btn').forEach(b => b.classList.remove('active'));
  const pane = document.getElementById('adm-tab-' + name);
  if (pane) pane.style.display = 'block';
  if (btn) btn.classList.add('active');
  if (name === 'audit') {
    loadAdminTelegramStatus();
  }
}

function cfgEnablePlanningNow() {
  document.getElementById('cfgPlanEnabled').checked = true;
  cfgSavePlanning();
}

function populateSelectors(accounts, categoriesList = CATEGORIES, paySchedule = [], planningConfig = {}) {
  const accSelectors = ['adjAccount', 'expAccount', 'incAccount', 'trfFromAccount', 'trfToAccount', 'casAccount', 'chpaAccount', 'loanAccount', 'fixedPayAccount'];
  for (const id of accSelectors) {
    const el = document.getElementById(id);
    if (!el) continue;
    const prev = el.value;
    let html = accounts.map(a => `<option value="${escHtml(a.id)}">${escHtml(a.name)} (${escHtml(a.currency)})</option>`).join('');
    if (id === 'loanAccount') {
      const dirEl = document.getElementById('loanDirection');
      if (dirEl && dirEl.value === 'payable') {
        html = '<option value="">Sin mover cuenta (solo anotar deuda)</option>' + html;
      }
    }
    el.innerHTML = html;
    if (prev && (accounts.some(a => a.id === prev) || (id === 'loanAccount' && prev === ''))) {
      el.value = prev;
    } else if (id === 'trfToAccount' && accounts.length > 1) {
      el.value = accounts[1].id;
    }
  }
  const cats = Array.isArray(categoriesList) && categoriesList.length > 0 ? categoriesList : CATEGORIES;
  ['expCategory', 'casCategory', 'planCategory', 'fixedCategory'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = cats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
    if (prev && cats.includes(prev)) el.value = prev;
  });
  const schEl = document.getElementById('incSchedule');
  if (schEl) {
    const prev = schEl.value;
    const resLabel = planningConfig.reserveLabel || 'Apartado';
    schEl.innerHTML = '<option value="">Sin reparto automático</option>' +
      (paySchedule || []).map(s => {
        const resAmt = s.reserveUsd !== undefined ? s.reserveUsd : (s.houseContributionUsd || 0);
        return `<option value="${escHtml(s.id)}">${escHtml(s.label)} ($${fmtNum(s.expectedUsd)} → aparta $${fmtNum(resAmt)} ${escHtml(resLabel)})</option>`;
      }).join('');
    if (prev) schEl.value = prev;
  }
}

function calcPagoMovilPreviewFeeBs(baseBs, pmCfg, customFeeRaw) {
  if (customFeeRaw !== undefined && customFeeRaw !== null && String(customFeeRaw).trim() !== '') {
    const parsed = parseMoneyInput(customFeeRaw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.round((parsed + Number.EPSILON) * 100) / 100;
  }
  const pct = Number((pmCfg && pmCfg.ratePct) !== undefined ? pmCfg.ratePct : 0.3);
  const minBs = Number((pmCfg && pmCfg.minFeeBs) !== undefined ? pmCfg.minFeeBs : 14);
  const pctFee = Math.round((((baseBs * pct) / 100) + Number.EPSILON) * 100) / 100;
  return Math.round((Math.max(pctFee, minBs) + Number.EPSILON) * 100) / 100;
}

function updateConversionPreview() {
  if (!currentData) return;
  const bcvRate = currentData.summary.bcvRate || 0;
  const parallelRate = currentData.summary.parallelRate || 0;
  const rateTypeEl = document.getElementById('expRateType');
  const rateType = (rateTypeEl && parallelRate > 0) ? rateTypeEl.value : 'bcv';
  const activeRate = rateType === 'parallel' ? parallelRate : bcvRate;
  const rateLabel = rateType === 'parallel' ? 'Paralela' : 'BCV';

  const amount = parseMoneyInput(document.getElementById('expAmount').value);
  const currency = document.getElementById('expCurrency').value;
  const accId = document.getElementById('expAccount').value;
  const acc = currentData.summary.accounts.find(a => a.id === accId);
  const el = document.getElementById('expPreview');
  const pmWrap = document.getElementById('expPagoMovilWrap');
  const pmCheck = document.getElementById('expIsPagoMovil');
  const pmLabel = document.getElementById('expPagoMovilLabel');
  const customFeeWrap = document.getElementById('expCustomFeeWrap');
  const customFeeInput = document.getElementById('expCustomFee');
  const pmCfg = currentData.summary.pagoMovilConfig || { ratePct: 0.3, minFeeBs: 14, sameBankFree: false };

  const showPm = Boolean(acc && acc.currency === 'Bs');
  if (pmWrap) pmWrap.style.display = showPm ? 'block' : 'none';
  if (!showPm && pmCheck) pmCheck.checked = false;
  if (pmLabel) {
    pmLabel.textContent = `Es Pago Móvil (comisión BCV ${fmtNum(pmCfg.ratePct)}%, mín. ${fmtNum(pmCfg.minFeeBs)} Bs)`;
  }
  const isPm = Boolean(showPm && pmCheck && pmCheck.checked);
  if (customFeeWrap) customFeeWrap.style.display = isPm ? 'flex' : 'none';

  if (!amount || amount <= 0 || !acc) { el.textContent = ''; return; }

  let baseAccountAmount = amount;
  let baseLine = '';
  if (currency === 'USD' && acc.currency === 'Bs') {
    if (activeRate <= 0) {
      el.textContent = `Define la tasa ${rateLabel} primero para convertir $ a Bs.`;
      return;
    }
    baseAccountAmount = Math.round(((amount * activeRate) + Number.EPSILON) * 100) / 100;
    const parInfo = parallelRate > 0 && rateType === 'bcv' ? ` (≈ $${fmtNum(baseAccountAmount / parallelRate)} paral.)` : '';
    baseLine = `Al cambio ${rateLabel} (${fmtNum(activeRate)}): se descontarán ${fmtNum(baseAccountAmount)} Bs de ${acc.name}${parInfo}.`;
  } else if (currency === 'Bs' && acc.currency === 'USD') {
    el.textContent = activeRate > 0
      ? `Al cambio ${rateLabel} (${fmtNum(activeRate)}): equivale a $${fmtNum(amount / activeRate)} de ${acc.name}.`
      : `Define la tasa ${rateLabel} primero para convertir Bs a $.`;
    return;
  } else {
    baseLine = `Pago directo: ${fmtNum(amount)} ${acc.currency} en ${acc.name}.`;
  }

  if (isPm && acc.currency === 'Bs') {
    const feeBs = calcPagoMovilPreviewFeeBs(baseAccountAmount, pmCfg, customFeeInput ? customFeeInput.value : '');
    const totalBs = Math.round(((baseAccountAmount + feeBs) + Number.EPSILON) * 100) / 100;
    el.textContent = `${baseLine} + Comisión Pago Móvil: ${fmtNum(feeBs)} Bs (Comisiones Bancarias) → Total: ${fmtNum(totalBs)} Bs.`;
    return;
  }
  el.textContent = baseLine;
}

function updateTransferPreview() {
  if (!currentData) return;
  const fromEl = document.getElementById('trfFromAccount');
  const toEl = document.getElementById('trfToAccount');
  const curEl = document.getElementById('trfCurrency');
  const amtEl = document.getElementById('trfAmount');
  const rateSel = document.getElementById('trfRateType');
  const customWrap = document.getElementById('trfCustomRateWrap');
  const customInput = document.getElementById('trfCustomRate');
  const rateTypeWrap = document.getElementById('trfRateTypeWrap');
  const previewEl = document.getElementById('trfPreview');
  if (!fromEl || !toEl || !previewEl) return;

  const accounts = (currentData.summary && currentData.summary.accounts) || [];
  const fromAcc = accounts.find(a => a.id === fromEl.value);
  const toAcc = accounts.find(a => a.id === toEl.value);
  if (!fromAcc || !toAcc) { previewEl.textContent = ''; return; }
  if (fromAcc.id === toAcc.id) {
    previewEl.className = 'full bad';
    previewEl.textContent = 'Selecciona dos cuentas distintas para transferir.';
    return;
  }
  const sameCurrency = fromAcc.currency === toAcc.currency;
  if (rateTypeWrap) rateTypeWrap.style.display = sameCurrency ? 'none' : 'block';
  const rateMode = rateSel ? rateSel.value : 'bcv';
  if (customWrap) customWrap.style.display = (!sameCurrency && rateMode === 'custom') ? 'block' : 'none';

  const amount = parseMoneyInput(amtEl ? amtEl.value : '');
  if (!amount || amount <= 0) {
    previewEl.className = 'full subtitle';
    previewEl.textContent = sameCurrency
      ? `Traspaso directo en ${fromAcc.currency} de ${fromAcc.name} a ${toAcc.name}.`
      : `Conversión ${fromAcc.currency} → ${toAcc.currency}. Escribe el monto para previsualizar.`;
    return;
  }

  const inputCur = curEl ? curEl.value : fromAcc.currency;
  const bcvRate = currentData.summary.bcvRate || 0;
  const parRate = currentData.summary.parallelRate || 0;
  let activeRate = bcvRate;
  let rateLabel = 'BCV';
  if (rateMode === 'parallel') {
    activeRate = parRate;
    rateLabel = 'Paralela';
  } else if (rateMode === 'custom') {
    activeRate = parseMoneyInput(customInput ? customInput.value : '') || 0;
    rateLabel = 'Manual';
  }

  if (sameCurrency) {
    if (inputCur !== fromAcc.currency) {
      if (activeRate <= 0) {
        previewEl.className = 'full warn';
        previewEl.textContent = `Define una tasa ${rateLabel} para convertir ${inputCur} a ${fromAcc.currency}.`;
        return;
      }
    }
    const moved = inputCur === fromAcc.currency
      ? amount
      : (inputCur === 'USD' ? amount * activeRate : amount / activeRate);
    previewEl.className = 'full ok';
    previewEl.textContent = `Saldrán ${fmtNum(moved)} ${fromAcc.currency} de ${fromAcc.name} y entrarán ${fmtNum(moved)} ${toAcc.currency} a ${toAcc.name}.`;
    return;
  }

  if (activeRate <= 0) {
    previewEl.className = 'full warn';
    previewEl.textContent = `Define la tasa ${rateLabel} para calcular el cambio entre ${fromAcc.currency} y ${toAcc.currency}.`;
    return;
  }

  const usdAmt = inputCur === 'USD' ? amount : (amount / activeRate);
  const bsAmt = inputCur === 'Bs' ? amount : (amount * activeRate);
  const outAmt = fromAcc.currency === 'USD' ? usdAmt : bsAmt;
  const inAmt = toAcc.currency === 'USD' ? usdAmt : bsAmt;
  previewEl.className = 'full ok';
  previewEl.textContent = `Tasa ${rateLabel} (${fmtNum(activeRate)}): salen ${fmtNum(outAmt)} ${fromAcc.currency} de ${fromAcc.name} → entran ${fmtNum(inAmt)} ${toAcc.currency} en ${toAcc.name}.`;
}

function submitTransfer() {
  const rateMode = document.getElementById('trfRateType').value;
  runAction('/api/accounts/transfer', {
    fromAccountId: document.getElementById('trfFromAccount').value,
    toAccountId: document.getElementById('trfToAccount').value,
    inputCurrency: document.getElementById('trfCurrency').value,
    amount: document.getElementById('trfAmount').value,
    rateType: rateMode === 'custom' ? 'bcv' : rateMode,
    customRate: rateMode === 'custom' ? document.getElementById('trfCustomRate').value : null,
    description: document.getElementById('trfDesc').value,
    date: document.getElementById('trfDate').value || undefined
  }, 'Traspaso entre cuentas registrado.', ['trfAmount', 'trfDesc', 'trfCustomRate']);
}

function calcMonthlyPace(goal) {
  if (!goal.deadline) return '';
  const remaining = Math.max(0, Number(goal.targetUsd) - Number(goal.savedUsd || 0));
  if (remaining <= 0) return 'Meta alcanzada';
  const nowMs = Date.now() - 4 * 3600 * 1000;
  const endMs = new Date(`${goal.deadline}T00:00:00Z`).getTime();
  const monthsLeft = Math.max(1, (endMs - nowMs) / (1000 * 60 * 60 * 24 * 30.4375));
  const perMonth = remaining / monthsLeft;
  return `Ritmo sugerido: ~$${fmtNum(perMonth)} / mes`;
}

function renderTransactionsOnly() {
  if (!currentData) return;
  const state = currentData.state;
  const filterType = document.getElementById('txFilterType').value;
  const search = (document.getElementById('txFilterText').value || '').toLowerCase().trim();

  const reversible = new Set([
    'expense', 'income', 'chpa_income', 'chpa_investment',
    'reconcile_loss', 'reconcile_gain', 'balance_adjustment',
    'cashea_payment', 'transfer_out', 'transfer_in'
  ]);

  const filtered = (state.transactions || []).filter(t => {
    if (filterType === 'income' && t.type !== 'income' && t.type !== 'chpa_income') return false;
    if (filterType === 'expense' && t.type !== 'expense') return false;
    if (filterType === 'transfer' && t.type !== 'transfer_out' && t.type !== 'transfer_in') return false;
    if (filterType === 'chpa' && t.type !== 'chpa_income' && t.type !== 'chpa_investment' && t.type !== 'business_credit_sale') return false;
    if (filterType === 'loan' && !['loan_given', 'loan_repayment', 'loan_received', 'loan_debt_paid', 'business_credit_sale'].includes(t.type)) return false;
    if (search) {
      const hay = `${t.date} ${formatDateVE(t.date)} ${t.description} ${t.category} ${t.accountName}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  document.getElementById('txTable').innerHTML = filtered.length === 0
    ? '<div class="subtitle" style="padding:10px 2px;">Sin movimientos que coincidan.</div>'
    : `<div class="tx-feed">${
        filtered.slice(0, 50).map(t => {
          const timeStr = formatTimeVE(t.createdAt);
          const parHint = t.amountUsdParallel > 0 && t.currency === 'Bs'
            ? ` · $${fmtNum(t.amountUsd)} BCV / $${fmtNum(t.amountUsdParallel)} Par.`
            : '';
          const isTransfer = t.type === 'transfer_out' || t.type === 'transfer_in';
          const isPositive = t.amountAccount >= 0;
          const badgeCls = isTransfer ? 'transfer' : (isPositive ? 'in' : 'out');
          const badgeSym = isTransfer ? '⇄' : (isPositive ? '+' : '−');
          const amtCls = isTransfer ? 'tx-transfer-amt' : (isPositive ? 'ok' : 'bad');
          return `
            <div class="tx-row">
              <div class="tx-badge ${badgeCls}" aria-hidden="true">${badgeSym}</div>
              <div class="tx-main">
                <div class="tx-desc">${escHtml(t.description)}</div>
                <div class="tx-meta">
                  <span class="tx-cat-pill">${escHtml(t.category)}</span>
                  <span>${escHtml(t.accountName)}</span>
                  <span>· ${formatDateVE(t.date)}${timeStr ? ` ${escHtml(timeStr)}` : ''}${escHtml(parHint)}</span>
                </div>
              </div>
              <div class="tx-right">
                <div class="tx-amt ${amtCls}">${isPositive ? '+' : ''}${fmtNum(t.amountAccount)} ${escHtml(t.currency)}</div>
                ${reversible.has(t.type) ? `<button type="button" class="small secondary tx-void-btn" title="Anular y revertir saldo" onclick="deleteTx('${escHtml(t.id)}')">Anular</button>` : ''}
              </div>
            </div>
          `;
        }).join('')
      }</div>`;
}

function renderAccountsMarkup(summary) {
  return (summary.accounts || []).map(a => {
    let eqText = `≈ $${fmtNum(a.equivalentUsd)}`;
    if (a.currency === 'Bs' && summary.bcvRate <= 0) {
      eqText = '<span class="warn">Sin tasa BCV</span>';
    } else if (a.currency === 'Bs' && summary.parallelRate > 0 && a.equivalentUsdParallel > 0) {
      eqText = `≈ $${fmtNum(a.equivalentUsd)} BCV · ~$${fmtNum(a.equivalentUsdParallel)} paral.`;
    }
    const curBadge = a.currency === 'USD' ? 'usd' : 'bs';
    return `
      <div class="account-card">
        <div class="account-card-left">
          <div class="account-cur-dot ${curBadge}">${escHtml(a.currency === 'USD' ? '$' : 'Bs')}</div>
          <div>
            <strong>${escHtml(a.name)}</strong>
            <div style="font-size:0.75rem; color:var(--muted);">${escHtml(a.currency === 'USD' ? 'Dólares' : 'Bolívares')}</div>
          </div>
        </div>
        <div style="text-align:right;">
          <div class="num" style="font-size:0.98rem;"><strong>${fmtNum(a.balance)} ${escHtml(a.currency)}</strong></div>
          <div style="font-size:0.75rem; color:var(--muted);">${eqText}</div>
        </div>
      </div>
    `;
  }).join('');
}

function getOfflineCacheKey() {
  const uid = (saasState && saasState.user && saasState.user.id)
    ? saasState.user.id
    : (localStorage.getItem('fin_last_user_id') || 'local');
  return `fin_offline_snapshot_${uid}`;
}

function saveOfflineSnapshot(data) {
  try {
    if (!data || !data.state || !data.summary) return;
    if (saasState && saasState.user && saasState.user.id) {
      localStorage.setItem('fin_last_user_id', saasState.user.id);
    }
    localStorage.setItem(getOfflineCacheKey(), JSON.stringify({
      savedAt: new Date().toISOString(),
      saasMode: Boolean(saasState.saasMode),
      user: saasState.user || null,
      data
    }));
  } catch (_) {}
}

function loadOfflineSnapshot() {
  try {
    const raw = localStorage.getItem(getOfflineCacheKey());
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

let isOfflineReadOnly = false;
function render(data, opts = {}) {
  currentData = data;
  isOfflineReadOnly = Boolean(opts.offlinePreview);
  if (data.user) saasState.user = data.user;
  if (data.isAdmin !== undefined) saasState.isAdmin = Boolean(data.isAdmin);
  if (data.billingInfo) saasState.billingInfo = data.billingInfo;

  const offEl = document.getElementById('offlineBanner');
  if (offEl) {
    if (isOfflineReadOnly) {
      offEl.style.display = 'flex';
      offEl.style.justifyContent = 'space-between';
      offEl.style.alignItems = 'center';
      offEl.style.gap = '10px';
      const whenTxt = opts.savedAt ? formatDateTimeVE(opts.savedAt) : 'hace un momento';
      offEl.innerHTML = `<span>Sin conexión — viendo respaldo (${escHtml(whenTxt)}). Puedes anotar Gasto, Ingreso o Traspaso y se subirán al reconectar.</span><button type="button" class="small" onclick="location.reload()">Reintentar</button>`;
    } else {
      offEl.style.display = 'none';
      saveOfflineSnapshot(data);
    }
  }
  renderOfflineQueueBanner();

  if (saasState.saasMode) renderSaasUserUi();
  const { state, summary } = data;
  const planning = summary.planningConfig || { enabled: false, reserveLabel: 'Apartado' };
  const modules = summary.modulesConfig || { creditsEnabled: true, creditLabel: 'Créditos / Cashea', businessEnabled: true };
  populateSelectors(summary.accounts, summary.categories, summary.paySchedule, planning);

  document.getElementById('incScheduleWrap').style.display = planning.enabled ? 'block' : 'none';
  if (!planning.enabled) document.getElementById('incSchedule').value = '';

  applyPackageUiVisibility(data);
  document.getElementById('tabBtnCredits').textContent = modules.creditLabel;
  document.getElementById('kpiCreditsLabel').textContent = `Obligaciones (${modules.creditLabel})`;
  document.getElementById('creditsSectionTitle').textContent = `Obligaciones Pendientes (${modules.creditLabel})`;

  const pill = document.getElementById('topBcvPill');
  if (pill) {
    pill.textContent = summary.bcvRate > 0 ? `BCV: ${fmtNum(summary.bcvRate)} Bs ▾` : 'Definir BCV ▾';
  }
  document.getElementById('bcvDisplay').textContent = summary.bcvRate > 0 ? `${fmtNum(summary.bcvRate)} Bs/$` : 'Sin definir';
  document.getElementById('bcvDateDisplay').textContent = summary.bcvUpdatedAt
    ? `Actualizada: ${formatDateTimeVE(summary.bcvUpdatedAt)}`
    : 'Sin fecha de actualización';
  document.getElementById('parallelDisplay').textContent = summary.parallelRate > 0
    ? `${fmtNum(summary.parallelRate)} Bs/$`
    : 'Desactivada';

  const showRateSel = summary.parallelRate > 0 ? 'block' : 'none';
  document.getElementById('expRateWrap').style.display = showRateSel;
  document.getElementById('incRateWrap').style.display = showRateSel;
  if (summary.parallelRate <= 0) {
    document.getElementById('expRateType').value = 'bcv';
    document.getElementById('incRateType').value = 'bcv';
  }

  const freeEl = document.getElementById('kpiRealFree');
  freeEl.textContent = `$${fmtNum(summary.realAvailableUsd)}`;
  freeEl.className = 'kpi-val hero-balance ' + (summary.realAvailableUsd > 0 ? 'ok' : ((summary.commitmentShortfallUsd || 0) > 0 ? 'warn' : ''));
  const freeSubEl = document.getElementById('kpiRealFreeSub');
  if (freeSubEl) {
    if ((summary.commitmentShortfallUsd || 0) > 0) {
      freeSubEl.textContent = `Faltan $${fmtNum(summary.commitmentShortfallUsd)} para cubrir compromisos y metas`;
      freeSubEl.style.color = '#fbbf24';
    } else {
      freeSubEl.textContent = getActivePackageType() === 'business'
        ? 'Liquidez operativa disponible en tus cuentas del negocio'
        : 'Liquidez disponible tras obligaciones y reservas';
      freeSubEl.style.color = '';
    }
  }
  const opBalEl = document.getElementById('operateBalanceVal');
  if (opBalEl) {
    opBalEl.textContent = `$${fmtNum(summary.realAvailableUsd)}`;
    opBalEl.className = summary.realAvailableUsd > 0 ? 'ok' : ((summary.commitmentShortfallUsd || 0) > 0 ? 'warn' : '');
  }

  document.getElementById('kpiLiquid').textContent = `$${fmtNum(summary.totalLiquidUsdEquivalent)}`;
  const parLiq = summary.parallelRate > 0 && summary.totalLiquidUsdParallelEquivalent > 0
    ? ` · ~$${fmtNum(summary.totalLiquidUsdParallelEquivalent)} paral.`
    : '';
  document.getElementById('kpiLiquidSub').textContent = `$${fmtNum(summary.totalUsdCash)} efectivo · ${fmtNum(summary.totalBs)} Bs${parLiq}`;

  document.getElementById('kpiCashea').textContent = `$${fmtNum(summary.casheaPendingUsd)}`;
  document.getElementById('kpiCasheaSub').textContent = `${summary.pendingInstallments.length} cuota(s) · ${fmtNum(summary.casheaPendingBs)} Bs`;

  document.getElementById('kpiCommitted').textContent = `$${fmtNum(summary.plannedPendingUsd + summary.houseReservedUsd + summary.goalsSavedUsd)}`;
  document.getElementById('kpiCommittedLabel').textContent = planning.enabled
    ? `Fondo de reserva (${planning.reserveLabel}) y metas`
    : 'Fondo de reserva y metas';
  document.getElementById('kpiCommittedSub').textContent = planning.enabled
    ? `Comp.: $${fmtNum(summary.plannedPendingUsd)} · ${planning.reserveLabel}: $${fmtNum(summary.houseReservedUsd)} · Metas: $${fmtNum(summary.goalsSavedUsd)}`
    : `Compromisos: $${fmtNum(summary.plannedPendingUsd)} · Metas: $${fmtNum(summary.goalsSavedUsd)}`;

  document.getElementById('kpiReceivables').textContent = `$${fmtNum(summary.receivablesUsd)}`;
  const biz = summary.businessConfig || { name: 'Emprendimiento', unitLabel: 'unidades' };
  const pkgNow = getActivePackageType();
  const bizAllowedNow = (getPackageInfoClient(pkgNow).allowedModules || {}).businessEnabled !== false && (!summary.modulesConfig || summary.modulesConfig.businessEnabled !== false);
  document.getElementById('headerBizName').textContent = bizAllowedNow ? biz.name : 'Billetera Personal';
  document.getElementById('kpiBizLabel').textContent = bizAllowedNow
    ? `Cuentas por cobrar & ${biz.name}`
    : 'Cuentas por cobrar (Préstamos)';
  document.getElementById('tabBtnBusiness').textContent = biz.name === 'Emprendimiento'
    ? 'Negocio'
    : biz.name;
  document.getElementById('incIsChpaLabel').textContent = `Es retorno de ${biz.name} (descuenta capital pendiente antes de contar ganancia)`;
  document.getElementById('txFilterBizOpt').textContent = biz.name;
  if (document.activeElement !== document.getElementById('bizNameInput')) {
    document.getElementById('bizNameInput').value = biz.name;
  }
  if (document.activeElement !== document.getElementById('bizUnitInput')) {
    document.getElementById('bizUnitInput').value = biz.unitLabel;
  }
  const paySub = (summary.payablesUsd || 0) > 0 ? ` · Debo: $${fmtNum(summary.payablesUsd)}` : '';
  if (bizAllowedNow) {
    const prodCount = Array.isArray(summary.products) ? summary.products.length : 0;
    const prodLabel = prodCount > 0 ? `${prodCount} art.` : `Stock: ${summary.chpa.stockUnits}`;
    const lowBadge = (summary.lowStockCount || 0) > 0 ? ` · ⚠️ ${summary.lowStockCount} bajo` : '';
    document.getElementById('kpiChpaSub').textContent = `Cap: $${fmtNum(summary.chpa.capitalInvestedPendingUsd)} · Gan: $${fmtNum(summary.chpa.netProfitUsd)} · ${prodLabel}${lowBadge}${paySub}`;
  } else {
    const recCnt = (summary.openReceivables || []).length;
    document.getElementById('kpiChpaSub').textContent = `${recCnt} préstamo(s) activo(s)${paySub}`;
  }
  renderBusinessInventoryUI(data);
  toggleChpaMode();
  toggleLoanDirectionUI();
  renderRemindersAndPrefs(summary);

  const accHtml = renderAccountsMarkup(summary);
  document.getElementById('accountsList').innerHTML = accHtml;
  document.getElementById('homeAccountsPreview').innerHTML = accHtml;

  document.getElementById('casheaTable').innerHTML = summary.pendingInstallments.length === 0
    ? '<div class="subtitle">Sin cuotas pendientes.</div>'
    : `<table><tr><th>Compra</th><th>Vence</th><th>Monto</th><th></th></tr>${
        summary.pendingInstallments.map(q => `
          <tr>
            <td><span class="subtitle">[${escHtml(q.provider || 'Cashea')}]</span> ${escHtml(q.debtDescription)} (#${q.number})</td>
            <td>${formatDateVE(q.dueDate)}</td>
            <td>$${fmtNum(q.amountUsd)}</td>
            <td><button class="small" onclick="openCasheaPayModal('${escHtml(q.debtId)}','${escHtml(q.installmentId)}')">Pagar</button></td>
          </tr>
        `).join('')
      }</table>`;

  document.getElementById('plannedTable').innerHTML = summary.pendingPlannedExpenses.length === 0
    ? '<div class="subtitle">Sin compromisos pendientes por ejecutar.</div>'
    : `<table><tr><th>Fecha</th><th>Concepto</th><th>Categoría</th><th>Estimado</th></tr>${
        summary.pendingPlannedExpenses.map(p => `
          <tr><td>${formatDateVE(p.createdAt)}</td><td>${escHtml(p.description)}</td><td>${escHtml(p.category)}</td><td>$${fmtNum(p.estimatedUsd)}</td></tr>
        `).join('')
      }</table>`;

  document.getElementById('loansTable').innerHTML = summary.openLoans.length === 0
    ? '<div class="subtitle">Sin préstamos, fiados ni deudas abiertas.</div>'
    : `<table><tr><th>Tipo</th><th>Persona</th><th>Pendiente</th><th></th></tr>${
        summary.openLoans.map(l => {
          const isPayable = l.direction === 'payable';
          const isBizCredit = l.kind === 'business_credit';
          const badge = isPayable ? 'Yo debo' : (isBizCredit ? 'Fiado' : 'Me deben');
          const badgeCls = isPayable ? 'bad' : 'warn';
          const dueTxt = l.dueDate ? ` · Vence ${formatDateVE(l.dueDate)}` : '';
          const noteTxt = l.note ? ` · ${escHtml(l.note)}` : '';
          return `
          <tr>
            <td><span class="badge-pill ${badgeCls}">${badge}</span></td>
            <td><strong>${escHtml(l.personName)}</strong><div class="subtitle">${formatDateVE(l.date)}${dueTxt}${noteTxt}</div></td>
            <td>${fmtNum(l.remainingAccount)} ${escHtml(l.currency)}</td>
            <td style="white-space:nowrap;">
              <div style="display:flex; gap:4px; justify-content:flex-end; flex-wrap:wrap;">
                ${!isPayable ? `<button type="button" class="small secondary" onclick="sendLoanWhatsApp('${escHtml(l.id)}')" title="Enviar recordatorio de cobro por WhatsApp">📲 Cobrar</button>` : ''}
                <button class="small" onclick="repayLoan('${escHtml(l.id)}', '${escHtml(l.currency)}', ${l.remainingAccount}, '${escHtml(l.direction || 'receivable')}', ${isBizCredit ? 'true' : 'false'}, '${escHtml(l.personName)}')">${isPayable ? 'Pagar' : 'Cobrar'}</button>
              </div>
            </td>
          </tr>
        `;
        }).join('')
      }</table>`;

  document.getElementById('goalsList').innerHTML = (state.goals || []).length === 0
    ? '<div class="subtitle">Sin metas creadas.</div>'
    : (state.goals || []).map(g => {
        const pct = g.targetUsd > 0 ? Math.min(100, Math.round((g.savedUsd / g.targetUsd) * 100)) : 0;
        const pace = calcMonthlyPace(g);
        const metaLine = [
          g.createdAt ? `Inicio: ${formatDateVE(g.createdAt)}` : '',
          g.deadline ? `Meta: ${formatDateVE(g.deadline)}` : 'Sin fecha límite',
          pace
        ].filter(Boolean).join(' · ');
        return `
          <div class="account-row" style="align-items:flex-start;">
            <div style="flex:1;">
              <div><strong>${escHtml(g.name)}</strong> ($${fmtNum(g.savedUsd)} / $${fmtNum(g.targetUsd)} · ${pct}%)</div>
              <div class="subtitle" style="font-size:0.76rem;">${escHtml(metaLine)}</div>
              <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
            </div>
            <button class="small" onclick="contributeGoal('${escHtml(g.id)}')">+ Aportar</button>
          </div>
        `;
      }).join('');

  renderTransactionsOnly();
  renderFixedAndProjection(data);
  renderCharts(data.charts);
  renderConfigPanel(data);
  updateConversionPreview();
  updateTransferPreview();
  applyAllDomOrders();
}

function renderConfigPanel(data) {
  const { summary } = data;
  const planning = summary.planningConfig || { enabled: false, reserveLabel: 'Apartado' };
  const modules = summary.modulesConfig || { creditsEnabled: true, creditLabel: 'Créditos / Cashea', businessEnabled: true };
  const pmCfg = summary.pagoMovilConfig || { ratePct: 0.3, minFeeBs: 14, sameBankFree: false };

  const darkToggle = document.getElementById('cfgDarkModeToggle');
  if (darkToggle) darkToggle.checked = document.documentElement.getAttribute('data-theme') === 'dark';

  document.getElementById('cfgPlanEnabled').checked = Boolean(planning.enabled);
  if (document.activeElement !== document.getElementById('cfgReserveLabel')) {
    document.getElementById('cfgReserveLabel').value = planning.reserveLabel || 'Apartado';
  }
  document.getElementById('cfgPlanningExtra').style.display = planning.enabled ? 'block' : 'none';
  const hintEl = document.getElementById('cfgPlanDisabledHint');
  if (hintEl) hintEl.style.display = planning.enabled ? 'none' : 'flex';

  document.getElementById('cfgCreditsEnabled').checked = modules.creditsEnabled !== false;
  if (document.activeElement !== document.getElementById('cfgCreditLabel')) {
    document.getElementById('cfgCreditLabel').value = modules.creditLabel || 'Créditos / Cashea';
  }
  document.getElementById('cfgBusinessEnabled').checked = modules.businessEnabled !== false;

  const pmRateEl = document.getElementById('cfgPmRatePct');
  const pmMinEl = document.getElementById('cfgPmMinFeeBs');
  const pmSameEl = document.getElementById('cfgPmSameBankFree');
  if (pmRateEl && document.activeElement !== pmRateEl) pmRateEl.value = String(pmCfg.ratePct ?? 0.3);
  if (pmMinEl && document.activeElement !== pmMinEl) pmMinEl.value = String(pmCfg.minFeeBs ?? 14);
  if (pmSameEl) pmSameEl.checked = Boolean(pmCfg.sameBankFree);

  document.getElementById('cfgAccountsList').innerHTML = (summary.accounts || []).map(a => `
    <div class="account-row">
      <span><strong>${escHtml(a.name)}</strong> (${escHtml(a.currency)}) · ${fmtNum(a.balance)}</span>
      <div style="display:flex; gap:4px;">
        <button type="button" class="small secondary" onclick="cfgRenameAccount('${escHtml(a.id)}','${escHtml(a.name)}')">Renombrar</button>
        <button type="button" class="small secondary" onclick="cfgDeleteAccount('${escHtml(a.id)}')">✕</button>
      </div>
    </div>
  `).join('');

  const cats = summary.categories || [];
  const catTitleEl = document.getElementById('cfgCategoriesTitle');
  if (catTitleEl) {
    catTitleEl.textContent = `Categorías activas (${cats.length}) — ya aparecen en Gasto, Pendiente, Créditos y Fijos / Mes:`;
  }
  const catListEl = document.getElementById('cfgCategoriesList');
  catListEl.innerHTML = cats.map(c => {
    const isJustAdded = lastAddedCategory && c.toLowerCase() === lastAddedCategory.toLowerCase();
    return `
      <div class="cfg-cat-item${isJustAdded ? ' just-added' : ''}" data-cat="${escHtml(c)}">
        <span style="overflow:hidden; text-overflow:ellipsis;">${escHtml(c)}</span>
        <div style="display:flex; gap:4px; flex-shrink:0;">
          <button type="button" class="small secondary" onclick="cfgRenameCategory('${escHtml(c)}')">Renombrar</button>
          <button type="button" class="small secondary" onclick="cfgDeleteCategory('${escHtml(c)}')">✕</button>
        </div>
      </div>
    `;
  }).join('');
  if (lastAddedCategory) {
    const addedEl = catListEl.querySelector('.cfg-cat-item.just-added');
    if (addedEl) addedEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  document.getElementById('cfgScheduleList').innerHTML = (summary.paySchedule || []).length === 0
    ? '<div class="subtitle">Sin tramos configurados aún.</div>'
    : (summary.paySchedule || []).map(s => {
        const resAmt = s.reserveUsd !== undefined ? s.reserveUsd : (s.houseContributionUsd || 0);
        return `
          <div class="account-row">
            <span>${escHtml(s.label)} ($${fmtNum(s.expectedUsd)} → aparta $${fmtNum(resAmt)})</span>
            <button type="button" class="small secondary" onclick="cfgDeleteSchedule('${escHtml(s.id)}')">✕</button>
          </div>
        `;
      }).join('');
}

function getChartThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    axis: cs.getPropertyValue('--chart-axis').trim() || '#64748b',
    label: cs.getPropertyValue('--chart-label').trim() || '#0f172a',
    empty: cs.getPropertyValue('--chart-empty').trim() || '#e2e8f0'
  };
}

function renderCharts(charts) {
  if (!charts) return;
  const cTheme = getChartThemeColors();
  document.getElementById('chartsMonthLabel').textContent =
    `Semana: $${fmtNum(charts.weeklyTotalExpenseUsd || 0)} · Mes (${charts.currentMonth}): $${fmtNum(charts.totalMonthExpenseUsd)}`;

  const weekly = charts.weeklyExpenses || [];
  const weeklyEl = document.getElementById('chartWeeklyExpenses');
  if (weekly.length === 0) {
    weeklyEl.innerHTML = '<div class="subtitle">Sin datos de semana.</div>';
  } else {
    const hasWeekTx = (charts.weeklyTxCount || 0) > 0;
    const maxWeek = Math.max(...weekly.map(d => d.amountUsd), 1);
    const w = 320, h = 145, padB = 22, padT = 18;
    const barW = 28, gap = 14;
    const bars = weekly.map((d, idx) => {
      const barH = d.amountUsd > 0 ? Math.max(4, Math.round((d.amountUsd / maxWeek) * (h - padB - padT))) : 3;
      const x = 14 + idx * (barW + gap);
      const y = h - padB - barH;
      const fill = d.amountUsd > 0 ? '#8b5cf6' : cTheme.empty;
      return `
        <g>
          <title>${escHtml(d.dayLabel)} (${formatDateVE(d.date)}): $${fmtNum(d.amountUsd)}</title>
          <rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="3" fill="${fill}" />
          <text x="${x + barW / 2}" y="${h - 6}" text-anchor="middle" fill="${cTheme.axis}" font-size="9">${escHtml(d.dayLabel)}</text>
          ${d.amountUsd > 0 ? `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" fill="${cTheme.label}" font-size="8.5">$${Math.round(d.amountUsd)}</text>` : ''}
        </g>
      `;
    }).join('');
    const weekRange = `${formatDateVE(charts.weekStartDate)} – ${formatDateVE(charts.weekEndDate)}`;
    const weekSummary = hasWeekTx
      ? `${charts.weeklyTxCount} mov. (${weekRange}) · Ingresos: $${fmtNum(charts.weeklyTotalIncomeUsd || 0)} · Egresos: $${fmtNum(charts.weeklyTotalExpenseUsd || 0)}`
      : `Sin movimientos aún en esta semana (${weekRange}).`;
    weeklyEl.innerHTML = `
      <svg class="svg-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${bars}</svg>
      <div class="subtitle" style="font-size:0.75rem; margin-top:4px;">${escHtml(weekSummary)}</div>
    `;
  }

  const daily = charts.dailyExpenses || [];
  const dailyEl = document.getElementById('chartDailyExpenses');
  if (daily.length === 0) {
    dailyEl.innerHTML = '<div class="subtitle">Sin egresos registrados en este mes todavía.</div>';
  } else {
    const maxDay = Math.max(...daily.map(d => d.amountUsd), 1);
    const w = 320, h = 150, padB = 22, padT = 18;
    const barW = Math.max(10, Math.min(28, Math.floor((w - 20) / daily.length) - 4));
    const gap = Math.max(4, Math.floor((w - 20 - barW * daily.length) / Math.max(1, daily.length)));
    const bars = daily.map((d, idx) => {
      const barH = Math.max(4, Math.round((d.amountUsd / maxDay) * (h - padB - padT)));
      const x = 10 + idx * (barW + gap);
      const y = h - padB - barH;
      return `
        <g>
          <title>Día ${d.day}: $${fmtNum(d.amountUsd)}</title>
          <rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="3" fill="#0284c7" />
          <text x="${x + barW / 2}" y="${h - 6}" text-anchor="middle" fill="${cTheme.axis}" font-size="9">${d.day}</text>
          ${daily.length <= 10 ? `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" fill="${cTheme.label}" font-size="8">$${Math.round(d.amountUsd)}</text>` : ''}
        </g>
      `;
    }).join('');
    dailyEl.innerHTML = `<svg class="svg-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${bars}</svg>`;
  }

  const cats = charts.categoryBreakdown || [];
  const catEl = document.getElementById('chartCategories');
  if (cats.length === 0) {
    catEl.innerHTML = '<div class="subtitle">Sin egresos por categoría este mes.</div>';
  } else {
    const palette = ['#0284c7', '#059669', '#d97706', '#8b5cf6', '#db2777', '#e11d48', '#0d9488'];
    catEl.innerHTML = cats.slice(0, 6).map((c, idx) => {
      const color = palette[idx % palette.length];
      return `
        <div class="cat-row">
          <div class="cat-meta">
            <span>${escHtml(c.category)}</span>
            <span><strong>$${fmtNum(c.amountUsd)}</strong> (${c.percentage}%)</span>
          </div>
          <div class="cat-bar-track">
            <div class="cat-bar-fill" style="width:${Math.max(3, c.percentage)}%; background:${color};"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  const months = charts.monthlyComparison || [];
  const monEl = document.getElementById('chartMonthly');
  const hasAny = months.some(m => m.incomeUsd > 0 || m.expenseUsd > 0);
  if (!hasAny) {
    monEl.innerHTML = '<div class="subtitle">Registra ingresos o egresos para ver la comparativa mensual.</div>';
  } else {
    const maxM = Math.max(...months.map(m => Math.max(m.incomeUsd, m.expenseUsd)), 1);
    const w = 320, h = 145, padB = 22, padT = 14;
    const groupW = Math.floor((w - 16) / months.length);
    const bw = Math.max(8, Math.floor((groupW - 8) / 2));
    const groups = months.map((m, idx) => {
      const gx = 10 + idx * groupW;
      const incH = m.incomeUsd > 0 ? Math.max(3, Math.round((m.incomeUsd / maxM) * (h - padB - padT))) : 0;
      const expH = m.expenseUsd > 0 ? Math.max(3, Math.round((m.expenseUsd / maxM) * (h - padB - padT))) : 0;
      return `
        <g>
          <title>${escHtml(m.label)}: Ingresos $${fmtNum(m.incomeUsd)} · Egresos $${fmtNum(m.expenseUsd)}</title>
          <rect x="${gx}" y="${h - padB - incH}" width="${bw}" height="${incH}" rx="2" fill="#059669" />
          <rect x="${gx + bw + 2}" y="${h - padB - expH}" width="${bw}" height="${expH}" rx="2" fill="#e11d48" />
          <text x="${gx + bw}" y="${h - 6}" text-anchor="middle" fill="${cTheme.axis}" font-size="8.5">${escHtml(m.label.split(' ')[0])}</text>
        </g>
      `;
    }).join('');
    monEl.innerHTML = `
      <svg class="svg-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${groups}</svg>
      <div class="chart-legend">
        <span><span class="dot" style="background:#059669;"></span>Ingresos</span>
        <span><span class="dot" style="background:#e11d48;"></span>Egresos</span>
      </div>
    `;
  }
}

function renderFixedAndProjection(data) {
  const { summary, projection } = data;
  const fixedItems = summary.fixedExpensesStatus || [];
  document.getElementById('fixedList').innerHTML = fixedItems.length === 0
    ? '<div class="subtitle">Sin compromisos fijos mensuales aún (ej. Alquiler, Internet $38).</div>'
    : fixedItems.map(f => {
        const bsTxt = f.amountBs > 0 ? ` (~${fmtNum(f.amountBs)} Bs)` : '';
        const statusBadge = f.paidThisMonth
          ? '<span class="ok">✅ Pagado este mes</span>'
          : '<span class="warn">⏳ Pendiente este mes</span>';
        return `
          <div class="account-row" style="align-items:flex-start;">
            <div style="flex:1;">
              <div><strong>${escHtml(f.description)}</strong> — $${fmtNum(f.amountUsd)}/mes${escHtml(bsTxt)}</div>
              <div class="subtitle" style="font-size:0.76rem;">Día ${f.dueDay} · ${escHtml(f.category)} · ${statusBadge}</div>
            </div>
            <div style="display:flex; gap:4px; flex-wrap:wrap;">
              ${f.paidThisMonth ? '' : `<button class="small" onclick="payFixed('${escHtml(f.id)}', false)">Pagar</button>`}
              ${f.paidThisMonth ? '' : `<button class="small secondary" onclick="payFixed('${escHtml(f.id)}', true)" title="Marcar sin descontar saldo">Marcar</button>`}
              <button class="small secondary" onclick="deleteFixed('${escHtml(f.id)}')" title="Eliminar fijo">✕</button>
            </div>
          </div>
        `;
      }).join('');

  if (!projection) return;
  document.getElementById('projMonthLabel').textContent = `Mes actual: ${projection.currentMonth} · Anterior: ${projection.previousMonth}`;
  const goalMonthlyTxt = projection.totalGoalsMonthlyUsd > 0 ? `$${fmtNum(projection.totalGoalsMonthlyUsd)}/mes` : '$0.00/mes';
  const goalSubTxt = projection.goalsProjection.length > 0
    ? projection.goalsProjection.map(g => `${g.name}: ~$${fmtNum(g.recommendedPerPayWindowUsd)} por cobro`).join(' · ')
    : 'Crea una meta con fecha para calcular cuota';
  const marginClass = projection.projectedFreeAfterFixedAndGoalsUsd > 0 ? 'ok' : (projection.projectedFreeAfterFixedAndGoalsUsd === 0 ? 'warn' : 'bad');

  const netPeriod = Math.round(((projection.incomeThisMonthUsd || 0) - (projection.expensesThisMonthUsd || 0)) * 100) / 100;
  const periodLabel = netPeriod >= 0 ? 'Excedente del período' : 'Déficit del período';
  const periodCls = netPeriod >= 0 ? 'ok' : 'bad';

  if (getActivePackageType() === 'business') {
    const bizCard = document.getElementById('bizChartSummaryCard');
    if (bizCard) bizCard.style.display = 'none';
    const chpa = summary.chpa || {};
    const recCount = (summary.openReceivables || []).length;
    document.getElementById('projectionGrid').innerHTML = `
      <div class="kpi-mini-card">
        <div class="kpi-label">${periodLabel}</div>
        <div class="kpi-val ${periodCls}" style="font-size:1.12rem;">$${fmtNum(Math.abs(netPeriod))}</div>
        <div class="kpi-sub">Entradas: $${fmtNum(projection.incomeThisMonthUsd)} · Salidas: $${fmtNum(projection.expensesThisMonthUsd)}</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Capital y Ganancia Neta</div>
        <div class="kpi-val ok" style="font-size:1.12rem;">$${fmtNum(chpa.netProfitUsd || 0)}</div>
        <div class="kpi-sub">Por recuperar: $${fmtNum(chpa.capitalInvestedPendingUsd || 0)} · Invertido: $${fmtNum(chpa.totalInvestedUsd || 0)}</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Inventario en Mercancía</div>
        <div class="kpi-val" style="font-size:1.12rem;">$${fmtNum(summary.inventoryCostUsd || 0)}</div>
        <div class="kpi-sub">Venta est.: $${fmtNum(summary.inventoryRetailUsd || 0)} · ${(summary.products || []).length} art. (${summary.lowStockCount || 0} bajos)</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Cuentas por Cobrar (Fiados)</div>
        <div class="kpi-val ${(summary.receivablesUsd || 0) > 0 ? 'warn' : ''}" style="font-size:1.12rem;">$${fmtNum(summary.receivablesUsd || 0)}</div>
        <div class="kpi-sub">${recCount} cliente(s) pendiente(s) por cobrar</div>
      </div>
    `;
    return;
  }

  const bizCard = document.getElementById('bizChartSummaryCard');
  const bizGrid = document.getElementById('bizProjectionGrid');
  const bizAllowed = (getPackageInfoClient(getActivePackageType()).allowedModules || {}).businessEnabled !== false
    && (!summary.modulesConfig || summary.modulesConfig.businessEnabled !== false);
  if (bizCard && bizGrid) {
    if (bizAllowed) {
      const chpa = summary.chpa || {};
      const bizName = (summary.businessConfig && summary.businessConfig.name) || 'Negocio';
      const bizTitleEl = document.getElementById('bizChartSummaryTitle');
      if (bizTitleEl) bizTitleEl.textContent = `Resumen Comercial — ${bizName}`;
      bizCard.style.display = 'block';
      bizGrid.innerHTML = `
        <div class="kpi-mini-card">
          <div class="kpi-label">Capital por recuperar</div>
          <div class="kpi-val warn" style="font-size:1.1rem;">$${fmtNum(chpa.capitalInvestedPendingUsd || 0)}</div>
          <div class="kpi-sub">Invertido total: $${fmtNum(chpa.totalInvestedUsd || 0)}</div>
        </div>
        <div class="kpi-mini-card">
          <div class="kpi-label">Ganancia neta real</div>
          <div class="kpi-val ok" style="font-size:1.1rem;">$${fmtNum(chpa.netProfitUsd || 0)}</div>
          <div class="kpi-sub">Capital recuperado: $${fmtNum(chpa.totalRecoveredUsd || 0)}</div>
        </div>
        <div class="kpi-mini-card">
          <div class="kpi-label">Inventario en mercancía</div>
          <div class="kpi-val" style="font-size:1.1rem;">$${fmtNum(summary.inventoryCostUsd || 0)}</div>
          <div class="kpi-sub">Venta est.: $${fmtNum(summary.inventoryRetailUsd || 0)} · ${(summary.products || []).length} art.</div>
        </div>
        <div class="kpi-mini-card">
          <div class="kpi-label">Por cobrar (Fiados / Prést.)</div>
          <div class="kpi-val ${(summary.receivablesUsd || 0) > 0 ? 'warn' : ''}" style="font-size:1.1rem;">$${fmtNum(summary.receivablesUsd || 0)}</div>
          <div class="kpi-sub">${(summary.openReceivables || []).length} cuenta(s) abierta(s)</div>
        </div>
      `;
    } else {
      bizCard.style.display = 'none';
    }
  }

  document.getElementById('projectionGrid').innerHTML = `
    <div class="kpi-mini-card">
      <div class="kpi-label">${periodLabel}</div>
      <div class="kpi-val ${periodCls}" style="font-size:1.12rem;">$${fmtNum(Math.abs(netPeriod))}</div>
      <div class="kpi-sub">Ingresos: $${fmtNum(projection.incomeThisMonthUsd)} · Egresos: $${fmtNum(projection.expensesThisMonthUsd)} (ant: $${fmtNum(projection.incomePrevMonthUsd)})</div>
    </div>
    <div class="kpi-mini-card">
      <div class="kpi-label">Compromisos Fijos del Mes</div>
      <div class="kpi-val warn" style="font-size:1.12rem;">$${fmtNum(projection.fixedPendingThisMonthUsd)} pend.</div>
      <div class="kpi-sub">Total fijos: $${fmtNum(projection.fixedMonthlyTotalUsd)}/mes · Saldo tras fijos: $${fmtNum(summary.afterFixedThisMonthUsd)}</div>
    </div>
    <div class="kpi-mini-card">
      <div class="kpi-label">Fondo de Reserva / Metas</div>
      <div class="kpi-val" style="font-size:1.12rem;">${goalMonthlyTxt}</div>
      <div class="kpi-sub">${escHtml(goalSubTxt)}${projection.totalGoalsMonthlyBs > 0 ? ` · ~${fmtNum(projection.totalGoalsMonthlyBs)} Bs/mes` : ''}</div>
    </div>
    <div class="kpi-mini-card">
      <div class="kpi-label">Margen p/ Nueva Obligación</div>
      <div class="kpi-val ${marginClass}" style="font-size:1.12rem;">$${fmtNum(projection.projectedFreeAfterFixedAndGoalsUsd)}</div>
      <div class="kpi-sub">${projection.hasIncomeHistory ? `Base ingreso: $${fmtNum(projection.baselineMonthlyIncomeUsd)} menos fijos, metas y Cashea 30d` : 'Registra tus primeros ingresos para proyectar con precisión'}</div>
    </div>
  `;
}

let actionInFlight = false;
const busyKeys = new Set();

function resolveEventButton(btnEl = null) {
  if (btnEl && btnEl.tagName === 'BUTTON') return btnEl;
  try {
    const ev = window.event;
    if (ev && ev.target && ev.target.closest) {
      const b = ev.target.closest('button');
      if (b) return b;
    }
  } catch (_) {}
  if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
    return document.activeElement;
  }
  return null;
}

async function withBtnLock(lockKey, fn, busyLabel = 'Procesando...') {
  if (busyKeys.has(lockKey)) return null;
  busyKeys.add(lockKey);
  const btn = resolveEventButton();
  const prevText = btn ? btn.textContent : null;
  const prevHtml = btn && btn.querySelector('svg') ? btn.innerHTML : null;
  const prevDisabled = btn ? btn.disabled : false;
  const prevOpacity = btn ? btn.style.opacity : '';
  if (btn) {
    btn.disabled = true;
    if (!prevHtml && busyLabel) btn.textContent = busyLabel;
    btn.style.opacity = '0.65';
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      btn.disabled = prevDisabled;
      if (prevHtml) btn.innerHTML = prevHtml;
      else if (prevText !== null) btn.textContent = prevText;
      btn.style.opacity = prevOpacity;
    }
    busyKeys.delete(lockKey);
  }
}

const OFFLINE_QUEUEABLE_ROUTES = new Set(['/api/expense', '/api/income', '/api/accounts/transfer']);

function getOfflineQueueKey() {
  const uid = (saasState && saasState.user && saasState.user.id)
    ? saasState.user.id
    : (localStorage.getItem('fin_last_user_id') || 'local');
  return `fin_offline_queue_${uid}`;
}

function getOfflineQueue() {
  try {
    const raw = localStorage.getItem(getOfflineQueueKey());
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function saveOfflineQueue(list) {
  try {
    localStorage.setItem(getOfflineQueueKey(), JSON.stringify(list || []));
  } catch (_) {}
}

function describeOfflineAction(url, body) {
  const amt = body && body.amount ? body.amount : '?';
  const cur = body && body.inputCurrency ? body.inputCurrency : '';
  const desc = body && body.description ? ` · ${body.description}` : '';
  if (url === '/api/expense') return `Egreso: ${amt} ${cur}${desc}`;
  if (url === '/api/income') return `Ingreso: ${amt} ${cur}${desc}`;
  if (url === '/api/accounts/transfer') return `Traspaso: ${amt} ${cur}${desc}`;
  return url;
}

function enqueueOfflineAction(url, body) {
  const queue = getOfflineQueue();
  queue.push({
    id: `off_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    url,
    body,
    label: describeOfflineAction(url, body),
    createdAt: new Date().toISOString(),
    error: ''
  });
  saveOfflineQueue(queue);
  renderOfflineQueueBanner();
}

function discardOfflineQueueItem(itemId) {
  const next = getOfflineQueue().filter(i => i.id !== itemId);
  saveOfflineQueue(next);
  renderOfflineQueueBanner();
}

function renderOfflineQueueBanner() {
  const el = document.getElementById('offlineQueueBanner');
  if (!el) return;
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  el.style.display = 'block';
  el.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
      <strong>⏳ ${queue.length} movimiento(s) en cola sin internet</strong>
      <button type="button" class="small" onclick="syncOfflineQueue()">Sincronizar ahora</button>
    </div>
    ${queue.map(item => `
      <div class="account-row" style="padding:6px 0;">
        <div style="flex:1; min-width:0;">
          <div style="font-size:0.84rem; font-weight:600;">${escHtml(item.label)}</div>
          ${item.error ? `<div class="bad" style="font-size:0.75rem;">${escHtml(item.error)}</div>` : `<div class="subtitle" style="font-size:0.75rem;">Guardado ${escHtml(formatTimeVE(item.createdAt) || 'ahora')}</div>`}
        </div>
        <button type="button" class="small danger-outline" onclick="discardOfflineQueueItem('${escHtml(item.id)}')">Quitar</button>
      </div>
    `).join('')}
  `;
}

let offlineSyncInFlight = false;
async function syncOfflineQueue() {
  if (offlineSyncInFlight || !navigator.onLine) return;
  const queue = getOfflineQueue();
  if (queue.length === 0) return;
  offlineSyncInFlight = true;
  let syncedCount = 0;
  try {
    const remaining = [...queue];
    while (remaining.length > 0) {
      const item = remaining[0];
      try {
        const data = await api(item.url, 'POST', item.body);
        remaining.shift();
        saveOfflineQueue(remaining);
        syncedCount += 1;
        render(data);
      } catch (err) {
        if (err && err.isNetworkError) {
          break;
        }
        remaining[0] = { ...item, error: err.message || 'Rechazado por el servidor' };
        saveOfflineQueue(remaining);
        renderOfflineQueueBanner();
        showToast(`No se pudo subir "${item.label}": ${err.message}`, 'error');
        break;
      }
    }
    renderOfflineQueueBanner();
    if (syncedCount > 0) {
      showToast(`✅ ${syncedCount} movimiento(s) sincronizado(s) con el servidor.`, 'success');
    }
  } finally {
    offlineSyncInFlight = false;
  }
}

async function runAction(url, body, okMsg, clearIds = []) {
  if (actionInFlight) return false;
  actionInFlight = true;
  const activeBtn = resolveEventButton();
  const prevText = activeBtn ? activeBtn.textContent : null;
  const prevDisabled = activeBtn ? activeBtn.disabled : false;
  const prevOpacity = activeBtn ? activeBtn.style.opacity : '';
  if (activeBtn) {
    activeBtn.disabled = true;
    activeBtn.textContent = 'Procesando...';
    activeBtn.style.opacity = '0.7';
  }
  try {
    if (!navigator.onLine && OFFLINE_QUEUEABLE_ROUTES.has(url)) {
      enqueueOfflineAction(url, body);
      clearInputs(clearIds);
      showToast('Sin internet: guardado en cola local. Se subirá al reconectar.', 'success');
      return true;
    }
    const data = await api(url, 'POST', body);
    clearInputs(clearIds);
    render(data);
    updateConversionPreview();
    if (okMsg) showToast(okMsg, 'success');
    return true;
  } catch (err) {
    if (err && err.isNetworkError && OFFLINE_QUEUEABLE_ROUTES.has(url)) {
      enqueueOfflineAction(url, body);
      clearInputs(clearIds);
      showToast('Sin conexión: guardado en cola local. Se subirá al reconectar.', 'success');
      return true;
    }
    showToast(err.message, 'error');
    return false;
  } finally {
    if (activeBtn) {
      activeBtn.disabled = prevDisabled;
      activeBtn.textContent = prevText;
      activeBtn.style.opacity = prevOpacity;
    }
    actionInFlight = false;
  }
}

async function downloadBackup() {
  return withBtnLock('backup', async () => {
    try {
      const headers = {};
      const pin = getStoredPin();
      if (pin) headers['x-dashboard-pin'] = pin;
      const tok = getStoredToken();
      if (tok) headers['Authorization'] = `Bearer ${tok}`;
      const res = await fetch('/api/backup', { headers });
      if (res.status === 401) {
        if (saasState.saasMode) {
          localStorage.removeItem(SESSION_STORAGE_KEY);
          showSaasAuthOverlay('Inicia sesión para descargar tu respaldo.');
          return;
        }
        localStorage.removeItem(PIN_STORAGE_KEY);
        showPinOverlay('Ingresa tu PIN para descargar el respaldo.');
        return;
      }
      if (!res.ok) throw new Error('No se pudo descargar el respaldo.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `asistente-financiero-backup-${todayCaracasISO()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Respaldo JSON descargado.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, '');
}

async function loadSecurityLogs() {
  const container = document.getElementById('securityLogsTable');
  try {
    const data = await api('/api/security/logs');
    const events = data.events || [];
    container.innerHTML = events.length === 0
      ? '<div class="subtitle">Sin incidentes ni eventos registrados todavía.</div>'
      : `<table><tr><th>Fecha / Hora</th><th>Tipo</th><th>Detalle</th></tr>${
          events.slice(0, 30).map(ev => `
            <tr>
              <td>${escHtml(formatDateTimeVE(ev.at) || ev.at)}</td>
              <td><strong>${escHtml(ev.type)}</strong></td>
              <td>${escHtml(ev.detail)}</td>
            </tr>
          `).join('')
        }</table>`;
  } catch (err) {
    container.innerHTML = `<div class="bad">${escHtml(err.message)}</div>`;
  }
}

function saveBcvManual() {
  runAction('/api/bcv', { rate: document.getElementById('bcvInput').value }, 'Tasa BCV actualizada.', ['bcvInput']);
}
function syncBcvApi() {
  return runAction('/api/bcv/sync', {}, 'Tasa BCV sincronizada desde API.');
}
async function quickStartFixBcv() {
  const ok = await syncBcvApi();
  if (!ok) openRateModal();
}
function saveParallelManual() {
  runAction('/api/parallel', { rate: document.getElementById('parallelInput').value }, 'Tasa paralela actualizada.', ['parallelInput']);
}
function syncParallelApi() {
  runAction('/api/parallel/sync', {}, 'Tasa paralela sincronizada desde API.');
}
function adjustBalance() {
  runAction('/api/accounts/balance', {
    accountId: document.getElementById('adjAccount').value,
    balance: document.getElementById('adjBalance').value
  }, 'Saldo inicial fijado.', ['adjBalance']);
}
function reconcileBalance() {
  const realBalance = document.getElementById('adjBalance').value;
  if (!realBalance) {
    showToast('Escribe en la casilla el saldo real que dice tu banco.', 'error');
    return;
  }
  const accountId = document.getElementById('adjAccount').value;
  openAppModal({
    title: 'Cuadrar saldo con el banco',
    subtitle: `Se registrará el ajuste frente al saldo real (${realBalance}) en la cuenta seleccionada.`,
    fields: [{ name: 'note', label: 'Nota opcional del descuadre', placeholder: 'Ej. Gasto olvidado en la calle' }],
    confirmLabel: 'Cuadrar ahora',
    onConfirm: async (vals) => {
      const ok = await runAction('/api/accounts/reconcile', {
        accountId,
        realBalance,
        note: vals.note || ''
      }, 'Cuenta conciliada con tu banco.', ['adjBalance']);
      if (!ok) return false;
    }
  });
}
function deleteTx(transactionId) {
  const tx = currentData && (currentData.state.transactions || []).find(t => t.id === transactionId);
  let msg = 'Se revertirá este movimiento y se devolverá el monto exacto a la cuenta.';
  if (tx && tx.type === 'cashea_payment') {
    msg = 'Se devolverá el monto a la cuenta y esta cuota Cashea volverá a quedar pendiente.';
  } else if (tx && (tx.type === 'transfer_out' || tx.type === 'transfer_in')) {
    msg = 'Se anulará el traspaso completo y se restaurarán los saldos en ambas cuentas.';
  } else if (tx && tx.meta && tx.meta.feeTxId) {
    msg = 'Se anulará este movimiento junto con su comisión Pago Móvil ligada.';
  }
  openAppModal({
    title: '¿Anular movimiento?',
    subtitle: msg,
    confirmLabel: 'Anular y revertir',
    confirmDanger: true,
    onConfirm: async () => {
      const ok = await runAction('/api/transactions/delete', { transactionId }, 'Movimiento anulado y saldo revertido.');
      if (!ok) return false;
    }
  });
}
function submitExpense() {
  const pmEl = document.getElementById('expIsPagoMovil');
  const feeEl = document.getElementById('expCustomFee');
  const isPagoMovil = Boolean(pmEl && pmEl.checked);
  const explicitFeeBs = (isPagoMovil && feeEl && feeEl.value.trim()) ? feeEl.value.trim() : null;
  runAction('/api/expense', {
    accountId: document.getElementById('expAccount').value,
    inputCurrency: document.getElementById('expCurrency').value,
    amount: document.getElementById('expAmount').value,
    category: document.getElementById('expCategory').value,
    description: document.getElementById('expDesc').value,
    rateType: document.getElementById('expRateType').value || 'bcv',
    date: document.getElementById('expDate').value || undefined,
    isPagoMovil,
    explicitFeeBs
  }, 'Egreso registrado.', ['expAmount', 'expDesc', 'expIsPagoMovil', 'expCustomFee']);
}
function submitIncome() {
  runAction('/api/income', {
    accountId: document.getElementById('incAccount').value,
    inputCurrency: document.getElementById('incCurrency').value,
    amount: document.getElementById('incAmount').value,
    payScheduleId: document.getElementById('incSchedule').value || null,
    description: document.getElementById('incDesc').value || 'Ingreso',
    isChpaReturn: document.getElementById('incIsChpa').checked,
    rateType: document.getElementById('incRateType').value || 'bcv',
    date: document.getElementById('incDate').value || undefined
  }, 'Ingreso registrado.', ['incAmount', 'incDesc', 'incIsChpa']);
}
function submitCashea() {
  runAction('/api/cashea', {
    provider: document.getElementById('casProvider').value,
    description: document.getElementById('casDesc').value,
    totalUsd: document.getElementById('casTotal').value,
    downPaymentUsd: document.getElementById('casDown').value,
    downPaymentCurrency: 'USD',
    accountId: document.getElementById('casAccount').value,
    installmentsCount: document.getElementById('casCount').value,
    category: document.getElementById('casCategory').value,
    firstDueDate: document.getElementById('casFirstDate').value || undefined
  }, 'Compra en cuotas registrada.', ['casDesc', 'casTotal', 'casDown', 'casFirstDate']);
}
let pendingCasheaPayTarget = null;
function openCasheaPayModal(debtId, installmentId) {
  if (!currentData) return;
  const quota = (currentData.summary.pendingInstallments || []).find(
    q => q.debtId === debtId && q.installmentId === installmentId
  );
  if (!quota) {
    showToast('No se encontró esa cuota pendiente.', 'error');
    return;
  }
  pendingCasheaPayTarget = quota;
  const rate = currentData.summary.bcvRate || 0;
  const eqBs = rate > 0 ? ` (~${fmtNum(quota.amountUsd * rate)} Bs)` : '';
  document.getElementById('casheaPayInfo').innerHTML =
    `<strong>${escHtml(quota.debtDescription)}</strong> · Cuota #${quota.number}<br>` +
    `Vence: ${formatDateVE(quota.dueDate)} · Monto: <strong>$${fmtNum(quota.amountUsd)}</strong>${escHtml(eqBs)}`;

  const sel = document.getElementById('casheaPayAccount');
  const accounts = currentData.summary.accounts || [];
  sel.innerHTML = '<option value="">-- Selecciona una cuenta --</option>' +
    accounts.map(a =>
      `<option value="${escHtml(a.id)}">${escHtml(a.name)} (${escHtml(a.currency)}) — Disp: ${fmtNum(a.balance)} ${escHtml(a.currency)}</option>`
    ).join('');
  sel.value = '';
  document.getElementById('casheaPayMarkOnly').checked = false;
  updateCasheaPayPreview();
  document.getElementById('casheaPayModal').style.display = 'flex';
}
function closeCasheaPayModal() {
  if (actionInFlight) return;
  pendingCasheaPayTarget = null;
  document.getElementById('casheaPayModal').style.display = 'none';
}
function updateCasheaPayPreview() {
  const previewEl = document.getElementById('casheaPayPreview');
  const confirmBtn = document.getElementById('casheaPayConfirmBtn');
  const markOnly = document.getElementById('casheaPayMarkOnly').checked;
  document.getElementById('casheaPayAccWrap').style.display = markOnly ? 'none' : 'block';

  if (markOnly && pendingCasheaPayTarget) {
    previewEl.className = 'ok';
    previewEl.textContent = `Se marcará la cuota #${pendingCasheaPayTarget.number} ($${fmtNum(pendingCasheaPayTarget.amountUsd)}) como pagada sin tocar tus cuentas.`;
    confirmBtn.disabled = false;
    return;
  }

  const accountId = document.getElementById('casheaPayAccount').value;
  if (!pendingCasheaPayTarget || !currentData || !accountId) {
    previewEl.className = 'subtitle';
    previewEl.textContent = 'Elige la cuenta desde donde salió el dinero.';
    confirmBtn.disabled = true;
    return;
  }
  const acc = (currentData.summary.accounts || []).find(a => a.id === accountId);
  if (!acc) { confirmBtn.disabled = true; return; }
  const rate = currentData.summary.bcvRate || 0;
  const amountUsd = pendingCasheaPayTarget.amountUsd;
  if (acc.currency === 'Bs') {
    if (rate <= 0) {
      previewEl.className = 'bad';
      previewEl.textContent = 'Define la tasa BCV primero para pagar esta cuota en Bs.';
      confirmBtn.disabled = true;
      return;
    }
    const neededBs = Math.round(amountUsd * rate * 100) / 100;
    if (acc.balance < neededBs) {
      previewEl.className = 'bad';
      previewEl.textContent = `Saldo insuficiente en ${acc.name}: necesitas ${fmtNum(neededBs)} Bs y tienes ${fmtNum(acc.balance)} Bs.`;
      confirmBtn.disabled = true;
      return;
    }
    previewEl.className = 'ok';
    previewEl.textContent = `Se descontarán ${fmtNum(neededBs)} Bs de ${acc.name} (tasa ${fmtNum(rate)} Bs/$).`;
    confirmBtn.disabled = false;
    return;
  }
  if (acc.balance < amountUsd) {
    previewEl.className = 'bad';
    previewEl.textContent = `Saldo insuficiente en ${acc.name}: necesitas $${fmtNum(amountUsd)} y tienes $${fmtNum(acc.balance)}.`;
    confirmBtn.disabled = true;
    return;
  }
  previewEl.className = 'ok';
  previewEl.textContent = `Se descontarán $${fmtNum(amountUsd)} USD de ${acc.name}.`;
  confirmBtn.disabled = false;
}
async function confirmPayCashea() {
  if (!pendingCasheaPayTarget) return;
  const markOnly = document.getElementById('casheaPayMarkOnly').checked;
  const accountId = document.getElementById('casheaPayAccount').value;
  if (!markOnly && !accountId) {
    showToast('Selecciona la cuenta con la que vas a pagar.', 'error');
    return;
  }
  const ok = await runAction(
    '/api/cashea/pay',
    {
      debtId: pendingCasheaPayTarget.debtId,
      installmentId: pendingCasheaPayTarget.installmentId,
      accountId: markOnly ? null : accountId,
      markOnly
    },
    markOnly ? 'Cuota marcada como pagada.' : 'Cuota pagada y descontada.'
  );
  if (ok) {
    pendingCasheaPayTarget = null;
    document.getElementById('casheaPayModal').style.display = 'none';
  }
}

function cfgAddAccount() {
  runAction('/api/accounts/add', {
    name: document.getElementById('cfgAccName').value,
    currency: document.getElementById('cfgAccCurrency').value
  }, 'Cuenta agregada.', ['cfgAccName']);
}
function cfgRenameAccount(accountId, currentName) {
  openAppModal({
    title: 'Renombrar cuenta',
    subtitle: 'El historial de transacciones conservará sus registros.',
    fields: [{ name: 'name', label: 'Nuevo nombre', value: currentName || '', placeholder: 'Ej. Banesco' }],
    confirmLabel: 'Guardar nombre',
    onConfirm: async (vals) => {
      if (!String(vals.name || '').trim()) throw new Error('Escribe un nombre válido.');
      const ok = await runAction('/api/accounts/rename', { accountId, name: vals.name.trim() }, 'Cuenta renombrada.');
      if (!ok) return false;
    }
  });
}
function cfgDeleteAccount(accountId) {
  openAppModal({
    title: 'Eliminar cuenta',
    subtitle: 'La cuenta debe tener saldo 0 para poder eliminarse.',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      const ok = await runAction('/api/accounts/delete', { accountId }, 'Cuenta eliminada.');
      if (!ok) return false;
    }
  });
}
async function cfgAddCategory() {
  const name = document.getElementById('cfgCatName').value.trim();
  lastAddedCategory = name;
  const ok = await runAction('/api/categories/add', { name }, `Categoría "${name}" agregada.`, ['cfgCatName']);
  if (!ok) lastAddedCategory = '';
}
function cfgRenameCategory(oldName) {
  openAppModal({
    title: 'Renombrar categoría',
    subtitle: `Nombre actual: ${oldName}`,
    fields: [{ name: 'newName', label: 'Nuevo nombre', value: oldName || '' }],
    confirmLabel: 'Renombrar',
    onConfirm: async (vals) => {
      if (!String(vals.newName || '').trim()) throw new Error('Escribe un nombre válido.');
      const ok = await runAction('/api/categories/rename', { oldName, newName: vals.newName.trim() }, 'Categoría renombrada.');
      if (!ok) return false;
    }
  });
}
function cfgDeleteCategory(name) {
  openAppModal({
    title: `Eliminar categoría "${name}"`,
    subtitle: 'Ya no aparecerá como opción para futuros gastos.',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      const ok = await runAction('/api/categories/delete', { name }, 'Categoría eliminada.');
      if (!ok) return false;
    }
  });
}
function cfgSavePlanning() {
  runAction('/api/planning/config', {
    enabled: document.getElementById('cfgPlanEnabled').checked,
    reserveLabel: document.getElementById('cfgReserveLabel').value
  }, 'Planificación actualizada.');
}
function cfgAddSchedule() {
  runAction('/api/planning/schedule/add', {
    label: document.getElementById('cfgSchLabel').value,
    expectedUsd: document.getElementById('cfgSchExp').value,
    reserveUsd: document.getElementById('cfgSchRes').value
  }, 'Tramo agregado.', ['cfgSchLabel', 'cfgSchExp', 'cfgSchRes']);
}
function cfgDeleteSchedule(scheduleId) {
  runAction('/api/planning/schedule/delete', { scheduleId }, 'Tramo eliminado.');
}
function cfgSaveModules() {
  runAction('/api/modules/config', {
    creditsEnabled: document.getElementById('cfgCreditsEnabled').checked,
    creditLabel: document.getElementById('cfgCreditLabel').value,
    businessEnabled: document.getElementById('cfgBusinessEnabled').checked
  }, 'Módulos actualizados.');
}
function cfgSavePagoMovil() {
  runAction('/api/pagomovil/config', {
    ratePct: document.getElementById('cfgPmRatePct').value,
    minFeeBs: document.getElementById('cfgPmMinFeeBs').value,
    sameBankFree: document.getElementById('cfgPmSameBankFree').checked
  }, 'Tarifa Pago Móvil actualizada.');
}
function submitPlanned() {
  runAction('/api/planned', {
    description: document.getElementById('planDesc').value,
    estimatedUsd: document.getElementById('planAmount').value,
    category: document.getElementById('planCategory').value
  }, 'Compromiso pendiente reservado.', ['planDesc', 'planAmount']);
}
let chpaSubView = 'sale';

function setChpaSubView(viewName) {
  chpaSubView = viewName || 'sale';
  const formPane = document.getElementById('chpaFormPane');
  const invPane = document.getElementById('chpaInventoryPane');
  const modeGrp = document.getElementById('chpaModeGroup');
  const modeEl = document.getElementById('chpaMode');
  const saleBtn = document.getElementById('chpaSubTabSale');
  const invBtn = document.getElementById('chpaSubTabInvest');
  const catBtn = document.getElementById('chpaSubTabInventory');
  [saleBtn, invBtn, catBtn].forEach(b => { if (b) b.classList.remove('active'); });
  if (chpaSubView === 'inventory') {
    if (catBtn) catBtn.classList.add('active');
    if (formPane) formPane.style.display = 'none';
    if (invPane) invPane.style.display = 'block';
    return;
  }
  if (formPane) formPane.style.display = 'block';
  if (invPane) invPane.style.display = 'none';
  if (chpaSubView === 'invest') {
    if (invBtn) invBtn.classList.add('active');
    if (modeGrp) modeGrp.style.display = 'none';
    if (modeEl) modeEl.value = 'invest';
  } else {
    if (saleBtn) saleBtn.classList.add('active');
    if (modeGrp) modeGrp.style.display = 'block';
    if (modeEl && modeEl.value === 'invest') modeEl.value = 'sale_now';
  }
  toggleChpaMode();
}

function renderBusinessInventoryUI(data) {
  if (!data || !data.summary) return;
  const summary = data.summary;
  const biz = summary.businessConfig || { name: 'Negocio', unitLabel: 'unid' };
  const products = summary.products || [];
  const rate = Number(summary.bcvRate) || 0;

  const miniEl = document.getElementById('bizMiniKpis');
  if (miniEl) {
    const chpa = summary.chpa || {};
    miniEl.innerHTML = `
      <div class="kpi-mini-card">
        <div class="kpi-label">Capital por recuperar</div>
        <div class="kpi-val warn" style="font-size:1.05rem;">$${fmtNum(chpa.capitalInvestedPendingUsd || 0)}</div>
        <div class="kpi-sub">Invertido: $${fmtNum(chpa.totalInvestedUsd || 0)}</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Ganancia neta real</div>
        <div class="kpi-val ok" style="font-size:1.05rem;">$${fmtNum(chpa.netProfitUsd || 0)}</div>
        <div class="kpi-sub">Recuperado: $${fmtNum(chpa.totalRecoveredUsd || 0)}</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Valor en mercancía</div>
        <div class="kpi-val" style="font-size:1.05rem;">$${fmtNum(summary.inventoryCostUsd || 0)}</div>
        <div class="kpi-sub">Precio venta est.: $${fmtNum(summary.inventoryRetailUsd || 0)}</div>
      </div>
      <div class="kpi-mini-card">
        <div class="kpi-label">Productos en catálogo</div>
        <div class="kpi-val" style="font-size:1.05rem;">${products.length} artículo${products.length === 1 ? '' : 's'}</div>
        <div class="kpi-sub">${(summary.lowStockCount || 0) > 0
          ? `<span class="bad" style="font-weight:700;">⚠️ ${summary.lowStockCount} por reponer</span>`
          : 'Todos con buen stock'}</div>
      </div>
    `;
  }

  const sel = document.getElementById('chpaProductSelect');
  if (sel) {
    const prev = sel.value;
    const mode = (document.getElementById('chpaMode') && document.getElementById('chpaMode').value) || 'sale_now';
    const filtered = mode === 'invest'
      ? products
      : products.filter(p => p.kind === 'sale');
    const emptyLabel = mode === 'invest'
      ? '-- Compra / Insumo general (sin catálogo) --'
      : '-- Venta libre (sin producto del catálogo) --';
    sel.innerHTML = `<option value="">${emptyLabel}</option>` + filtered.map(p => {
      const tag = p.kind === 'supply' ? '[Insumo] ' : '';
      const priceInfo = mode === 'invest'
        ? `Costo: $${fmtNum(p.costUsd)} · Stock: ${p.stock} ${p.unit}`
        : `Venta: $${fmtNum(p.priceUsd)} · Stock: ${p.stock} ${p.unit}`;
      return `<option value="${escHtml(p.id)}">${escHtml(tag + p.name)} (${escHtml(priceInfo)})</option>`;
    }).join('');
    if (prev && filtered.some(p => p.id === prev)) sel.value = prev;
  }

  const grid = document.getElementById('bizProductsGrid');
  if (grid) {
    grid.innerHTML = products.length === 0
      ? `<div class="subtitle" style="grid-column:1 / -1;">Aún no tienes artículos en ${escHtml(biz.name)}. Pulsa <strong>+ Nuevo Artículo</strong> para registrar qué compras, cuánto te cuesta, a cuánto lo vendes y tu stock.</div>`
      : products.map(p => {
          const badge = p.isLowStock
            ? '<span class="badge-pill bad">STOCK BAJO</span>'
            : '<span class="badge-pill ok">OK</span>';
          const kindPill = p.kind === 'supply'
            ? '<span class="badge-pill">Insumo</span>'
            : '<span class="badge-pill">Venta</span>';
          const saleTxt = p.kind === 'sale' && p.priceUsd > 0
            ? `Venta: <strong>$${fmtNum(p.priceUsd)}</strong>${rate > 0 ? ` (${fmtNum(p.priceBs)} Bs)` : ''} · Margen: <strong>${p.marginPct}%</strong>`
            : 'Uso interno / producción';
          return `
            <div class="account-card" style="flex-direction:column; align-items:stretch; gap:8px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <strong>${escHtml(p.name)}</strong>
                  ${kindPill}
                </div>
                ${badge}
              </div>
              <div style="display:flex; justify-content:space-between; align-items:baseline; gap:8px; flex-wrap:wrap;">
                <div class="subtitle" style="margin:0;">Costo: <strong>$${fmtNum(p.costUsd)}</strong> · ${saleTxt}</div>
                <div style="font-size:0.95rem; font-weight:800;">${p.stock} ${escHtml(p.unit)}</div>
              </div>
              <div style="display:flex; gap:5px; flex-wrap:wrap;">
                <button type="button" class="small secondary" onclick="openBusinessQuickAction('invest','${escHtml(p.id)}')">+ Comprar</button>
                ${p.kind === 'sale' ? `<button type="button" class="small" onclick="openBusinessQuickAction('sale_now','${escHtml(p.id)}')">Vender</button>` : ''}
                <button type="button" class="small secondary" onclick="openProductModal('${escHtml(p.id)}')">Editar</button>
                <button type="button" class="small danger-outline" onclick="deleteBusinessProductUI('${escHtml(p.id)}')">✕</button>
              </div>
            </div>
          `;
        }).join('');
  }
}

function onChpaProductChange() {
  if (!currentData || !currentData.summary) return;
  const prodId = (document.getElementById('chpaProductSelect') && document.getElementById('chpaProductSelect').value) || '';
  const prod = (currentData.summary.products || []).find(p => p.id === prodId);
  const mode = (document.getElementById('chpaMode') && document.getElementById('chpaMode').value) || 'sale_now';
  const cur = (document.getElementById('chpaCurrency') && document.getElementById('chpaCurrency').value) || 'USD';
  const qty = Math.max(0, parseMoneyInput(document.getElementById('chpaStock').value) || 0);
  const amtEl = document.getElementById('chpaAmount');
  const descEl = document.getElementById('chpaDesc');
  const rate = Number(currentData.summary.bcvRate) || 0;

  if (prod && amtEl) {
    const unitUsd = mode === 'invest' ? Number(prod.costUsd || 0) : Number(prod.priceUsd || 0);
    if (unitUsd > 0 && qty > 0) {
      const calc = cur === 'Bs' && rate > 0 ? unitUsd * qty * rate : (cur === 'USD' ? unitUsd * qty : 0);
      if (calc > 0) amtEl.value = (Math.round(calc * 100) / 100).toFixed(2);
    }
    if (descEl && (!descEl.value || descEl.dataset.autoFilled === '1')) {
      descEl.value = `${mode === 'invest' ? 'Compra' : 'Venta'} ${qty || 1} ${prod.unit} ${prod.name}`;
      descEl.dataset.autoFilled = '1';
    }
  }
  updateChpaPreview();
}

function onChpaQuantityOrCurrencyChange() {
  onChpaProductChange();
}

function updateChpaPreview() {
  const prevEl = document.getElementById('chpaPreview');
  if (!prevEl || !currentData || !currentData.summary) return;
  const mode = (document.getElementById('chpaMode') && document.getElementById('chpaMode').value) || 'sale_now';
  const cur = (document.getElementById('chpaCurrency') && document.getElementById('chpaCurrency').value) || 'USD';
  const amt = parseMoneyInput(document.getElementById('chpaAmount').value);
  const paidAmt = parseMoneyInput((document.getElementById('chpaPaidAmount') && document.getElementById('chpaPaidAmount').value) || 0);
  const qty = parseMoneyInput(document.getElementById('chpaStock').value) || 0;
  const prodId = (document.getElementById('chpaProductSelect') && document.getElementById('chpaProductSelect').value) || '';
  const prod = (currentData.summary.products || []).find(p => p.id === prodId);
  const rate = Number(currentData.summary.bcvRate) || 0;

  if (!Number.isFinite(amt) || amt <= 0) {
    prevEl.textContent = prod
      ? `${prod.name} · Costo: $${fmtNum(prod.costUsd)}${prod.kind === 'sale' ? ` · Venta sugerida: $${fmtNum(prod.priceUsd)}` : ''} · Stock actual: ${prod.stock} ${prod.unit}`
      : '';
    return;
  }

  const usdEq = cur === 'Bs' ? (rate > 0 ? amt / rate : 0) : amt;
  const eqTxt = cur === 'Bs'
    ? (rate > 0 ? `≈ $${fmtNum(usdEq)} USD (BCV)` : 'Define tasa BCV para ver $')
    : (rate > 0 ? `≈ ${fmtNum(amt * rate)} Bs (BCV)` : '');

  if (mode === 'invest') {
    const unitCost = qty > 0 && usdEq > 0 ? ` · Costo unitario: $${fmtNum(usdEq / qty)} c/u` : '';
    prevEl.textContent = `${eqTxt}${unitCost}`;
    return;
  }

  if (mode === 'sale_partial') {
    const paid = Number.isFinite(paidAmt) && paidAmt > 0 ? paidAmt : 0;
    const rem = Math.max(0, amt - paid);
    prevEl.textContent = `${eqTxt} · Entra ahora: ${fmtNum(paid)} ${cur} · Queda por cobrar: ${fmtNum(rem)} ${cur}`;
    return;
  }

  if (prod && prod.costUsd > 0 && qty > 0 && usdEq > 0) {
    const estCost = prod.costUsd * qty;
    const estMargin = usdEq - estCost;
    prevEl.textContent = `${eqTxt} · Costo mercancía: $${fmtNum(estCost)} · Margen neto: $${fmtNum(estMargin)}`;
    return;
  }
  prevEl.textContent = eqTxt;
}

function openProductModal(productId = '') {
  const existing = productId && currentData && currentData.summary
    ? (currentData.summary.products || []).find(p => p.id === productId)
    : null;
  const biz = (currentData && currentData.summary && currentData.summary.businessConfig) || { unitLabel: 'unid' };
  openAppModal({
    title: existing ? `Editar: ${existing.name}` : 'Nuevo Producto / Insumo',
    subtitle: 'Registra cuánto te cuesta comprarlo, a cuánto lo vendes y tu stock mínimo para recibir alerta.',
    fields: [
      { name: 'name', label: 'Nombre del artículo *', value: existing ? existing.name : '', placeholder: 'Ej. Helado chocolate, Camisa, Saco jojoto' },
      { name: 'kind', label: 'Tipo (escribe "venta" o "insumo")', value: existing ? (existing.kind === 'supply' ? 'insumo' : 'venta') : 'venta', placeholder: 'venta o insumo' },
      { name: 'unit', label: 'Unidad (unid, kg, potes, cajas)', value: existing ? existing.unit : (biz.unitLabel || 'unid'), placeholder: 'unid' },
      { name: 'costUsd', label: 'Precio de compra / Costo ($)', inputmode: 'decimal', value: existing ? String(existing.costUsd) : '0', placeholder: 'Ej. 2.50' },
      { name: 'priceUsd', label: 'Precio de venta ($ — pon 0 si es insumo)', inputmode: 'decimal', value: existing ? String(existing.priceUsd) : '0', placeholder: 'Ej. 5.00' },
      { name: 'stock', label: 'Stock actual', inputmode: 'decimal', value: existing ? String(existing.stock) : '0', placeholder: '0' },
      { name: 'minStock', label: 'Stock mínimo (aviso stock bajo)', inputmode: 'decimal', value: existing ? String(existing.minStock) : '2', placeholder: '2' }
    ],
    confirmLabel: existing ? 'Guardar cambios' : 'Crear artículo',
    onConfirm: async (vals) => {
      const kindNorm = String(vals.kind || '').trim().toLowerCase().includes('insum') ? 'supply' : 'sale';
      const ok = await runAction('/api/business/products/save', {
        id: existing ? existing.id : null,
        name: vals.name,
        kind: kindNorm,
        unit: vals.unit,
        costUsd: vals.costUsd,
        priceUsd: vals.priceUsd,
        stock: vals.stock,
        minStock: vals.minStock
      }, existing ? 'Artículo actualizado.' : 'Artículo agregado al inventario.');
      if (!ok) return false;
    }
  });
}

function deleteBusinessProductUI(productId) {
  const prod = currentData && currentData.summary
    ? (currentData.summary.products || []).find(p => p.id === productId)
    : null;
  if (!prod) return;
  openAppModal({
    title: `Quitar "${prod.name}"`,
    subtitle: 'Se eliminará del catálogo corto (no borra tus movimientos ni saldos bancarios).',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      const ok = await runAction('/api/business/products/delete', { productId }, 'Artículo eliminado.');
      if (!ok) return false;
    }
  });
}

function sendLoanWhatsApp(loanId) {
  if (!currentData || !currentData.summary) return;
  const loan = (currentData.summary.openLoans || []).find(l => l.id === loanId);
  if (!loan) return;
  const biz = (currentData.summary.businessConfig && currentData.summary.businessConfig.name) || 'Billetera $ / Bs';
  const rate = Number(currentData.summary.bcvRate) || 0;
  let eqLine = '';
  if (loan.currency === 'USD' && rate > 0) {
    eqLine = ` (≈ ${fmtNum(loan.remainingAccount * rate)} Bs a tasa BCV ${fmtNum(rate)})`;
  } else if (loan.currency === 'Bs' && rate > 0) {
    eqLine = ` (≈ $${fmtNum(loan.remainingAccount / rate)} USD a tasa BCV)`;
  }
  const msg = `Hola ${loan.personName} 👋 Te escribo de ${biz}. Te recuerdo amablemente el saldo pendiente: *${fmtNum(loan.remainingAccount)} ${loan.currency}*${eqLine}${loan.note ? ` (${loan.note})` : ''}. ¡Gracias!`;
  openAppModal({
    title: `Cobrar a ${loan.personName}`,
    subtitle: 'Copia o abre WhatsApp con el mensaje ya calculado:',
    fields: [{ name: 'msg', label: 'Mensaje de recordatorio', value: msg }],
    confirmLabel: 'Abrir WhatsApp',
    onConfirm: async (vals) => {
      const finalMsg = vals.msg || msg;
      try { await navigator.clipboard.writeText(finalMsg); } catch (_) {}
      window.open(`https://wa.me/?text=${encodeURIComponent(finalMsg)}`, '_blank', 'noopener');
    }
  });
}

function toggleChpaMode() {
  const modeEl = document.getElementById('chpaMode');
  if (!modeEl) return;
  const mode = modeEl.value || 'sale_now';
  const biz = (currentData && currentData.summary && currentData.summary.businessConfig) || { name: 'Emprendimiento', unitLabel: 'unidades' };
  const accGrp = document.getElementById('chpaAccountGroup');
  const paidGrp = document.getElementById('chpaPaidAmountGroup');
  const personGrp = document.getElementById('chpaPersonGroup');
  const dueGrp = document.getElementById('chpaDueDateGroup');
  const accLbl = document.getElementById('chpaAccountLabel');
  const amtLbl = document.getElementById('chpaAmountLabel');
  const stockLbl = document.getElementById('chpaStockLabel');
  const descEl = document.getElementById('chpaDesc');
  const btnEl = document.getElementById('chpaSubmitBtn');

  if (currentData) renderBusinessInventoryUI(currentData);

  if (mode === 'sale_credit') {
    if (accGrp) accGrp.style.display = 'none';
    if (paidGrp) paidGrp.style.display = 'none';
    if (personGrp) personGrp.style.display = 'block';
    if (dueGrp) dueGrp.style.display = 'block';
    if (amtLbl) amtLbl.textContent = 'Monto fiado (por cobrar)';
    if (stockLbl) stockLbl.textContent = `Cantidad vendida (${biz.unitLabel})`;
    if (descEl) descEl.placeholder = 'Ej. 3 helados / Cartera';
    if (btnEl) btnEl.textContent = `Anotar Fiado en ${biz.name}`;
  } else if (mode === 'sale_partial') {
    if (accGrp) accGrp.style.display = 'block';
    if (paidGrp) paidGrp.style.display = 'block';
    if (personGrp) personGrp.style.display = 'block';
    if (dueGrp) dueGrp.style.display = 'block';
    if (accLbl) accLbl.textContent = 'Cuenta que recibe el abono';
    if (amtLbl) amtLbl.textContent = 'Monto total de la venta';
    if (stockLbl) stockLbl.textContent = `Cantidad vendida (${biz.unitLabel})`;
    if (descEl) descEl.placeholder = 'Ej. Pote 1kg / Abono parcial';
    if (btnEl) btnEl.textContent = `Registrar Venta + Abono en ${biz.name}`;
  } else if (mode === 'invest') {
    if (accGrp) accGrp.style.display = 'block';
    if (paidGrp) paidGrp.style.display = 'none';
    if (personGrp) personGrp.style.display = 'none';
    if (dueGrp) dueGrp.style.display = 'none';
    if (accLbl) accLbl.textContent = 'Cuenta que paga mercancía';
    if (amtLbl) amtLbl.textContent = 'Total pagado';
    if (stockLbl) stockLbl.textContent = `Cantidad comprada (${biz.unitLabel})`;
    if (descEl) descEl.placeholder = 'Ej. Compra de mercancía / insumos';
    if (btnEl) btnEl.textContent = `Registrar Compra en ${biz.name}`;
  } else {
    if (accGrp) accGrp.style.display = 'block';
    if (paidGrp) paidGrp.style.display = 'none';
    if (personGrp) personGrp.style.display = 'none';
    if (dueGrp) dueGrp.style.display = 'none';
    if (accLbl) accLbl.textContent = 'Cuenta donde entra el pago';
    if (amtLbl) amtLbl.textContent = 'Monto de la venta';
    if (stockLbl) stockLbl.textContent = `Cantidad vendida (${biz.unitLabel})`;
    if (descEl) descEl.placeholder = 'Ej. 3 helados / Cartera';
    if (btnEl) btnEl.textContent = `Registrar Venta en ${biz.name}`;
  }
  updateChpaPreview();
}

function submitChpa() {
  const bizName = (currentData && currentData.summary.businessConfig && currentData.summary.businessConfig.name) || 'Emprendimiento';
  const mode = (document.getElementById('chpaMode') && document.getElementById('chpaMode').value) || 'sale_now';
  const productId = (document.getElementById('chpaProductSelect') && document.getElementById('chpaProductSelect').value) || null;
  const qty = document.getElementById('chpaStock').value || 0;
  const descEl = document.getElementById('chpaDesc');
  const descVal = descEl ? descEl.value : '';

  if (mode === 'invest') {
    runAction('/api/chpa/invest', {
      accountId: document.getElementById('chpaAccount').value,
      inputCurrency: document.getElementById('chpaCurrency').value,
      amount: document.getElementById('chpaAmount').value,
      productId,
      quantity: qty,
      stockUnitsAdded: qty,
      description: descVal,
      date: document.getElementById('chpaDate').value || undefined
    }, `Compra de mercancía registrada en ${bizName}.`, ['chpaAmount', 'chpaDesc']).then((ok) => {
      if (ok && descEl) descEl.dataset.autoFilled = '';
    });
    return;
  }

  const paidNow = mode === 'sale_credit' ? false : (mode === 'sale_partial' ? 'partial' : true);
  const paidAmount = mode === 'sale_partial' ? document.getElementById('chpaPaidAmount').value : 0;
  runAction('/api/business/sale', {
    paidNow,
    paidAmount,
    productId,
    quantity: qty,
    accountId: mode === 'sale_credit' ? null : document.getElementById('chpaAccount').value,
    inputCurrency: document.getElementById('chpaCurrency').value,
    amount: document.getElementById('chpaAmount').value,
    stockUnitsSold: qty,
    personName: mode === 'sale_now' ? 'Cliente' : (document.getElementById('chpaPerson').value || ''),
    dueDate: mode === 'sale_now' ? null : (document.getElementById('chpaDueDate').value || null),
    description: descVal,
    date: document.getElementById('chpaDate').value || undefined
  }, mode === 'sale_credit' ? `Fiado de ${bizName} anotado.` : `Venta de ${bizName} registrada.`, ['chpaAmount', 'chpaPaidAmount', 'chpaDesc', 'chpaPerson', 'chpaDueDate']).then((ok) => {
    if (ok && descEl) descEl.dataset.autoFilled = '';
  });
}
function saveBusinessConfig() {
  runAction('/api/business/config', {
    name: document.getElementById('bizNameInput').value,
    unitLabel: document.getElementById('bizUnitInput').value
  }, 'Nombre de negocio actualizado.');
}
function openBusinessConfigModal() {
  const biz = (currentData && currentData.summary && currentData.summary.businessConfig) || { name: 'Emprendimiento', unitLabel: 'unidades' };
  openAppModal({
    title: 'Personalizar Emprendimiento',
    subtitle: 'Cambia el nombre de tu negocio y la unidad de stock (también editable en Configuración → Módulos).',
    fields: [
      { name: 'name', label: 'Nombre del negocio', value: biz.name || 'Emprendimiento', placeholder: 'Ej. Tienda, Cachapa, Barbería' },
      { name: 'unitLabel', label: 'Unidad de medida', value: biz.unitLabel || 'unidades', placeholder: 'Ej. potes, piezas, kg' }
    ],
    confirmLabel: 'Guardar cambios',
    onConfirm: async (vals) => {
      const ok = await runAction('/api/business/config', {
        name: vals.name,
        unitLabel: vals.unitLabel
      }, 'Nombre de negocio actualizado.');
      if (!ok) return false;
    }
  });
}
function toggleLoanDirectionUI() {
  const dirEl = document.getElementById('loanDirection');
  const accEl = document.getElementById('loanAccount');
  if (!dirEl || !accEl) return;
  const isPayable = dirEl.value === 'payable';
  const personLbl = document.getElementById('loanPersonLabel');
  const accLbl = document.getElementById('loanAccountLabel');
  const btnEl = document.getElementById('loanSubmitBtn');
  if (personLbl) personLbl.textContent = isPayable ? 'Persona / Acreedor (a quién debes)' : 'Persona (a quién prestaste)';
  if (accLbl) accLbl.textContent = isPayable ? 'Cuenta donde entra (o sin cuenta)' : 'Cuenta de donde sale';
  if (btnEl) btnEl.textContent = isPayable ? 'Registrar Deuda (Me prestaron)' : 'Registrar Cuenta por Cobrar';

  const hasEmpty = Array.from(accEl.options).some(o => o.value === '');
  if (isPayable && !hasEmpty) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Sin mover cuenta (solo anotar deuda)';
    accEl.insertBefore(opt, accEl.firstChild);
  } else if (!isPayable && hasEmpty) {
    const emptyOpt = Array.from(accEl.options).find(o => o.value === '');
    if (emptyOpt) accEl.removeChild(emptyOpt);
  }
}

function submitLoan() {
  const dir = (document.getElementById('loanDirection') && document.getElementById('loanDirection').value) || 'receivable';
  const accVal = document.getElementById('loanAccount').value;
  runAction('/api/loans', {
    direction: dir,
    personName: document.getElementById('loanPerson').value,
    accountId: accVal || null,
    inputCurrency: document.getElementById('loanCurrency').value,
    amount: document.getElementById('loanAmount').value,
    dueDate: document.getElementById('loanDueDate') ? (document.getElementById('loanDueDate').value || null) : null,
    note: document.getElementById('loanNote').value,
    date: document.getElementById('loanDate').value || undefined
  }, dir === 'payable' ? 'Deuda registrada.' : 'Cuenta por cobrar registrada.', ['loanPerson', 'loanAmount', 'loanNote', 'loanDueDate']);
}
function repayLoan(loanId, currency, maxAmount, direction = 'receivable', isBusinessCredit = false, personName = '') {
  const accountId = document.getElementById('adjAccount').value;
  const isPayable = direction === 'payable';
  const actionVerb = isPayable ? 'Pagar deuda' : (isBusinessCredit ? 'Cobrar fiado del negocio' : 'Cobrar préstamo');
  const who = personName ? ` (${personName})` : '';
  const sub = isPayable
    ? `Pendiente por pagar: ${fmtNum(maxAmount)} ${currency}. Se descontará de la cuenta seleccionada en Cuentas (${accountId}).`
    : `Pendiente por cobrar: ${fmtNum(maxAmount)} ${currency}. Se sumará a ${accountId}${isBusinessCredit ? ' como retorno de negocio' : ''}.`;
  openAppModal({
    title: `${actionVerb}${who}`,
    subtitle: sub,
    fields: [{ name: 'amount', label: isPayable ? `Monto pagado (${currency})` : `Monto recibido (${currency})`, inputmode: 'decimal', value: String(maxAmount) }],
    confirmLabel: isPayable ? 'Registrar pago' : 'Registrar cobro',
    onConfirm: async (vals) => {
      if (!String(vals.amount || '').trim()) throw new Error('Indica el monto.');
      const ok = await runAction('/api/loans/repay', {
        loanId,
        accountId,
        amount: vals.amount,
        inputCurrency: currency,
        isChpaReturn: Boolean(isBusinessCredit)
      }, isPayable ? 'Pago de deuda registrado.' : 'Cobro registrado.');
      if (!ok) return false;
    }
  });
}
function submitGoal() {
  runAction('/api/goals', {
    name: document.getElementById('goalName').value,
    targetUsd: document.getElementById('goalTarget').value,
    deadline: document.getElementById('goalDeadline').value || null
  }, 'Meta creada.', ['goalName', 'goalTarget', 'goalDeadline']);
}
function contributeGoal(goalId) {
  openAppModal({
    title: 'Aportar a meta',
    subtitle: 'Se reservará este monto en dólares dentro de tu meta de ahorro.',
    fields: [{ name: 'amountUsd', label: 'Monto a apartar ($ USD)', inputmode: 'decimal', value: '10' }],
    confirmLabel: 'Guardar aporte',
    onConfirm: async (vals) => {
      if (!String(vals.amountUsd || '').trim()) throw new Error('Indica el monto en dólares.');
      const ok = await runAction('/api/goals/contribute', { goalId, amountUsd: vals.amountUsd }, 'Aporte guardado en meta.');
      if (!ok) return false;
    }
  });
}
function submitFixed() {
  runAction('/api/fixed', {
    description: document.getElementById('fixedDesc').value,
    amountUsd: document.getElementById('fixedAmount').value,
    category: document.getElementById('fixedCategory').value,
    dueDay: document.getElementById('fixedDay').value || 1
  }, 'Compromiso fijo mensual agregado.', ['fixedDesc', 'fixedAmount']);
}
function payFixed(fixedExpenseId, markOnly) {
  const accountId = document.getElementById('fixedPayAccount').value;
  runAction('/api/fixed/pay', {
    fixedExpenseId, accountId, markOnly
  }, markOnly ? 'Marcado como pagado este mes.' : 'Compromiso fijo pagado y descontado.');
}
function deleteFixed(fixedExpenseId) {
  openAppModal({
    title: 'Eliminar compromiso fijo mensual',
    subtitle: 'Dejará de aparecer en tus compromisos mensuales.',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      const ok = await runAction('/api/fixed/delete', { fixedExpenseId }, 'Compromiso fijo eliminado.');
      if (!ok) return false;
    }
  });
}
async function sendBotCmd() {
  return withBtnLock('botCmd', async () => {
    try {
      const text = document.getElementById('botInput').value;
      const data = await api('/api/bot/command', 'POST', { text });
      document.getElementById('botReply').textContent = data.reply;
      document.getElementById('botInput').value = '';
      render(data);
    } catch (err) {
      document.getElementById('botReply').textContent = '❌ ' + err.message;
    }
  });
}
async function loadCheckin() {
  return withBtnLock('botCheckin', async () => {
    try {
      const data = await api('/api/bot/checkin');
      document.getElementById('botReply').textContent = data.message;
    } catch (err) {
      document.getElementById('botReply').textContent = '❌ ' + err.message;
    }
  });
}

async function loadBotAdviceUI() {
  return withBtnLock('botAdvice', async () => {
    try {
      const data = await api('/api/bot/command', 'POST', { text: '/consejo' });
      document.getElementById('botReply').textContent = data.reply;
    } catch (err) {
      document.getElementById('botReply').textContent = '❌ ' + err.message;
    }
  });
}

function renderRemindersAndPrefs(summary) {
  const prefs = (summary && summary.botPreferences) || {
    dailyCheckinEnabled: true,
    reminderAlertsEnabled: true,
    casheaAlertsEnabled: true
  };
  const dEl = document.getElementById('prefDailyCheckin');
  const rEl = document.getElementById('prefReminderAlerts');
  const cEl = document.getElementById('prefCasheaAlerts');
  if (dEl) dEl.checked = prefs.dailyCheckinEnabled !== false;
  if (rEl) rEl.checked = prefs.reminderAlertsEnabled !== false;
  if (cEl) cEl.checked = prefs.casheaAlertsEnabled !== false;

  const listEl = document.getElementById('remindersList');
  if (!listEl) return;
  const reminders = Array.isArray(summary && summary.reminders) ? summary.reminders : [];
  const active = reminders.filter(r => r.status !== 'done' && !r.completed);
  const dueAlerts = Array.isArray(summary && summary.dueAlerts) ? summary.dueAlerts.filter(a => a.source !== 'reminder') : [];

  if (active.length === 0 && dueAlerts.length === 0) {
    listEl.innerHTML = '<div class="subtitle">Sin recordatorios activos ni vencimientos cercanos.</div>';
    return;
  }
  const typeLabel = { collect: 'Cobrar', pay: 'Pagar', general: 'Aviso' };
  const remHtml = active.map(r => `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 0; border-bottom:1px solid var(--border-subtle);">
      <div>
        <span class="badge-pill ${r.type === 'pay' ? 'bad' : (r.type === 'collect' ? 'warn' : '')}">${escHtml(typeLabel[r.type] || 'Aviso')}</span>
        <strong>${escHtml(r.title)}</strong>
        <div class="subtitle">${formatDateVE(r.dueDate)}${Number(r.amount || 0) > 0 ? ` · ${fmtNum(r.amount)} ${escHtml(r.currency || 'USD')}` : ''}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button type="button" class="small" onclick="completeReminderUI('${escHtml(r.id)}')">Listo</button>
        <button type="button" class="small secondary" onclick="deleteReminderUI('${escHtml(r.id)}')">Borrar</button>
      </div>
    </div>
  `).join('');

  const autoHtml = dueAlerts.map(a => `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 0; border-bottom:1px dashed var(--border-subtle);">
      <div>
        <span class="badge-pill ${a.overdue ? 'bad' : 'warn'}">${a.overdue ? 'Vencido' : (a.dueToday ? 'Hoy' : 'Próximo')}</span>
        <span>${escHtml(a.title)}</span>
        <div class="subtitle">${formatDateVE(a.dueDate)} · ${fmtNum(a.amount)} ${escHtml(a.currency || 'USD')}</div>
      </div>
    </div>
  `).join('');

  listEl.innerHTML = remHtml + autoHtml;
}

function addReminderUI() {
  const titleEl = document.getElementById('remTitle');
  const dueEl = document.getElementById('remDueDate');
  if (!titleEl || !dueEl) return;
  runAction('/api/reminders/add', {
    title: titleEl.value,
    dueDate: dueEl.value,
    type: document.getElementById('remType').value,
    amount: document.getElementById('remAmount').value || 0,
    currency: document.getElementById('remCurrency').value
  }, 'Recordatorio agendado.', ['remTitle', 'remDueDate', 'remAmount']);
}

function completeReminderUI(reminderId) {
  runAction('/api/reminders/done', { reminderId }, 'Recordatorio completado.');
}

function deleteReminderUI(reminderId) {
  runAction('/api/reminders/delete', { reminderId }, 'Recordatorio eliminado.');
}

async function saveBotPreferencesUI() {
  try {
    const data = await api('/api/bot/preferences', 'POST', {
      dailyCheckinEnabled: Boolean(document.getElementById('prefDailyCheckin').checked),
      reminderAlertsEnabled: Boolean(document.getElementById('prefReminderAlerts').checked),
      casheaAlertsEnabled: Boolean(document.getElementById('prefCasheaAlerts').checked)
    });
    currentData = data;
    showToast('Preferencias de alertas guardadas.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function isAdminUrlMode() {
  const hash = String(window.location.hash || '').toLowerCase();
  const params = new URLSearchParams(window.location.search || '');
  return hash === '#admin' || hash === '#/admin' || params.get('admin') === '1';
}

function exitAdminHashMode() {
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', window.location.pathname);
  } else {
    window.location.hash = '';
  }
  showSaasAuthOverlay();
}

function isBiometricReady() {
  const h = window.location.hostname;
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(h);
  return Boolean(window.PublicKeyCredential && navigator.credentials && window.isSecureContext && !isIp);
}

function bufToB64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlToBuf(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function showAuthMode(mode, btn) {
  const adminOnly = mode === 'admin';
  document.getElementById('saasPublicAuthTabs').style.display = adminOnly ? 'none' : 'grid';
  document.getElementById('saasAuthTitle').textContent = adminOnly ? 'Acceso Privado Administrador' : 'Billetera $ / Bs';
  document.getElementById('saasAuthSubtitle').textContent = adminOnly
    ? 'Zona de emergencia del administrador.'
    : 'Tus cuentas en dólares y bolívares, tasas BCV y metas en un solo lugar.';

  document.querySelectorAll('#saasAuthOverlay .subtab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  document.getElementById('authPaneLogin').style.display = mode === 'login' ? 'block' : 'none';
  document.getElementById('authPaneRegister').style.display = mode === 'register' ? 'block' : 'none';
  document.getElementById('authPaneAdmin').style.display = adminOnly ? 'block' : 'none';
  document.getElementById('saasAuthError').style.display = 'none';

  const bioBtn = document.getElementById('biometricLoginBtn');
  const showBioBtn = !adminOnly && mode === 'login' && isBiometricReady();
  if (bioBtn) bioBtn.style.display = showBioBtn ? 'inline-flex' : 'none';
  const bioHint = document.getElementById('bioLoginHint');
  if (bioHint) {
    const hasLocalPasskey = localStorage.getItem('fin_has_passkey_' + window.location.host) === '1';
    bioHint.style.display = (showBioBtn && !hasLocalPasskey) ? 'block' : 'none';
  }
  const instWrap = document.getElementById('authInstallWrap');
  const instBtn = document.getElementById('authInstallBtn');
  const shareBtn = document.getElementById('authShareBtn');
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (instBtn) instBtn.style.display = (!adminOnly && !isStandalone) ? 'inline-flex' : 'none';
  if (shareBtn) shareBtn.style.display = adminOnly ? 'none' : 'inline-flex';
  if (instWrap) instWrap.style.display = adminOnly ? 'none' : 'flex';
}

let lastPublicRequestMsg = '';

function updatePublicRequestSummary() {
  const pkg = (document.getElementById('reqPackage') && document.getElementById('reqPackage').value) || 'personal';
  const tier = (document.getElementById('reqTier') && document.getElementById('reqTier').value) || 'basic';
  const cycle = (document.getElementById('reqCycle') && document.getElementById('reqCycle').value) || 'trial_7d';
  const plans = saasState.plans || {};
  const plan = plans[tier] || { label: formatTierLabel(tier) };
  const pkgLabel = formatPackageLabel(pkg);
  const monthlyUsd = getPackagePriceUsd(tier, pkg, 'monthly');
  const annualUsd = getPackagePriceUsd(tier, pkg, 'annual');

  const tierSel = document.getElementById('reqTier');
  if (tierSel) {
    Array.from(tierSel.options).forEach(opt => {
      const t = opt.value;
      const m = getPackagePriceUsd(t, pkg, 'monthly');
      const a = getPackagePriceUsd(t, pkg, 'annual');
      opt.textContent = `${formatTierLabel(t)} ($${m}/mes · $${a}/año)`;
    });
  }

  const payFields = document.getElementById('reqPayFields');
  if (payFields) payFields.style.display = cycle === 'trial_7d' ? 'none' : 'block';
  const summaryEl = document.getElementById('saasPublicPlansSummary');
  if (summaryEl) {
    if (cycle === 'trial_7d') {
      summaryEl.textContent = `Solicitud de 7 días de prueba gratis (${pkgLabel} · ${plan.label}). Luego puedes renovar por mes ($${monthlyUsd}) o año ($${annualUsd}).`;
    } else if (cycle === 'monthly') {
      summaryEl.textContent = `${pkgLabel} · Plan ${plan.label} · 1 mes: $${monthlyUsd} USD (o equivalente a tasa BCV).`;
    } else {
      summaryEl.textContent = `${pkgLabel} · Plan ${plan.label} · 1 año: $${annualUsd} USD (o equivalente a tasa BCV).`;
    }
  }
}

function renderPublicRequestAccessBox() {
  const regBtn = document.getElementById('authTabRegBtn');
  const formEl = document.getElementById('saasPublicSignupForm');
  const reqEl = document.getElementById('saasRequestAccessBox');
  const openReg = Boolean(saasState.allowPublicRegister);
  if (regBtn) regBtn.textContent = openReg ? 'Crear Cuenta' : 'Solicitar Acceso';
  if (formEl) formEl.style.display = openReg ? 'block' : 'none';
  if (reqEl) reqEl.style.display = openReg ? 'none' : 'block';
  if (openReg) return;

  const b = saasState.billingInfo || {};
  const contactLines = [];
  if (b.pagoMovil) contactLines.push(`• Pago Móvil: ${b.pagoMovil}`);
  if (b.binance) contactLines.push(`• Binance Pay: ${b.binance}`);
  if (b.zelle) contactLines.push(`• Zelle: ${b.zelle}`);
  if (b.instructions) contactLines.push(`• ${b.instructions}`);
  const cBox = document.getElementById('saasPublicContactBox');
  if (cBox) {
    cBox.textContent = contactLines.length > 0 ? `Datos para transferir:\n${contactLines.join('\n')}` : 'Si ya acordaste el pago, coloca la referencia opcional abajo.';
  }
  const tgBtn = document.getElementById('saasPublicTgBtn');
  const waBtn = document.getElementById('saasPublicWaBtn');
  if (tgBtn) tgBtn.style.display = b.telegramHandle ? 'inline-flex' : 'none';
  if (waBtn) waBtn.style.display = b.whatsapp ? 'inline-flex' : 'none';
  updatePublicRequestSummary();
}

function resetAccessRequestForm() {
  document.getElementById('reqAccessFormWrap').style.display = 'block';
  document.getElementById('reqAccessSentBox').style.display = 'none';
  clearInputs(['reqName', 'reqPhone', 'reqEmail', 'reqPin', 'reqPayRef']);
}

async function submitAccessRequest() {
  return withBtnLock('accessReq', async () => {
    try {
      const name = document.getElementById('reqName').value.trim();
      const phone = document.getElementById('reqPhone').value.trim();
      const email = document.getElementById('reqEmail').value.trim();
      const pin = document.getElementById('reqPin').value;
      const requestedPackage = (document.getElementById('reqPackage') && document.getElementById('reqPackage').value) || 'personal';
      const requestedTier = document.getElementById('reqTier').value;
      const requestedCycle = document.getElementById('reqCycle').value;
      const paymentMethod = document.getElementById('reqPayMethod').value;
      const reference = document.getElementById('reqPayRef').value.trim();

      const data = await api('/api/auth/request-access', 'POST', {
        name, phone, email, pin, requestedPackage, requestedTier, requestedCycle, paymentMethod, reference
      });
      const req = data.request || {};
      const cycleTxt = requestedCycle === 'annual' ? '1 año' : (requestedCycle === 'monthly' ? '1 mes' : '7 días gratis');
      lastPublicRequestMsg = `Hola, acabo de enviar mi solicitud para Billetera $ / Bs:\n• Nombre: ${req.name}\n• Contacto: ${req.phone || req.email}\n• Paquete: ${formatPackageLabel(req.requestedPackage)} · Plan: ${formatTierLabel(req.requestedTier)} (${cycleTxt})${req.reference ? `\n• Ref: ${req.reference}` : ''}`;
      document.getElementById('reqAccessSentSummary').textContent =
        `${req.name} (${formatPackageShortLabel(req.requestedPackage)}) · ${req.phone || req.email} · ${cycleTxt}. Cuando el administrador apruebe tu solicitud podrás entrar con tu teléfono y clave.`;
      document.getElementById('reqAccessFormWrap').style.display = 'none';
      document.getElementById('reqAccessSentBox').style.display = 'block';
      document.getElementById('saasAuthError').style.display = 'none';
      clearInputs(['reqPin']);
    } catch (err) {
      showSaasAuthError(err.message);
    }
  }, 'Enviando...');
}

function showSaasAuthError(errMsg = '') {
  const errEl = document.getElementById('saasAuthError');
  if (!errEl) return;
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.style.display = 'block';
  } else {
    errEl.style.display = 'none';
  }
}

function openPublicSupport(channel) {
  const b = saasState.billingInfo || {};
  const msg = lastPublicRequestMsg || 'Hola, solicité acceso a Billetera $ / Bs.';
  if (channel === 'telegram' && b.telegramHandle) {
    const handle = String(b.telegramHandle).replace(/^@+/, '');
    window.open(`https://t.me/${encodeURIComponent(handle)}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    return;
  }
  if (channel === 'whatsapp' && b.whatsapp) {
    const digits = String(b.whatsapp).replace(/\D+/g, '');
    window.open(`https://wa.me/${digits}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  }
}

function togglePasswordVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  if (btn) {
    btn.innerHTML = show
      ? '<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
      : '<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    btn.setAttribute('aria-label', show ? 'Ocultar clave' : 'Mostrar clave');
  }
}

function isStandalonePwa() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function enterAuthFromLanding(mode = 'login') {
  try { localStorage.setItem('fin_skip_landing', '1'); } catch (_) {}
  const land = document.getElementById('publicLandingPane');
  const wrap = document.getElementById('saasAuthInteractiveWrap');
  if (land) land.style.display = 'none';
  if (wrap) wrap.style.display = 'block';
  const btn = mode === 'register'
    ? document.getElementById('authTabRegBtn')
    : document.getElementById('authTabLoginBtn');
  showAuthMode(mode, btn);
}

async function shareApp() {
  const appUrl = window.location.origin;
  const shareText = `Uso Billetera $ / Bs para llevar mi saldo en dólares y bolívares al BCV, Cashea y compromisos fijos.\n\nEs 100% privada (no conecta con bancos ni pide claves bancarias). Pide 7 días gratis aquí:\n${appUrl}`;

  if (navigator.share) {
    try {
      await navigator.share({
        title: 'Billetera $ / Bs',
        text: 'Control financiero en $ y Bs sin conectar con bancos ni pedir claves.',
        url: appUrl
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  openAppModal({
    title: 'Compartir app',
    subtitle: 'Envía un enlace limpio y seguro para recomendar Billetera $ / Bs:',
    fields: [
      { name: 'msg', label: 'Mensaje listo para enviar', value: shareText }
    ],
    confirmLabel: 'Copiar invitación',
    onConfirm: async (vals) => {
      const txt = vals.msg || shareText;
      try {
        await navigator.clipboard.writeText(txt);
        showToast('Invitación copiada. Lista para pegar en WhatsApp o Telegram.', 'success');
      } catch (_) {
        window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, '_blank', 'noopener');
      }
    }
  });
}

function showSaasAuthOverlay(errMsg = '') {
  hideBootSplash();
  document.getElementById('adminPanel').style.display = 'none';
  document.getElementById('mainAppContainer').style.display = 'none';
  document.getElementById('saasAuthOverlay').style.display = 'flex';
  renderPublicRequestAccessBox();

  const ref = new URLSearchParams(window.location.search).get('ref');
  if (ref) {
    try { localStorage.setItem('fin_referred_by', ref.trim()); } catch (_) {}
  }
  const savedRef = localStorage.getItem('fin_referred_by') || '';
  const refBadge = document.getElementById('landingRefBadge');
  if (refBadge) {
    if (savedRef) {
      refBadge.textContent = `Invitado por ${savedRef}`;
      refBadge.style.display = 'inline-flex';
    } else {
      refBadge.style.display = 'none';
    }
  }

  const land = document.getElementById('publicLandingPane');
  const wrap = document.getElementById('saasAuthInteractiveWrap');
  const shouldShowLanding = !isAdminUrlMode()
    && !errMsg
    && !isStandalonePwa()
    && localStorage.getItem('fin_skip_landing') !== '1';

  if (shouldShowLanding && land && wrap) {
    land.style.display = 'block';
    wrap.style.display = 'none';
    document.getElementById('saasAuthTitle').textContent = 'Billetera $ / Bs';
    document.getElementById('saasAuthSubtitle').textContent = 'Gestión financiera personal en dólares y bolívares al BCV.';
  } else {
    if (land) land.style.display = 'none';
    if (wrap) wrap.style.display = 'block';
    if (isAdminUrlMode()) {
      showAuthMode('admin');
    } else {
      showAuthMode('login', document.getElementById('authTabLoginBtn'));
    }
  }

  const errEl = document.getElementById('saasAuthError');
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.style.display = 'block';
  } else {
    errEl.style.display = 'none';
  }
}

function openBotAndPlanTab() {
  openAppView('bot');
}

function formatTierLabel(tier) {
  if (tier === 'pro_byok') return 'Pro (Tu API Gemini)';
  if (tier === 'pro_managed') return 'Pro Todo Incluido';
  return 'Básico';
}

function updateSaasPayPreview() {
  const pkgEl = document.getElementById('saasPayPackage');
  const pkg = pkgEl ? pkgEl.value : getActivePackageType();
  const tierSel = document.getElementById('saasPayTier');
  const tier = tierSel ? tierSel.value : 'basic';
  if (tierSel) {
    Array.from(tierSel.options).forEach(opt => {
      const t = opt.value;
      opt.textContent = `${formatTierLabel(t)} ($${getPackagePriceUsd(t, pkg, 'monthly')}/mes · $${getPackagePriceUsd(t, pkg, 'annual')}/año)`;
    });
  }
  const cycleEl = document.getElementById('saasPayCycle');
  const cycle = cycleEl ? cycleEl.value : 'annual';
  const usd = getPackagePriceUsd(tier, pkg, cycle);
  const bcv = currentData && currentData.summary ? Number(currentData.summary.bcvRate || 0) : 0;
  const bsTxt = bcv > 0 ? ` ≈ ${fmtNum(usd * bcv)} Bs (a tasa BCV ${fmtNum(bcv)})` : ' (define tasa BCV para ver equivalente en Bs)';
  document.getElementById('saasPayAmountPreview').textContent = `Monto ${formatPackageShortLabel(pkg)} (${cycle === 'monthly' ? '1 mes' : '1 año'}): $${fmtNum(usd)} USD${bsTxt}`;
}

function openConfigAccountsTab() {
  openAppView('config');
  const accSubBtn = document.getElementById('subtabBtnAccounts');
  if (accSubBtn) showConfigSubtab('accounts', accSubBtn);
}

function openConfigBiometricTab() {
  openAppView('config');
  const bioSubBtn = document.getElementById('subtabBtnBiometric');
  if (bioSubBtn) showConfigSubtab('biometric', bioSubBtn);
}

let tourActiveIndex = -1;

function getTourStorageKey() {
  const uid = (saasState && saasState.user && saasState.user.id)
    ? saasState.user.id
    : 'local';
  return `fin_spotlight_tour_done_v1_${uid}`;
}

function getTourSteps() {
  const isMobile = window.innerWidth <= 960;
  const pkg = getActivePackageType();
  const step1Desc = pkg === 'business'
    ? 'Aquí ves la caja operativa disponible de tu negocio tras descontar compromisos pendientes.'
    : (pkg === 'personal'
        ? 'Aquí ves cuánto puedes gastar hoy sin tocar tus cuotas de Cashea ni metas.'
        : 'Aquí ves tu saldo disponible neto tras obligaciones de Cashea, compromisos y metas.');
  return [
    {
      title: pkg === 'business' ? 'Caja de tu Negocio' : 'Tu Saldo disponible',
      desc: step1Desc,
      beforeShow: () => openAppView('home'),
      getTarget: () => document.querySelector('#view-home .wallet-hero-card')
    },
    {
      title: 'Actualiza la tasa BCV',
      desc: 'Toca aquí en cualquier momento para sincronizar la tasa BCV oficial o fijar la paralela.',
      beforeShow: () => openAppView('home'),
      getTarget: () => document.getElementById('topBcvPill')
    },
    {
      title: 'Tus cuentas y bancos',
      desc: 'Desde aquí revisas tus saldos y entras a crear nuevos bancos o billeteras.',
      beforeShow: () => openAppView('home'),
      getTarget: () => (isMobile
        ? document.querySelector('#mobileBottomNav .mbn-item[data-view="accounts"]')
        : document.getElementById('btnHomeAccountsAdjust'))
    },
    {
      title: 'Agrega un banco o cuenta',
      desc: 'Aquí agregas tu banco o billetera (ej. Banesco, Mercantil, Zelle, Efectivo o Binance) y su moneda ($ o Bs).',
      beforeShow: () => openConfigAccountsTab(),
      getTarget: () => document.getElementById('cfgAccAddCard')
    },
    {
      title: 'Anota en 3 segundos',
      desc: 'Toca aquí para registrar un egreso, un ingreso o cambiar $ ↔ Bs entre tus cuentas.',
      beforeShow: () => openAppView('home'),
      getTarget: () => (isMobile
        ? document.querySelector('#mobileBottomNav .mbn-cta')
        : document.querySelector('#view-home .wallet-hero-actions'))
    },
    {
      title: (saasState.user && Array.isArray(saasState.user.telegramChatIds) && saasState.user.telegramChatIds.length > 0)
        ? 'Tu Bot de Telegram ya está conectado'
        : 'Conecta tu Bot de Telegram',
      desc: (saasState.user && Array.isArray(saasState.user.telegramChatIds) && saasState.user.telegramChatIds.length > 0)
        ? 'Desde aquí gestionas tu vínculo o agregas otro chat en Telegram cuando quieras.'
        : 'Vincula tu Telegram en 1 toque para anotar desde el chat (¡nunca pedimos claves bancarias!).',
      beforeShow: () => openAppView('bot'),
      getTarget: () => {
        const tg = document.getElementById('tgBotCard');
        if (tg && tg.offsetParent !== null) return tg;
        const bar = document.getElementById('saasTgConnectedBar');
        if (bar && bar.offsetParent !== null) return bar;
        return document.getElementById('botReply') || document.getElementById('view-bot');
      }
    }
  ];
}

function positionTourStep() {
  const overlay = document.getElementById('tourOverlay');
  if (!overlay || !overlay.classList.contains('open')) return;
  const steps = getTourSteps();
  const step = steps[tourActiveIndex];
  if (!step) return;

  const target = step.getTarget ? step.getTarget() : null;
  const spot = document.getElementById('tourSpotlight');
  const hit = document.getElementById('tourHitArea');
  const tip = document.getElementById('tourTooltip');
  const fallback = document.getElementById('tourBackdropFallback');
  if (!spot || !hit || !tip) return;

  if (!target || target.offsetParent === null) {
    spot.style.display = 'none';
    hit.style.display = 'none';
    if (fallback) fallback.style.background = 'rgba(7, 10, 18, 0.75)';
    tip.style.left = `${Math.max(12, Math.round((window.innerWidth - tip.offsetWidth) / 2))}px`;
    tip.style.top = `${Math.max(24, Math.round((window.innerHeight - tip.offsetHeight) / 2))}px`;
    return;
  }

  if (fallback) fallback.style.background = 'transparent';
  spot.style.display = 'block';
  hit.style.display = 'block';

  const r = target.getBoundingClientRect();
  const pad = 6;
  const top = Math.max(4, Math.round(r.top - pad));
  const left = Math.max(4, Math.round(r.left - pad));
  const width = Math.min(window.innerWidth - 8, Math.round(r.width + pad * 2));
  const height = Math.round(r.height + pad * 2);

  spot.style.top = `${top}px`;
  spot.style.left = `${left}px`;
  spot.style.width = `${width}px`;
  spot.style.height = `${height}px`;

  hit.style.top = `${top}px`;
  hit.style.left = `${left}px`;
  hit.style.width = `${width}px`;
  hit.style.height = `${height}px`;

  const tipW = tip.offsetWidth || 320;
  const tipH = tip.offsetHeight || 165;
  const spaceBelow = window.innerHeight - (top + height);
  const spaceAbove = top;

  let tipTop;
  if (spaceBelow >= tipH + 18) {
    tipTop = top + height + 12;
  } else if (spaceAbove >= tipH + 18) {
    tipTop = top - tipH - 12;
  } else {
    tipTop = Math.max(12, Math.min(window.innerHeight - tipH - 12, Math.round((window.innerHeight - tipH) / 2)));
  }

  let tipLeft = Math.round(left + width / 2 - tipW / 2);
  tipLeft = Math.max(12, Math.min(window.innerWidth - tipW - 12, tipLeft));

  tip.style.top = `${tipTop}px`;
  tip.style.left = `${tipLeft}px`;
}

function showTourStep(idx) {
  const steps = getTourSteps();
  if (idx < 0 || idx >= steps.length) {
    finishOnboardingTour();
    return;
  }
  tourActiveIndex = idx;
  const step = steps[idx];
  const overlay = document.getElementById('tourOverlay');
  if (!overlay) return;

  if (typeof step.beforeShow === 'function') {
    step.beforeShow();
  }

  document.getElementById('tourStepPill').textContent = `Paso ${idx + 1} de ${steps.length}`;
  document.getElementById('tourTitle').textContent = step.title;
  document.getElementById('tourDesc').textContent = step.desc;
  document.getElementById('tourNextBtn').textContent = idx === steps.length - 1 ? '¡Empezar!' : 'Siguiente →';

  overlay.style.display = 'block';
  requestAnimationFrame(() => overlay.classList.add('open'));

  const target = step.getTarget ? step.getTarget() : null;
  if (target && typeof target.scrollIntoView === 'function') {
    const rect = target.getBoundingClientRect();
    if (rect.top < 64 || rect.bottom > window.innerHeight - 84) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  setTimeout(() => positionTourStep(), 90);
  setTimeout(() => positionTourStep(), 260);
}

function startOnboardingTour(force = false) {
  if (!force) {
    try {
      if (localStorage.getItem(getTourStorageKey()) === '1') return;
    } catch (_) {}
  }
  const mainEl = document.getElementById('mainAppContainer');
  if (!mainEl || mainEl.style.display === 'none') return;
  toggleSideDrawer(false);
  showTourStep(0);
}

function advanceOnboardingTour() {
  if (tourActiveIndex < 0) return;
  showTourStep(tourActiveIndex + 1);
}

function finishOnboardingTour() {
  try { localStorage.setItem(getTourStorageKey(), '1'); } catch (_) {}
  tourActiveIndex = -1;
  const overlay = document.getElementById('tourOverlay');
  if (overlay) {
    overlay.classList.remove('open');
    setTimeout(() => { overlay.style.display = 'none'; }, 220);
  }
  openAppView('home');
}

function skipOnboardingTour() {
  finishOnboardingTour();
}

function maybeAutoStartTour() {
  try {
    if (localStorage.getItem(getTourStorageKey()) === '1') return;
  } catch (_) {}
  setTimeout(() => startOnboardingTour(false), 320);
}

window.addEventListener('resize', () => {
  if (tourActiveIndex >= 0) positionTourStep();
});

function dismissQuickStart() {
  finishOnboardingTour();
}

function dismissBioPrompt() {
  try { localStorage.setItem('fin_hide_bio_prompt', '1'); } catch (_) {}
}

function renderQuickStartBanner() {
  // Reemplazado por la guía interactiva Spotlight (#tourOverlay)
}

function toggleTelegramManageMode(forceOpen) {
  window._tgManagePanelOpen = forceOpen !== undefined ? Boolean(forceOpen) : !window._tgManagePanelOpen;
  renderSaasUserUi();
}

function toggleTelegramSetupGuide(forceOpen) {
  const guide = document.getElementById('tgSetupGuide');
  const btn = document.getElementById('tgToggleGuideBtn');
  if (!guide) return;
  const nextOpen = forceOpen !== undefined ? Boolean(forceOpen) : (guide.style.display === 'none');
  guide.style.display = nextOpen ? 'block' : 'none';
  if (btn) btn.textContent = nextOpen ? 'Ocultar guía' : '+ Vincular otro';
}

function toggleGeminiKeyEdit(forceOpen) {
  const editWrap = document.getElementById('saasGeminiEditWrap');
  const row = document.getElementById('saasGeminiConfiguredRow');
  const cancelBtn = document.getElementById('saasGeminiCancelEditBtn');
  const hasKey = Boolean(saasState.user && saasState.user.hasGeminiKey);
  if (!editWrap || !row) return;
  const openEdit = forceOpen !== undefined ? Boolean(forceOpen) : !hasKey || editWrap.style.display === 'none';
  editWrap.style.display = openEdit ? 'block' : 'none';
  row.style.display = (!openEdit && hasKey) ? 'flex' : 'none';
  if (cancelBtn) cancelBtn.style.display = (openEdit && hasKey) ? 'inline-flex' : 'none';
}

function renderSaasUserUi() {
  const u = saasState.user;
  if (!u) return;
  renderQuickStartBanner();

  const initials = String(u.name || 'U').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || 'U';
  const avatarEl = document.getElementById('drawerAvatar');
  if (avatarEl) avatarEl.textContent = initials;

  document.getElementById('saasUserName').textContent = u.name;
  document.getElementById('saasUserPlanBadge').textContent = `${formatPackageShortLabel(u.packageType)} · ${formatTierLabel(u.planTier)}`;
  const payPkgEl = document.getElementById('saasPayPackage');
  if (payPkgEl && !payPkgEl.dataset.userTouched && u.packageType) {
    payPkgEl.value = u.packageType;
    payPkgEl.onchange = () => {
      payPkgEl.dataset.userTouched = '1';
      updateSaasPayPreview();
    };
  }
  const lic = u.license || {};
  const expText = u.expiresAt ? ` · Vence ${formatDateVE(u.expiresAt)} (${lic.daysRemaining || 0}d)` : '';
  const statusLabel = lic.effectiveStatus === 'trial' ? 'Prueba gratis' : (lic.active ? 'Activo' : 'Vencido / Susp.');
  document.getElementById('saasUserLicenseText').textContent = ` · ${statusLabel}${expText}`;

  const adminBadge = document.getElementById('drawerAdminBadge');
  const adminNavBtn = document.getElementById('navAdminBtn');
  const isAdm = Boolean(saasState.isAdmin || u.isAdmin);
  if (adminBadge) adminBadge.style.display = isAdm ? 'inline-flex' : 'none';
  if (adminNavBtn) adminNavBtn.style.display = isAdm ? 'inline-flex' : 'none';

  const logoutNavBtn = document.getElementById('navLogoutBtn');
  if (logoutNavBtn) logoutNavBtn.style.display = 'inline-flex';
  const secCfgBtn = document.getElementById('cfgSecurityBtn');
  if (secCfgBtn) secCfgBtn.style.display = 'none';

  const expiredEl = document.getElementById('saasExpiredBanner');
  if (!lic.active) {
    expiredEl.style.display = 'flex';
    expiredEl.style.justifyContent = 'space-between';
    expiredEl.style.alignItems = 'center';
    expiredEl.style.gap = '10px';
    expiredEl.innerHTML = `<span>Tu suscripción venció o está suspendida. Tu respaldo JSON sigue disponible, pero las operaciones están pausadas.</span><button type="button" class="small" onclick="openBotAndPlanTab()">Renovar ahora</button>`;
  } else {
    expiredEl.style.display = 'none';
  }

  document.getElementById('saasBotPlanBox').style.display = 'block';
  const cleanBotUser = saasState.botUsername ? saasState.botUsername.replace(/^@+/, '') : '';
  document.getElementById('saasBotHandle').textContent = cleanBotUser ? `@${cleanBotUser}` : 'el bot oficial';
  document.getElementById('saasLinkCommandBox').textContent = `/vincular ${u.linkCode || '------'}`;
  const deepLinkBtn = document.getElementById('saasDeepLinkBtn');
  if (deepLinkBtn) {
    if (cleanBotUser && u.linkCode) {
      deepLinkBtn.href = `https://t.me/${encodeURIComponent(cleanBotUser)}?start=${encodeURIComponent(u.linkCode)}`;
      deepLinkBtn.style.display = 'inline-flex';
    } else {
      deepLinkBtn.style.display = 'none';
    }
  }

  const chats = Array.isArray(u.telegramChatIds) ? u.telegramChatIds : [];
  const setupCard = document.getElementById('tgBotCard');
  const connectedBar = document.getElementById('saasTgConnectedBar');
  const connectedCount = document.getElementById('saasTgConnectedCount');
  const closeManageBtn = document.getElementById('tgCloseManageBtn');
  const tgToggleBtn = document.getElementById('tgToggleGuideBtn');
  const tgSetupGuide = document.getElementById('tgSetupGuide');
  if (chats.length === 0) {
    window._tgManagePanelOpen = false;
    if (setupCard) setupCard.style.display = 'block';
    if (connectedBar) connectedBar.style.display = 'none';
    if (closeManageBtn) closeManageBtn.style.display = 'none';
    document.getElementById('saasLinkedChatsList').innerHTML = '<div class="subtitle">Sin chats vinculados aún.</div>';
    if (tgToggleBtn) tgToggleBtn.style.display = 'none';
    if (tgSetupGuide) tgSetupGuide.style.display = 'block';
  } else {
    if (setupCard) setupCard.style.display = window._tgManagePanelOpen ? 'block' : 'none';
    if (connectedBar) connectedBar.style.display = 'flex';
    if (connectedCount) connectedCount.textContent = chats.length === 1 ? '(1 chat)' : `(${chats.length} chats)`;
    if (closeManageBtn) closeManageBtn.style.display = 'inline-flex';
    document.getElementById('saasLinkedChatsList').innerHTML = `
      <div class="status-row" style="margin-bottom:0;">
        <span style="font-size:0.85rem;"><span class="ok" style="font-weight:700;">✓ Telegram conectado</span></span>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${chats.map(cid => `
            <span style="display:inline-flex; align-items:center; gap:6px; background:var(--surface-2); border:1px solid var(--border); border-radius:8px; padding:3px 8px; font-size:0.8rem;">
              <span>Chat ${escHtml(cid)}</span>
              <button type="button" class="small secondary" onclick="saasUnlinkChat('${escHtml(cid)}')">Desvincular</button>
            </span>
          `).join('')}
        </div>
      </div>
    `;
    if (tgToggleBtn) {
      tgToggleBtn.style.display = 'inline-flex';
      tgToggleBtn.textContent = '+ Vincular otro';
    }
    if (tgSetupGuide) tgSetupGuide.style.display = 'none';
  }

  document.getElementById('saasPlanSummaryText').textContent = `Paquete actual: ${formatPackageLabel(u.packageType)} · Plan: ${formatTierLabel(u.planTier)} · Estado: ${statusLabel}${expText}`;
  const isByok = u.planTier === 'pro_byok';
  document.getElementById('saasByokWrap').style.display = isByok ? 'block' : 'none';
  document.getElementById('saasBasicAiHint').style.display = u.planTier === 'basic' ? 'block' : 'none';
  const maskText = u.hasGeminiKey ? u.geminiKeyMask : 'Sin configurar';
  document.getElementById('saasGeminiMaskLabel').textContent = maskText;
  const emptyMaskEl = document.getElementById('saasGeminiMaskEmptyLabel');
  if (emptyMaskEl) emptyMaskEl.textContent = maskText;
  if (isByok) toggleGeminiKeyEdit(!u.hasGeminiKey);
  renderBillingInstructions();
  renderBiometricPanel();
  updateSaasPayPreview();
}

function renderBillingInstructions() {
  const box = document.getElementById('saasBillingInstructionsBox');
  const tgBtn = document.getElementById('saasPayTelegramBtn');
  const waBtn = document.getElementById('saasPayWhatsappBtn');
  if (!box) return;
  const b = saasState.billingInfo || {};
  const lines = [];
  if (b.pagoMovil) lines.push(`• Pago Móvil: ${b.pagoMovil}`);
  if (b.binance) lines.push(`• Binance Pay: ${b.binance}`);
  if (b.zelle) lines.push(`• Zelle: ${b.zelle}`);
  if (b.telegramHandle) lines.push(`• Confirmar por Telegram: @${b.telegramHandle.replace(/^@+/, '')}`);
  if (b.whatsapp) lines.push(`• WhatsApp: +${b.whatsapp.replace(/^\+/, '')}`);
  if (b.instructions) lines.push(`• Nota: ${b.instructions}`);

  box.textContent = lines.length > 0
    ? `Dónde realizar tu pago:\n${lines.join('\n')}`
    : 'El administrador aún no cargó los datos bancarios aquí. Escríbele para confirmar tu pago y reporta tu referencia abajo.';

  if (tgBtn) tgBtn.style.display = b.telegramHandle ? 'inline-flex' : 'none';
  if (waBtn) waBtn.style.display = b.whatsapp ? 'inline-flex' : 'none';
}

function buildPaymentMessageText() {
  const u = saasState.user || {};
  const pkgEl = document.getElementById('saasPayPackage');
  const pkg = pkgEl ? pkgEl.value : getActivePackageType();
  const tier = document.getElementById('saasPayTier').value;
  const cycle = (document.getElementById('saasPayCycle') && document.getElementById('saasPayCycle').value) || 'annual';
  const method = document.getElementById('saasPayMethod').value;
  const ref = document.getElementById('saasPayRef').value.trim();
  const usd = getPackagePriceUsd(tier, pkg, cycle);
  const bcv = currentData && currentData.summary ? Number(currentData.summary.bcvRate || 0) : 0;
  const bsTxt = bcv > 0 ? ` (${fmtNum(usd * bcv)} Bs a BCV)` : '';
  return [
    `Hola, soy ${u.name || 'cliente'} (${u.phone || u.email || ''}).`,
    `Quiero activar/renovar ${formatPackageLabel(pkg)} · Plan ${formatTierLabel(tier)} por ${cycle === 'monthly' ? '1 mes' : '1 año'} ($${fmtNum(usd)} USD${bsTxt}).`,
    `Método: ${method}${ref ? ` · Ref: ${ref}` : ''}.`,
    'Aquí te envío mi comprobante.'
  ].join('\n');
}

function openBillingTelegram() {
  const b = saasState.billingInfo || {};
  const handle = String(b.telegramHandle || '').trim().replace(/^@+/, '');
  if (!handle) { showToast('No hay usuario de Telegram configurado aún.', 'error'); return; }
  window.open(`https://t.me/${encodeURIComponent(handle)}?text=${encodeURIComponent(buildPaymentMessageText())}`, '_blank', 'noopener');
}

function openBillingWhatsApp() {
  const b = saasState.billingInfo || {};
  const digits = String(b.whatsapp || '').replace(/\D+/g, '');
  if (!digits) { showToast('No hay número de WhatsApp configurado aún.', 'error'); return; }
  window.open(`https://wa.me/${digits}?text=${encodeURIComponent(buildPaymentMessageText())}`, '_blank', 'noopener');
}

function toggleBioSetupWrap(forceOpen) {
  const wrap = document.getElementById('cfgBioSetupWrap');
  const row = document.getElementById('cfgBioConfiguredRow');
  const cancelBtn = document.getElementById('cfgBioCancelAddBtn');
  const passkeys = (saasState.user && Array.isArray(saasState.user.passkeys)) ? saasState.user.passkeys : [];
  const hasAny = passkeys.length > 0;
  if (!wrap || !row) return;
  const openSetup = forceOpen !== undefined ? Boolean(forceOpen) : (!hasAny || wrap.style.display === 'none');
  wrap.style.display = openSetup ? 'block' : 'none';
  row.style.display = (!openSetup && hasAny) ? 'flex' : 'none';
  if (cancelBtn) cancelBtn.style.display = (openSetup && hasAny) ? 'inline-flex' : 'none';
}

function renderBiometricPanel() {
  const btn = document.getElementById('subtabBtnBiometric');
  if (btn) btn.style.display = saasState.saasMode ? 'block' : 'none';
  const hintEl = document.getElementById('cfgBiometricHint');
  const listEl = document.getElementById('cfgPasskeysList');
  const countEl = document.getElementById('cfgBioCountLabel');
  if (!hintEl || !listEl) return;

  const passkeys = (saasState.user && Array.isArray(saasState.user.passkeys)) ? saasState.user.passkeys : [];
  if (passkeys.length > 0) {
    localStorage.setItem('fin_has_passkey_' + window.location.host, '1');
  } else {
    localStorage.removeItem('fin_has_passkey_' + window.location.host);
  }
  if (countEl) countEl.textContent = String(passkeys.length);
  toggleBioSetupWrap(passkeys.length === 0);

  if (!window.PublicKeyCredential) {
    hintEl.textContent = 'Este navegador no soporta biometría web (WebAuthn). Puedes usar tu clave normal.';
  } else if (/^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname)) {
    const portSuffix = window.location.port ? `:${window.location.port}` : ':3000';
    hintEl.textContent = `Para usar Huella / Face ID en local abre http://localhost${portSuffix} (en https:// funciona directo).`;
  } else {
    hintEl.textContent = '';
  }

  listEl.innerHTML = passkeys.length === 0
    ? '<div class="account-row"><span class="subtitle">Sin dispositivos registrados aún.</span></div>'
    : passkeys.map(p => `
        <div class="account-row">
          <span><strong>${escHtml(p.label)}</strong> · ${formatDateVE(p.createdAt)}</span>
          <button type="button" class="small secondary" onclick="deleteBiometricPasskey('${escHtml(p.id)}')">Desactivar</button>
        </div>
      `).join('');
}

async function registerBiometricPasskey() {
  if (!isBiometricReady()) {
    const portSuffix = window.location.port ? `:${window.location.port}` : ':3000';
    showToast(`Abre el sistema en https:// o http://localhost${portSuffix} para registrar biometría.`, 'error');
    return;
  }
  return withBtnLock('bioReg', async () => {
    try {
      const opts = await api('/api/auth/webauthn/register/options', 'POST', {});
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge: b64UrlToBuf(opts.challenge),
          rp: opts.rp,
          user: {
            id: b64UrlToBuf(opts.user.id),
            name: opts.user.name,
            displayName: opts.user.displayName
          },
          pubKeyCredParams: opts.pubKeyCredParams,
          authenticatorSelection: opts.authenticatorSelection,
          hints: ['client-device'],
          timeout: opts.timeout
        }
      });
      if (!cred || !cred.response || typeof cred.response.getPublicKey !== 'function') {
        throw new Error('Tu navegador no permite exportar la llave pública biométrica.');
      }
      const spki = cred.response.getPublicKey();
      if (!spki) throw new Error('No se obtuvo la llave pública del autenticador.');
      const label = document.getElementById('cfgBioLabel').value.trim() || 'Mi Dispositivo';
      const verified = await api('/api/auth/webauthn/register/verify', 'POST', {
        challengeToken: opts.challengeToken,
        credentialId: bufToB64Url(cred.rawId),
        clientDataJSON: bufToB64Url(cred.response.clientDataJSON),
        publicKeySpki: bufToB64Url(spki),
        label
      });
      saasState.user = verified.user;
      localStorage.setItem('fin_has_passkey_' + window.location.host, '1');
      clearInputs(['cfgBioLabel']);
      renderBiometricPanel();
      renderQuickStartBanner();
      showToast('Huella / Face ID activado en este dispositivo.', 'success');
    } catch (err) {
      const msg = (err && err.name === 'NotAllowedError')
        ? 'Registro biométrico cancelado o no autorizado en el dispositivo.'
        : (err.message || 'No se pudo activar la biometría.');
      showToast(msg, 'error');
    }
  });
}

async function deleteBiometricPasskey(credentialId) {
  openAppModal({
    title: 'Quitar acceso biométrico',
    subtitle: 'Tendrás que usar tu clave manual en este dispositivo si quitas la huella/Face ID.',
    confirmLabel: 'Quitar dispositivo',
    confirmDanger: true,
    onConfirm: async () => {
      const res = await api('/api/auth/webauthn/delete', 'POST', { credentialId });
      saasState.user = res.user;
      renderBiometricPanel();
      renderQuickStartBanner();
      showToast('Acceso biométrico eliminado.', 'success');
    }
  });
}

async function enterPersonalDashboardAfterAuth(res) {
  if (res.token) localStorage.setItem(SESSION_STORAGE_KEY, res.token);
  saasState.user = res.user;
  saasState.isAdmin = Boolean(res.isAdmin || (res.user && res.user.isAdmin));
  document.getElementById('saasAuthOverlay').style.display = 'none';
  document.getElementById('adminPanel').style.display = 'none';
  document.getElementById('mainAppContainer').style.display = 'flex';
  const stateData = await api('/api/state');
  render(stateData);
  openAppView('home');
  maybeAutoStartTour();
}

async function loginWithBiometrics() {
  if (!isBiometricReady()) {
    const portSuffix = window.location.port ? `:${window.location.port}` : ':3000';
    showSaasAuthOverlay(`La biometría requiere https:// o http://localhost${portSuffix}.`);
    return;
  }
  return withBtnLock('bioLogin', async () => {
    try {
      const opts = await api('/api/auth/webauthn/login/options', 'POST', {});
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: b64UrlToBuf(opts.challenge),
          rpId: opts.rpId,
          timeout: opts.timeout,
          userVerification: opts.userVerification,
          hints: ['client-device']
        }
      });
      const res = await api('/api/auth/webauthn/login/verify', 'POST', {
        challengeToken: opts.challengeToken,
        credentialId: bufToB64Url(assertion.rawId),
        clientDataJSON: bufToB64Url(assertion.response.clientDataJSON),
        authenticatorData: bufToB64Url(assertion.response.authenticatorData),
        signature: bufToB64Url(assertion.response.signature)
      });
      localStorage.setItem('fin_has_passkey_' + window.location.host, '1');
      await enterPersonalDashboardAfterAuth(res);
    } catch (err) {
      const msg = (err && (err.name === 'NotAllowedError' || err.name === 'AbortError'))
        ? 'No hay huella guardada aquí o cancelaste. Si es tu primera vez, entra con tu clave y actívala en Configuración → Huella / Face ID.'
        : (err.message || 'No se pudo validar la huella / Face ID.');
      showSaasAuthError(msg);
    }
  }, 'Verificando...');
}

async function submitSaasLogin() {
  return withBtnLock('saasLogin', async () => {
    const identifier = document.getElementById('saasLoginId').value.trim();
    const pin = document.getElementById('saasLoginPin').value;
    try {
      const data = await api('/api/auth/login', 'POST', { identifier, pin });
      document.getElementById('saasLoginPin').value = '';
      await enterPersonalDashboardAfterAuth(data);
    } catch (err) {
      showSaasAuthError(err.message);
    }
  }, 'Entrando...');
}

async function submitSaasRegister() {
  return withBtnLock('saasRegister', async () => {
    try {
      const data = await api('/api/auth/register', 'POST', {
        name: document.getElementById('saasRegName').value,
        phone: document.getElementById('saasRegPhone').value,
        email: document.getElementById('saasRegEmail').value,
        pin: document.getElementById('saasRegPin').value
      });
      clearInputs(['saasRegPin']);
      await enterPersonalDashboardAfterAuth(data);
      showToast('¡Cuenta creada con 7 días de prueba!', 'success');
    } catch (err) {
      showSaasAuthError(err.message);
    }
  }, 'Creando cuenta...');
}

async function submitAdminLogin() {
  return withBtnLock('adminLogin', async () => {
    try {
      const pin = document.getElementById('saasAdminPin').value;
      const data = await api('/api/admin/login', 'POST', { pin });
      if (data.token) localStorage.setItem(SESSION_STORAGE_KEY, data.token);
      saasState.isAdmin = true;
      saasState.user = null;
      document.getElementById('saasAdminPin').value = '';
      document.getElementById('saasAuthOverlay').style.display = 'none';
      document.getElementById('mainAppContainer').style.display = 'none';
      document.getElementById('adminPanel').style.display = 'block';
      await loadAdminOverview();
    } catch (err) {
      showSaasAuthError(err.message);
    }
  }, 'Entrando...');
}

async function switchPersonalToAdmin() {
  toggleSideDrawer(false);
  document.getElementById('mainAppContainer').style.display = 'none';
  document.getElementById('adminPanel').style.display = 'block';
  await loadAdminOverview();
}

async function switchAdminToPersonal() {
  if (!saasState.user) return;
  document.getElementById('adminPanel').style.display = 'none';
  document.getElementById('mainAppContainer').style.display = 'flex';
  if (!currentData) {
    const stateData = await api('/api/state');
    render(stateData);
  }
  openAppView('home');
}

async function logoutSaas() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  localStorage.removeItem(SESSION_STORAGE_KEY);
  saasState.user = null;
  saasState.isAdmin = false;
  currentData = null;
  toggleSideDrawer(false);
  clearInputs(['saasLoginPin', 'saasAdminPin', 'saasGeminiKeyInput']);
  showSaasAuthOverlay();
}

async function copySaasLinkCmd() {
  const cmd = document.getElementById('saasLinkCommandBox').textContent.trim();
  try {
    await navigator.clipboard.writeText(cmd);
    showToast(`Copiado: ${cmd}`, 'success');
  } catch (_) {
    showToast(`Copia este comando: ${cmd}`, 'success');
  }
}

async function saasRegenerateLinkCode() {
  return withBtnLock('regenLink', async () => {
    try {
      const data = await api('/api/user/telegram/regenerate', 'POST', {});
      saasState.user = data.user;
      renderSaasUserUi();
      showToast('Nuevo código de vinculación generado.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function saasUnlinkChat(chatId) {
  openAppModal({
    title: 'Desvincular Telegram',
    subtitle: `Se desconectará el chat ${chatId} de tu cuenta. Podrás volver a vincularlo luego.`,
    confirmLabel: 'Desvincular',
    confirmDanger: true,
    onConfirm: async () => {
      const data = await api('/api/user/telegram/unlink', 'POST', { chatId });
      saasState.user = data.user;
      renderSaasUserUi();
      showToast('Chat desvinculado.', 'success');
    }
  });
}

async function saasSaveGeminiKey() {
  const apiKey = document.getElementById('saasGeminiKeyInput').value.trim();
  if (!apiKey) { showToast('Pega primero tu API Key de Gemini.', 'error'); return; }
  return withBtnLock('saveGem', async () => {
    try {
      const data = await api('/api/user/gemini', 'POST', { apiKey });
      saasState.user = data.user;
      document.getElementById('saasGeminiKeyInput').value = '';
      renderSaasUserUi();
      showToast('Clave Gemini guardada y cifrada.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function saasTestGeminiKey() {
  return withBtnLock('testGem', async () => {
    try {
      const data = await api('/api/user/gemini/test', 'POST', {});
      showToast(data.message || 'Clave válida.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Probando...');
}

function saasDeleteGeminiKey() {
  openAppModal({
    title: 'Quitar clave de Gemini',
    subtitle: 'Se borrará tu API Key cifrada de Google AI Studio. Podrás volver a guardarla cuando quieras.',
    confirmLabel: 'Quitar clave',
    confirmDanger: true,
    onConfirm: async () => {
      const data = await api('/api/user/gemini', 'POST', { apiKey: '' });
      saasState.user = data.user;
      renderSaasUserUi();
      showToast('Clave Gemini eliminada.', 'success');
    }
  });
}

async function saasSubmitPaymentReport() {
  return withBtnLock('payReport', async () => {
    try {
      await api('/api/billing/report', 'POST', {
        requestedPackage: document.getElementById('saasPayPackage') ? document.getElementById('saasPayPackage').value : getActivePackageType(),
        requestedTier: document.getElementById('saasPayTier').value,
        billingCycle: document.getElementById('saasPayCycle').value,
        paymentMethod: document.getElementById('saasPayMethod').value,
        reference: document.getElementById('saasPayRef').value,
        note: document.getElementById('saasPayNote').value
      });
      clearInputs(['saasPayRef', 'saasPayNote']);
      showToast('Comprobante enviado al administrador para aprobación.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Enviando...');
}

let adminCache = { users: [], payments: [], accessRequests: [], securityLogs: [] };
let admUserFilter = 'all';
let lastAdminReply = { phone: '', text: '' };
let activeModalConfig = null;

function openAppModal({
  title = 'Confirmar',
  subtitle = '',
  fields = [],
  confirmLabel = 'Confirmar',
  confirmDanger = false,
  onConfirm = null
} = {}) {
  const modal = document.getElementById('appModal');
  if (!modal) return;
  activeModalConfig = { fields, onConfirm };
  document.getElementById('appModalTitle').textContent = title;
  const subEl = document.getElementById('appModalSubtitle');
  subEl.textContent = subtitle || '';
  subEl.style.display = subtitle ? 'block' : 'none';
  const errEl = document.getElementById('appModalError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const fieldsEl = document.getElementById('appModalFields');
  fieldsEl.innerHTML = (fields || []).map((f, idx) => {
    const isPw = f.type === 'password';
    const inpHtml = `<input
        id="appModalField_${idx}"
        type="${escHtml(f.type || 'text')}"
        ${f.inputmode ? `inputmode="${escHtml(f.inputmode)}"` : ''}
        value="${escHtml(f.value != null ? f.value : '')}"
        placeholder="${escHtml(f.placeholder || '')}"
        style="width:100%;"
        onkeydown="if(event.key==='Enter'){event.preventDefault();submitAppModal();}"
      />`;
    return `
      <div>
        ${f.label ? `<label for="appModalField_${idx}">${escHtml(f.label)}</label>` : ''}
        ${isPw ? `<div class="pw-wrap">${inpHtml}<button type="button" class="pw-toggle" onclick="togglePasswordVisibility('appModalField_${idx}', this)" aria-label="Mostrar u ocultar clave"><svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button></div>` : inpHtml}
      </div>
    `;
  }).join('');

  const confirmBtn = document.getElementById('appModalConfirmBtn');
  confirmBtn.textContent = confirmLabel;
  confirmBtn.className = confirmDanger ? 'danger' : '';
  confirmBtn.disabled = false;
  modal.style.display = 'flex';
  setTimeout(() => {
    const firstInput = fieldsEl.querySelector('input');
    if (firstInput) firstInput.focus();
  }, 40);
}

function closeAppModal() {
  const modal = document.getElementById('appModal');
  if (modal) modal.style.display = 'none';
  activeModalConfig = null;
}

async function submitAppModal() {
  if (!activeModalConfig || typeof activeModalConfig.onConfirm !== 'function') {
    closeAppModal();
    return;
  }
  const values = {};
  (activeModalConfig.fields || []).forEach((f, idx) => {
    const el = document.getElementById(`appModalField_${idx}`);
    values[f.name] = el ? el.value : '';
  });
  const btn = document.getElementById('appModalConfirmBtn');
  const errEl = document.getElementById('appModalError');
  const prevText = btn ? btn.textContent : 'Confirmar';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Procesando...';
  }
  if (errEl) errEl.style.display = 'none';
  try {
    const ok = await activeModalConfig.onConfirm(values);
    if (ok !== false) closeAppModal();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || 'No se pudo completar la acción.';
      errEl.style.display = 'block';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}

function showAdminReplyBanner(phone, text) {
  lastAdminReply = { phone: String(phone || '').replace(/\D+/g, ''), text };
  const banner = document.getElementById('admReplyBanner');
  const txtEl = document.getElementById('admReplyText');
  const waBtn = document.getElementById('admReplyWaBtn');
  if (!banner || !txtEl) return;
  txtEl.textContent = text;
  if (waBtn) waBtn.style.display = lastAdminReply.phone ? 'inline-flex' : 'none';
  banner.style.display = 'block';
}

async function copyAdminReply() {
  if (!lastAdminReply.text) return;
  try {
    await navigator.clipboard.writeText(lastAdminReply.text);
    showToast('Mensaje copiado.', 'success');
  } catch (_) {}
}

function openAdminReplyWa() {
  if (!lastAdminReply.phone) return;
  window.open(`https://wa.me/${lastAdminReply.phone}?text=${encodeURIComponent(lastAdminReply.text)}`, '_blank', 'noopener');
}

function formatStatusEs(status) {
  const map = {
    pending: 'Pendiente',
    approved: 'Aprobado',
    rejected: 'Rechazado',
    trial: 'Prueba gratis',
    active: 'Activo',
    expired: 'Vencido',
    suspended: 'Suspendido',
    pending_payment: 'Pago pendiente'
  };
  return map[String(status || '').toLowerCase()] || status || '—';
}

function formatContactLine(phone, email) {
  const parts = [];
  if (phone) {
    const p = String(phone);
    const formatted = (p.startsWith('58') && p.length >= 12) ? `+${p.slice(0, 2)} ${p.slice(2)}` : p;
    parts.push(`Tel: ${formatted}`);
  }
  if (email) parts.push(`Correo: ${email}`);
  return parts.join(' · ') || 'Sin contacto';
}

function matchesAdminFilter(u, filter) {
  const lic = u.license || {};
  const st = lic.effectiveStatus || u.planStatus;
  if (filter === 'expiring') {
    return Boolean(lic.active && typeof lic.daysRemaining === 'number' && lic.daysRemaining <= 5);
  }
  if (filter === 'expired') return !lic.active && st !== 'suspended';
  if (filter === 'trial') return Boolean(lic.active && st === 'trial');
  if (filter === 'suspended') return u.planStatus === 'suspended';
  if (filter === 'admins') return Boolean(u.isAdmin);
  if (filter === 'pkg_personal') return (u.packageType || 'full') === 'personal';
  if (filter === 'pkg_business') return (u.packageType || 'full') === 'business';
  if (filter === 'pkg_full') return (u.packageType || 'full') === 'full';
  return true;
}

function setAdminUserFilter(filter) {
  admUserFilter = filter || 'all';
  renderAdminUsersTable();
}

function renderAdminUsersTable() {
  const allUsers = adminCache.users || [];
  const pillsEl = document.getElementById('admUserFilterPills');
  if (pillsEl) {
    const defs = [
      { key: 'all', label: 'Todos' },
      { key: 'expiring', label: 'Por vencer (≤5d)' },
      { key: 'expired', label: 'Vencidos' },
      { key: 'trial', label: 'Prueba' },
      { key: 'suspended', label: 'Suspendidos' },
      { key: 'admins', label: 'Admins' },
      { key: 'pkg_personal', label: 'Personal' },
      { key: 'pkg_business', label: 'Negocio' },
      { key: 'pkg_full', label: 'Completa' }
    ];
    pillsEl.innerHTML = defs.map(d => {
      const cnt = allUsers.filter(u => matchesAdminFilter(u, d.key)).length;
      return `<button type="button" class="filter-chip${admUserFilter === d.key ? ' active' : ''}" onclick="setAdminUserFilter('${d.key}')">${escHtml(d.label)} (${cnt})</button>`;
    }).join('');
  }

  const search = (document.getElementById('admUserSearch') && document.getElementById('admUserSearch').value || '').toLowerCase().trim();
  const users = allUsers.filter(u => {
    if (!matchesAdminFilter(u, admUserFilter)) return false;
    if (!search) return true;
    return `${u.name} ${u.phone} ${u.email}`.toLowerCase().includes(search);
  });
  document.getElementById('adminUsersTable').innerHTML = users.length === 0
    ? '<div class="subtitle">Sin clientes que coincidan con este filtro.</div>'
    : users.map(u => {
        const lic = u.license || {};
        const st = lic.effectiveStatus || u.planStatus;
        const chatsCount = (u.telegramChatIds || []).length;
        const isExpiringSoon = lic.active && typeof lic.daysRemaining === 'number' && lic.daysRemaining <= 5;
        const canManageAdmin = !u.isEnvAdmin && !(saasState.user && saasState.user.id === u.id);
        const aiCount = u.aiUsage && u.aiUsage.count ? u.aiUsage.count : 0;
        return `
          <div class="adm-item-card">
            <div style="flex:1 1 240px; min-width:0;">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                <strong>${escHtml(u.name)}</strong>
                <span class="badge-pill">${escHtml(formatPackageShortLabel(u.packageType))}</span>
                ${u.isAdmin ? '<span class="badge-pill ok">Admin</span>' : ''}
                <span class="badge-pill ${lic.active ? 'ok' : 'bad'}">${escHtml(formatStatusEs(st))}</span>
                ${isExpiringSoon ? `<span class="badge-pill warn">Vence en ${lic.daysRemaining}d</span>` : ''}
              </div>
              <div class="subtitle" style="margin-bottom:4px;">${escHtml(formatContactLine(u.phone, u.email))}</div>
              <div class="subtitle">
                Vence: <strong>${formatDateVE(u.expiresAt)}</strong> (${lic.daysRemaining || 0}d) ·
                Telegram: <strong>${chatsCount}</strong> chat(s) · Código: <code>${escHtml(u.linkCode)}</code>${aiCount > 0 || u.hasGeminiKey ? ` · IA Hoy: <strong>${aiCount}</strong>` : ''}
              </div>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px; align-items:flex-end; flex:1 1 280px;">
              <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; width:100%;">
                <select onchange="adminChangeUserPackage('${escHtml(u.id)}', this.value)" style="padding:5px 8px; font-size:0.8rem; flex:1 1 130px; max-width:165px;" title="Paquete de uso">
                  <option value="personal" ${(u.packageType || 'full') === 'personal' ? 'selected' : ''}>Pack Personal</option>
                  <option value="business" ${(u.packageType || 'full') === 'business' ? 'selected' : ''}>Pack Negocio</option>
                  <option value="full" ${(u.packageType || 'full') === 'full' ? 'selected' : ''}>Suite Completa</option>
                </select>
                <select onchange="adminChangeUserTier('${escHtml(u.id)}', this.value)" style="padding:5px 8px; font-size:0.8rem; flex:1 1 140px; max-width:210px;" title="Plan de IA">
                  <option value="basic" ${u.planTier === 'basic' ? 'selected' : ''}>Básico ($${getPackagePriceUsd('basic', u.packageType || 'full', 'monthly')}/m · $${getPackagePriceUsd('basic', u.packageType || 'full', 'annual')}/a)</option>
                  <option value="pro_byok" ${u.planTier === 'pro_byok' ? 'selected' : ''}>Pro Tu API ($${getPackagePriceUsd('pro_byok', u.packageType || 'full', 'monthly')}/m · $${getPackagePriceUsd('pro_byok', u.packageType || 'full', 'annual')}/a)</option>
                  <option value="pro_managed" ${u.planTier === 'pro_managed' ? 'selected' : ''}>Pro Incluido ($${getPackagePriceUsd('pro_managed', u.packageType || 'full', 'monthly')}/m · $${getPackagePriceUsd('pro_managed', u.packageType || 'full', 'annual')}/a)</option>
                </select>
              </div>
              <div style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">
                <button type="button" class="small" onclick="adminAdjustDays('${escHtml(u.id)}', 7)">+7d</button>
                <button type="button" class="small" onclick="adminAdjustDays('${escHtml(u.id)}', 30)">+1 Mes</button>
                <button type="button" class="small" onclick="adminAdjustDays('${escHtml(u.id)}', 365)">+1 Año</button>
                <button type="button" class="small secondary" onclick="adminAdjustDays('${escHtml(u.id)}', -30)">-1 Mes</button>
                <button type="button" class="small secondary" onclick="adminAdjustDays('${escHtml(u.id)}', -365)">-1 Año</button>
              </div>
              <div style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">
                <button type="button" class="small secondary" onclick="adminRemindUser('${escHtml(u.id)}')">Recordar pago</button>
                <button type="button" class="small secondary" onclick="adminEditUserModal('${escHtml(u.id)}')">Editar</button>
                <button type="button" class="small secondary" onclick="adminResetUserPin('${escHtml(u.id)}', '${escHtml(u.name)}')">Clave</button>
                ${canManageAdmin ? `<button type="button" class="small secondary" onclick="adminToggleAdminRole('${escHtml(u.id)}')">${u.isAdmin ? 'Quitar Admin' : 'Hacer Admin'}</button>` : ''}
                <button type="button" class="small secondary" onclick="adminToggleSuspend('${escHtml(u.id)}', '${escHtml(u.planStatus)}')">${u.planStatus === 'suspended' ? 'Reactivar' : 'Suspender'}</button>
                ${canManageAdmin ? `<button type="button" class="small danger-outline" onclick="adminDeleteUserModal('${escHtml(u.id)}')">Eliminar</button>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');
}

function renderAdminAuditList(events = []) {
  const el = document.getElementById('adminAuditList');
  if (!el) return;
  el.innerHTML = events.length === 0
    ? '<div class="subtitle">Sin eventos de seguridad registrados todavía.</div>'
    : events.slice(0, 50).map(ev => `
        <div class="adm-item-card">
          <div style="flex:1;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:2px;">
              <span class="badge-pill">${escHtml(ev.type)}</span>
              <span class="subtitle">${escHtml(formatDateTimeVE(ev.at) || ev.at)}</span>
            </div>
            <div style="font-size:0.85rem;">${escHtml(ev.detail)}</div>
          </div>
        </div>
      `).join('');
}

async function loadAdminTelegramStatus() {
  const box = document.getElementById('adminTelegramStatus');
  if (!box) return;
  box.textContent = 'Consultando estado de Telegram...';
  try {
    const data = await api('/api/admin/telegram/webhook');
    const webhookObj = (data.info && data.info.data && data.info.data.result)
      || (data.info && data.info.result)
      || (data.info && data.info.info)
      || data.info
      || {};
    const tokenTxt = data.configured ? 'Configurado' : 'FALTA TELEGRAM_BOT_TOKEN';
    const urlTxt = webhookObj.url || '(sin webhook configurado)';
    const matchTxt = data.expectedUrl
      ? (webhookObj.url === data.expectedUrl ? 'Coincide con este servidor ✅' : `No coincide ❌ (debería ser ${data.expectedUrl})`)
      : 'Entorno local (Render pondrá https:// automáticamente)';
    const errMsg = webhookObj.last_error_message || (data.info && !data.info.ok ? data.info.error : '');
    const errTxt = errMsg ? `\nÚltimo error Telegram: ${errMsg}` : '';
    box.textContent = [
      `Bot: ${data.botUsername || '@Mi_Cajabot'} · Token: ${tokenTxt} · Cron Secret: ${data.cronSecretConfigured ? 'Sí' : 'No'}`,
      `Webhook actual en Telegram: ${urlTxt}`,
      `Estado URL: ${matchTxt}`,
      `Mensajes en cola (pending): ${webhookObj.pending_update_count || 0}${errTxt}`
    ].join('\n');
  } catch (err) {
    box.textContent = '❌ ' + err.message;
  }
}

async function syncAdminTelegramWebhook() {
  return withBtnLock('admSyncWebhook', async () => {
    try {
      const res = await api('/api/admin/telegram/webhook/sync', 'POST', {});
      showToast(`Webhook conectado en ${res.targetUrl || 'este servidor'}`, 'success');
      await loadAdminTelegramStatus();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Conectando...');
}

async function testAdminCron(dryRun = true) {
  return withBtnLock('admTestCron', async () => {
    try {
      const res = await api('/api/admin/cron/test', 'POST', { dryRun: Boolean(dryRun) });
      const box = document.getElementById('adminTelegramStatus');
      const bcvTxt = res.bcvSynced ? `Sí (${fmtNum(res.bcvRate)} Bs/$)` : 'No consultada';
      const lines = [
        res.dryRun ? '🧪 Simulación de Cron (no se envió ningún mensaje):' : '📣 Cron ejecutado y enviado:',
        `• Tasa BCV: ${bcvTxt}`,
        `• Usuarios activos revisados: ${res.processedUsers ?? 0}`,
        res.dryRun
          ? `• Mensajes que se enviarían hoy: ${res.wouldSendCount ?? 0}`
          : `• Mensajes enviados ahora: ${res.sentMessagesCount ?? 0}`,
        `• Omitidos por preferencias: ${res.skippedCount ?? 0}`
      ];
      if (box) {
        box.textContent = lines.join('\n');
      }
      showToast(res.dryRun ? 'Simulación de Cron completada (sin envíos).' : 'Cron diario enviado.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, dryRun ? 'Simulando...' : 'Enviando...');
}

function confirmRunAdminCron() {
  openAppModal({
    title: 'Enviar Cron diario ahora',
    subtitle: 'Esto sincronizará el BCV y enviará mensajes reales de resumen diario por Telegram a todos los clientes activos con Check-in encendido.',
    confirmLabel: 'Sí, enviar ahora',
    onConfirm: async () => {
      await testAdminCron(false);
    }
  });
}

async function refreshAdminSecurityLogs() {
  return withBtnLock('admAuditRefresh', async () => {
    try {
      const res = await api('/api/admin/security-logs');
      adminCache.securityLogs = res.events || [];
      renderAdminAuditList(adminCache.securityLogs);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Cargando...');
}

async function loadAdminOverview() {
  try {
    const backBtn = document.getElementById('adminBackToUserBtn');
    if (backBtn) backBtn.style.display = saasState.user ? 'inline-flex' : 'none';

    const data = await api('/api/admin/overview');
    if (data.packages) saasState.packages = data.packages;
    if (data.plans) saasState.plans = data.plans;
    updateAdminCreatePreview();
    const users = data.users || [];
    const payments = data.payments || [];
    const accessRequests = data.accessRequests || [];
    const securityLogs = data.securityLogs || [];
    adminCache = { users, payments, accessRequests, securityLogs };

    const b = data.billingInfo || {};
    document.getElementById('admBillTelegram').value = b.telegramHandle ? `@${b.telegramHandle.replace(/^@+/, '')}` : '';
    document.getElementById('admBillWhatsapp').value = b.whatsapp || '';
    document.getElementById('admBillPagoMovil').value = b.pagoMovil || '';
    document.getElementById('admBillBinance').value = b.binance || '';
    document.getElementById('admBillZelle').value = b.zelle || '';
    document.getElementById('admBillNote').value = b.instructions || '';

    const pendingReqs = accessRequests.filter(r => r.status === 'pending');
    const pendingPayments = payments.filter(p => p.status === 'pending');
    const totalInbox = pendingReqs.length + pendingPayments.length;
    const inboxBtn = document.getElementById('admTabBtnInbox');
    if (inboxBtn) inboxBtn.textContent = totalInbox > 0 ? `Solicitudes y Pagos (${totalInbox})` : 'Solicitudes y Pagos';

    const activeCount = users.filter(u => u.license && u.license.active && u.planStatus === 'active').length;
    const trialCount = users.filter(u => u.license && u.license.active && u.planStatus === 'trial').length;
    const expiringCount = users.filter(u => u.license && u.license.active && u.license.daysRemaining <= 5).length;
    const basicCount = users.filter(u => u.planTier === 'basic').length;
    const proCount = users.filter(u => u.planTier !== 'basic').length;
    const persCount = users.filter(u => (u.packageType || 'full') === 'personal').length;
    const bizCount = users.filter(u => (u.packageType || 'full') === 'business').length;
    const fullCount = users.filter(u => (u.packageType || 'full') === 'full').length;
    const curMonth = todayCaracasISO().slice(0, 7);
    const monthRevenueUsd = payments
      .filter(p => p.status === 'approved' && String(p.resolvedAt || p.createdAt || '').slice(0, 7) === curMonth)
      .reduce((s, p) => s + (Number(p.amountUsd) || 0), 0);

    document.getElementById('adminKpis').innerHTML = `
      <div class="card">
        <div class="kpi-label">Total Clientes</div>
        <div class="kpi-val">${users.length}</div>
        <div class="kpi-sub">${persCount} Pers · ${bizCount} Neg · ${fullCount} Comp (${basicCount} Bás / ${proCount} Pro)</div>
      </div>
      <div class="card">
        <div class="kpi-label">Activos Pagos</div>
        <div class="kpi-val ok">${activeCount}</div>
        <div class="kpi-sub">Prueba: ${trialCount} · Por vencer ≤5d: ${expiringCount}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Pendientes</div>
        <div class="kpi-val ${totalInbox ? 'warn' : ''}">${totalInbox}</div>
        <div class="kpi-sub">${pendingReqs.length} acceso · ${pendingPayments.length} pagos</div>
      </div>
      <div class="card">
        <div class="kpi-label">Cobrado este mes</div>
        <div class="kpi-val ok">$${fmtNum(monthRevenueUsd)}</div>
        <div class="kpi-sub">Pagos aprobados (${curMonth})</div>
      </div>
    `;

    document.getElementById('adminRequestsList').innerHTML = accessRequests.length === 0
      ? '<div class="subtitle">No hay solicitudes de acceso pendientes.</div>'
      : accessRequests.slice(0, 30).map(r => {
          const cyc = r.requestedCycle === 'annual' ? '1 Año' : (r.requestedCycle === 'monthly' ? '1 Mes' : '7 Días Gratis');
          return `
            <div class="adm-item-card">
              <div style="flex:1 1 230px; min-width:0;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                  <strong>${escHtml(r.name)}</strong>
                  <span class="badge-pill ${r.status === 'approved' ? 'ok' : (r.status === 'rejected' ? 'bad' : 'warn')}">${escHtml(formatStatusEs(r.status))}</span>
                </div>
                <div class="subtitle" style="margin-bottom:3px;">${escHtml(formatContactLine(r.phone, r.email))}</div>
                <div class="subtitle">
                  Paquete: <strong>${escHtml(formatPackageShortLabel(r.requestedPackage))}</strong> ·
                  Plan: <strong>${escHtml(formatTierLabel(r.requestedTier))}</strong> (${cyc}) ·
                  ${r.reference ? `${escHtml(r.paymentMethod)}: <strong>${escHtml(r.reference)}</strong>` : 'Sin pago previo'}
                  ${r.adminNote ? ` · Nota: ${escHtml(r.adminNote)}` : ''}
                </div>
              </div>
              <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
                ${r.status === 'pending' ? `
                  <select id="admReqPkg_${escHtml(r.id)}" style="padding:5px 7px; font-size:0.78rem; width:auto;" title="Paquete a activar">
                    <option value="personal" ${(r.requestedPackage || 'personal') === 'personal' ? 'selected' : ''}>Pack Personal</option>
                    <option value="business" ${r.requestedPackage === 'business' ? 'selected' : ''}>Pack Negocio</option>
                    <option value="full" ${r.requestedPackage === 'full' ? 'selected' : ''}>Suite Completa</option>
                  </select>
                  <button type="button" class="small" onclick="adminApproveAccess('${escHtml(r.id)}', 7)">Aprobar 7d</button>
                  <button type="button" class="small" onclick="adminApproveAccess('${escHtml(r.id)}', 30)">+1 Mes</button>
                  <button type="button" class="small" onclick="adminApproveAccess('${escHtml(r.id)}', 365)">+1 Año</button>
                  <button type="button" class="small secondary" onclick="adminRejectAccess('${escHtml(r.id)}')">Rechazar</button>
                ` : `
                  <span class="subtitle">${r.approvedDays ? `Aprobado (${r.approvedDays}d)` : 'Resuelto'}</span>
                  <button type="button" class="small danger-outline" onclick="adminDeleteAccessReq('${escHtml(r.id)}')">Eliminar</button>
                `}
              </div>
            </div>
          `;
        }).join('');

    document.getElementById('adminPaymentsList').innerHTML = payments.length === 0
      ? '<div class="subtitle">No hay pagos reportados aún.</div>'
      : payments.slice(0, 30).map(p => `
          <div class="adm-item-card">
            <div style="flex:1 1 230px; min-width:0;">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                <strong>${escHtml(p.userName)}</strong>
                <span class="badge-pill ${p.status === 'approved' ? 'ok' : (p.status === 'rejected' ? 'bad' : 'warn')}">${escHtml(formatStatusEs(p.status))}</span>
              </div>
              <div class="subtitle" style="margin-bottom:3px;">${escHtml(formatContactLine(p.userPhone, p.userEmail))}</div>
              <div class="subtitle">
                ${p.requestedPackage ? `<strong>${escHtml(formatPackageShortLabel(p.requestedPackage))}</strong> · ` : ''}
                ${escHtml(formatTierLabel(p.requestedTier))} (${p.billingCycle === 'monthly' ? 'Mensual' : 'Anual'}) ·
                <strong>$${fmtNum(p.amountUsd)}</strong>${p.amountBs > 0 ? ` (${fmtNum(p.amountBs)} Bs)` : ''} ·
                ${escHtml(p.paymentMethod)}: <strong>${escHtml(p.reference)}</strong>
                ${p.note ? ` · ${escHtml(p.note)}` : ''}
              </div>
            </div>
            <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
              ${p.status === 'pending' ? `
                <button type="button" class="small" onclick="adminApprovePayment('${escHtml(p.id)}', 30)">+1 Mes</button>
                <button type="button" class="small" onclick="adminApprovePayment('${escHtml(p.id)}', 365)">+1 Año</button>
                <button type="button" class="small secondary" onclick="adminRejectPayment('${escHtml(p.id)}')">Rechazar</button>
              ` : `
                <span class="subtitle">Resuelto</span>
                <button type="button" class="small danger-outline" onclick="adminDeletePaymentReq('${escHtml(p.id)}')">Eliminar</button>
              `}
            </div>
          </div>
        `).join('');

    renderAdminUsersTable();
    renderAdminAuditList(securityLogs);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function adminSaveBillingSettings() {
  return withBtnLock('admBilling', async () => {
    try {
      await api('/api/admin/billing-settings', 'POST', {
        telegramHandle: document.getElementById('admBillTelegram').value,
        whatsapp: document.getElementById('admBillWhatsapp').value,
        pagoMovil: document.getElementById('admBillPagoMovil').value,
        binance: document.getElementById('admBillBinance').value,
        zelle: document.getElementById('admBillZelle').value,
        instructions: document.getElementById('admBillNote').value
      });
      showToast('Datos de cobro y Telegram guardados.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Guardando...');
}

function updateAdminCreatePreview() {
  const pkgEl = document.getElementById('admNewPackage');
  const tierSel = document.getElementById('admNewTier');
  if (!pkgEl || !tierSel) return;
  const pkg = pkgEl.value || 'full';
  Array.from(tierSel.options).forEach(opt => {
    const t = opt.value;
    opt.textContent = `${formatTierLabel(t)} ($${getPackagePriceUsd(t, pkg, 'monthly')}/mes · $${getPackagePriceUsd(t, pkg, 'annual')}/año)`;
  });
}

async function adminCreateUser() {
  return withBtnLock('admCreateUser', async () => {
    try {
      await api('/api/admin/users/create', 'POST', {
        name: document.getElementById('admNewName').value,
        phone: document.getElementById('admNewPhone').value,
        email: document.getElementById('admNewEmail').value,
        pin: document.getElementById('admNewPin').value,
        packageType: document.getElementById('admNewPackage') ? document.getElementById('admNewPackage').value : 'full',
        planTier: document.getElementById('admNewTier').value,
        activeDays: Number(document.getElementById('admNewDays').value)
      });
      clearInputs(['admNewName', 'admNewPhone', 'admNewEmail', 'admNewPin']);
      showToast('Cliente creado correctamente.', 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Creando...');
}

async function adminChangeUserPackage(userId, packageType) {
  return withBtnLock(`admPkg:${userId}`, async () => {
    try {
      await api('/api/admin/users/update', 'POST', { userId, packageType });
      showToast(`Paquete cambiado a ${formatPackageLabel(packageType)}.`, 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function adminChangeUserTier(userId, planTier) {
  return withBtnLock(`admTier:${userId}`, async () => {
    try {
      await api('/api/admin/users/update', 'POST', { userId, planTier });
      showToast('Plan actualizado.', 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function adminAdjustDays(userId, deltaDays) {
  return withBtnLock(`admDays:${userId}:${deltaDays}`, async () => {
    try {
      await api('/api/admin/users/update', 'POST', { userId, addDays: deltaDays });
      const label = deltaDays > 0 ? `+${deltaDays} días` : `${deltaDays} días`;
      showToast(`Suscripción ajustada (${label}).`, 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function adminResetUserPin(userId, userName) {
  openAppModal({
    title: `Cambiar clave de ${userName}`,
    subtitle: 'Mínimo 6 caracteres y 1 símbolo (por ejemplo: / * - + @ #).',
    fields: [{ name: 'newPin', label: 'Nueva clave', type: 'text', placeholder: 'Ej. Cliente*26' }],
    confirmLabel: 'Guardar clave',
    onConfirm: async (vals) => {
      if (!String(vals.newPin || '').trim()) {
        throw new Error('Escribe la nueva clave.');
      }
      await api('/api/admin/users/update', 'POST', { userId, newPin: vals.newPin });
      showToast(`Clave actualizada para ${userName}.`, 'success');
    }
  });
}

function adminEditUserModal(userId) {
  const u = (adminCache.users || []).find(item => item.id === userId);
  if (!u) return;
  openAppModal({
    title: `Editar datos de ${u.name}`,
    subtitle: 'Actualiza el nombre, teléfono o correo sin perder su historial.',
    fields: [
      { name: 'name', label: 'Nombre o negocio', value: u.name || '', placeholder: 'Nombre' },
      { name: 'phone', label: 'Teléfono / WhatsApp', value: u.phone || '', placeholder: 'Ej. 04141234567' },
      { name: 'email', label: 'Correo electrónico (opcional)', type: 'email', value: u.email || '', placeholder: 'cliente@gmail.com' }
    ],
    confirmLabel: 'Guardar cambios',
    onConfirm: async (vals) => {
      await api('/api/admin/users/update', 'POST', {
        userId,
        name: vals.name,
        phone: vals.phone,
        email: vals.email
      });
      showToast('Datos del cliente actualizados.', 'success');
      await loadAdminOverview();
    }
  });
}

function adminToggleAdminRole(userId) {
  const u = (adminCache.users || []).find(item => item.id === userId);
  if (!u) return;
  const nextRole = u.isAdmin ? 'user' : 'admin';
  const needPin = Boolean(saasState.user);
  openAppModal({
    title: nextRole === 'admin' ? `Dar acceso Admin a ${u.name}` : `Quitar Admin a ${u.name}`,
    subtitle: nextRole === 'admin'
      ? 'Este usuario verá el Modo Administrador al iniciar sesión con su teléfono y clave.'
      : 'Volverá a ser un usuario normal sin acceso al Panel Administrador.',
    fields: needPin
      ? [{ name: 'adminPin', label: 'Confirma tu ADMIN_PIN', type: 'password', placeholder: 'Ingresa ADMIN_PIN' }]
      : [],
    confirmLabel: nextRole === 'admin' ? 'Hacer Admin' : 'Quitar Admin',
    confirmDanger: nextRole === 'user',
    onConfirm: async (vals) => {
      await api('/api/admin/users/update', 'POST', {
        userId,
        role: nextRole,
        adminPin: vals.adminPin || ''
      });
      showToast(nextRole === 'admin' ? `${u.name} ahora es Administrador.` : `${u.name} ya es usuario estándar.`, 'success');
      await loadAdminOverview();
    }
  });
}

function adminDeleteUserModal(userId) {
  const u = (adminCache.users || []).find(item => item.id === userId);
  if (!u) return;
  openAppModal({
    title: `Eliminar a ${u.name}`,
    subtitle: 'Se borrarán esta cuenta y todos sus movimientos locales/en nube. Ideal para cuentas de prueba.',
    confirmLabel: 'Eliminar definitivamente',
    confirmDanger: true,
    onConfirm: async () => {
      await api('/api/admin/users/delete', 'POST', { userId });
      showToast(`Cliente ${u.name} eliminado.`, 'success');
      await loadAdminOverview();
    }
  });
}

function adminRemindUser(userId) {
  const u = (adminCache.users || []).find(item => item.id === userId);
  if (!u) return;
  const lic = u.license || {};
  const pkg = u.packageType || 'full';
  const pkgTxt = formatPackageLabel(pkg);
  const planTxt = formatTierLabel(u.planTier);
  const mUsd = getPackagePriceUsd(u.planTier, pkg, 'monthly');
  const aUsd = getPackagePriceUsd(u.planTier, pkg, 'annual');
  const priceTxt = `($${mUsd}/mes o $${aUsd}/año)`;
  const msg = !lic.active
    ? `Hola ${u.name} 👋 Tu acceso a Billetera $ / Bs (${pkgTxt} · ${planTxt}) venció el ${formatDateVE(u.expiresAt)}. ¿Deseas renovar por 1 mes o 1 año ${priceTxt} para reactivarlo?`
    : `Hola ${u.name} 👋 Te recuerdo que tu ${pkgTxt} · ${planTxt} en Billetera $ / Bs vence pronto (${formatDateVE(u.expiresAt)}, quedan ${lic.daysRemaining || 0} días). Avísame si deseas renovarlo ${priceTxt}.`;
  showAdminReplyBanner(u.phone, msg);
  if (u.phone) {
    const cleanPhone = String(u.phone).replace(/\D+/g, '');
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  } else {
    copyAdminReply();
  }
}

async function adminToggleSuspend(userId, currentStatus) {
  const nextStatus = currentStatus === 'suspended' ? 'active' : 'suspended';
  return withBtnLock(`admSusp:${userId}`, async () => {
    try {
      await api('/api/admin/users/update', 'POST', { userId, planStatus: nextStatus });
      showToast(nextStatus === 'suspended' ? 'Cliente suspendido.' : 'Cliente reactivado.', 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function adminApproveAccess(requestId, days) {
  return withBtnLock(`admReqAppr:${requestId}`, async () => {
    try {
      const pkgEl = document.getElementById(`admReqPkg_${requestId}`);
      const packageType = pkgEl ? pkgEl.value : undefined;
      const res = await api('/api/admin/requests/approve', 'POST', { requestId, days, packageType });
      const u = res.user || {};
      const periodTxt = days >= 360 ? '1 año' : (days >= 28 ? '1 mes' : `${days} días gratis`);
      const appUrl = window.location.origin;
      const reply = `✅ ¡Hola ${u.name}! Se confirmó tu acceso a Billetera $ / Bs por *${periodTxt}* (${formatPackageLabel(u.packageType)} · ${formatTierLabel(u.planTier)}).\n\nYa puedes entrar con tu teléfono/correo (${u.phone || u.email}) y la clave que elegiste en:\n${appUrl}\n\nCódigo Telegram: /vincular ${u.linkCode}`;
      showAdminReplyBanner(u.phone, reply);
      showToast(`Solicitud aprobada por ${periodTxt}.`, 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Aprobando...');
}

function adminRejectAccess(requestId) {
  openAppModal({
    title: 'Rechazar solicitud de acceso',
    subtitle: 'Opcionalmente escribe el motivo del rechazo.',
    fields: [{ name: 'note', label: 'Motivo (opcional)', placeholder: 'Ej. Falta referencia de pago' }],
    confirmLabel: 'Rechazar solicitud',
    confirmDanger: true,
    onConfirm: async (vals) => {
      await api('/api/admin/requests/reject', 'POST', { requestId, adminNote: vals.note || '' });
      showToast('Solicitud rechazada.', 'success');
      await loadAdminOverview();
    }
  });
}

function adminDeleteAccessReq(requestId) {
  openAppModal({
    title: 'Eliminar registro de solicitud',
    subtitle: 'Quitará esta solicitud resuelta de la bandeja.',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      await api('/api/admin/requests/delete', 'POST', { requestId });
      showToast('Solicitud eliminada.', 'success');
      await loadAdminOverview();
    }
  });
}

async function adminApprovePayment(requestId, days = 365) {
  return withBtnLock(`admAppr:${requestId}`, async () => {
    try {
      const res = await api('/api/admin/payments/approve', 'POST', { requestId, days });
      const u = res.user || {};
      const periodTxt = days >= 360 ? '1 año' : (days >= 28 ? '1 mes' : `${days} días`);
      const reply = `✅ ¡Hola ${u.name}! Tu pago fue verificado y se confirmó tu acceso por *${periodTxt}* (${formatPackageLabel(u.packageType)} · ${formatTierLabel(u.planTier)}).\nVence el: ${formatDateVE(u.expiresAt)}.`;
      showAdminReplyBanner(u.phone, reply);
      showToast(`Pago aprobado (${periodTxt}).`, 'success');
      await loadAdminOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, 'Aprobando...');
}

function adminRejectPayment(requestId) {
  openAppModal({
    title: 'Rechazar pago reportado',
    subtitle: 'Indica el motivo si deseas que quede registrado.',
    fields: [{ name: 'note', label: 'Motivo (opcional)', placeholder: 'Ej. Referencia no coincide' }],
    confirmLabel: 'Rechazar pago',
    confirmDanger: true,
    onConfirm: async (vals) => {
      await api('/api/admin/payments/reject', 'POST', { requestId, adminNote: vals.note || '' });
      showToast('Pago rechazado.', 'success');
      await loadAdminOverview();
    }
  });
}

function adminDeletePaymentReq(requestId) {
  openAppModal({
    title: 'Eliminar registro de pago',
    subtitle: 'Solo borra el registro de la bandeja (no altera el saldo del cliente).',
    confirmLabel: 'Eliminar',
    confirmDanger: true,
    onConfirm: async () => {
      await api('/api/admin/payments/delete', 'POST', { requestId });
      showToast('Registro de pago eliminado.', 'success');
      await loadAdminOverview();
    }
  });
}

async function boot() {
  applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'light');
  applyAccentColor(localStorage.getItem(ACCENT_STORAGE_KEY) || 'emerald');
  initDefaultDates();

  const splashText = document.getElementById('appBootSplashText');
  const wakeHintTimer = setTimeout(() => {
    if (splashText) splashText.textContent = 'Despertando servidor, un momento por favor...';
  }, 3500);

  const tryOfflineBootFallback = () => {
    const snap = loadOfflineSnapshot();
    if (!snap || !snap.data) return false;
    if (snap.saasMode) {
      saasState.saasMode = true;
      if (snap.user) saasState.user = snap.user;
    }
    hideBootSplash();
    document.getElementById('saasAuthOverlay').style.display = 'none';
    document.getElementById('adminPanel').style.display = 'none';
    document.getElementById('mainAppContainer').style.display = 'flex';
    render(snap.data, { offlinePreview: true, savedAt: snap.savedAt });
    openAppView('home');
    return true;
  };

  try {
    const headers = {};
    const tok = getStoredToken();
    if (tok) headers['Authorization'] = `Bearer ${tok}`;
    const bootCtrl = new AbortController();
    const bootTimer = setTimeout(() => bootCtrl.abort(), 18000);
    let authRes;
    try {
      authRes = await fetchWithWakeRetry('/api/auth/status', { headers, signal: bootCtrl.signal }, true);
    } finally {
      clearTimeout(bootTimer);
    }
    const authData = await authRes.json();

    if (authData.saasMode) {
      saasState.saasMode = true;
      saasState.allowPublicRegister = Boolean(authData.allowPublicRegister);
      saasState.plans = authData.plans || {};
      saasState.packages = authData.packages || {};
      saasState.botUsername = authData.botUsername || '';
      saasState.billingInfo = authData.billingInfo || {};
      saasState.user = authData.user || null;
      saasState.isAdmin = Boolean(authData.isAdmin);

      if (saasState.isAdmin && !saasState.user) {
        clearTimeout(wakeHintTimer);
        hideBootSplash();
        document.getElementById('mainAppContainer').style.display = 'none';
        document.getElementById('saasAuthOverlay').style.display = 'none';
        document.getElementById('adminPanel').style.display = 'block';
        await loadAdminOverview();
        return;
      }

      if (!authData.authenticated) {
        clearTimeout(wakeHintTimer);
        showSaasAuthOverlay();
        return;
      }

      clearTimeout(wakeHintTimer);
      hideBootSplash();
      document.getElementById('saasAuthOverlay').style.display = 'none';
      document.getElementById('adminPanel').style.display = 'none';
      document.getElementById('mainAppContainer').style.display = 'flex';
      const stateData = await api('/api/state');
      render(stateData);
      openAppView('home');
      syncOfflineQueue();
      maybeAutoStartTour();
      return;
    }

    if (authData.pinRequired) {
      document.getElementById('lockBtn').style.display = 'inline-flex';
    }
  } catch (bootErr) {
    clearTimeout(wakeHintTimer);
    if (tryOfflineBootFallback()) {
      renderOfflineQueueBanner();
      return;
    }
  }

  api('/api/state').then(d => {
    clearTimeout(wakeHintTimer);
    hideBootSplash();
    document.getElementById('mainAppContainer').style.display = 'flex';
    render(d);
    openAppView('home');
    syncOfflineQueue();
    maybeAutoStartTour();
  }).catch(err => {
    clearTimeout(wakeHintTimer);
    if (!String(err.message).includes('PIN') && !String(err.message).includes('Sesión') && tryOfflineBootFallback()) {
      renderOfflineQueueBanner();
      return;
    }
    hideBootSplash();
    if (!String(err.message).includes('PIN') && !String(err.message).includes('Sesión')) {
      showToast(err.message, 'error');
    }
  });
}

window.addEventListener('online', () => {
  syncOfflineQueue();
});

let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btn = document.getElementById('installAppBtn');
  if (btn) btn.style.display = 'inline-flex';
});

function initPwa() {
  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !swReloading) {
        swReloading = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
    }).catch(() => {});
  }
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const btn = document.getElementById('installAppBtn');
  if (btn && isIos && !isStandalone) {
    btn.style.display = 'inline-flex';
  }
  const instWrap = document.getElementById('authInstallWrap');
  if (instWrap && isStandalone) {
    instWrap.style.display = 'none';
  }
}

async function installPwaApp() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch (_) {}
    deferredInstallPrompt = null;
    const btn = document.getElementById('installAppBtn');
    if (btn) btn.style.display = 'none';
    const instWrap = document.getElementById('authInstallWrap');
    if (instWrap) instWrap.style.display = 'none';
    return;
  }
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  if (isIos) {
    showToast('En iPhone/Safari: toca Compartir (cuadro con flecha) y luego "Agregar a pantalla de inicio".', 'success');
  } else {
    showToast('En Android/Chrome o Edge: toca el menú (⋮) del navegador y elige "Instalar aplicación" o "Agregar a pantalla principal".', 'success');
  }
}

window.addEventListener('hashchange', () => {
  if (saasState.saasMode && !saasState.user && !saasState.isAdmin) {
    showSaasAuthOverlay();
  }
});

initPwa();
boot();
