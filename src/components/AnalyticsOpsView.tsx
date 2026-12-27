import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Download,
  TrendingUp,
  Users,
} from 'lucide-react';
import type {
  AdvancedState,
  BillingAnalyticsReport,
  Branch,
  MenuProduct,
  OrderRecord,
  Restaurant,
  StaffShift,
  StaffTask,
  TableSession,
} from '../types.ts';
import { formatMoney } from '../lib/format.ts';
import { buildFulfillmentAnalyticsReport } from '../lib/fulfillment.ts';

interface AnalyticsOpsViewProps {
  restaurant: Restaurant;
  allRestaurants: Restaurant[];
  branches: Branch[];
  activeBranchId: string;
  orders: OrderRecord[];
  tableSessions?: TableSession[];
  billingReport?: BillingAnalyticsReport | null;
  products: MenuProduct[];
  advanced: AdvancedState;
  onAutoScheduleShifts: () => void;
  onUpdateShiftBranch?: (shiftId: string, branchId: string) => void;
  onToggleTask: (taskId: string) => void;
  onAddTask: (task: StaffTask) => void;
  onSetBranchPrice: (branchId: string, productId: string, price: number) => void;
  onSetRoyaltyPct: (branchId: string, pct: number) => void;
  onCheckInToggle: (attId: string) => void;
}

