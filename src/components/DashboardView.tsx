import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Clock } from 'lucide-react';
import type { OrderRecord, Restaurant, RestaurantTable } from '../types.ts';
import { formatMoney } from '../lib/format.ts';

interface DashboardViewProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  tables: RestaurantTable[];
  onNavigate: (tab: string) => void;
}

const CHART_COLORS = ['#7C3AED', '#0F172A', '#0D9488', '#64748B'];

function isSameLocalDay(tsMs: number, refDate: Date): boolean {
  const d = new Date(tsMs);
  return (
    d.getFullYear() === refDate.getFullYear() &&
    d.getMonth() === refDate.getMonth() &&
    d.getDate() === refDate.getDate()
  );
}

export function DashboardView({
  restaurant,
  orders,
  tables,
  onNavigate,
}: DashboardViewProps) {
  const [range, setRange] = useState<'today' | 'all'>('today');

  const todayStats = useMemo(() => {
    const now = new Date();
    const todayAll = orders.filter((o) => isSameLocalDay(o.createdAtMs, now));
    const scoped = range === 'today' ? todayAll : orders;
    const validOrders = scoped.filter((o) => o.status !== 'cancelled');
    const cancelledCount = scoped.filter((o) => o.status === 'cancelled').length;
    const pendingCount = scoped.filter((o) =>
      ['new', 'waiting_for_waiter', 'accepted_by_waiter', 'sent_to_kitchen'].includes(o.status),
    ).length;
    const preparingCount = scoped.filter((o) =>
      ['accepted', 'accepted_by_kitchen', 'preparing', 'partially_ready'].includes(o.status),
    ).length;
    const readyCount = scoped.filter((o) => o.status === 'ready').length;
    const servedCount = scoped.filter((o) => o.status === 'served' || o.status === 'completed').length;
    const liveRevenue = validOrders.reduce((acc, o) => acc + o.totalAmount, 0);
    const totalUnits = validOrders.reduce(
      (sum, o) => sum + o.items.reduce((s, i) => s + i.quantity, 0),
      0,
    );
    const distinctTables = new Set(validOrders.map((o) => o.tableNumber)).size;
    const avgOrder = validOrders.length ? liveRevenue / validOrders.length : 0;
    const occupiedTables = tables.filter((t) => t.status === 'occupied').length;
    const occupancyPct = tables.length ? Math.round((occupiedTables / tables.length) * 100) : 0;

    // Est vs actual prep time computed from live order timestamps
    const withEst = validOrders.filter((o) => typeof o.estimatedPrepMinutes === 'number');
    const avgEstPrep = withEst.length
      ? Math.round(withEst.reduce((s, o) => s + (o.estimatedPrepMinutes || 0), 0) / withEst.length)
      : 0;
    const withActual = validOrders.filter((o) => o.prepStartedAtMs && o.servedAtMs && o.servedAtMs > o.prepStartedAtMs);
    const avgActualPrep = withActual.length
      ? Math.round(
          withActual.reduce(
            (s, o) =>
              s +
              Math.max(
                1,
                ((o.servedAtMs! - o.prepStartedAtMs!) - (o.pausedAccumulatedMs || 0)) / 60_000,
              ),
            0,
          ) / withActual.length,
        )
      : 0;

    return {
      scopedOrders: validOrders,
      liveRevenue,
      totalOrders: validOrders.length,
      cancelledCount,
      pendingCount,
      preparingCount,
      readyCount,
      servedCount,
      totalUnits,
      distinctTables,
      avgOrder,
      occupiedTables,
      occupancyPct,
      avgEstPrep,
      avgActualPrep,
      actualSampleCount: withActual.length,
    };
  }, [orders, tables, range]);

  const hourlySeries = useMemo(() => {
    const buckets = new Map<number, { label: string; revenue: number; orders: number }>();
    for (const o of todayStats.scopedOrders) {
      const hour = new Date(o.createdAtMs).getHours();
      const label = `${hour === 0 ? 12 : hour > 12 ? hour - 12 : hour} ${hour >= 12 ? 'PM' : 'AM'}`;
      const existing = buckets.get(hour) || { label, revenue: 0, orders: 0 };
      existing.revenue += Math.round(o.totalAmount);
      existing.orders += 1;
      buckets.set(hour, existing);
    }
    return Array.from(buckets.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, val]) => val);
  }, [todayStats.scopedOrders]);

  const tableAnalytics = useMemo(() => {
    const map = new Map<
      string,
      { tableNumber: string; orderCount: number; units: number; revenue: number; lastOrderMs: number }
    >();
    for (const o of todayStats.scopedOrders) {
      const cur = map.get(o.tableNumber) || {
        tableNumber: o.tableNumber,
        orderCount: 0,
        units: 0,
        revenue: 0,
        lastOrderMs: 0,
      };
      cur.orderCount += 1;
      cur.units += o.items.reduce((s, i) => s + i.quantity, 0);
      cur.revenue += o.totalAmount;
      cur.lastOrderMs = Math.max(cur.lastOrderMs, o.createdAtMs);
      map.set(o.tableNumber, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue);
  }, [todayStats.scopedOrders]);

  const productAnalytics = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const order of todayStats.scopedOrders) {
      for (const item of order.items) {
        const current = map.get(item.name) || { name: item.name, qty: 0, revenue: 0 };
        current.qty += item.quantity;
        current.revenue += item.unitPrice * item.quantity;
        map.set(item.name, current);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue);
  }, [todayStats.scopedOrders]);

  const channelBreakdown = useMemo(() => {
    const buckets: Record<string, number> = {
      'QR Menu': 0,
      'Waiter App': 0,
      'Counter POS': 0,
      'Self-Kiosk': 0,
    };
    for (const o of todayStats.scopedOrders) {
      if (o.source === 'qr') buckets['QR Menu'] += o.totalAmount;
      else if (o.source === 'waiter') buckets['Waiter App'] += o.totalAmount;
      else if (o.source === 'kiosk') buckets['Self-Kiosk'] += o.totalAmount;
      else buckets['Counter POS'] += o.totalAmount;
    }
    return Object.entries(buckets)
      .map(([name, value]) => ({ name, value: Math.round(value) }))
      .filter((x) => x.value > 0);
  }, [todayStats.scopedOrders]);

  return (
    <div className="space-y-6">
      {/* Header & Live Scope Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            {restaurant.name} Live Overview
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {restaurant.city}, {restaurant.country} · {restaurant.taxLabel || `Tax ${restaurant.taxRate}%`} · Currency {restaurant.currency} · 100% live order data
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start">
          {(
            [
              { key: 'today', label: "Today's Live Data" },
              { key: 'all', label: 'All Loaded Orders' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setRange(item.key)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                range === item.key
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Today's Overview Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 xl:col-span-2">
          <p className="text-[11px] text-slate-500 font-medium">Live Revenue</p>
          <p className="mt-1 text-xl font-bold text-violet-700 tabular-nums">
            {formatMoney(todayStats.liveRevenue, restaurant.currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
            Avg {formatMoney(todayStats.avgOrder, restaurant.currency)} / order
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Orders</p>
          <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {todayStats.totalOrders}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Tables Ordered</p>
          <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {todayStats.distinctTables}
            <span className="text-[11px] font-normal text-slate-400 ml-1">/{tables.length}</span>
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Food Units</p>
          <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {todayStats.totalUnits}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Pending</p>
          <p className="mt-1 text-xl font-bold text-violet-700 font-mono tabular-nums">
            {todayStats.pendingCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Preparing</p>
          <p className="mt-1 text-xl font-bold text-amber-700 font-mono tabular-nums">
            {todayStats.preparingCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Ready</p>
          <p className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
            {todayStats.readyCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] text-slate-500 font-medium">Served</p>
          <p className="mt-1 text-xl font-bold text-sky-700 font-mono tabular-nums">
            {todayStats.servedCount}
          </p>
          {todayStats.cancelledCount > 0 && (
            <p className="text-[10px] text-rose-600 font-mono">
              {todayStats.cancelledCount} cancelled
            </p>
          )}
        </div>
      </div>

      {/* Avg Prep Time + Occupancy Banner */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-violet-50 border border-violet-200 flex items-center justify-center">
              <Clock className="w-5 h-5 text-violet-600" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Average Preparation Time (Est vs Actual)</p>
              <p className="text-lg font-bold text-slate-900 font-mono tabular-nums">
                Est {todayStats.avgEstPrep || '—'}m · Actual{' '}
                {todayStats.actualSampleCount > 0 ? `${todayStats.avgActualPrep}m` : 'Tracking live'}
              </p>
            </div>
          </div>
          <span className="text-xs text-slate-500 font-mono">
            {todayStats.actualSampleCount} timed
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500">Live Table Occupancy</p>
            <p className="text-lg font-bold text-slate-900 font-mono tabular-nums">
              {todayStats.occupancyPct}% ({todayStats.occupiedTables} / {tables.length} occupied)
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('tables')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-violet-700 hover:text-violet-800 whitespace-nowrap"
          >
            Manage Tables <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Live Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Live Hourly Revenue</h2>
              <p className="text-xs text-slate-500">Aggregated directly from active and completed order records</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('orders')}
              className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 hover:text-violet-700 whitespace-nowrap shrink-0"
            >
              View Orders <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {hourlySeries.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-xs text-slate-500">
              Place an order from the Customer QR View to populate live hourly revenue.
            </div>
          ) : (
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hourlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="revFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#7C3AED" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#7C3AED" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} width={54} />
                  <Tooltip
                    formatter={(value: unknown) => [formatMoney(Number(value), restaurant.currency), 'Revenue']}
                    contentStyle={{ borderRadius: 10, borderColor: '#E2E8F0', fontSize: 12 }}
                  />
                  <Area type="monotone" dataKey="revenue" stroke="#7C3AED" strokeWidth={2.5} fill="url(#revFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <h2 className="text-base font-semibold text-slate-900">Order Channels</h2>
          <p className="text-xs text-slate-500 mb-3">Live revenue split by ordering channel</p>
          <div className="h-[180px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={channelBreakdown.length ? channelBreakdown : [{ name: 'No orders', value: 1 }]}
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={74}
                  paddingAngle={2}
                  dataKey="value"
                >
                  {(channelBreakdown.length ? channelBreakdown : [{ name: 'None', value: 1 }]).map(
                    (entry, idx) => (
                      <Cell key={entry.name} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ),
                  )}
                </Pie>
                <Tooltip
                  formatter={(value: unknown) => formatMoney(Number(value), restaurant.currency)}
                  contentStyle={{ borderRadius: 10, borderColor: '#E2E8F0', fontSize: 12 }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 space-y-2 border-t border-slate-100 pt-3">
            {channelBreakdown.map((item, idx) => (
              <div key={item.name} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-slate-700 font-medium">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }}
                  />
                  {item.name}
                </span>
                <span className="font-mono tabular-nums text-slate-900">
                  {formatMoney(item.value, restaurant.currency)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Live Table-Wise & Product-Wise Analytics */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Live Table-Wise Analytics</h2>
              <p className="text-xs text-slate-500">Order count, food units, and revenue per table</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tables')}
              className="text-xs font-medium text-violet-600 hover:text-violet-700 whitespace-nowrap"
            >
              QR Tables
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 text-left">
                  <th className="py-2 font-medium">Table</th>
                  <th className="py-2 font-medium text-right">Orders</th>
                  <th className="py-2 font-medium text-right">Units</th>
                  <th className="py-2 font-medium text-right">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tableAnalytics.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500 text-xs">
                      No table orders recorded in this window yet.
                    </td>
                  </tr>
                ) : (
                  tableAnalytics.map((row) => (
                    <tr key={row.tableNumber} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-mono font-bold text-slate-900">
                        Table {row.tableNumber}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                        {row.orderCount}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600">
                        {row.units}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-slate-900 font-semibold">
                        {formatMoney(row.revenue, restaurant.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Live Product-Wise Analytics</h2>
              <p className="text-xs text-slate-500">Exact unit quantities sold from real order records</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('menu')}
              className="text-xs font-medium text-violet-600 hover:text-violet-700 whitespace-nowrap"
            >
              Manage Menu
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 text-left">
                  <th className="py-2 font-medium">Product</th>
                  <th className="py-2 font-medium text-right">Units</th>
                  <th className="py-2 font-medium text-right">Sales</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {productAnalytics.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-8 text-center text-slate-500 text-xs">
                      No product sales recorded in this window yet.
                    </td>
                  </tr>
                ) : (
                  productAnalytics.map((dish) => (
                    <tr key={dish.name} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-medium text-slate-900">{dish.name}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-violet-700">
                        {dish.qty}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-slate-900 font-medium">
                        {formatMoney(dish.revenue, restaurant.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Live Order Volume Bar Chart */}
      {hourlySeries.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Hourly Ticket Volume</h2>
            <p className="text-xs text-slate-500">Order throughput computed from live timestamps</p>
          </div>
          <div className="h-[200px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={hourlySeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} width={36} />
                <Tooltip contentStyle={{ borderRadius: 10, borderColor: '#E2E8F0', fontSize: 12 }} />
                <Bar dataKey="orders" fill="#0F172A" radius={[4, 4, 0, 0]} maxBarSize={36} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}
