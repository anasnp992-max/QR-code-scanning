import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Layers, Lock, Plus, Receipt, Trash2, Wallet } from 'lucide-react';
import type {
  AdvancedState,
  OrderRecord,
  Restaurant,
  SettlementLeg,
  SettlementRecord,
  SplitBillMode,
  TableSession,
} from '../types.ts';
import { formatMoney, ORDER_STATUS_META } from '../lib/format.ts';
import { ORDER_TYPE_META, getEffectiveOrderType } from '../lib/fulfillment.ts';

interface SettlementViewProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  tableSessions?: TableSession[];
  advanced: AdvancedState;
  authToken?: string;
  onRecordSettlement: (record: SettlementRecord, loyaltyCustomerId?: string) => void;
  onPayTableSession?: (params: {
    sessionId: string;
    splitMode: SplitBillMode;
    legs: SettlementLeg[];
    tipAmount?: number;
    discountAmount?: number;
    allocatedRoundIds?: string[];
    allocatedItems?: { roundId?: string; itemName: string; qty: number; amount: number }[];
    guestCheckout?: boolean;
    idempotencyKey?: string;
  }) => Promise<{ session: TableSession; receiptRef: string; autoClosed: boolean }>;
  onCloseTableSession?: (sessionId: string, force?: boolean, reason?: string) => Promise<TableSession | null>;
}

const PAYMENT_METHOD_OPTIONS: { value: SettlementLeg['method']; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'online', label: 'Online Payment' },
  { value: 'upi', label: 'UPI' },
  { value: 'apple_pay', label: 'Apple Pay' },
  { value: 'mada', label: 'mada (GCC)' },
  { value: 'stc_pay', label: 'STC Pay' },
  { value: 'tap', label: 'Tap Payments' },
  { value: 'hyperpay', label: 'HyperPay' },
  { value: 'paytabs', label: 'PayTabs' },
  { value: 'tabby', label: 'Tabby (BNPL)' },
  { value: 'tamara', label: 'Tamara (BNPL)' },
  { value: 'wallet', label: 'Digital Wallet' },
  { value: 'loyalty', label: 'Loyalty Credit' },
  { value: 'cod', label: 'Cash on Delivery (COD)' },
  { value: 'cop', label: 'Cash on Pickup' },
];