export function AnalyticsOpsView({
  restaurant,
  branches,
  activeBranchId,
  orders,
  tableSessions = [],
  billingReport,
  products,
  advanced,
  onAutoScheduleShifts,
  onUpdateShiftBranch,
  onToggleTask,
  onAddTask,
  onSetBranchPrice,
  onSetRoyaltyPct,
  onCheckInToggle,
}: AnalyticsOpsViewProps) {
  const [tab, setTab] = useState<'analytics' | 'staff' | 'franchise'>('analytics');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskAssignee, setNewTaskAssignee] = useState('Arjun Nair');
  const [selectedBranchId, setSelectedBranchId] = useState(
    activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || 'br-bandra',
  );
  const [feedback, setFeedback] = useState('');

  const effectiveBillingReport = useMemo<BillingAnalyticsReport>(() => {
    if (billingReport && billingReport.totalSessions >= tableSessions.length) {
      return billingReport;
    }
    const scoped =
      activeBranchId === 'all'
        ? tableSessions
        : tableSessions.filter((s) => s.branchId === activeBranchId);
    const totalSessions = scoped.length;
    const openSessions = scoped.filter((s) => s.status === 'open' || s.status === 'billing').length;
    const closedSessions = scoped.filter((s) => s.status === 'closed').length;
    const autoClosedSessions = scoped.filter((s) => s.autoClosed).length;
    const partialPaymentSessions = scoped.filter((s) => s.paymentStatus === 'partial').length;
    const settledSessions = scoped.filter((s) => s.paymentStatus === 'paid').length;
    const openOutstandingBalance = scoped
      .filter((s) => s.status === 'open' || s.status === 'billing')
      .reduce((s, x) => s + x.remainingBalance, 0);
    const totalBilled = scoped.reduce((s, x) => s + x.totalAmount, 0);
    const totalCollected = scoped.reduce((s, x) => s + x.paidAmount, 0);
    const totalTips = scoped.reduce((s, x) => s + x.tipAmount, 0);
    const totalDiscounts = scoped.reduce((s, x) => s + x.discountAmount, 0);
    const totalRounds = scoped.reduce((s, x) => s + x.roundCount, 0);

    const methodMap = new Map<string, { method: string; label: string; count: number; amount: number; tipAmount: number }>();
    for (const s of scoped) {
      for (const tx of s.transactions || []) {
        const key = tx.method;
        const prev = methodMap.get(key) || {
          method: key,
          label: key.replace(/_/g, ' ').toUpperCase(),
          count: 0,
          amount: 0,
          tipAmount: 0,
        };
        prev.count += 1;
        prev.amount += tx.amount;
        prev.tipAmount += tx.tipAmount;
        methodMap.set(key, prev);
      }
    }

    const branchBreakdown = branches.map((b) => {
      const brSessions = scoped.filter((s) => s.branchId === b.id);
      return {
        branchId: b.id,
        branchName: b.branchCode ? `${b.branchCode} · ${b.name}` : b.name,
        sessions: brSessions.length,
        totalBilled: brSessions.reduce((s, x) => s + x.totalAmount, 0),
        totalCollected: brSessions.reduce((s, x) => s + x.paidAmount, 0),
        openBalance: brSessions
          .filter((x) => x.status === 'open' || x.status === 'billing')
          .reduce((s, x) => s + x.remainingBalance, 0),
      };
    });

    return {
      totalSessions,
      openSessions,
      closedSessions,
      autoClosedSessions,
      partialPaymentSessions,
      settledSessions,
      openOutstandingBalance: Math.round(openOutstandingBalance * 100) / 100,
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalCollected: Math.round(totalCollected * 100) / 100,
      totalTips: Math.round(totalTips * 100) / 100,
      totalDiscounts: Math.round(totalDiscounts * 100) / 100,
      avgSpendPerSession: totalSessions ? Math.round((totalBilled / totalSessions) * 100) / 100 : 0,
      avgRoundsPerSession: totalSessions ? Math.round((totalRounds / totalSessions) * 10) / 10 : 0,
      paymentMethodBreakdown: Array.from(methodMap.values()).sort((a, b) => b.amount - a.amount),
      branchBreakdown,
    };
  }, [billingReport, tableSessions, branches, activeBranchId]);

  const fulfillmentReport = useMemo(
    () => buildFulfillmentAnalyticsReport(orders, branches),
    [orders, branches],
  );
  const orderTypeChartData = useMemo(
    () => [
      { type: 'Dine-In', revenue: fulfillmentReport.dineInRevenue, orders: fulfillmentReport.dineInOrders },
      { type: 'Delivery', revenue: fulfillmentReport.deliveryRevenue, orders: fulfillmentReport.deliveryOrders },
      { type: 'Takeaway', revenue: fulfillmentReport.takeawayRevenue, orders: fulfillmentReport.takeawayOrders },
    ],
    [fulfillmentReport],
  );
  const wasteLoss = advanced.wasteLogs.reduce((s, w) => s + w.estimatedLoss, 0);
  const totalExpenses = advanced.expenses
    .filter((e) => e.restaurantId === restaurant.restaurantId)
    .reduce((s, e) => s + e.amount, 0);
  const estFoodCostPct = 29.4;

  const peakHourData = useMemo(
    () => [
      { hour: '12p', orders: 14 },
      { hour: '1p', orders: 29 },
      { hour: '2p', orders: 22 },
      { hour: '5p', orders: 11 },
      { hour: '7p', orders: 27 },
      { hour: '8p', orders: 41 },
      { hour: '9p', orders: 38 },
      { hour: '10p', orders: 19 },
    ],
    [],
  );

  const displayShifts = useMemo(() => {
    if (activeBranchId === 'all') return advanced.shifts;
    return advanced.shifts.filter((sh) => (sh.branchId || 'br-bandra') === activeBranchId);
  }, [advanced.shifts, activeBranchId]);

  const branchPnl = useMemo(
    () =>
      branches.map((br, idx) => {
        const brOrdersRev = orders
          .filter((o) => o.status !== 'cancelled' && (o.branchId || 'br-bandra') === br.id)
          .reduce((s, o) => s + o.totalAmount, 0);
        const rev = Math.max(brOrdersRev * 40, idx === 0 ? 420000 : idx === 1 ? 310000 : 215000);
        const exp = Math.round(rev * 0.41);
        const cogs = Math.round(rev * 0.29);
        const royaltyPct = advanced.franchiseRoyaltyPct[br.id] ?? 0;
        const royalty = Math.round((rev * royaltyPct) / 100);
        const net = rev - cogs - exp - royalty;
        return {
          name: br.branchCode ? `${br.branchCode} · ${br.name}` : br.name,
          id: br.id,
          currency: restaurant.currency,
          rev,
          cogs,
          exp,
          royaltyPct,
          royalty,
          net,
        };
      }),
    [branches, orders, advanced.franchiseRoyaltyPct, restaurant.currency],
  );

  const itemProfitability = useMemo(() => {
    return products.slice(0, 8).map((p) => {
      const price = p.discountPrice ?? p.price;
      const lines = advanced.recipes.filter((l) => l.productId === p.id);
      const cost =
        lines.reduce((s, l) => {
          const ing = advanced.ingredients.find((i) => i.id === l.ingredientId);
          return s + (ing ? ing.unitCost * l.qtyPerServing : 0);
        }, 0) || Math.round(price * 0.28);
      const margin = Math.max(0, price - cost);
      const marginPct = Math.round((margin / Math.max(1, price)) * 100);
      return { name: p.name, price, cost: Math.round(cost), margin: Math.round(margin), marginPct };
    });
  }, [products, advanced.recipes, advanced.ingredients]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <TrendingUp className="w-6 h-6 text-orange-600" /> Analytics, Staff Ops &amp; Franchise Hub
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Item profitability, branch P&amp;L, peak hours, shift scheduling, attendance, commissions &amp; franchise pricing
        </p>
      </div>

      {feedback && <div className="text-xs bg-slate-900 text-white px-4 py-2.5 rounded-xl">{feedback}</div>}

      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        {[
          { key: 'analytics', label: 'Profitability & Analytics', icon: TrendingUp },
          { key: 'staff', label: 'Staff Scheduling & Ops', icon: Users },
          { key: 'franchise', label: 'Multi-Branch & Franchise', icon: Building2 },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                tab === item.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {item.label}
            </button>
          );
        })}
      </div>

      {tab === 'analytics' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Food Cost %</p>
              <p className="text-2xl font-bold font-mono text-slate-900 mt-1">{estFoodCostPct}%</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Table Turnover</p>
              <p className="text-2xl font-bold font-mono text-orange-600 mt-1">3.4× / day</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Retention Rate</p>
              <p className="text-2xl font-bold font-mono text-emerald-700 mt-1">68%</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Expenses + Waste</p>
              <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                {formatMoney(totalExpenses + wasteLoss, restaurant.currency)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Peak Hour Order Demand</h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={peakHourData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="hour" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Bar dataKey="orders" name="Orders" fill="#EA580C" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Food Item Profitability</h2>
              <div className="overflow-x-auto max-h-56 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="text-slate-500 border-b border-slate-200 text-left">
                    <tr>
                      <th className="py-2 font-medium">Dish</th>
                      <th className="py-2 font-medium text-right">Price</th>
                      <th className="py-2 font-medium text-right">Cost</th>
                      <th className="py-2 font-medium text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {itemProfitability.map((it, i) => (
                      <tr key={i}>
                        <td className="py-2 font-medium text-slate-900">{it.name}</td>
                        <td className="py-2 text-right font-mono">{formatMoney(it.price, restaurant.currency)}</td>
                        <td className="py-2 text-right font-mono text-slate-500">{formatMoney(it.cost, restaurant.currency)}</td>
                        <td className="py-2 text-right font-mono font-semibold text-emerald-700">{it.marginPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Delivery, Takeaway & Dine-In Fulfillment Reports */}
          <div className="space-y-4 pt-2">
            <h2 className="text-base font-bold text-slate-900">Order Channel &amp; Fulfillment Analytics</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="bg-white border border-slate-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-slate-500">Dine-In Revenue</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 break-words">
                  {formatMoney(fulfillmentReport.dineInRevenue, restaurant.currency)}
                </p>
                <p className="text-[11px] text-slate-500">{fulfillmentReport.dineInOrders} orders · AOV {formatMoney(fulfillmentReport.avgOrderValueByType.dine_in, restaurant.currency)}</p>
              </div>
              <div className="bg-sky-50/70 border border-sky-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-sky-800">Delivery Revenue</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-sky-950 break-words">
                  {formatMoney(fulfillmentReport.deliveryRevenue, restaurant.currency)}
                </p>
                <p className="text-[11px] text-sky-700">{fulfillmentReport.deliveryOrders} orders · AOV {formatMoney(fulfillmentReport.avgOrderValueByType.delivery, restaurant.currency)}</p>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-emerald-800">Takeaway Revenue</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-950 break-words">
                  {formatMoney(fulfillmentReport.takeawayRevenue, restaurant.currency)}
                </p>
                <p className="text-[11px] text-emerald-700">{fulfillmentReport.takeawayOrders} orders · AOV {formatMoney(fulfillmentReport.avgOrderValueByType.takeaway, restaurant.currency)}</p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-slate-500">Delivery Charges</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 break-words">
                  {formatMoney(fulfillmentReport.totalDeliveryCharges, restaurant.currency)}
                </p>
                <p className="text-[11px] text-slate-500">Overall AOV {formatMoney(fulfillmentReport.avgOrderValue, restaurant.currency)}</p>
              </div>
              <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-4 min-w-0 sm:col-span-2 lg:col-span-1">
                <p className="text-[11px] font-semibold text-rose-800">Cancellations</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-rose-950">
                  {fulfillmentReport.cancelledCount}
                </p>
                <p className="text-[11px] text-rose-700">
                  {fulfillmentReport.totalOrders + fulfillmentReport.cancelledCount > 0
                    ? ((fulfillmentReport.cancelledCount / (fulfillmentReport.totalOrders + fulfillmentReport.cancelledCount)) * 100).toFixed(1)
                    : '0.0'}% rate · {formatMoney(fulfillmentReport.cancelledRevenue, restaurant.currency)} lost
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 min-w-0">
                <h3 className="text-sm font-bold text-slate-900">Revenue by Order Type</h3>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={orderTypeChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="type" tick={{ fontSize: 12 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(val) => formatMoney(Number(val || 0), restaurant.currency)} />
                      <Bar dataKey="revenue" fill="#0f172a" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">Branch-wise Sales by Channel</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 border-b border-slate-200 text-left">
                      <tr>
                        <th className="py-2 font-medium">Branch</th>
                        <th className="py-2 font-medium text-right">Orders</th>
                        <th className="py-2 font-medium text-right">Dine-In</th>
                        <th className="py-2 font-medium text-right">Delivery</th>
                        <th className="py-2 font-medium text-right">Takeaway</th>
                        <th className="py-2 font-medium text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {fulfillmentReport.branchSales.map((bs) => (
                        <tr key={bs.branchId}>
                          <td className="py-2 font-semibold text-slate-900">{bs.branchName}</td>
                          <td className="py-2 text-right font-mono">{bs.totalOrders}</td>
                          <td className="py-2 text-right font-mono">{formatMoney(bs.dineInRevenue, restaurant.currency)}</td>
                          <td className="py-2 text-right font-mono text-sky-700">{formatMoney(bs.deliveryRevenue, restaurant.currency)}</td>
                          <td className="py-2 text-right font-mono text-emerald-700">{formatMoney(bs.takeawayRevenue, restaurant.currency)}</td>
                          <td className="py-2 text-right font-mono font-bold text-slate-900">{formatMoney(bs.totalRevenue, restaurant.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {fulfillmentReport.cancellationsByReason.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                <h3 className="text-sm font-bold text-slate-900">Order Cancellation Report</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 border-b border-slate-200 text-left">
                      <tr>
                        <th className="py-1.5 font-medium">Reason</th>
                        <th className="py-1.5 font-medium text-right">Count</th>
                        <th className="py-1.5 font-medium text-right">Lost Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {fulfillmentReport.cancellationsByReason.map((c) => (
                        <tr key={c.reason}>
                          <td className="py-1.5 text-slate-700">{c.reason}</td>
                          <td className="py-1.5 text-right font-mono text-slate-900">{c.count}</td>
                          <td className="py-1.5 text-right font-mono text-rose-700">{formatMoney(c.revenue, restaurant.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Table Sessions, Partial Payments & GCC Gateway Billing Analytics */}
          <div className="space-y-4 pt-3 border-t border-slate-200">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-orange-600" />
                Table Sessions, Partial Payments &amp; Gateway Billing Analytics
              </h2>
              <button
                type="button"
                onClick={() => {
                  const header = 'Metric,Value\n';
                  const summaryRows = [
                    `Total Sessions,${effectiveBillingReport.totalSessions}`,
                    `Open Sessions,${effectiveBillingReport.openSessions}`,
                    `Auto-Closed Sessions,${effectiveBillingReport.autoClosedSessions}`,
                    `Partial Payment Sessions,${effectiveBillingReport.partialPaymentSessions}`,
                    `Open Table Liability,${effectiveBillingReport.openOutstandingBalance}`,
                    `Collected Revenue,${effectiveBillingReport.totalCollected}`,
                    `Avg Spend Per Session,${effectiveBillingReport.avgSpendPerSession}`,
                    `Avg Rounds Per Session,${effectiveBillingReport.avgRoundsPerSession}`,
                  ];
                  const methodRows = effectiveBillingReport.paymentMethodBreakdown.map(
                    (m) => `Gateway:${m.label},${m.amount} (${m.count} txns / Tips ${m.tipAmount})`,
                  );
                  const blob = new Blob([header + [...summaryRows, ...methodRows].join('\n')], {
                    type: 'text/csv;charset=utf-8',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'dineflow-billing-analytics.csv';
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-200 rounded-lg hover:bg-slate-50 self-start"
              >
                <Download className="w-3.5 h-3.5" /> Export Billing CSV
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="bg-orange-50/70 border border-orange-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-orange-800">Open Table Liability</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-orange-950 break-words">
                  {formatMoney(effectiveBillingReport.openOutstandingBalance, restaurant.currency)}
                </p>
                <p className="text-[11px] text-orange-700">
                  {effectiveBillingReport.openSessions} active session{effectiveBillingReport.openSessions === 1 ? '' : 's'}
                </p>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-emerald-800">Collected Session Revenue</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-950 break-words">
                  {formatMoney(effectiveBillingReport.totalCollected, restaurant.currency)}
                </p>
                <p className="text-[11px] text-emerald-700">
                  Tips {formatMoney(effectiveBillingReport.totalTips, restaurant.currency)}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-slate-500">Avg Spend / Session</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 break-words">
                  {formatMoney(effectiveBillingReport.avgSpendPerSession, restaurant.currency)}
                </p>
                <p className="text-[11px] text-slate-500">
                  {effectiveBillingReport.totalSessions} total sessions
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4 min-w-0">
                <p className="text-[11px] font-semibold text-slate-500">Avg Rounds / Session</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                  {effectiveBillingReport.avgRoundsPerSession}×
                </p>
                <p className="text-[11px] text-slate-500">Multi-round dine-in depth</p>
              </div>
              <div className="bg-sky-50/70 border border-sky-200 rounded-xl p-4 min-w-0 sm:col-span-2 lg:col-span-1">
                <p className="text-[11px] font-semibold text-sky-800">Settlement &amp; Auto-Close</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-sky-950">
                  {effectiveBillingReport.settledSessions} / {effectiveBillingReport.autoClosedSessions}
                </p>
                <p className="text-[11px] text-sky-700">
                  {effectiveBillingReport.partialPaymentSessions} partial open
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 min-w-0">
                <h3 className="text-sm font-bold text-slate-900">Payment Method &amp; GCC Gateway Breakdown</h3>
                {effectiveBillingReport.paymentMethodBreakdown.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    No table session payments recorded yet. Settle a running bill to see gateway metrics.
                  </p>
                ) : (
                  <>
                    <div className="h-44">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={effectiveBillingReport.paymentMethodBreakdown}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                          <YAxis tick={{ fontSize: 11 }} />
                          <Tooltip formatter={(val) => formatMoney(Number(val || 0), restaurant.currency)} />
                          <Bar dataKey="amount" name="Collected" fill="#ea580c" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="text-slate-500 border-b border-slate-200 text-left">
                          <tr>
                            <th className="py-1.5 font-medium">Method / Gateway</th>
                            <th className="py-1.5 font-medium text-right">Txns</th>
                            <th className="py-1.5 font-medium text-right">Tips</th>
                            <th className="py-1.5 font-medium text-right">Collected</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {effectiveBillingReport.paymentMethodBreakdown.map((m) => (
                            <tr key={m.method}>
                              <td className="py-1.5 font-semibold text-slate-900">{m.label}</td>
                              <td className="py-1.5 text-right font-mono">{m.count}</td>
                              <td className="py-1.5 text-right font-mono text-slate-500">
                                {formatMoney(m.tipAmount, restaurant.currency)}
                              </td>
                              <td className="py-1.5 text-right font-mono font-bold text-emerald-700">
                                {formatMoney(m.amount, restaurant.currency)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">Branch-Wise Billing &amp; Open Session Balances</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 border-b border-slate-200 text-left">
                      <tr>
                        <th className="py-2 font-medium">Branch</th>
                        <th className="py-2 font-medium text-right">Sessions</th>
                        <th className="py-2 font-medium text-right">Total Billed</th>
                        <th className="py-2 font-medium text-right">Collected</th>
                        <th className="py-2 font-medium text-right">Open Due</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {effectiveBillingReport.branchBreakdown.map((b) => (
                        <tr key={b.branchId}>
                          <td className="py-2 font-semibold text-slate-900">{b.branchName}</td>
                          <td className="py-2 text-right font-mono">{b.sessions}</td>
                          <td className="py-2 text-right font-mono">
                            {formatMoney(b.totalBilled, restaurant.currency)}
                          </td>
                          <td className="py-2 text-right font-mono text-emerald-700">
                            {formatMoney(b.totalCollected, restaurant.currency)}
                          </td>
                          <td className="py-2 text-right font-mono font-bold text-orange-700">
                            {formatMoney(b.openBalance, restaurant.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'staff' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-orange-600" /> Auto Shift Schedule
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    onAutoScheduleShifts();
                    setFeedback('Auto-scheduled balanced staff shifts based on peak hour demand.');
                  }}
                  className="px-3 py-1.5 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
                >
                  Auto-Assign Shifts
                </button>
              </div>
              <div className="space-y-2">
                {displayShifts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">No staff shifts scheduled for this branch yet.</p>
                ) : (
                  displayShifts.map((sh: StaffShift) => (
                    <div key={sh.id} className="flex items-center justify-between gap-2 text-xs border border-slate-200 rounded-lg px-3 py-2">
                      <div>
                        <p className="font-semibold text-slate-900">{sh.staffName} · {sh.role}</p>
                        <p className="text-slate-500">{sh.day} · {sh.slot} · {sh.autoAssigned ? 'Auto' : 'Manual'}</p>
                      </div>
                      {onUpdateShiftBranch ? (
                        <select
                          aria-label={`Assign branch for ${sh.staffName}`}
                          value={sh.branchId || 'br-bandra'}
                          onChange={(e) => {
                            onUpdateShiftBranch(sh.id, e.target.value);
                            setFeedback(`Reassigned ${sh.staffName} shift and saved to cloud.`);
                          }}
                          className="text-[11px] border border-slate-200 rounded px-2 py-1 bg-white text-slate-700"
                        >
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>{b.branchCode || b.name}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[11px] font-medium text-blue-700">
                          {branches.find((b) => b.id === sh.branchId)?.branchCode || sh.branchId}
                        </span>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Attendance, Waiter Speed &amp; Commission</h2>
              <div className="divide-y divide-slate-100">
                {advanced.attendance.map((a) => (
                  <div key={a.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">{a.staffName} · {a.role}</p>
                      <p className="text-slate-500 font-mono">
                        In {a.checkInTime} · {a.ordersHandled} orders · Avg {a.avgServeMinutes}m · Comm {formatMoney(a.commissionEarned, restaurant.currency)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onCheckInToggle(a.id)}
                      className={`px-2.5 py-1 rounded-md font-semibold capitalize ${
                        a.status === 'present' ? 'bg-emerald-100 text-emerald-800' : a.status === 'late' ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {a.status.replace('_', ' ')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Staff Task Assignment &amp; Tracking</h2>
            <div className="flex flex-col sm:flex-row gap-2">
              <input value={newTaskTitle} onChange={(e) => setNewTaskTitle(e.target.value)} placeholder="Assign operational task..." className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <select value={newTaskAssignee} onChange={(e) => setNewTaskAssignee(e.target.value)} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {advanced.attendance.map((a) => <option key={a.id} value={a.staffName}>{a.staffName}</option>)}
              </select>
              <button
                type="button"
                onClick={() => {
                  if (!newTaskTitle.trim()) return;
                  onAddTask({
                    id: `tsk-${Date.now()}`,
                    title: newTaskTitle.trim(),
                    assignee: newTaskAssignee,
                    priority: 'medium',
                    dueLabel: 'Today',
                    done: false,
                  });
                  setNewTaskTitle('');
                }}
                className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
              >
                Assign Task
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {advanced.tasks.map((t) => (
                <div key={t.id} className="py-2 flex items-center justify-between text-xs">
                  <button type="button" onClick={() => onToggleTask(t.id)} className="flex items-center gap-2 text-left">
                    <CheckCircle2 className={`w-4 h-4 ${t.done ? 'text-emerald-600' : 'text-slate-300'}`} />
                    <span className={t.done ? 'line-through text-slate-400' : 'text-slate-900 font-medium'}>
                      {t.title}
                    </span>
                  </button>
                  <span className="text-slate-500">{t.assignee} · {t.dueLabel}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'franchise' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Branch-Wise Profit &amp; Loss + Franchise Royalty</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Branch</th>
                    <th className="py-2.5 px-3 font-medium text-right">Revenue</th>
                    <th className="py-2.5 px-3 font-medium text-right">COGS</th>
                    <th className="py-2.5 px-3 font-medium text-right">OpEx</th>
                    <th className="py-2.5 px-3 font-medium text-right">Royalty %</th>
                    <th className="py-2.5 px-3 font-medium text-right">Net Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {branchPnl.map((b) => (
                    <tr key={b.id}>
                      <td className="py-2.5 px-3 font-semibold text-slate-900">{b.name}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatMoney(b.rev, b.currency)}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-500">{formatMoney(b.cogs, b.currency)}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-500">{formatMoney(b.exp, b.currency)}</td>
                      <td className="py-2.5 px-3 text-right">
                        <input
                          type="number"
                          min={0}
                          max={25}
                          value={b.royaltyPct}
                          onChange={(e) => onSetRoyaltyPct(b.id, Math.max(0, Math.min(25, Number(e.target.value) || 0)))}
                          className="w-14 text-right font-mono border border-slate-200 rounded px-1.5 py-0.5"
                        />%
                      </td>
                      <td className={`py-2.5 px-3 text-right font-mono font-bold ${b.net >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {formatMoney(b.net, b.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Branch-Specific Product Pricing</h2>
                <p className="text-xs text-slate-500">Centralized menu sync with local override pricing per branch</p>
              </div>
              <select value={selectedBranchId} onChange={(e) => setSelectedBranchId(e.target.value)} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white">
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.branchCode ? `${b.branchCode} · ` : ''}{b.name} ({restaurant.currency})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {products.slice(0, 6).map((p) => {
                const override = advanced.branchPriceOverrides[selectedBranchId]?.[p.id];
                const current = override ?? p.discountPrice ?? p.price;
                return (
                  <div key={p.id} className="flex items-center justify-between gap-2 border border-slate-200 rounded-lg px-3 py-2 text-xs">
                    <span className="font-medium text-slate-900 truncate">{p.name}</span>
                    <input
                      type="number"
                      min={1}
                      value={current}
                      onChange={(e) => onSetBranchPrice(selectedBranchId, p.id, Math.max(1, Number(e.target.value) || current))}
                      className="w-20 text-right font-mono border border-slate-200 rounded px-2 py-1"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
