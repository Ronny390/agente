const assert = require('assert');
const engine = require('../src/core/financeEngine');
const { handleBotCommand } = require('../src/bot/commandParser');
const { buildDailyCheckInMessage } = require('../src/bot/telegramScaffold');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✅ ${name}`);
  } catch (err) {
    console.error(`❌ ${name}`);
    throw err;
  }
}

test('Bloquea gasto en Efectivo $ si solo tienes Bs en Banco de Venezuela', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 5000 });

  assert.throws(
    () => engine.recordExpense(state, {
      accountId: 'efectivo_usd',
      amount: 10,
      inputCurrency: 'USD',
      category: 'Comida',
      description: 'Almuerzo'
    }),
    (err) => err.code === 'INSUFFICIENT_FUNDS'
  );
});

test('Convierte gasto cotizado en $ pagado en Bs desde BDV usando tasa BCV', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 5000 });

  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 60,
    inputCurrency: 'USD',
    category: 'Moto / Gasolina',
    description: 'Caucho nuevo moto'
  });

  const bdv = state.accounts.find(a => a.id === 'bdv_bs');
  assert.strictEqual(bdv.balance, 2000);
  assert.strictEqual(state.transactions[0].amountBs, 3000);
  assert.strictEqual(state.transactions[0].amountUsd, 60);
  assert.strictEqual(state.transactions[0].bcvRateUsed, 50);
});

test('Ingreso por tramo aparta Aporte a la Casa y gasto de Casa lo descuenta', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.recordIncome(state, {
    accountId: 'bdv_bs',
    amount: 150,
    inputCurrency: 'USD',
    payScheduleId: 'tramo_15_17',
    description: 'Quincena 15'
  });

  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.houseReservedUsd, 50);
  assert.strictEqual(summary.realAvailableUsd, 100);

  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 30,
    inputCurrency: 'USD',
    category: 'Casa',
    description: 'Mercado casa'
  });

  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.houseReservedUsd, 20);
  assert.strictEqual(summary.realAvailableUsd, 100);
});

test('Compra con Cashea descuenta inicial, programa cuotas y permite pagar una cuota', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 150 });

  state = engine.recordCasheaPurchase(state, {
    description: 'Colchón',
    category: 'Casa',
    totalUsd: 100,
    downPaymentUsd: 40,
    accountId: 'efectivo_usd',
    installmentsCount: 3,
    firstDueDate: '2026-12-10',
    date: '2026-11-27'
  });

  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalUsdCash, 110);
  assert.strictEqual(summary.casheaPendingUsd, 60);
  assert.strictEqual(summary.pendingInstallments.length, 3);
  assert.strictEqual(summary.realAvailableUsd, 50);

  const first = summary.pendingInstallments[0];
  state = engine.payCasheaInstallment(state, {
    debtId: first.debtId,
    installmentId: first.installmentId,
    accountId: 'efectivo_usd',
    date: '2026-12-10'
  });

  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalUsdCash, 90);
  assert.strictEqual(summary.casheaPendingUsd, 40);
  assert.strictEqual(summary.realAvailableUsd, 50);
});

test('Gasto pendiente (caucho + balanceo) reduce disponible real sin sacar dinero del banco aún', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 5000 }); // $100

  state = engine.addPlannedExpense(state, {
    description: 'Caucho nuevo moto y balanceo',
    estimatedUsd: 45,
    category: 'Moto / Gasolina'
  });

  const summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalBs, 5000);
  assert.strictEqual(summary.plannedPendingUsd, 45);
  assert.strictEqual(summary.realAvailableUsd, 55);
});

test('Ciclo Chpa: separa capital invertido ($25 jojoto) de ganancia real ($15)', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 50 });

  state = engine.recordChpaInvestment(state, {
    accountId: 'efectivo_usd',
    amount: 25,
    inputCurrency: 'USD',
    description: 'Saco de jojoto',
    stockUnitsAdded: 20
  });

  assert.strictEqual(state.chpa.capitalInvestedPendingUsd, 25);
  assert.strictEqual(state.chpa.stockUnits, 20);
  assert.strictEqual(state.chpa.netProfitUsd, 0);

  state = engine.recordIncome(state, {
    accountId: 'efectivo_usd',
    amount: 40,
    inputCurrency: 'USD',
    isChpaReturn: true,
    description: 'Venta lote cachapas'
  });

  assert.strictEqual(state.chpa.capitalInvestedPendingUsd, 0);
  assert.strictEqual(state.chpa.totalRecoveredUsd, 25);
  assert.strictEqual(state.chpa.netProfitUsd, 15);
});

test('Préstamos a familia/amigos registran cuenta por cobrar y validan abonos', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 2500 }); // $50

  state = engine.recordLoan(state, {
    personName: 'Carlos',
    accountId: 'bdv_bs',
    amount: 1000,
    inputCurrency: 'Bs',
    note: 'Pasaje'
  });

  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalBs, 1500);
  assert.strictEqual(summary.receivablesUsd, 20);

  const loanId = summary.openLoans[0].id;
  assert.throws(
    () => engine.recordLoanRepayment(state, { loanId, accountId: 'bdv_bs', amount: 1500, inputCurrency: 'Bs' }),
    (err) => err.code === 'OVERPAYMENT'
  );

  state = engine.recordLoanRepayment(state, { loanId, accountId: 'bdv_bs', amount: 1000, inputCurrency: 'Bs' });
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalBs, 2500);
  assert.strictEqual(summary.receivablesUsd, 0);
});

test('Parser de comandos tipo Telegram ejecuta /tasa, /gasto y genera check-in', () => {
  let state = engine.createDefaultLedger();
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 1000 });

  let res = handleBotCommand(state, '/tasa 50');
  state = res.state;
  assert.strictEqual(state.bcvRate, 50);

  res = handleBotCommand(state, '/gasto 3.50$ bdv gasolina moto');
  state = res.state;
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 825);

  const checkin = buildDailyCheckInMessage(state, '2026-11-15');
  assert.ok(checkin.includes('ventana de cobro (15–17)'));
  assert.ok(checkin.includes('Saldo disponible'));
});

test('Parsea correctamente formatos venezolanos (130.000,00) y decimales (3.50 / 3,50)', () => {
  assert.strictEqual(engine.parseMoney('130.000,00'), 130000);
  assert.strictEqual(engine.parseMoney('130000,00'), 130000);
  assert.strictEqual(engine.parseMoney('130.000'), 130000);
  assert.strictEqual(engine.parseMoney('3.50'), 3.5);
  assert.strictEqual(engine.parseMoney('3,50'), 3.5);
  assert.strictEqual(engine.formatMoneyVE(33300), '33.300,00');
  assert.strictEqual(engine.formatMoneyVE(6000), '6.000,00');
  assert.strictEqual(engine.formatMoneyVE(1.5), '1,50');

  let state = engine.createDefaultLedger({ bcvRate: '46,50' });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: '130.000,00' });
  assert.strictEqual(state.bcvRate, 46.5);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 130000);
});

test('Conciliacion bancaria registra descuadre cuando falta dinero y sobrante cuando hay de mas', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 10000 });

  state = engine.reconcileAccount(state, {
    accountId: 'bdv_bs',
    realBalance: 8500,
    note: 'Gasto olvidado en la calle'
  });

  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 8500);
  assert.strictEqual(state.transactions[0].type, 'reconcile_loss');
  assert.strictEqual(state.transactions[0].amountAccount, -1500);
  assert.strictEqual(state.transactions[0].amountUsd, 30);
});

test('Anular movimiento erróneo revierte el saldo exacto y protege contra saldo negativo', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.recordIncome(state, {
    accountId: 'bdv_bs',
    amount: 5000,
    inputCurrency: 'Bs',
    description: 'Ingreso prueba'
  });
  const incomeTxId = state.transactions[0].id;

  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 500,
    inputCurrency: 'Bs',
    category: 'Gastos discrecionales',
    description: 'Jugo y caramelo'
  });
  const expenseTxId = state.transactions[0].id;

  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 4500);

  // Anular el ingreso ahora fallaría porque ya gastó 500 Bs
  assert.throws(
    () => engine.deleteTransaction(state, incomeTxId),
    (err) => err.code === 'INSUFFICIENT_FUNDS'
  );

  // Anular el gasto devuelve los 500 Bs
  state = engine.deleteTransaction(state, expenseTxId);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 5000);
});

test('Bot entiende consultas y movimientos sin API y clasifica en Gastos discrecionales', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 5000 });

  let res = handleBotCommand(state, '/gasto 500bs bdv jugo y caramelo');
  state = res.state;
  assert.strictEqual(state.transactions[0].category, 'Gastos discrecionales');

  // Entiende frases sin barra "/" cuando indican verbo + monto + cuenta
  res = handleBotCommand(state, 'gaste 250 bs en bdv cafe');
  state = res.state;
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 4250);
  assert.strictEqual(state.transactions[0].category, 'Gastos discrecionales');

  res = handleBotCommand(state, 'ingreso 20$ binance venta');
  state = res.state;
  assert.strictEqual(state.accounts.find(a => a.id === 'binance_usd').balance, 20);

  res = handleBotCommand(state, 'cambie 10$ de binance a bdv');
  state = res.state;
  assert.strictEqual(state.accounts.find(a => a.id === 'binance_usd').balance, 10);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 4750);

  res = handleBotCommand(state, 'cuanto tengo');
  assert.ok(res.reply.includes('Saldo disponible'));

  res = handleBotCommand(state, 'egresos del mes');
  assert.ok(res.reply.includes('Ingresos totales'));
  assert.ok(res.reply.includes('Egresos totales'));

  res = handleBotCommand(state, 'a como esta el bcv');
  assert.ok(res.reply.includes('50,00 Bs/$'));

  res = handleBotCommand(state, 'como va el negocio');
  assert.ok(res.reply.includes('Emprendimiento'));

  const customState = engine.setBusinessConfig(state, { name: 'Cachapa', unitLabel: 'potes' });
  res = handleBotCommand(customState, 'como va cachapa');
  assert.ok(res.reply.includes('Cachapa'));
  assert.ok(res.reply.includes('potes'));

  res = handleBotCommand(state, '/start');
  assert.ok(res.reply.includes('Billetera $ / Bs'));
  assert.ok(!res.reply.includes('Pedro'));

  res = handleBotCommand(state, '27.173,23 Banco de venezuela');
  assert.strictEqual(res.matched, false);

  res = handleBotCommand(state, 'Me pagaron 34.046,47 Banco de venezuela');
  assert.strictEqual(res.matched, false);

  res = handleBotCommand(state, '/ayuda');
  assert.ok(res.reply.includes('Comandos rápidos'));
  assert.ok(!res.reply.includes('Pedro'));
});

test('Soporta cuenta Binance USDT y migra ledgers viejos sin perder datos', () => {
  const legacy = engine.createDefaultLedger({ bcvRate: 50 });
  legacy.accounts = legacy.accounts.filter(a => a.id !== 'binance_usd');
  delete legacy.fixedExpenses;

  const migrated = engine.normalizeLedger(legacy);
  assert.strictEqual(migrated.accounts.some(a => a.id === 'binance_usd'), true);
  assert.ok(Array.isArray(migrated.fixedExpenses));

  const updated = engine.recordIncome(migrated, {
    accountId: 'binance_usd',
    amount: 200,
    inputCurrency: 'USD',
    description: 'Cobro USDT'
  });
  const summary = engine.getFinancialSummary(updated);
  assert.strictEqual(summary.accounts.find(a => a.id === 'binance_usd').balance, 200);
});

test('Gastos fijos mensuales y proyeccion de meta $10.000 a 5 años calculan cifras exactas', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'binance_usd', balance: 400 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 10000 }); // $100

  state = engine.recordIncome(state, {
    accountId: 'binance_usd',
    amount: 500,
    inputCurrency: 'USD',
    description: 'Cobro trabajo noviembre',
    date: '2026-11-16'
  });

  state = engine.addFixedExpense(state, { description: 'Comida mamá', amountUsd: 100, category: 'Casa', dueDay: 1 });
  state = engine.addFixedExpense(state, { description: 'Internet', amountUsd: 38, category: 'Casa', dueDay: 5 });
  state = engine.addSavingsGoal(state, { name: 'Meta 10 mil', targetUsd: 10000, deadline: '2031-11-28' });

  let summary = engine.getFinancialSummary(state, '2026-11-28');
  assert.strictEqual(summary.fixedMonthlyTotalUsd, 138);
  assert.strictEqual(summary.fixedPendingThisMonthUsd, 138);
  assert.strictEqual(summary.afterFixedThisMonthUsd, 862);

  const internetId = summary.fixedExpensesStatus.find(f => f.description === 'Internet').id;
  state = engine.payFixedExpense(state, {
    fixedExpenseId: internetId,
    accountId: 'bdv_bs',
    date: '2026-11-28'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 6200);

  summary = engine.getFinancialSummary(state, '2026-11-28');
  assert.strictEqual(summary.fixedPendingThisMonthUsd, 100);

  const proj = engine.getFinancialProjection(state, '2026-11-28');
  assert.strictEqual(proj.incomeThisMonthUsd, 500);
  assert.strictEqual(proj.goalsProjection.length, 1);
  assert.ok(proj.goalsProjection[0].requiredMonthlyUsd > 160 && proj.goalsProjection[0].requiredMonthlyUsd < 170);
  assert.ok(proj.projectedFreeAfterFixedAndGoalsUsd > 190);
});

test('Anular pago de cuota Cashea (con meta y legado sin meta) devuelve saldo y reactiva cuota', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 20 });

  state = engine.addExistingCasheaDebt(state, {
    description: 'Vip Phone',
    installments: [{ number: 3, amountUsd: 3.82, dueDate: '2026-12-02' }]
  });

  const q = engine.getFinancialSummary(state).pendingInstallments[0];
  state = engine.payCasheaInstallment(state, {
    debtId: q.debtId,
    installmentId: q.installmentId,
    accountId: 'efectivo_usd',
    date: '2026-12-01'
  });

  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 16.18);
  assert.strictEqual(state.casheaDebts[0].status, 'paid');
  assert.strictEqual(engine.getFinancialSummary(state).pendingInstallments.length, 0);

  // Caso 1: transacción con meta
  const txId = state.transactions[0].id;
  assert.ok(state.transactions[0].meta && state.transactions[0].meta.installmentId === q.installmentId);
  const reverted1 = engine.deleteTransaction(state, txId);
  assert.strictEqual(reverted1.accounts.find(a => a.id === 'efectivo_usd').balance, 20);
  assert.strictEqual(reverted1.casheaDebts[0].status, 'active');
  assert.strictEqual(reverted1.casheaDebts[0].installments[0].status, 'pending');
  assert.strictEqual(reverted1.casheaDebts[0].installments[0].paidAt, null);
  assert.strictEqual(engine.getFinancialSummary(reverted1).pendingInstallments.length, 1);

  // Caso 2: transacción legada sin meta (como pagos realizados antes del fix)
  delete state.transactions[0].meta;
  const reverted2 = engine.deleteTransaction(state, txId);
  assert.strictEqual(reverted2.accounts.find(a => a.id === 'efectivo_usd').balance, 20);
  assert.strictEqual(reverted2.casheaDebts[0].status, 'active');
  assert.strictEqual(reverted2.casheaDebts[0].installments[0].status, 'pending');
  assert.strictEqual(reverted2.casheaDebts[0].installments[0].paidAt, null);
  assert.strictEqual(engine.getFinancialSummary(reverted2).pendingInstallments.length, 1);
});

test('Tasa paralela opcional guarda foto historica, permite operar en paralelo y calcula resumen', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 10000 });

  // Si parallelRate es 0, rechaza operar con rateType: 'parallel'
  assert.throws(
    () => engine.recordExpense(state, {
      accountId: 'bdv_bs',
      amount: 10,
      inputCurrency: 'USD',
      rateType: 'parallel',
      category: 'Comida',
      description: 'Almuerzo'
    }),
    (err) => err.code === 'INVALID_PARALLEL_RATE'
  );

  state = engine.setParallelRate(state, 62.5, 'manual');
  // Gasto en BCV guarda foto tanto de BCV como de equivalente paralelo
  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 50,
    inputCurrency: 'USD',
    rateType: 'bcv',
    category: 'Casa',
    description: 'Mercado BCV',
    date: '2026-12-01'
  });
  const txBcv = state.transactions[0];
  assert.strictEqual(txBcv.amountBs, 2500);
  assert.strictEqual(txBcv.amountUsd, 50);
  assert.strictEqual(txBcv.parallelRateUsed, 62.5);
  assert.strictEqual(txBcv.amountUsdParallel, 40);
  assert.strictEqual(txBcv.rateTypeUsed, 'bcv');

  // Gasto explícito a tasa paralela descuenta Bs al paralelo, pero mantiene amountUsd anclado a BCV (paralelo es informativo)
  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 20,
    inputCurrency: 'USD',
    rateType: 'parallel',
    category: 'Moto / Gasolina',
    description: 'Repuesto paralelo',
    date: '2026-12-02'
  });
  const txPar = state.transactions[0];
  assert.strictEqual(txPar.amountBs, 1250);
  assert.strictEqual(txPar.amountUsd, 25);
  assert.strictEqual(txPar.amountUsdParallel, 20);
  assert.strictEqual(txPar.rateTypeUsed, 'parallel');

  // Gasto en Bs con paralelo activo: amountUsd siempre se calcula a BCV y amountUsdParallel divide entre tasa paralela
  const stateBs = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 2500,
    inputCurrency: 'Bs',
    rateType: 'parallel',
    category: 'Comida',
    description: 'Almuerzo en Bs'
  });
  const txBsPar = stateBs.transactions[0];
  assert.strictEqual(txBsPar.amountBs, 2500);
  assert.strictEqual(txBsPar.amountUsd, 50);
  assert.strictEqual(txBsPar.amountUsdParallel, 40);

  const summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.parallelRate, 62.5);
  assert.strictEqual(summary.totalBs, 6250);
  assert.strictEqual(summary.totalLiquidUsdEquivalent, 125);
  assert.strictEqual(summary.totalLiquidUsdParallelEquivalent, 100);

  // Bot comando /gasto reconoce cuentas personalizadas creadas por clientes en Plan Básico
  let customState = engine.createDefaultLedger({ starterMode: true, bcvRate: 50 });
  customState = engine.addAccount(customState, { name: 'Zelle', currency: 'USD', initialBalance: 80 });
  const botCustom = handleBotCommand(customState, '/gasto 15$ zelle Almuerzo');
  assert.strictEqual(botCustom.state.accounts.find(a => a.name === 'Zelle').balance, 65);

  // Desactivar paralelo con 0
  state = engine.setParallelRate(state, 0);
  assert.strictEqual(state.parallelRate, 0);
});

test('getDashboardCharts calcula gastos diarios, categorias y comparativa mensual', () => {
  let state = engine.createDefaultLedger({ bcvRate: 50 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 500 });

  state = engine.recordIncome(state, {
    accountId: 'efectivo_usd',
    amount: 300,
    inputCurrency: 'USD',
    description: 'Cobro nov',
    date: '2026-11-15'
  });
  state = engine.recordExpense(state, {
    accountId: 'efectivo_usd',
    amount: 100,
    inputCurrency: 'USD',
    category: 'Casa',
    description: 'Mercado nov',
    date: '2026-11-20'
  });

  state = engine.recordIncome(state, {
    accountId: 'efectivo_usd',
    amount: 400,
    inputCurrency: 'USD',
    description: 'Cobro dic',
    date: '2026-12-01'
  });
  state = engine.recordExpense(state, {
    accountId: 'efectivo_usd',
    amount: 60,
    inputCurrency: 'USD',
    category: 'Comida',
    description: 'Compra comida',
    date: '2026-12-01'
  });
  state = engine.recordExpense(state, {
    accountId: 'efectivo_usd',
    amount: 40,
    inputCurrency: 'USD',
    category: 'Moto / Gasolina',
    description: 'Caucho',
    date: '2026-12-02'
  });

  const charts = engine.getDashboardCharts(state, '2026-12-02');
  assert.strictEqual(charts.currentMonth, '2026-12');
  assert.strictEqual(charts.totalMonthExpenseUsd, 100);
  assert.strictEqual(charts.weekStartDate, '2026-11-30');
  assert.strictEqual(charts.weekEndDate, '2026-12-06');
  assert.strictEqual(charts.weeklyExpenses.length, 7);
  assert.strictEqual(charts.weeklyExpenses[1].dayLabel, 'Mar');
  assert.strictEqual(charts.weeklyExpenses[1].amountUsd, 60);
  assert.strictEqual(charts.weeklyExpenses[2].dayLabel, 'Mié');
  assert.strictEqual(charts.weeklyExpenses[2].amountUsd, 40);
  assert.strictEqual(charts.weeklyTotalExpenseUsd, 100);
  assert.strictEqual(charts.weeklyTotalIncomeUsd, 400);
  assert.strictEqual(charts.weeklyTxCount, 3);
  assert.strictEqual(charts.dailyExpenses.length, 2);
  assert.strictEqual(charts.dailyExpenses[0].day, 1);
  assert.strictEqual(charts.dailyExpenses[0].amountUsd, 60);
  assert.strictEqual(charts.dailyExpenses[1].day, 2);
  assert.strictEqual(charts.dailyExpenses[1].amountUsd, 40);

  assert.strictEqual(charts.categoryBreakdown.length, 2);
  assert.strictEqual(charts.categoryBreakdown[0].category, 'Comida');
  assert.strictEqual(charts.categoryBreakdown[0].percentage, 60);
  assert.strictEqual(charts.categoryBreakdown[1].category, 'Moto / Gasolina');
  assert.strictEqual(charts.categoryBreakdown[1].percentage, 40);

  assert.strictEqual(charts.monthlyComparison.length, 6);
  const nov = charts.monthlyComparison.find(m => m.month === '2026-11');
  const dic = charts.monthlyComparison.find(m => m.month === '2026-12');
  assert.strictEqual(nov.incomeUsd, 300);
  assert.strictEqual(nov.expenseUsd, 100);
  assert.strictEqual(dic.incomeUsd, 400);
  assert.strictEqual(dic.expenseUsd, 100);
});

test('Modo general starter: cuentas, categorias, planificacion opcional y Krece/Cashea markOnly', () => {
  let state = engine.createDefaultLedger({ starterMode: true, bcvRate: 50 });
  assert.strictEqual(state.accounts.length, 1);
  assert.strictEqual(state.accounts[0].id, 'efectivo_usd');
  assert.strictEqual(state.planningConfig.enabled, false);
  assert.strictEqual(state.paySchedule.length, 0);

  // Agregar, renombrar y bloquear borrado si hay saldo
  state = engine.addAccount(state, { name: 'Zelle', currency: 'USD', initialBalance: 100 });
  const zelle = state.accounts.find(a => a.name === 'Zelle');
  assert.ok(zelle);
  assert.strictEqual(zelle.balance, 100);

  assert.throws(
    () => engine.removeAccount(state, { accountId: zelle.id }),
    (err) => err.code === 'NON_ZERO_BALANCE'
  );

  state = engine.renameAccount(state, { accountId: zelle.id, name: 'Zelle Personal' });
  assert.strictEqual(state.accounts.find(a => a.id === zelle.id).name, 'Zelle Personal');

  // Agregar y renombrar categoria
  state = engine.addCategory(state, { name: 'Veterinario' });
  state = engine.renameCategory(state, { oldName: 'Veterinario', newName: 'Mascotas' });
  assert.ok(state.categories.includes('Mascotas'));

  // Activar planificacion y agregar tramo propio
  state = engine.setPlanningConfig(state, { enabled: true, reserveLabel: 'Alquiler' });
  state = engine.addPayScheduleItem(state, { label: 'Quincena 1', expectedUsd: 200, reserveUsd: 60 });
  const schId = state.paySchedule[0].id;

  state = engine.recordIncome(state, {
    accountId: zelle.id,
    amount: 200,
    inputCurrency: 'USD',
    payScheduleId: schId,
    description: 'Quincena'
  });
  assert.strictEqual(state.houseReservedUsd, 60);

  // Compra en Krece y marcar cuota sin mover saldo
  state = engine.recordCasheaPurchase(state, {
    provider: 'Krece',
    description: 'Telefono',
    totalUsd: 120,
    downPaymentUsd: 0,
    accountId: zelle.id,
    installmentsCount: 3,
    firstDueDate: '2026-12-15'
  });
  const q1 = engine.getFinancialSummary(state).pendingInstallments[0];
  assert.strictEqual(q1.provider, 'Krece');

  const balBefore = state.accounts.find(a => a.id === zelle.id).balance;
  state = engine.payCasheaInstallment(state, {
    debtId: q1.debtId,
    installmentId: q1.installmentId,
    markOnly: true
  });
  assert.strictEqual(state.accounts.find(a => a.id === zelle.id).balance, balBefore);
  assert.strictEqual(engine.getFinancialSummary(state).pendingInstallments.length, 2);

  // Desactivar modulo de creditos
  state = engine.setModulesConfig(state, { creditsEnabled: false, creditLabel: 'Mis Créditos' });
  assert.strictEqual(state.modulesConfig.creditsEnabled, false);
  assert.strictEqual(state.modulesConfig.creditLabel, 'Mis Créditos');
});

test('Comisión Pago Móvil (norma BCV 0,30%, mín. 14 Bs), categoría Comisiones Bancarias y reverso ligado', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'bdv_bs', balance: 20000 });

  // 1) Monto bajo (1.000 Bs -> 0,30% = 3 Bs -> aplica mínimo 14 Bs)
  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 1000,
    inputCurrency: 'Bs',
    category: 'Comida',
    description: 'Almuerzo Pago Móvil',
    date: '2026-12-08',
    isPagoMovil: true
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 18986);
  assert.strictEqual(state.transactions.length, 3); // 1 balance_adjustment + 1 main + 1 fee
  const mainLow = state.transactions[0];
  const feeLow = state.transactions[1];
  assert.strictEqual(mainLow.amountBs, 1000);
  assert.strictEqual(feeLow.category, 'Comisiones Bancarias');
  assert.strictEqual(feeLow.amountBs, 14);
  assert.strictEqual(mainLow.meta.feeTxId, feeLow.id);
  assert.strictEqual(feeLow.meta.parentTxId, mainLow.id);

  // Anular el gasto principal revierte también su comisión ligada
  state = engine.deleteTransaction(state, mainLow.id);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 20000);
  assert.strictEqual(state.transactions.length, 1);

  // 2) Monto alto (10.000 Bs -> 0,30% = 30 Bs > 14 Bs)
  state = engine.recordExpense(state, {
    accountId: 'bdv_bs',
    amount: 10000,
    inputCurrency: 'Bs',
    category: 'Casa',
    description: 'Compra grande PM',
    date: '2026-12-08',
    isPagoMovil: true,
    isSameBank: true
  });
  // Por defecto norma BCV cobra también mismo banco
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 9970);
  assert.strictEqual(state.transactions[1].amountBs, 30);

  // 3) Bloquea atómicamente si alcanza para el gasto pero no para monto + comisión
  assert.throws(
    () => engine.recordExpense(state, {
      accountId: 'bdv_bs',
      amount: 9970,
      inputCurrency: 'Bs',
      category: 'Comida',
      description: 'Sin saldo para comisión',
      isPagoMovil: true
    }),
    (err) => err.code === 'INSUFFICIENT_FUNDS'
  );
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 9970);

  // 4) Configuración opcional de mismo banco = 0 Bs
  state = engine.setPagoMovilConfig(state, { sameBankFree: true });
  assert.strictEqual(engine.calculatePagoMovilFee(state, { amountBs: 5000, accountId: 'bdv_bs', isSameBank: true }), 0);
  assert.strictEqual(engine.calculatePagoMovilFee(state, { amountBs: 10000, accountId: 'bdv_bs', isSameBank: false }), 30);
});

test('Traspasos y cambio $ <-> Bs entre cuentas no ensucian gráficos y se revierten completos', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 100 });

  // 1) Cambio de $25 de Efectivo $ -> BDV Bs a tasa BCV (100 Bs/$ -> +2500 Bs)
  state = engine.transferBetweenAccounts(state, {
    fromAccountId: 'efectivo_usd',
    toAccountId: 'bdv_bs',
    amount: 25,
    inputCurrency: 'USD',
    description: 'Venta efectivo',
    date: '2026-12-08'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 75);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 2500);

  // Gráficos NO deben contar traspasos como gasto ni como ingreso
  const charts = engine.getDashboardCharts(state, '2026-12-08');
  assert.strictEqual(charts.totalMonthExpenseUsd, 0);
  assert.strictEqual(charts.weeklyTotalIncomeUsd, 0);

  // 2) Anular una mitad del traspaso revierte ambas cuentas atómicamente
  const transferTx = state.transactions.find(t => t.type === 'transfer_out');
  state = engine.deleteTransaction(state, transferTx.id);
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 100);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 0);
  assert.strictEqual(state.transactions.filter(t => t.type === 'transfer_out' || t.type === 'transfer_in').length, 0);

  // 3) Traspaso con tasa manual (ej. 120 Bs/$)
  state = engine.transferBetweenAccounts(state, {
    fromAccountId: 'efectivo_usd',
    toAccountId: 'bdv_bs',
    amount: 10,
    inputCurrency: 'USD',
    customRate: 120
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 90);
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 1200);
});

test('Disponible libre nunca es negativo y expone commitmentShortfallUsd', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 20 });
  state = engine.addExistingCasheaDebt(state, {
    description: 'Teléfono',
    installments: [{ number: 1, amountUsd: 55, dueDate: '2026-12-20' }]
  });
  const summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.totalLiquidUsdEquivalent, 20);
  assert.strictEqual(summary.realAvailableUsd, 0);
  assert.strictEqual(summary.commitmentShortfallUsd, 35);
});

test('Préstamos bidireccionales: presté (me deben) vs me prestaron (yo debo) con o sin cuenta', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 100 });

  // 1) Me prestaron $40 sin entrar a cuenta (deuda directa anotada)
  state = engine.recordLoan(state, {
    direction: 'payable',
    personName: 'María',
    accountId: null,
    amount: 40,
    inputCurrency: 'USD',
    dueDate: '2026-12-22',
    note: 'Mercancía fiada',
    date: '2026-12-10'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 100);
  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.payablesUsd, 40);
  assert.strictEqual(summary.receivablesUsd, 0);
  assert.strictEqual(summary.openPayables.length, 1);

  // 2) Pago $15 de esa deuda desde efectivo_usd
  const payableId = summary.openPayables[0].id;
  state = engine.recordLoanRepayment(state, {
    loanId: payableId,
    accountId: 'efectivo_usd',
    amount: 15,
    inputCurrency: 'USD',
    date: '2026-12-11'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 85);
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.payablesUsd, 25);

  // 3) Me prestaron 1000 Bs ($10) y SÍ entró a BDV
  state = engine.recordLoan(state, {
    direction: 'payable',
    personName: 'Pedro',
    accountId: 'bdv_bs',
    amount: 1000,
    inputCurrency: 'Bs',
    date: '2026-12-10'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'bdv_bs').balance, 1000);
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.payablesUsd, 35);
});

test('Negocio: ventas de contado y fiadas (paga después), descuento de stock, reverso y cobro como retorno', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 50 });

  // Capital inicial $20 con 10 helados en stock
  state = engine.recordChpaInvestment(state, {
    accountId: 'efectivo_usd',
    amount: 20,
    inputCurrency: 'USD',
    description: 'Helados',
    stockUnitsAdded: 10,
    date: '2026-12-09'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 30);

  // Venta de contado: 3 helados por $12 -> entra a efectivo_usd, recupera $12 de capital (quedan $8 pendientes)
  state = engine.recordBusinessSale(state, {
    paidNow: true,
    accountId: 'efectivo_usd',
    amount: 12,
    inputCurrency: 'USD',
    description: '3 helados',
    stockUnitsSold: 3,
    date: '2026-12-10'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 42);
  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.chpa.stockUnits, 7);
  assert.strictEqual(summary.chpa.capitalInvestedPendingUsd, 8);
  assert.strictEqual(summary.chpa.netProfitUsd, 0);

  // Anular esa venta debe restaurar el stock, el capital pendiente y revertir saldo
  const cashSaleTxId = state.transactions[0].id;
  state = engine.deleteTransaction(state, cashSaleTxId);
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 30);
  assert.strictEqual(engine.getFinancialSummary(state).chpa.stockUnits, 10);
  assert.strictEqual(engine.getFinancialSummary(state).chpa.capitalInvestedPendingUsd, 20);

  // Venta fiada (paga después): 2 helados por $25 a Elena -> NO toca saldo bancario, descuenta 2 de stock
  state = engine.recordBusinessSale(state, {
    paidNow: false,
    amount: 25,
    inputCurrency: 'USD',
    description: '2 helados grandes',
    stockUnitsSold: 2,
    personName: 'Elena',
    dueDate: '2026-12-15',
    date: '2026-12-10'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 30);
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.chpa.stockUnits, 8);
  assert.strictEqual(summary.receivablesUsd, 25);
  assert.strictEqual(summary.openReceivables[0].kind, 'business_credit');

  // Cobrar el fiado de Elena -> recupera $20 de capital + $5 de ganancia neta
  state = engine.recordLoanRepayment(state, {
    loanId: summary.openReceivables[0].id,
    accountId: 'efectivo_usd',
    amount: 25,
    inputCurrency: 'USD',
    isChpaReturn: true,
    date: '2026-12-12'
  });
  assert.strictEqual(state.accounts.find(a => a.id === 'efectivo_usd').balance, 55);
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.receivablesUsd, 0);
  assert.strictEqual(summary.chpa.capitalInvestedPendingUsd, 0);
  assert.strictEqual(summary.chpa.netProfitUsd, 5);
});

test('Recordatorios, preferencias de alertas del bot, getDueAlerts y buildSmartAdviceText', () => {
  let state = engine.createDefaultLedger({ bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 40 });
  state = engine.addReminder(state, {
    title: 'Cobrar cartera a Ana',
    dueDate: '2026-12-10',
    type: 'collect',
    amount: 35,
    currency: 'USD'
  });
  state = engine.setBotPreferences(state, {
    dailyCheckinEnabled: false,
    reminderAlertsEnabled: true,
    casheaAlertsEnabled: false
  });
  const remId = state.reminders[0].id;
  const alerts = engine.getDueAlerts(state, '2026-12-10');
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].dueToday, true);
  assert.strictEqual(state.botPreferences.dailyCheckinEnabled, false);

  const advice = engine.buildSmartAdviceText(state, '2026-12-10');
  assert.ok(advice.includes('Diagnóstico Rápido y Consejos'));
  assert.ok(advice.includes('alerta(s)'));

  state = engine.completeReminder(state, remId);
  assert.strictEqual(engine.getDueAlerts(state, '2026-12-10').length, 0);
  state = engine.removeReminder(state, remId);
  assert.strictEqual(state.reminders.length, 0);
});

test('applyPackageConstraints restringe modulos sin alterar saldos ni transacciones', () => {
  let state = engine.createDefaultLedger({ starterMode: false, bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 50 });

  const personal = engine.applyPackageConstraints(state, { creditsEnabled: true, businessEnabled: false, planningEnabled: true });
  assert.strictEqual(personal.modulesConfig.creditsEnabled, true);
  assert.strictEqual(personal.modulesConfig.businessEnabled, false);
  assert.strictEqual(personal.planningConfig.enabled, true);
  assert.strictEqual(personal.accounts[0].balance, 50);

  const business = engine.applyPackageConstraints(state, { creditsEnabled: false, businessEnabled: true, planningEnabled: false });
  assert.strictEqual(business.modulesConfig.creditsEnabled, false);
  assert.strictEqual(business.modulesConfig.businessEnabled, true);
  assert.strictEqual(business.planningConfig.enabled, false);
  assert.strictEqual(business.accounts[0].balance, 50);
});

test('Inventario corto universal: crear producto, comprar stock, venta parcial, reverso y margen', () => {
  let state = engine.createDefaultLedger({ starterMode: true, bcvRate: 100 });
  state = engine.setAccountInitialBalance(state, { accountId: 'efectivo_usd', balance: 50 });

  state = engine.upsertBusinessProduct(state, {
    name: 'Pote 1 KG',
    kind: 'sale',
    unit: 'potes',
    costUsd: 2.5,
    priceUsd: 5,
    stock: 2,
    minStock: 3
  });
  let summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.products.length, 1);
  assert.strictEqual(summary.products[0].isLowStock, true);
  assert.strictEqual(summary.products[0].marginPct, 100);

  const prodId = summary.products[0].id;
  // Comprar 10 potes pagando $30 en efectivo -> stock sube a 12, costo unitario pasa a $3.00, caja baja a $20
  state = engine.recordChpaInvestment(state, {
    accountId: 'efectivo_usd',
    amount: 30,
    inputCurrency: 'USD',
    productId: prodId,
    quantity: 10
  });
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.accounts[0].balance, 20);
  assert.strictEqual(summary.products[0].stock, 12);
  assert.strictEqual(summary.products[0].costUsd, 3);
  assert.strictEqual(summary.products[0].isLowStock, false);

  // Venta con abono parcial de 4 potes (auto-monto $20): paga $12 ahora a efectivo, fía $8 a Elena
  state = engine.recordBusinessSale(state, {
    productId: prodId,
    quantity: 4,
    paidNow: 'partial',
    paidAmount: 12,
    accountId: 'efectivo_usd',
    inputCurrency: 'USD',
    personName: 'Elena'
  });
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.accounts[0].balance, 32);
  assert.strictEqual(summary.products[0].stock, 8);
  assert.strictEqual(summary.receivablesUsd, 8);
  assert.strictEqual(summary.openReceivables[0].kind, 'business_credit');

  // Anular el ingreso del abono parcial restaura las 4 unidades en stock del producto
  const saleTx = state.transactions.find(t => t.type === 'chpa_income');
  state = engine.deleteTransaction(state, saleTx.id);
  summary = engine.getFinancialSummary(state);
  assert.strictEqual(summary.accounts[0].balance, 20);
  assert.strictEqual(summary.products[0].stock, 12);
});

console.log(`\nTodas las pruebas pasaron (${passed}/26).`);
