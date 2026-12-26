import { useMemo, useState } from 'react';
import { CheckCircle2, Plus, Trash2, Wallet } from 'lucide-react';
import type {
  AdvancedState,
  OrderRecord,
  Restaurant,
  SettlementLeg,
  SettlementRecord,
} from '../types.ts';
import { formatMoney } from '../lib/format.ts';
import { ORDER_TYPE_META, getEffectiveOrderType } from '../lib/fulfillment.ts';

interface SettlementViewProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  advanced: AdvancedState;
  authToken?: string;
  onRecordSettlement: (record: SettlementRecord, loyaltyCustomerId?: string) => void;
}

export function SettlementView({
  restaurant,
  orders,
  advanced,
  authToken,
  onRecordSettlement,
}: SettlementViewProps) {
  const activeOrders = useMemo(
    () => orders.filter((o) => o.status !== 'cancelled'),
    [orders],
  );
  const [selectedOrderId, setSelectedOrderId] = useState(activeOrders[0]?.id || '');
  const [selectedCustomerId, setSelectedCustomerId] = useState(advanced.customers[0]?.id || '');
  const [loyaltyPtsToUse, setLoyaltyPtsToUse] = useState(0);
  const [tipPct, setTipPct] = useState(5);
  const [splitCount, setSplitCount] = useState(2);
  const [legs, setLegs] = useState<SettlementLeg[]>([
    { payerName: 'Guest 1', method: 'upi', amount: 0 },
  ]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const order = activeOrders.find((o) => o.id === selectedOrderId) || activeOrders[0];
  const customer = advanced.customers.find((c) => c.id === selectedCustomerId);
  const maxRedeemablePts = customer ? Math.min(customer.loyaltyPoints, 500) : 0;
  const loyaltyDiscount = Math.round(loyaltyPtsToUse * 0.5 * 100) / 100; // 1 pt = 0.5 currency unit
  const tipAmount = order ? Math.round(((order.totalAmount * tipPct) / 100) * 100) / 100 : 0;
  const dueAmount = order ? Math.max(0, Math.round((order.totalAmount - loyaltyDiscount + tipAmount) * 100) / 100) : 0;
  const enteredTotal = Math.round(legs.reduce((s, l) => s + Number(l.amount || 0), 0) * 100) / 100;
  const remaining = Math.max(0, Math.round((dueAmount - enteredTotal) * 100) / 100);

  const applyEqualSplit = () => {
    const count = Math.max(1, Math.min(10, splitCount));
    const share = Math.floor((dueAmount / count) * 100) / 100;
    const next: SettlementLeg[] = Array.from({ length: count }, (_, idx) => ({
      payerName: `Guest ${idx + 1}`,
      method: idx === 0 ? 'upi' : idx === 1 ? 'card' : 'cash',
      amount: idx === count - 1 ? Math.round((dueAmount - share * (count - 1)) * 100) / 100 : share,
    }));
    setLegs(next);
  };

  const handleSettle = async () => {
    if (!order) return;
    const validLegs = legs.filter((l) => l.amount > 0);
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
      setFeedback(`Receipt ${record.receiptRef} saved (${record.settlementStatus.toUpperCase()} · ${record.reconciled ? 'Auto-reconciled' : 'Partial balance pending'}).`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to settle bill.');
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => {
    const header = 'Receipt,Order,Due,Collected,Remaining,Tip,LoyaltyDiscount,Reconciled\n';
    const rows = advanced.settlements
      .map(
        (s) =>
          `${s.receiptRef},${s.orderNumber},${s.dueAmount},${s.collected},${s.remainingBalance},${s.tipAmount},${s.loyaltyDiscount},${s.reconciled}`,
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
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
            <Wallet className="w-6 h-6 text-orange-600" /> Split Settlement &amp; Reconciliation
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Split bills, partial &amp; multi-method payments, digital wallet, loyalty redemption, tipping &amp; automatic reconciliation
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

      {feedback && (
        <div className="text-xs bg-slate-900 text-white px-4 py-2.5 rounded-xl">{feedback}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Builder */}
        <div className="xl:col-span-3 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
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
                onClick={applyEqualSplit}
                className="px-3 py-1.5 text-xs font-semibold border border-orange-300 text-orange-700 bg-orange-50 rounded-lg hover:bg-orange-100"
              >
                Split Equally
              </button>
              <button
                type="button"
                onClick={() => setLegs((prev) => [...prev, { payerName: `Guest ${prev.length + 1}`, method: 'cash', amount: remaining }])}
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
                    <option value="online">Online Payment</option>
                    <option value="upi">UPI</option>
                    <option value="card">Card</option>
                    <option value="cash">Cash</option>
                    <option value="cod">Cash on Delivery (COD)</option>
                    <option value="cop">Cash on Pickup</option>
                    <option value="wallet">Digital Wallet</option>
                    <option value="loyalty">Loyalty Credit</option>
                    <option value="mada">mada (GCC)</option>
                    <option value="apple_pay">Apple Pay</option>
                    <option value="stc_pay">STC Pay</option>
                    <option value="tap">Tap Payments</option>
                    <option value="hyperpay">HyperPay</option>
                    <option value="paytabs">PayTabs</option>
                    <option value="tabby">Tabby (BNPL)</option>
                    <option value="tamara">Tamara (BNPL)</option>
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
            <div className="flex justify-between"><span>Order Total</span><span className="font-mono">{formatMoney(order?.totalAmount || 0, restaurant.currency)}</span></div>
            <div className="flex justify-between text-emerald-700"><span>Loyalty Discount</span><span className="font-mono">-{formatMoney(loyaltyDiscount, restaurant.currency)}</span></div>
            <div className="flex justify-between"><span>Digital Tip ({tipPct}%)</span><span className="font-mono">+{formatMoney(tipAmount, restaurant.currency)}</span></div>
            <div className="flex justify-between font-bold text-sm text-slate-900 pt-1 border-t border-slate-200">
              <span>Net Due</span><span className="font-mono">{formatMoney(dueAmount, restaurant.currency)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Allocated / Partial Balance Remaining</span>
              <span className="font-mono">{formatMoney(enteredTotal, restaurant.currency)} / {formatMoney(remaining, restaurant.currency)}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={busy || !order}
            onClick={() => void handleSettle()}
            className="w-full py-3 text-sm font-semibold bg-orange-600 text-white rounded-xl hover:bg-orange-700 disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            {busy ? 'Reconciling...' : remaining > 0 ? 'Record Partial Settlement' : 'Settle & Auto-Reconcile Bill'}
          </button>
        </div>

        {/* Reconciliation Ledger */}
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-slate-900">Automatic Reconciliation Ledger</h2>
          <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
            {advanced.settlements.map((s) => (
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
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
