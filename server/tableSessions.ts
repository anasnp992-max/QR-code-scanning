import crypto from 'node:crypto';
import type {
  BillingAnalyticsReport,
  Branch,
  CurrencyCode,
  OrderItem,
  OrderRecord,
  OrderStatus,
  PaymentStatus,
  PaymentTransaction,
  RestaurantTable,
  SettlementLeg,
  SplitBillMode,
  TableSession,
  TableSessionRound,
  TableSessionStatus,
} from '../src/types.ts';
import { getLocalDbHandle, getLocalDoc, listLocalDocs, upsertLocalDoc } from './localDb.ts';

let schemaInitialized = false;

export function roundMoney(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 100) / 100;
}

function ensureColumn(
  table: string,
  colName: string,
  colDef: string,
): void {
  const db = getLocalDbHandle();
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
  if (!cols.has(colName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`);
  }
}

export function ensureTableSessionSchema(): void {
  if (schemaInitialized) return;
  const db = getLocalDbHandle();
  db.exec(`
    CREATE TABLE IF NOT EXISTS table_sessions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'br-bandra',
      table_id TEXT NOT NULL,
      table_number TEXT NOT NULL,
      session_code TEXT NOT NULL,
      guest_name TEXT NOT NULL DEFAULT 'Walk-in Guest',
      guest_phone TEXT,
      guest_count INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'open',
      opened_by TEXT NOT NULL DEFAULT 'guest',
      opened_at_ms INTEGER NOT NULL,
      closed_at_ms INTEGER,
      closed_by TEXT,
      auto_closed INTEGER NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      tip_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      remaining_balance REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      round_count INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'AED',
      notes TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_table_sessions_lookup
      ON table_sessions (restaurant_id, branch_id, table_id, status, opened_at_ms DESC);

    CREATE TABLE IF NOT EXISTS table_session_rounds (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'br-bandra',
      order_id TEXT NOT NULL,
      order_number TEXT NOT NULL,
      round_number INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'qr',
      placed_by TEXT NOT NULL DEFAULT 'guest',
      status TEXT NOT NULL DEFAULT 'new',
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      items_json TEXT NOT NULL,
      cooking_notes TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES table_sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_table_rounds_session
      ON table_session_rounds (session_id, round_number ASC);
    CREATE INDEX IF NOT EXISTS idx_table_rounds_order
      ON table_session_rounds (order_id);

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'br-bandra',
      session_id TEXT,
      order_id TEXT,
      round_id TEXT,
      receipt_ref TEXT NOT NULL,
      payer_name TEXT NOT NULL DEFAULT 'Guest',
      method TEXT NOT NULL,
      gateway_ref TEXT,
      amount REAL NOT NULL,
      tip_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'verified',
      split_mode TEXT NOT NULL DEFAULT 'custom',
      allocated_round_ids_json TEXT,
      allocated_items_json TEXT,
      idempotency_key TEXT,
      recorded_by TEXT NOT NULL DEFAULT 'staff',
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payment_tx_session
      ON payment_transactions (restaurant_id, session_id, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_payment_tx_order
      ON payment_transactions (order_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_tx_idempotency
      ON payment_transactions (idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `);

  // Safe additive column guards in case an older table exists
  ensureColumn('table_sessions', 'auto_closed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('table_sessions', 'tip_amount', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('table_sessions', 'discount_amount', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('table_sessions', 'round_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('table_session_rounds', 'paid_amount', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('table_session_rounds', 'payment_status', "TEXT NOT NULL DEFAULT 'unpaid'");

  schemaInitialized = true;
}

function mapRoundRow(row: Record<string, unknown>): TableSessionRound {
  let items: OrderItem[] = [];
  try {
    items = JSON.parse(String(row.items_json || '[]')) as OrderItem[];
  } catch {
    items = [];
  }
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    restaurantId: String(row.restaurant_id),
    branchId: String(row.branch_id || 'br-bandra'),
    orderId: String(row.order_id),
    orderNumber: String(row.order_number),
    roundNumber: Number(row.round_number) || 1,
    source: (String(row.source || 'qr') as OrderRecord['source']),
    placedBy: String(row.placed_by || 'guest'),
    status: String(row.status || 'new') as OrderStatus,
    subtotal: roundMoney(Number(row.subtotal) || 0),
    taxAmount: roundMoney(Number(row.tax_amount) || 0),
    discountAmount: roundMoney(Number(row.discount_amount) || 0),
    totalAmount: roundMoney(Number(row.total_amount) || 0),
    paidAmount: roundMoney(Number(row.paid_amount) || 0),
    paymentStatus: String(row.payment_status || 'unpaid') as PaymentStatus,
    items,
    cookingNotes: row.cooking_notes ? String(row.cooking_notes) : undefined,
    createdAtMs: Number(row.created_at_ms) || Date.now(),
    updatedAtMs: Number(row.updated_at_ms) || Date.now(),
  };
}

function mapPaymentRow(row: Record<string, unknown>): PaymentTransaction {
  let allocatedRoundIds: string[] | undefined;
  let allocatedItems: PaymentTransaction['allocatedItems'];
  try {
    if (row.allocated_round_ids_json) {
      allocatedRoundIds = JSON.parse(String(row.allocated_round_ids_json)) as string[];
    }
  } catch {}
  try {
    if (row.allocated_items_json) {
      allocatedItems = JSON.parse(String(row.allocated_items_json)) as PaymentTransaction['allocatedItems'];
    }
  } catch {}

  return {
    id: String(row.id),
    restaurantId: String(row.restaurant_id),
    branchId: String(row.branch_id || 'br-bandra'),
    sessionId: row.session_id ? String(row.session_id) : undefined,
    orderId: row.order_id ? String(row.order_id) : undefined,
    roundId: row.round_id ? String(row.round_id) : undefined,
    receiptRef: String(row.receipt_ref),
    payerName: String(row.payer_name || 'Guest'),
    method: String(row.method) as SettlementLeg['method'],
    gatewayRef: row.gateway_ref ? String(row.gateway_ref) : undefined,
    amount: roundMoney(Number(row.amount) || 0),
    tipAmount: roundMoney(Number(row.tip_amount) || 0),
    discountAmount: roundMoney(Number(row.discount_amount) || 0),
    status: (String(row.status || 'verified') as PaymentTransaction['status']),
    splitMode: (String(row.split_mode || 'custom') as SplitBillMode),
    allocatedRoundIds,
    allocatedItems,
    recordedBy: String(row.recorded_by || 'staff'),
    createdAtMs: Number(row.created_at_ms) || Date.now(),
  };
}

function mapSessionRow(
  row: Record<string, unknown>,
  includeChildren = true,
): TableSession {
  const sessionId = String(row.id);
  const session: TableSession = {
    id: sessionId,
    restaurantId: String(row.restaurant_id),
    branchId: String(row.branch_id || 'br-bandra'),
    tableId: String(row.table_id),
    tableNumber: String(row.table_number),
    sessionCode: String(row.session_code),
    guestName: String(row.guest_name || 'Walk-in Guest'),
    guestPhone: row.guest_phone ? String(row.guest_phone) : undefined,
    guestCount: Number(row.guest_count) || 2,
    status: String(row.status || 'open') as TableSessionStatus,
    openedBy: String(row.opened_by || 'guest'),
    openedAtMs: Number(row.opened_at_ms) || Date.now(),
    closedAtMs: row.closed_at_ms ? Number(row.closed_at_ms) : undefined,
    closedBy: row.closed_by ? String(row.closed_by) : undefined,
    autoClosed: Number(row.auto_closed) === 1,
    subtotal: roundMoney(Number(row.subtotal) || 0),
    taxAmount: roundMoney(Number(row.tax_amount) || 0),
    discountAmount: roundMoney(Number(row.discount_amount) || 0),
    tipAmount: roundMoney(Number(row.tip_amount) || 0),
    totalAmount: roundMoney(Number(row.total_amount) || 0),
    paidAmount: roundMoney(Number(row.paid_amount) || 0),
    remainingBalance: roundMoney(Number(row.remaining_balance) || 0),
    paymentStatus: String(row.payment_status || 'unpaid') as PaymentStatus,
    roundCount: Number(row.round_count) || 0,
    currency: (String(row.currency || 'AED') as CurrencyCode),
    notes: row.notes ? String(row.notes) : undefined,
    updatedAtMs: Number(row.updated_at_ms) || Date.now(),
  };

  if (includeChildren) {
    const db = getLocalDbHandle();
    const roundRows = db
      .prepare('SELECT * FROM table_session_rounds WHERE session_id = ? ORDER BY round_number ASC, created_at_ms ASC')
      .all(sessionId) as Record<string, unknown>[];
    const txRows = db
      .prepare('SELECT * FROM payment_transactions WHERE session_id = ? ORDER BY created_at_ms DESC')
      .all(sessionId) as Record<string, unknown>[];
    session.rounds = roundRows.map(mapRoundRow);
    session.transactions = txRows.map(mapPaymentRow);
  }
  return session;
}

function syncTableDocFromSession(session: TableSession | null, fallbackTableId?: string): void {
  const targetTableId = session?.tableId || fallbackTableId;
  if (!targetTableId) return;
  const existing = getLocalDoc<RestaurantTable>('tables', targetTableId);
  if (!existing) return;

  if (!session || session.status === 'closed' || session.status === 'cancelled') {
    const released: RestaurantTable = {
      ...existing,
      status: 'available',
      activeOrderId: undefined,
      activeSessionId: undefined,
      activeSessionCode: undefined,
      runningTotal: 0,
      paidTotal: 0,
      remainingBalance: 0,
      roundCount: 0,
      updatedAt: new Date().toISOString(),
    };
    upsertLocalDoc('tables', targetTableId, released);
    return;
  }

  const latestRound = session.rounds?.[session.rounds.length - 1];
  const updated: RestaurantTable = {
    ...existing,
    status: 'occupied',
    activeOrderId: latestRound?.orderId || existing.activeOrderId,
    activeSessionId: session.id,
    activeSessionCode: session.sessionCode,
    runningTotal: session.totalAmount,
    paidTotal: session.paidAmount,
    remainingBalance: session.remainingBalance,
    roundCount: session.roundCount,
    updatedAt: new Date().toISOString(),
  };
  upsertLocalDoc('tables', targetTableId, updated);
}

export function recalculateSessionTotals(sessionId: string): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const row = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sessionId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const rounds = db
    .prepare('SELECT * FROM table_session_rounds WHERE session_id = ? ORDER BY round_number ASC')
    .all(sessionId) as Record<string, unknown>[];

  let subtotal = 0;
  let taxAmount = 0;
  let totalAmount = 0;
  let roundDiscounts = 0;
  let activeRounds = 0;

  for (const r of rounds) {
    const st = String(r.status || 'new');
    if (st === 'cancelled') continue;
    activeRounds += 1;
    subtotal += Number(r.subtotal) || 0;
    taxAmount += Number(r.tax_amount) || 0;
    roundDiscounts += Number(r.discount_amount) || 0;
    totalAmount += Number(r.total_amount) || 0;
  }

  const txAgg = db
    .prepare(
      `SELECT
         COALESCE(SUM(amount), 0) AS total_paid,
         COALESCE(SUM(tip_amount), 0) AS total_tip,
         COALESCE(SUM(discount_amount), 0) AS total_tx_discount
       FROM payment_transactions
       WHERE session_id = ? AND status = 'verified'`,
    )
    .get(sessionId) as { total_paid: number; total_tip: number; total_tx_discount: number } | undefined;

  const paidAmount = roundMoney(Number(txAgg?.total_paid) || 0);
  const tipAmount = roundMoney(Number(txAgg?.total_tip) || 0);
  const txDiscount = roundMoney(Number(txAgg?.total_tx_discount) || 0);
  const discountAmount = roundMoney(roundDiscounts + txDiscount);
  // Session total billed includes food + taxes - session-level tx discounts + tips collected
  const grossDue = roundMoney(Math.max(0, totalAmount - txDiscount + tipAmount));
  const remainingBalance = roundMoney(Math.max(0, grossDue - paidAmount));
  const paymentStatus: PaymentStatus =
    grossDue > 0 && remainingBalance <= 0.01
      ? 'paid'
      : paidAmount > 0
        ? 'partial'
        : 'unpaid';
  const nowMs = Date.now();

  db.prepare(
    `UPDATE table_sessions
     SET subtotal = ?, tax_amount = ?, discount_amount = ?, tip_amount = ?,
         total_amount = ?, paid_amount = ?, remaining_balance = ?,
         payment_status = ?, round_count = ?, updated_at_ms = ?
     WHERE id = ?`,
  ).run(
    roundMoney(subtotal),
    roundMoney(taxAmount),
    discountAmount,
    tipAmount,
    grossDue,
    paidAmount,
    remainingBalance,
    paymentStatus,
    activeRounds,
    nowMs,
    sessionId,
  );

  const refreshed = getTableSessionById(sessionId);
  if (refreshed) {
    syncTableDocFromSession(refreshed);
  }
  return refreshed;
}

export function getActiveSessionForTable(
  restaurantId: string,
  tableId: string,
): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const row = db
    .prepare(
      `SELECT * FROM table_sessions
       WHERE restaurant_id = ? AND table_id = ? AND status IN ('open', 'billing')
       ORDER BY opened_at_ms DESC LIMIT 1`,
    )
    .get(restaurantId, tableId) as Record<string, unknown> | undefined;
  return row ? mapSessionRow(row, true) : null;
}

export function getTableSessionById(
  sessionId: string,
  restaurantId?: string,
): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const row = restaurantId
    ? (db
        .prepare('SELECT * FROM table_sessions WHERE id = ? AND restaurant_id = ?')
        .get(sessionId, restaurantId) as Record<string, unknown> | undefined)
    : (db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sessionId) as Record<string, unknown> | undefined);
  return row ? mapSessionRow(row, true) : null;
}

export function listTableSessions(params: {
  restaurantId: string;
  branchId?: string;
  status?: string;
  tableId?: string;
  limit?: number;
}): TableSession[] {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const clauses = ['restaurant_id = ?'];
  const values: (string | number)[] = [params.restaurantId];

  if (params.branchId && params.branchId !== 'all') {
    clauses.push('branch_id = ?');
    values.push(params.branchId);
  }
  if (params.tableId) {
    clauses.push('table_id = ?');
    values.push(params.tableId);
  }
  if (params.status === 'active') {
    clauses.push("status IN ('open', 'billing')");
  } else if (params.status && params.status !== 'all') {
    clauses.push('status = ?');
    values.push(params.status);
  }

  const safeLimit = Math.max(1, Math.min(200, params.limit ?? 80));
  values.push(safeLimit);

  const rows = db
    .prepare(
      `SELECT * FROM table_sessions
       WHERE ${clauses.join(' AND ')}
       ORDER BY CASE WHEN status IN ('open', 'billing') THEN 0 ELSE 1 END ASC, opened_at_ms DESC
       LIMIT ?`,
    )
    .all(...values) as Record<string, unknown>[];

  return rows.map((row) => mapSessionRow(row, true));
}

export function openOrGetTableSession(params: {
  restaurantId: string;
  branchId?: string;
  tableId: string;
  tableNumber: string;
  guestName?: string;
  guestPhone?: string;
  guestCount?: number;
  openedBy?: string;
  currency?: CurrencyCode;
  notes?: string;
}): { session: TableSession; created: boolean } {
  ensureTableSessionSchema();
  const existing = getActiveSessionForTable(params.restaurantId, params.tableId);
  if (existing) {
    return { session: existing, created: false };
  }

  const db = getLocalDbHandle();
  const nowMs = Date.now();
  const id = `sess-${nowMs}-${crypto.randomBytes(2).toString('hex')}`;
  const cleanNum = params.tableNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'TBL';
  const sessionCode = `${cleanNum}-${String(nowMs).slice(-4)}`;
  const branchId = params.branchId || 'br-bandra';

  db.prepare(
    `INSERT INTO table_sessions (
      id, restaurant_id, branch_id, table_id, table_number, session_code,
      guest_name, guest_phone, guest_count, status, opened_by, opened_at_ms,
      currency, notes, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.restaurantId,
    branchId,
    params.tableId,
    params.tableNumber,
    sessionCode,
    (params.guestName || 'Walk-in Guest').slice(0, 80),
    params.guestPhone ? params.guestPhone.slice(0, 32) : null,
    Math.max(1, Math.min(30, params.guestCount ?? 2)),
    (params.openedBy || 'staff').slice(0, 80),
    nowMs,
    params.currency || 'AED',
    params.notes ? params.notes.slice(0, 240) : null,
    nowMs,
  );

  const createdSession = getTableSessionById(id)!;
  syncTableDocFromSession(createdSession);
  return { session: createdSession, created: true };
}

export function attachOrderAsRound(params: {
  order: OrderRecord;
  sessionId?: string;
  currency?: CurrencyCode;
  placedBy?: string;
}): { session: TableSession; round: TableSessionRound } | null {
  ensureTableSessionSchema();
  const { order } = params;
  if ((order.orderType && order.orderType !== 'dine_in') || !order.tableId || order.tableId === 'kitchen-direct') {
    return null;
  }

  const db = getLocalDbHandle();
  // Check if order is already linked to a round
  const existingRoundRow = db
    .prepare('SELECT * FROM table_session_rounds WHERE order_id = ? LIMIT 1')
    .get(order.id) as Record<string, unknown> | undefined;

  if (existingRoundRow) {
    const existingRound = mapRoundRow(existingRoundRow);
    const existingSession = getTableSessionById(existingRound.sessionId);
    if (existingSession) {
      return { session: existingSession, round: existingRound };
    }
  }

  let session: TableSession | null = null;
  if (params.sessionId) {
    const target = getTableSessionById(params.sessionId, order.restaurantId);
    if (target && (target.status === 'open' || target.status === 'billing')) {
      session = target;
    }
  }
  if (!session && order.tableSessionId) {
    const target = getTableSessionById(order.tableSessionId, order.restaurantId);
    if (target && (target.status === 'open' || target.status === 'billing')) {
      session = target;
    }
  }
  if (!session) {
    session = openOrGetTableSession({
      restaurantId: order.restaurantId,
      branchId: order.branchId || 'br-bandra',
      tableId: order.tableId,
      tableNumber: order.tableNumber,
      guestName: order.customerName,
      guestPhone: order.customerPhone,
      openedBy: params.placedBy || order.source,
      currency: params.currency || 'AED',
    }).session;
  }

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(round_number), 0) AS max_round FROM table_session_rounds WHERE session_id = ?')
    .get(session.id) as { max_round: number } | undefined;
  const roundNumber = order.roundNumber || (Number(maxRow?.max_round) || 0) + 1;
  const roundId = order.roundId || `rnd-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const nowMs = Date.now();
  const discountTotal = roundMoney((order.discountAmount || 0) + (order.loyaltyDiscountAmount || 0));

  db.prepare(
    `INSERT INTO table_session_rounds (
      id, session_id, restaurant_id, branch_id, order_id, order_number,
      round_number, source, placed_by, status, subtotal, tax_amount,
      discount_amount, total_amount, paid_amount, payment_status,
      items_json, cooking_notes, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    roundId,
    session.id,
    order.restaurantId,
    order.branchId || session.branchId,
    order.id,
    order.orderNumber,
    roundNumber,
    order.source || 'qr',
    (params.placedBy || order.customerName || 'guest').slice(0, 80),
    order.status,
    roundMoney(order.subtotal),
    roundMoney(order.taxAmount),
    discountTotal,
    roundMoney(order.totalAmount),
    roundMoney(order.paidAmount || 0),
    order.paymentStatus || 'unpaid',
    JSON.stringify(order.items || []),
    order.cookingNotes ? order.cookingNotes.slice(0, 300) : null,
    order.createdAtMs || nowMs,
    nowMs,
  );

  // If the guest originally had default Walk-in Guest, enrich session guest name & phone
  if (
    order.customerName &&
    order.customerName !== 'Walk-in Guest' &&
    (session.guestName === 'Walk-in Guest' || !session.guestName)
  ) {
    db.prepare(
      'UPDATE table_sessions SET guest_name = ?, guest_phone = COALESCE(guest_phone, ?) WHERE id = ?',
    ).run(order.customerName.slice(0, 80), order.customerPhone || null, session.id);
  }

  // Persist link onto OrderRecord doc so POS / KDS / Waiter / Customer all know session & round
  order.tableSessionId = session.id;
  order.sessionCode = session.sessionCode;
  order.roundNumber = roundNumber;
  order.roundId = roundId;
  upsertLocalDoc('orders', order.id, order);

  const updatedSession = recalculateSessionTotals(session.id)!;
  const createdRound = updatedSession.rounds?.find((r) => r.id === roundId) || mapRoundRow(
    db.prepare('SELECT * FROM table_session_rounds WHERE id = ?').get(roundId) as Record<string, unknown>,
  );

  return { session: updatedSession, round: createdRound };
}

export function syncOrderIntoTableRound(order: OrderRecord): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const roundRow = db
    .prepare('SELECT * FROM table_session_rounds WHERE order_id = ? LIMIT 1')
    .get(order.id) as Record<string, unknown> | undefined;
  if (!roundRow) return null;

  const sessionId = String(roundRow.session_id);
  const nowMs = Date.now();
  const discountTotal = roundMoney((order.discountAmount || 0) + (order.loyaltyDiscountAmount || 0));

  db.prepare(
    `UPDATE table_session_rounds
     SET status = ?, subtotal = ?, tax_amount = ?, discount_amount = ?,
         total_amount = ?, items_json = ?, cooking_notes = ?, updated_at_ms = ?
     WHERE id = ?`,
  ).run(
    order.status,
    roundMoney(order.subtotal),
    roundMoney(order.taxAmount),
    discountTotal,
    roundMoney(order.totalAmount),
    JSON.stringify(order.items || []),
    order.cookingNotes ? order.cookingNotes.slice(0, 300) : null,
    nowMs,
    String(roundRow.id),
  );

  return recalculateSessionTotals(sessionId);
}

export function markSessionBillingRequested(
  sessionId: string,
  restaurantId: string,
): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const existing = getTableSessionById(sessionId, restaurantId);
  if (!existing || existing.status === 'closed' || existing.status === 'cancelled') return existing;
  db.prepare(
    `UPDATE table_sessions SET status = 'billing', updated_at_ms = ? WHERE id = ? AND restaurant_id = ?`,
  ).run(Date.now(), sessionId, restaurantId);
  const refreshed = getTableSessionById(sessionId, restaurantId);
  if (refreshed) syncTableDocFromSession(refreshed);
  return refreshed;
}

export function transferTableSession(params: {
  restaurantId: string;
  sessionId: string;
  toTableId: string;
  toTableNumber: string;
}): TableSession | null {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const existing = getTableSessionById(params.sessionId, params.restaurantId);
  if (!existing) return null;
  const oldTableId = existing.tableId;
  db.prepare(
    `UPDATE table_sessions SET table_id = ?, table_number = ?, updated_at_ms = ? WHERE id = ?`,
  ).run(params.toTableId, params.toTableNumber, Date.now(), params.sessionId);

  syncTableDocFromSession(null, oldTableId);
  const moved = getTableSessionById(params.sessionId, params.restaurantId);
  if (moved) syncTableDocFromSession(moved);
  return moved;
}

export function recordSessionPayment(params: {
  restaurantId: string;
  sessionId: string;
  legs: SettlementLeg[];
  splitMode: SplitBillMode;
  tipAmount?: number;
  discountAmount?: number;
  allocatedRoundIds?: string[];
  allocatedItems?: { roundId?: string; itemName: string; qty: number; amount: number }[];
  recordedBy: string;
  idempotencyKey?: string;
}): {
  session: TableSession;
  transactions: PaymentTransaction[];
  receiptRef: string;
  autoClosed: boolean;
  releasedTableId?: string;
  updatedOrders: OrderRecord[];
  duplicate: boolean;
} {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();

  if (params.idempotencyKey) {
    const scopedBase = `${params.sessionId}:${params.idempotencyKey}`;
    const dupRow = db
      .prepare(
        `SELECT * FROM payment_transactions
         WHERE session_id = ? AND (idempotency_key = ? OR idempotency_key = ? OR idempotency_key = ?)
         LIMIT 1`,
      )
      .get(params.sessionId, params.idempotencyKey, `${scopedBase}:0`, `${params.idempotencyKey}:0`) as
      | Record<string, unknown>
      | undefined;
    if (dupRow) {
      const existingSession = getTableSessionById(params.sessionId, params.restaurantId);
      if (existingSession) {
        return {
          session: existingSession,
          transactions: [mapPaymentRow(dupRow)],
          receiptRef: String(dupRow.receipt_ref),
          autoClosed: existingSession.status === 'closed' && existingSession.autoClosed,
          updatedOrders: [],
          duplicate: true,
        };
      }
    }
  }

  const sessionBefore = getTableSessionById(params.sessionId, params.restaurantId);
  if (!sessionBefore) {
    throw new Error('Table session not found.');
  }
  if (sessionBefore.status === 'closed' || sessionBefore.status === 'cancelled') {
    throw new Error('This table session is already closed.');
  }

  const validLegs = params.legs.filter((l) => Number.isFinite(l.amount) && l.amount > 0);
  if (validLegs.length === 0) {
    throw new Error('At least one positive payment leg is required.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const receiptRef = `RCPT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const cleanTip = roundMoney(Math.max(0, params.tipAmount ?? 0));
  const cleanDiscount = roundMoney(Math.max(0, params.discountAmount ?? 0));

  const createdTxIds: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    validLegs.forEach((leg, idx) => {
      const txId = `ptx-${nowMs}-${idx}-${crypto.randomBytes(2).toString('hex')}`;
      const legIdem = params.idempotencyKey
        ? `${params.sessionId}:${params.idempotencyKey}:${idx}`
        : null;
      const legTip = idx === 0 ? cleanTip : 0;
      const legDiscount = idx === 0 ? cleanDiscount : 0;
      const legGatewayRef = `GW-${leg.method.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const singleRoundId =
        params.allocatedRoundIds && params.allocatedRoundIds.length === 1
          ? params.allocatedRoundIds[0]
          : null;

      db.prepare(
        `INSERT INTO payment_transactions (
          id, restaurant_id, branch_id, session_id, order_id, round_id,
          receipt_ref, payer_name, method, gateway_ref, amount, tip_amount,
          discount_amount, status, split_mode, allocated_round_ids_json,
          allocated_items_json, idempotency_key, recorded_by, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?)`,
      ).run(
        txId,
        params.restaurantId,
        sessionBefore.branchId,
        sessionBefore.id,
        null,
        singleRoundId,
        receiptRef,
        (leg.payerName || `Guest ${idx + 1}`).slice(0, 80),
        leg.method,
        legGatewayRef,
        roundMoney(leg.amount),
        legTip,
        legDiscount,
        params.splitMode,
        params.allocatedRoundIds?.length ? JSON.stringify(params.allocatedRoundIds) : null,
        params.allocatedItems?.length ? JSON.stringify(params.allocatedItems) : null,
        legIdem,
        params.recordedBy.slice(0, 80),
        nowMs,
      );
      createdTxIds.push(txId);
    });

    // Allocate payments across rounds cleanly
    const collectedFromPayment = roundMoney(validLegs.reduce((s, l) => s + l.amount, 0));
    const roundRows = db
      .prepare(
        `SELECT * FROM table_session_rounds
         WHERE session_id = ? AND status != 'cancelled'
         ORDER BY round_number ASC`,
      )
      .all(sessionBefore.id) as Record<string, unknown>[];

    let poolToAllocate = roundMoney(collectedFromPayment + cleanDiscount);
    const targetRoundSet = params.allocatedRoundIds?.length
      ? new Set(params.allocatedRoundIds)
      : null;

    // Pass 1: allocate to explicitly selected rounds first (e.g. Pay Round 1)
    // Pass 2: if excess remains, allocate FIFO to remaining unpaid rounds
    const orderedCandidates = targetRoundSet
      ? [
          ...roundRows.filter((r) => targetRoundSet.has(String(r.id))),
          ...roundRows.filter((r) => !targetRoundSet.has(String(r.id))),
        ]
      : roundRows;

    for (const r of orderedCandidates) {
      if (poolToAllocate <= 0.005) break;
      const rTotal = roundMoney(Number(r.total_amount) || 0);
      const rPaid = roundMoney(Number(r.paid_amount) || 0);
      const rUnpaid = roundMoney(Math.max(0, rTotal - rPaid));
      if (rUnpaid <= 0.005) continue;
      const applyAmt = roundMoney(Math.min(rUnpaid, poolToAllocate));
      const nextPaid = roundMoney(rPaid + applyAmt);
      const nextPayStatus: PaymentStatus = nextPaid >= rTotal - 0.01 ? 'paid' : 'partial';
      db.prepare(
        `UPDATE table_session_rounds SET paid_amount = ?, payment_status = ?, updated_at_ms = ? WHERE id = ?`,
      ).run(nextPaid, nextPayStatus, nowMs, String(r.id));
      poolToAllocate = roundMoney(poolToAllocate - applyAmt);
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  let updatedSession = recalculateSessionTotals(sessionBefore.id)!;
  let autoClosed = false;
  let releasedTableId: string | undefined;

  // Sync linked OrderRecord kv docs (paymentStatus, paidAmount, and completion on full payment)
  const allOrders = listLocalDocs<OrderRecord>('orders');
  const roundByOrderId = new Map((updatedSession.rounds || []).map((r) => [r.orderId, r]));
  const updatedOrders: OrderRecord[] = [];

  if (updatedSession.remainingBalance <= 0.01 && updatedSession.totalAmount > 0) {
    autoClosed = true;
    releasedTableId = updatedSession.tableId;
    db.prepare(
      `UPDATE table_sessions
       SET status = 'closed', closed_at_ms = ?, closed_by = ?, auto_closed = 1, updated_at_ms = ?
       WHERE id = ?`,
    ).run(nowMs, params.recordedBy.slice(0, 80), nowMs, updatedSession.id);

    // Ensure all non-cancelled rounds are marked paid on full settlement
    db.prepare(
      `UPDATE table_session_rounds
       SET paid_amount = total_amount, payment_status = 'paid', updated_at_ms = ?
       WHERE session_id = ? AND status != 'cancelled'`,
    ).run(nowMs, updatedSession.id);

    updatedSession = getTableSessionById(updatedSession.id, params.restaurantId)!;
    syncTableDocFromSession(updatedSession);
  }

  for (const ord of allOrders) {
    const rnd = roundByOrderId.get(ord.id);
    if (!rnd) continue;
    if (ord.status === 'cancelled') continue;

    const shouldComplete =
      autoClosed &&
      ['served', 'ready', 'collected_by_waiter', 'handed_over'].includes(ord.status);

    const nextStatus: OrderStatus = shouldComplete ? 'completed' : ord.status;
    const nextPayStatus: PaymentStatus = autoClosed ? 'paid' : rnd.paymentStatus;
    const nextPaidAmt = autoClosed ? ord.totalAmount : rnd.paidAmount;

    if (
      ord.paymentStatus !== nextPayStatus ||
      ord.paidAmount !== nextPaidAmt ||
      ord.status !== nextStatus
    ) {
      const updatedOrd: OrderRecord = {
        ...ord,
        paymentStatus: nextPayStatus,
        paidAmount: nextPaidAmt,
        status: nextStatus,
        ...(shouldComplete && !ord.completedAtMs ? { completedAtMs: nowMs } : {}),
        statusHistory:
          nextStatus !== ord.status
            ? [
                ...ord.statusHistory,
                {
                  status: nextStatus,
                  at: nowIso,
                  by: `Auto-closed after settlement (${receiptRef})`,
                },
              ]
            : ord.statusHistory,
        updatedAt: nowIso,
      };
      upsertLocalDoc('orders', updatedOrd.id, updatedOrd);
      if (shouldComplete) {
        db.prepare(`UPDATE table_session_rounds SET status = 'completed', updated_at_ms = ? WHERE id = ?`).run(
          nowMs,
          rnd.id,
        );
      }
      updatedOrders.push(updatedOrd);
    }
  }

  if (autoClosed) {
    updatedSession = getTableSessionById(updatedSession.id, params.restaurantId)!;
  }

  const createdTxRows = createdTxIds
    .map((id) =>
      db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(id) as Record<string, unknown> | undefined,
    )
    .filter((r): r is Record<string, unknown> => Boolean(r))
    .map(mapPaymentRow);

  return {
    session: updatedSession,
    transactions: createdTxRows,
    receiptRef,
    autoClosed,
    releasedTableId,
    updatedOrders,
    duplicate: false,
  };
}

export function closeTableSessionManual(params: {
  restaurantId: string;
  sessionId: string;
  closedBy: string;
  force?: boolean;
  reason?: string;
}): { session: TableSession; releasedTableId: string } {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const existing = getTableSessionById(params.sessionId, params.restaurantId);
  if (!existing) {
    throw new Error('Table session not found.');
  }
  if (existing.status === 'closed' || existing.status === 'cancelled') {
    throw new Error('Table session is already closed.');
  }
  if (existing.remainingBalance > 0.01 && !params.force) {
    throw new Error(
      `Session still has an unpaid balance of ${existing.remainingBalance.toFixed(2)}. Collect payment or use manager force-close.`,
    );
  }
  const nowMs = Date.now();
  const nextStatus: TableSessionStatus =
    existing.remainingBalance > 0.01 && existing.roundCount === 0 ? 'cancelled' : 'closed';
  const noteAppend = params.reason ? `Closed: ${params.reason}` : existing.notes || null;

  db.prepare(
    `UPDATE table_sessions
     SET status = ?, closed_at_ms = ?, closed_by = ?, auto_closed = 0, notes = ?, updated_at_ms = ?
     WHERE id = ?`,
  ).run(nextStatus, nowMs, params.closedBy.slice(0, 80), noteAppend, nowMs, existing.id);

  const closed = getTableSessionById(existing.id, params.restaurantId)!;
  syncTableDocFromSession(closed);
  return { session: closed, releasedTableId: closed.tableId };
}

export function recordStandalonePaymentTransaction(params: {
  restaurantId: string;
  branchId?: string;
  orderId: string;
  receiptRef: string;
  legs: SettlementLeg[];
  tipAmount?: number;
  discountAmount?: number;
  splitMode?: SplitBillMode;
  recordedBy: string;
}): void {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const nowMs = Date.now();
  params.legs
    .filter((l) => l.amount > 0)
    .forEach((leg, idx) => {
      const txId = `ptx-${nowMs}-${idx}-${crypto.randomBytes(2).toString('hex')}`;
      db.prepare(
        `INSERT INTO payment_transactions (
          id, restaurant_id, branch_id, session_id, order_id, round_id,
          receipt_ref, payer_name, method, gateway_ref, amount, tip_amount,
          discount_amount, status, split_mode, recorded_by, created_at_ms
        ) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)`,
      ).run(
        txId,
        params.restaurantId,
        params.branchId || 'br-bandra',
        params.orderId,
        params.receiptRef,
        (leg.payerName || `Guest ${idx + 1}`).slice(0, 80),
        leg.method,
        `GW-${leg.method.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        roundMoney(leg.amount),
        idx === 0 ? roundMoney(params.tipAmount ?? 0) : 0,
        idx === 0 ? roundMoney(params.discountAmount ?? 0) : 0,
        params.splitMode || (params.legs.length > 1 ? 'equal_split' : 'full'),
        params.recordedBy.slice(0, 80),
        nowMs,
      );
    });
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  card: 'Card / POS Terminal',
  online: 'Online Payment',
  upi: 'UPI / Instant',
  apple_pay: 'Apple Pay',
  mada: 'mada Card',
  stc_pay: 'STC Pay',
  tap: 'Tap Payments',
  hyperpay: 'HyperPay',
  paytabs: 'PayTabs',
  tabby: 'Tabby (BNPL)',
  tamara: 'Tamara (BNPL)',
  wallet: 'Store Wallet',
  loyalty: 'Loyalty Points',
  cod: 'Cash on Delivery',
  cop: 'Cash on Pickup',
};

export function buildBillingAnalyticsReport(params: {
  restaurantId: string;
  branchId?: string;
  branches: Branch[];
}): BillingAnalyticsReport {
  ensureTableSessionSchema();
  const db = getLocalDbHandle();
  const hasBranchFilter = Boolean(params.branchId && params.branchId !== 'all');

  const sessRows = (
    hasBranchFilter
      ? db
          .prepare('SELECT * FROM table_sessions WHERE restaurant_id = ? AND branch_id = ?')
          .all(params.restaurantId, params.branchId!)
      : db
          .prepare('SELECT * FROM table_sessions WHERE restaurant_id = ?')
          .all(params.restaurantId)
  ) as Record<string, unknown>[];

  const txRows = (
    hasBranchFilter
      ? db
          .prepare("SELECT * FROM payment_transactions WHERE restaurant_id = ? AND branch_id = ? AND status = 'verified'")
          .all(params.restaurantId, params.branchId!)
      : db
          .prepare("SELECT * FROM payment_transactions WHERE restaurant_id = ? AND status = 'verified'")
          .all(params.restaurantId)
  ) as Record<string, unknown>[];

  let openSessions = 0;
  let closedSessions = 0;
  let autoClosedSessions = 0;
  let partialPaymentSessions = 0;
  let settledSessions = 0;
  let openOutstandingBalance = 0;
  let totalBilled = 0;
  let totalCollectedFromSessions = 0;
  let totalRounds = 0;

  const branchMap = new Map<
    string,
    { branchId: string; branchName: string; sessions: number; totalBilled: number; totalCollected: number; openBalance: number }
  >();
  for (const br of params.branches) {
    branchMap.set(br.id, {
      branchId: br.id,
      branchName: br.name,
      sessions: 0,
      totalBilled: 0,
      totalCollected: 0,
      openBalance: 0,
    });
  }

  for (const s of sessRows) {
    const st = String(s.status || 'open');
    const paySt = String(s.payment_status || 'unpaid');
    const totalAmt = Number(s.total_amount) || 0;
    const paidAmt = Number(s.paid_amount) || 0;
    const remBal = Number(s.remaining_balance) || 0;
    const brId = String(s.branch_id || 'br-bandra');

    if (st === 'open' || st === 'billing') {
      openSessions += 1;
      openOutstandingBalance += remBal;
    } else if (st === 'closed') {
      closedSessions += 1;
      if (Number(s.auto_closed) === 1) autoClosedSessions += 1;
    }
    if (paySt === 'partial') partialPaymentSessions += 1;
    if (paySt === 'paid') settledSessions += 1;

    totalBilled += totalAmt;
    totalCollectedFromSessions += paidAmt;
    totalRounds += Number(s.round_count) || 0;

    const brEntry = branchMap.get(brId) || {
      branchId: brId,
      branchName: brId,
      sessions: 0,
      totalBilled: 0,
      totalCollected: 0,
      openBalance: 0,
    };
    brEntry.sessions += 1;
    brEntry.totalBilled = roundMoney(brEntry.totalBilled + totalAmt);
    brEntry.totalCollected = roundMoney(brEntry.totalCollected + paidAmt);
    if (st === 'open' || st === 'billing') {
      brEntry.openBalance = roundMoney(brEntry.openBalance + remBal);
    }
    branchMap.set(brId, brEntry);
  }

  const methodMap = new Map<string, { method: string; label: string; count: number; amount: number; tipAmount: number }>();
  let totalCollectedTx = 0;
  let totalTips = 0;
  let totalDiscounts = 0;

  for (const tx of txRows) {
    const method = String(tx.method || 'cash');
    const amount = Number(tx.amount) || 0;
    const tip = Number(tx.tip_amount) || 0;
    const discount = Number(tx.discount_amount) || 0;
    totalCollectedTx += amount;
    totalTips += tip;
    totalDiscounts += discount;
    const existing = methodMap.get(method) || {
      method,
      label: PAYMENT_METHOD_LABELS[method] || method.toUpperCase(),
      count: 0,
      amount: 0,
      tipAmount: 0,
    };
    existing.count += 1;
    existing.amount = roundMoney(existing.amount + amount);
    existing.tipAmount = roundMoney(existing.tipAmount + tip);
    methodMap.set(method, existing);
  }

  const totalSessions = sessRows.length;
  const effectiveCollected = roundMoney(Math.max(totalCollectedFromSessions, totalCollectedTx));

  return {
    totalSessions,
    openSessions,
    closedSessions,
    autoClosedSessions,
    partialPaymentSessions,
    settledSessions,
    openOutstandingBalance: roundMoney(openOutstandingBalance),
    totalBilled: roundMoney(totalBilled),
    totalCollected: effectiveCollected,
    totalTips: roundMoney(totalTips),
    totalDiscounts: roundMoney(totalDiscounts),
    avgSpendPerSession: totalSessions > 0 ? roundMoney(totalBilled / totalSessions) : 0,
    avgRoundsPerSession: totalSessions > 0 ? Math.round((totalRounds / totalSessions) * 10) / 10 : 0,
    paymentMethodBreakdown: Array.from(methodMap.values()).sort((a, b) => b.amount - a.amount),
    branchBreakdown: Array.from(branchMap.values()).filter((b) => b.sessions > 0 || !hasBranchFilter),
  };
}