export function SettlementView({
  restaurant,
  orders,
  tableSessions = [],
  advanced,
  authToken,
  onRecordSettlement,
  onPayTableSession,
  onCloseTableSession,
}: SettlementViewProps) {
  const orderedSessions = useMemo(
    () =>
      [...tableSessions].sort((a, b) => {
        const aOpen = a.status === 'open' || a.status === 'billing' ? 0 : 1;
        const bOpen = b.status === 'open' || b.status === 'billing' ? 0 : 1;
        if (aOpen !== bOpen) return aOpen - bOpen;
        return b.updatedAtMs - a.updatedAtMs;
      }),
    [tableSessions],
  );
  const openSessionsCount = orderedSessions.filter(
    (s) => s.status === 'open' || s.status === 'billing',
  ).length;

  const [settlementMode, setSettlementMode] = useState<'session' | 'order'>(() =>
    orderedSessions.length > 0 ? 'session' : 'order',
  );
  const [selectedSessionId, setSelectedSessionId] = useState<string>(orderedSessions[0]?.id || '');
  const [splitMode, setSplitMode] = useState<SplitBillMode>('full');
  const [selectedRoundIds, setSelectedRoundIds] = useState<string[]>([]);
  const [selectedItemKeys, setSelectedItemKeys] = useState<string[]>([]);

  const activeOrders = useMemo(
    () => orders.filter((o) => o.status !== 'cancelled'),
    [orders],
  );
  const [selectedOrderId, setSelectedOrderId] = useState(activeOrders[0]?.id || '');
  const [selectedCustomerId, setSelectedCustomerId] = useState(advanced.customers[0]?.id || '');
  const [loyaltyPtsToUse, setLoyaltyPtsToUse] = useState(0);
  const [tipPct, setTipPct] = useState(0);
  const [splitCount, setSplitCount] = useState(2);
  const [legs, setLegs] = useState<SettlementLeg[]>([
    { payerName: 'Guest 1', method: 'card', amount: 0 },
  ]);
  const [busy, setBusy] = useState(false);
  const [closingBusy, setClosingBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [autoClosedBanner, setAutoClosedBanner] = useState('');

  const selectedSession =
    orderedSessions.find((s) => s.id === selectedSessionId) || orderedSessions[0];
  const order = activeOrders.find((o) => o.id === selectedOrderId) || activeOrders[0];
  const customer = advanced.customers.find((c) => c.id === selectedCustomerId);
  const maxRedeemablePts = customer ? Math.min(customer.loyaltyPoints, 500) : 0;
  const loyaltyDiscount = Math.round(loyaltyPtsToUse * 0.5 * 100) / 100;

  useEffect(() => {
    if (!selectedSessionId && orderedSessions[0]?.id) {
      setSelectedSessionId(orderedSessions[0].id);
    }
  }, [orderedSessions, selectedSessionId]);

  const sessionRounds = selectedSession?.rounds || [];
  const sessionTransactions = selectedSession?.transactions || [];

  // Flatten round items for 'by_items' split mode
  const flatSessionItems = useMemo(() => {
    const out: {
      key: string;
      roundId: string;
      roundNumber: number;
      itemName: string;
      qty: number;
      amount: number;
    }[] = [];
    for (const r of sessionRounds) {
      if (r.status === 'cancelled') continue;
      const itemSubSum = r.items.reduce((s, it) => s + (it.cancelled ? 0 : it.unitPrice * it.quantity), 0);
      const taxScale = itemSubSum > 0 ? r.totalAmount / itemSubSum : 1;
      r.items.forEach((it, idx) => {
        if (it.cancelled) return;
        const gross = Math.round(it.unitPrice * it.quantity * taxScale * 100) / 100;
        out.push({
          key: `${r.id}:${idx}`,
          roundId: r.id,
          roundNumber: r.roundNumber,
          itemName: it.name,
          qty: it.quantity,
          amount: gross,
        });
      });
    }
    return out;
  }, [sessionRounds]);

  // Compute due target based on settlementMode & splitMode
  const sessionRemainingRaw = selectedSession ? Math.max(0, selectedSession.remainingBalance) : 0;

  const sessionTargetBeforeTipDiscount = useMemo(() => {
    if (!selectedSession) return 0;
    if (splitMode === 'by_round') {
      const sum = sessionRounds
        .filter((r) => selectedRoundIds.includes(r.id))
        .reduce((s, r) => s + Math.max(0, r.totalAmount - r.paidAmount), 0);
      return Math.min(sessionRemainingRaw, Math.round(sum * 100) / 100);
    }
    if (splitMode === 'by_items') {
      const sum = flatSessionItems
        .filter((it) => selectedItemKeys.includes(it.key))
        .reduce((s, it) => s + it.amount, 0);
      return Math.min(sessionRemainingRaw, Math.round(sum * 100) / 100);
    }
    return sessionRemainingRaw;
  }, [selectedSession, splitMode, sessionRounds, selectedRoundIds, flatSessionItems, selectedItemKeys, sessionRemainingRaw]);

  const baseTargetAmount =
    settlementMode === 'session'
      ? sessionTargetBeforeTipDiscount
      : order
        ? Math.max(0, order.totalAmount - (order.paidAmount || 0))
        : 0;

  const tipAmount = Math.round(((baseTargetAmount * tipPct) / 100) * 100) / 100;
  const dueAmount = Math.max(
    0,
    Math.round((baseTargetAmount - loyaltyDiscount + tipAmount) * 100) / 100,
  );
  const enteredTotal = Math.round(legs.reduce((s, l) => s + Number(l.amount || 0), 0) * 100) / 100;
  const remainingAllocated = Math.max(0, Math.round((dueAmount - enteredTotal) * 100) / 100);

  // Sync leg[0] amount cleanly when switching session or target if legs still has single unedited row
  const applyTargetToSingleLeg = (target: number) => {
    setLegs([{ payerName: 'Guest 1', method: legs[0]?.method || 'card', amount: target }]);
  };

  const applyEqualSplit = (countOverride?: number) => {
    const count = Math.max(2, Math.min(10, countOverride ?? splitCount));
    const share = Math.floor((dueAmount / count) * 100) / 100;
    const defaultMethods: SettlementLeg['method'][] = ['mada', 'apple_pay', 'card', 'cash', 'upi'];
    const next: SettlementLeg[] = Array.from({ length: count }, (_, idx) => ({
      payerName: `Guest ${idx + 1}`,
      method: defaultMethods[idx % defaultMethods.length],
      amount:
        idx === count - 1
          ? Math.round((dueAmount - share * (count - 1)) * 100) / 100
          : share,
    }));
    setLegs(next);
  };

  const handlePaySession = async () => {
    if (!selectedSession || !onPayTableSession) return;
    const validLegs = legs.filter((l) => Number(l.amount) > 0);
    if (validLegs.length === 0) {
      setFeedback('Enter at least one payment share greater than 0.');
      return;
    }
    if (splitMode === 'by_round' && selectedRoundIds.length === 0) {
      setFeedback('Select at least one round to settle.');
      return;
    }
    if (splitMode === 'by_items' && selectedItemKeys.length === 0) {
      setFeedback('Select at least one item to settle.');
      return;
    }
    setBusy(true);
    setFeedback('');
    setAutoClosedBanner('');
    try {
      const allocatedItems =
        splitMode === 'by_items'
          ? flatSessionItems
              .filter((it) => selectedItemKeys.includes(it.key))
              .map((it) => ({
                roundId: it.roundId,
                itemName: it.itemName,
                qty: it.qty,
                amount: it.amount,
              }))
          : undefined;

      const res = await onPayTableSession({
        sessionId: selectedSession.id,
        splitMode,
        legs: validLegs,
        tipAmount,
        discountAmount: loyaltyDiscount,
        allocatedRoundIds: splitMode === 'by_round' ? selectedRoundIds : undefined,
        allocatedItems,
        guestCheckout: false,
        idempotencyKey: `pos-${selectedSession.id}-${Date.now()}`,
      });
      setLoyaltyPtsToUse(0);
      setLegs([{ payerName: 'Guest 1', method: 'card', amount: res.session.remainingBalance }]);
      if (res.autoClosed) {
        setAutoClosedBanner(
          `Session ${res.session.sessionCode} settled in full (${res.receiptRef}) — Table ${res.session.tableNumber} automatically closed and released!`,
        );
        setFeedback(`Settled in full (${res.receiptRef}). Table ${res.session.tableNumber} released.`);
      } else {
        setFeedback(
          `Partial payment ${res.receiptRef} recorded · Remaining balance ${formatMoney(res.session.remainingBalance, restaurant.currency)}. Session stays open.`,
        );
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to record session payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleSettleOrder = async () => {
    if (!order) return;
    const validLegs = legs.filter((l) => Number(l.amount) > 0);
    if (validLegs.length === 0) {
      setFeedback('Add at least one payment share amount greater than 0.');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const res = await fetch('/api/payments/split-settle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          restaurantId: restaurant.restaurantId,
          orderId: order.id,
          orderNumber: order.orderNumber,
          billTotal: order.totalAmount,
          tipAmount,
          loyaltyDiscount,
          loyaltyPointsUsed: loyaltyPtsToUse,
          legs: validLegs,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Settlement failed.');
      const record: SettlementRecord = {
        id: `stl-${Date.now()}`,
        receiptRef: data.receiptRef,
        restaurantId: restaurant.restaurantId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        billTotal: order.totalAmount,
        loyaltyDiscount,
        loyaltyPointsUsed: loyaltyPtsToUse,
        tipAmount,
        dueAmount: data.dueAmount,
        collected: data.collected,
        remainingBalance: data.remainingBalance,
        settlementStatus: data.settlementStatus,
        reconciled: data.reconciled,
        legs: validLegs,
        settledAt: data.settledAt,
      };
      onRecordSettlement(record, loyaltyPtsToUse > 0 ? selectedCustomerId : undefined);
      setLoyaltyPtsToUse(0);
      setFeedback(
        `Receipt ${record.receiptRef} saved (${record.settlementStatus.toUpperCase()} · ${record.reconciled ? 'Auto-reconciled' : 'Partial balance pending'}).`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to settle bill.');
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => {
    const header = 'Receipt,Ref,BillOrOrder,Due,Collected,Remaining,Tip,Reconciled\n';
    const sessionRows = tableSessions.flatMap((s) =>
      (s.transactions || []).map(
        (tx) =>
          `${tx.receiptRef},${s.sessionCode},Table ${s.tableNumber},${s.totalAmount},${tx.amount},${s.remainingBalance},${tx.tipAmount},${s.status === 'closed'}`,
      ),
    );
    const legacyRows = advanced.settlements.map(
      (s) =>
        `${s.receiptRef},${s.orderNumber},${s.orderId},${s.dueAmount},${s.collected},${s.remainingBalance},${s.tipAmount},${s.reconciled}`,
    );
    const blob = new Blob([header + [...sessionRows, ...legacyRows].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dineflow-reconciliation.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Wallet className="w-6 h-6 text-orange-600" /> Running Bills, Split Billing &amp; Settlement
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Settle open table running bills by full balance, partial payment, equal split, round, or item across Cash, Cards &amp; GCC Gateways
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 self-start"
        >
          Export Reconciliation CSV
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-100 p-1 rounded-xl w-fit">
        <button
          type="button"
          onClick={() => setSettlementMode('session')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
            settlementMode === 'session'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Layers className="w-3.5 h-3.5 text-orange-600" />
          Open Table Sessions ({openSessionsCount} open / {orderedSessions.length} total)
        </button>
        <button
          type="button"
          onClick={() => setSettlementMode('order')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
            settlementMode === 'order'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Receipt className="w-3.5 h-3.5 text-sky-600" />
          Individual / Delivery / Takeaway Orders ({activeOrders.length})
        </button>
      </div>

      {autoClosedBanner && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-950 px-4 py-3 rounded-xl text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          {autoClosedBanner}
        </div>
      )}

      {feedback && (
        <div className="text-xs bg-slate-900 text-white px-4 py-2.5 rounded-xl">{feedback}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Left Builder */}
        <div className="xl:col-span-3 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {settlementMode === 'session' ? (
            orderedSessions.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <Layers className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">No table sessions opened yet</p>
                <p className="text-xs text-slate-500">
                  Open a table session from Tables &amp; QR or place a Dine-In QR order to create a running bill.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-700">Select Table Session</label>
                    <select
                      value={selectedSession?.id || ''}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedSessionId(nextId);
                        const nextSess = orderedSessions.find((s) => s.id === nextId);
                        if (nextSess) {
                          setSelectedRoundIds(
                            (nextSess.rounds || [])
                              .filter((r) => r.totalAmount - r.paidAmount > 0.01 && r.status !== 'cancelled')
                              .map((r) => r.id),
                          );
                          setSelectedItemKeys([]);
                          setLegs([{ payerName: 'Guest 1', method: 'card', amount: nextSess.remainingBalance }]);
                        }
                      }}
                      className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      {orderedSessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          [{s.status.toUpperCase()}] Table {s.tableNumber} · {s.sessionCode} · {s.roundCount}R · Due{' '}
                          {formatMoney(s.remainingBalance, restaurant.currency)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700">Customer (Loyalty Redemption)</label>
                    <select
                      value={selectedCustomerId}
                      onChange={(e) => {
                        setSelectedCustomerId(e.target.value);
                        setLoyaltyPtsToUse(0);
                      }}
                      className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      {advanced.customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.loyaltyPoints} pts · Wallet {formatMoney(c.walletBalance, restaurant.currency)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {selectedSession && (
                  <>
                    {/* Session Running Totals */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                        <p className="text-slate-500">Running Bill ({selectedSession.roundCount}R)</p>
                        <p className="font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                          {formatMoney(selectedSession.totalAmount, restaurant.currency)}
                        </p>
                      </div>
                      <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                        <p className="text-emerald-700">Paid So Far</p>
                        <p className="font-mono font-bold text-emerald-900 mt-0.5 tabular-nums">
                          {formatMoney(selectedSession.paidAmount, restaurant.currency)}
                        </p>
                      </div>
                      <div className="bg-orange-50 border border-orange-200 rounded-xl p-3">
                        <p className="text-orange-700">Remaining Due</p>
                        <p className="font-mono font-bold text-orange-950 mt-0.5 tabular-nums">
                          {formatMoney(selectedSession.remainingBalance, restaurant.currency)}
                        </p>
                      </div>
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-col justify-between">
                        <p className="text-slate-500">Session Status</p>
                        <span
                          className={`inline-block w-fit mt-0.5 px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                            selectedSession.status === 'closed'
                              ? 'bg-emerald-100 text-emerald-800'
                              : selectedSession.status === 'billing'
                                ? 'bg-amber-100 text-amber-800'
                                : selectedSession.paymentStatus === 'partial'
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-slate-900 text-white'
                          }`}
                        >
                          {selectedSession.status === 'open' && selectedSession.paymentStatus === 'partial'
                            ? 'Partial Open'
                            : selectedSession.status}
                        </span>
                      </div>
                    </div>

                    {/* 5 Split Modes */}
                    <div className="space-y-2">
                      <label className="text-xs font-semibold text-slate-700">Split &amp; Partial Billing Mode</label>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-xs">
                        {(
                          [
                            { key: 'full', label: 'Full Remaining' },
                            { key: 'partial', label: 'Smart Partial' },
                            { key: 'by_round', label: 'Pay by Round' },
                            { key: 'equal_split', label: 'Split Equally' },
                            { key: 'by_items', label: 'Split by Items' },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.key}
                            type="button"
                            onClick={() => {
                              setSplitMode(m.key);
                              if (m.key === 'full') {
                                applyTargetToSingleLeg(sessionRemainingRaw);
                              } else if (m.key === 'partial') {
                                applyTargetToSingleLeg(Math.round((sessionRemainingRaw / 2) * 100) / 100);
                              } else if (m.key === 'by_round') {
                                const unpaidIds = sessionRounds
                                  .filter((r) => r.totalAmount - r.paidAmount > 0.01 && r.status !== 'cancelled')
                                  .map((r) => r.id);
                                setSelectedRoundIds(unpaidIds.slice(0, 1));
                              } else if (m.key === 'equal_split') {
                                applyEqualSplit(splitCount);
                              }
                            }}
                            className={`py-2 px-2 rounded-lg font-semibold border transition-colors ${
                              splitMode === m.key
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Round-wise breakdown */}
                    {splitMode === 'by_round' && (
                      <div className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50/70">
                        <p className="text-xs font-semibold text-slate-800">
                          Select Rounds to Settle ({selectedRoundIds.length} selected)
                        </p>
                        {sessionRounds.map((r) => {
                          const rDue = Math.max(0, Math.round((r.totalAmount - r.paidAmount) * 100) / 100);
                          const checked = selectedRoundIds.includes(r.id);
                          return (
                            <label
                              key={r.id}
                              className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  disabled={rDue <= 0.01 || r.status === 'cancelled'}
                                  checked={checked}
                                  onChange={(e) => {
                                    const nextIds = e.target.checked
                                      ? [...selectedRoundIds, r.id]
                                      : selectedRoundIds.filter((id) => id !== r.id);
                                    setSelectedRoundIds(nextIds);
                                    const nextSum = sessionRounds
                                      .filter((x) => nextIds.includes(x.id))
                                      .reduce((s, x) => s + Math.max(0, x.totalAmount - x.paidAmount), 0);
                                    applyTargetToSingleLeg(
                                      Math.min(sessionRemainingRaw, Math.round(nextSum * 100) / 100),
                                    );
                                  }}
                                  className="w-4 h-4 accent-orange-600 rounded"
                                />
                                <div className="min-w-0">
                                  <span className="font-mono font-bold text-slate-900">
                                    Round {r.roundNumber} · {r.orderNumber}
                                  </span>
                                  <span className="ml-2 text-slate-500">
                                    {ORDER_STATUS_META[r.status]?.label || r.status}
                                  </span>
                                  <p className="text-[11px] text-slate-500 truncate">
                                    {r.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                                  </p>
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums shrink-0">
                                <span className="font-bold text-slate-900">
                                  {formatMoney(rDue, restaurant.currency)}
                                </span>
                                <span className="block text-[10px] text-slate-500">
                                  of {formatMoney(r.totalAmount, restaurant.currency)}
                                </span>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {/* Item-wise selection */}
                    {splitMode === 'by_items' && (
                      <div className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50/70 max-h-56 overflow-y-auto">
                        <p className="text-xs font-semibold text-slate-800">
                          Select Specific Items Across Rounds ({selectedItemKeys.length} selected)
                        </p>
                        {flatSessionItems.map((it) => {
                          const checked = selectedItemKeys.includes(it.key);
                          return (
                            <label
                              key={it.key}
                              className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const nextKeys = e.target.checked
                                      ? [...selectedItemKeys, it.key]
                                      : selectedItemKeys.filter((k) => k !== it.key);
                                    setSelectedItemKeys(nextKeys);
                                    const nextSum = flatSessionItems
                                      .filter((x) => nextKeys.includes(x.key))
                                      .reduce((s, x) => s + x.amount, 0);
                                    applyTargetToSingleLeg(
                                      Math.min(sessionRemainingRaw, Math.round(nextSum * 100) / 100),
                                    );
                                  }}
                                  className="w-4 h-4 accent-orange-600 rounded"
                                />
                                <span className="font-mono text-[10px] px-1.5 py-0.5 bg-slate-100 rounded text-slate-700">
                                  R{it.roundNumber}
                                </span>
                                <span className="font-medium text-slate-900 truncate">
                                  {it.qty}× {it.itemName}
                                </span>
                              </div>
                              <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                                {formatMoney(it.amount, restaurant.currency)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </>
            )
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700">Select Order</label>
                <select
                  value={order?.id || ''}
                  onChange={(e) => setSelectedOrderId(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  {activeOrders.map((o) => {
                    const ot = getEffectiveOrderType(o);
                    return (
                      <option key={o.id} value={o.id}>
                        [{ORDER_TYPE_META[ot].shortLabel}] {o.orderNumber} · {ot === 'dine_in' ? `Table ${o.tableNumber}` : o.customerName} · {formatMoney(o.totalAmount, restaurant.currency)}
                      </option>
                    );
                  })}
                </select>
                {order && order.deliveryCharge ? (
                  <p className="mt-1 text-[11px] font-medium text-sky-700">
                    Includes delivery charge: {formatMoney(order.deliveryCharge, restaurant.currency)}
                  </p>
                ) : null}
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700">Customer (Wallet &amp; Loyalty)</label>
                <select
                  value={selectedCustomerId}
                  onChange={(e) => {
                    setSelectedCustomerId(e.target.value);
                    setLoyaltyPtsToUse(0);
                  }}
                  className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  {advanced.customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.loyaltyPoints} pts · Wallet {formatMoney(c.walletBalance, restaurant.currency)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* Loyalty + Tip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
            <div>
              <label className="text-xs font-semibold text-slate-700">
                Redeem Loyalty Points (max {maxRedeemablePts})
              </label>
              <input
                type="number"
                min={0}
                max={maxRedeemablePts}
                value={loyaltyPtsToUse}
                onChange={(e) => setLoyaltyPtsToUse(Math.max(0, Math.min(maxRedeemablePts, Number(e.target.value) || 0)))}
                className="mt-1 w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700">Digital Tip (%)</label>
              <div className="mt-1 flex gap-1.5">
                {[0, 5, 10, 15].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setTipPct(pct)}
                    className={`flex-1 py-1.5 text-xs font-mono font-semibold rounded-lg border ${
                      tipPct === pct ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Payment Legs Builder */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <h2 className="text-sm font-semibold text-slate-900">Multiple Payment Methods / Split Shares</h2>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={2}
                max={10}
                value={splitCount}
                onChange={(e) => setSplitCount(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                className="w-14 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg text-center"
              />
              <button
                type="button"
                onClick={() => {
                  if (settlementMode === 'session') setSplitMode('equal_split');
                  applyEqualSplit();
                }}
                className="px-3 py-1.5 text-xs font-semibold border border-orange-300 text-orange-700 bg-orange-50 rounded-lg hover:bg-orange-100"
              >
                Split Equally
              </button>
              <button
                type="button"
                onClick={() =>
                  setLegs((prev) => [
                    ...prev,
                    { payerName: `Guest ${prev.length + 1}`, method: 'cash', amount: remainingAllocated },
                  ])
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-slate-100 rounded-lg hover:bg-slate-200"
              >
                <Plus className="w-3.5 h-3.5" /> Add Method
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {legs.map((leg, idx) => (
              <div
                key={idx}
                className="flex flex-col sm:grid sm:grid-cols-12 gap-2 sm:items-center rounded-xl border border-slate-200/80 sm:border-0 bg-slate-50/60 sm:bg-transparent p-2.5 sm:p-0"
              >
                <input
                  value={leg.payerName}
                  onChange={(e) =>
                    setLegs((prev) => prev.map((l, i) => (i === idx ? { ...l, payerName: e.target.value } : l)))
                  }
                  placeholder="Payer"
                  className="sm:col-span-4 px-2.5 py-2 min-h-[40px] text-xs border border-slate-200 rounded-lg bg-white"
                />
                <div className="flex items-center gap-2 sm:contents">
                  <select
                    value={leg.method}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, method: e.target.value as SettlementLeg['method'] } : l)),
                      )
                    }
                    className="flex-1 sm:col-span-4 px-2.5 py-2 min-h-[40px] text-xs border border-slate-200 rounded-lg bg-white min-w-0"
                  >
                    {PAYMENT_METHOD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={leg.amount}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, amount: Number(e.target.value) || 0 } : l)),
                      )
                    }
                    className="w-24 sm:w-auto sm:col-span-3 px-2.5 py-2 min-h-[40px] text-xs font-mono border border-slate-200 rounded-lg bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => setLegs((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Remove payment method"
                    className="sm:col-span-1 flex items-center justify-center min-w-[36px] min-h-[40px] rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 sm:hover:bg-transparent shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs space-y-1">
            <div className="flex justify-between">
              <span>{settlementMode === 'session' ? 'Selected Share / Remaining Due' : 'Order Balance Due'}</span>
              <span className="font-mono">{formatMoney(baseTargetAmount, restaurant.currency)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>Loyalty Discount</span>
              <span className="font-mono">-{formatMoney(loyaltyDiscount, restaurant.currency)}</span>
            </div>
            <div className="flex justify-between">
              <span>Digital Tip ({tipPct}%)</span>
              <span className="font-mono">+{formatMoney(tipAmount, restaurant.currency)}</span>
            </div>
            <div className="flex justify-between font-bold text-sm text-slate-900 pt-1 border-t border-slate-200">
              <span>Payment Target</span>
              <span className="font-mono">{formatMoney(dueAmount, restaurant.currency)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Entered Total / Remaining After Payment</span>
              <span className="font-mono">
                {formatMoney(enteredTotal, restaurant.currency)} /{' '}
                {formatMoney(
                  settlementMode === 'session'
                    ? Math.max(0, Math.round((sessionRemainingRaw - enteredTotal) * 100) / 100)
                    : remainingAllocated,
                  restaurant.currency,
                )}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={
                busy ||
                (settlementMode === 'session'
                  ? !selectedSession || selectedSession.status === 'closed' || !onPayTableSession
                  : !order)
              }
              onClick={() => void (settlementMode === 'session' ? handlePaySession() : handleSettleOrder())}
              className="flex-1 py-3 px-4 text-sm font-semibold bg-orange-600 text-white rounded-xl hover:bg-orange-700 disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              {busy
                ? 'Processing...'
                : settlementMode === 'session'
                  ? enteredTotal + 0.01 >= sessionRemainingRaw
                    ? 'Pay & Auto-Close Table Session'
                    : 'Record Partial Payment (Keep Session Open)'
                  : remainingAllocated > 0
                    ? 'Record Partial Settlement'
                    : 'Settle & Auto-Reconcile Bill'}
            </button>

            {settlementMode === 'session' &&
              selectedSession &&
              selectedSession.status !== 'closed' &&
              onCloseTableSession && (
                <button
                  type="button"
                  disabled={closingBusy}
                  onClick={async () => {
                    setClosingBusy(true);
                    setFeedback('');
                    try {
                      const needsForce = selectedSession.remainingBalance > 0.01;
                      await onCloseTableSession(
                        selectedSession.id,
                        needsForce,
                        needsForce ? 'Manager closed open table session from POS' : undefined,
                      );
                      setAutoClosedBanner(
                        `Session ${selectedSession.sessionCode} closed & Table ${selectedSession.tableNumber} released.`,
                      );
                    } catch (err) {
                      setFeedback(err instanceof Error ? err.message : 'Unable to close session.');
                    } finally {
                      setClosingBusy(false);
                    }
                  }}
                  className="px-4 py-3 text-xs font-semibold border border-slate-300 bg-white text-slate-800 rounded-xl hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {closingBusy
                    ? 'Closing...'
                    : selectedSession.remainingBalance > 0.01
                      ? 'Force Close'
                      : 'Close Table'}
                </button>
              )}
          </div>
        </div>

        {/* Right Ledger: Session Transactions + Reconciliation Ledger */}
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {settlementMode === 'session' && selectedSession && (
            <div className="space-y-2.5 border-b border-slate-200 pb-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">
                  Session Ledger · {selectedSession.sessionCode}
                </h2>
                <span className="text-[11px] font-mono text-slate-500">
                  {sessionTransactions.length} payment{sessionTransactions.length === 1 ? '' : 's'}
                </span>
              </div>
              {sessionTransactions.length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  No payments recorded on this table session yet.
                </p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {sessionTransactions.map((tx) => (
                    <div key={tx.id} className="border border-slate-200 rounded-xl p-3 text-xs space-y-1">
                      <div className="flex justify-between font-semibold text-slate-900">
                        <span className="font-mono">{tx.receiptRef}</span>
                        <span className="font-mono text-emerald-700">
                          {formatMoney(tx.amount, restaurant.currency)}
                        </span>
                      </div>
                      <div className="flex justify-between text-[11px] text-slate-600">
                        <span>
                          {tx.payerName} · <strong className="uppercase">{tx.method.replace('_', ' ')}</strong>
                        </span>
                        <span className="uppercase text-[10px] font-mono">{tx.splitMode.replace('_', ' ')}</span>
                      </div>
                      {tx.tipAmount > 0 && (
                        <p className="text-[10px] font-mono text-slate-500">
                          Tip {formatMoney(tx.tipAmount, restaurant.currency)}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <h2 className="text-sm font-bold text-slate-900">Automatic Reconciliation Ledger</h2>
            <div className="space-y-2.5 max-h-[340px] overflow-y-auto">
              {advanced.settlements.length === 0 ? (
                <p className="text-xs text-slate-500">No individual order settlements yet.</p>
              ) : (
                advanced.settlements.map((s) => (
                  <div key={s.id} className="border border-slate-200 rounded-xl p-3 text-xs space-y-1.5">
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span className="font-mono">{s.receiptRef} · {s.orderNumber}</span>
                      <span className={s.reconciled ? 'text-emerald-700' : 'text-amber-700'}>
                        {s.reconciled ? 'Reconciled' : 'Partial'}
                      </span>
                    </div>
                    <p className="text-slate-600 font-mono">
                      Collected {formatMoney(s.collected, restaurant.currency)} / Due {formatMoney(s.dueAmount, restaurant.currency)}
                      {s.tipAmount > 0 ? ` (Tip ${formatMoney(s.tipAmount, restaurant.currency)})` : ''}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {s.legs.map((l, i) => (
                        <span key={i} className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 uppercase text-[10px] font-mono">
                          {l.payerName}: {l.method} {formatMoney(l.amount, restaurant.currency)}
                        </span>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
