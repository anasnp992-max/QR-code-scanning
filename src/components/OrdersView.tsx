import { useMemo, useState } from 'react';
import { Bike, History, KeyRound, Plus, Printer, Receipt, Search, ShieldCheck, ShoppingBag, X } from 'lucide-react';
import type {
  AuditLogRecord,
  DeliveryStatus,
  MenuProduct,
  OrderRecord,
  OrderStatus,
  OrderType,
  Restaurant,
  TableSession,
} from '../types.ts';
import { formatMoney, ORDER_STATUS_META } from '../lib/format.ts';
import {
  ORDER_TYPE_META,
  TAKEAWAY_STATUS_META,
  getEffectiveOrderType,
} from '../lib/fulfillment.ts';
import {
  assessDeliveryDelayRisk,
  DELIVERY_STATUS_META,
  validateOrderForAnomalies,
} from '../lib/restaurantIntelligence.ts';

interface OrdersViewProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  products: MenuProduct[];
  auditLogs: AuditLogRecord[];
  tableSessions?: TableSession[];
  onAdvanceStatus: (orderId: string, nextStatus: OrderStatus, actorName: string) => void;
  onCancelOrder: (orderId: string, reason: string) => void;
  onAddItemToOrder: (orderId: string, product: MenuProduct) => void;
  onPrintKot: (order: OrderRecord) => void;
  onOpenSettlement?: () => void;
  onUpdateDeliveryStatus?: (orderId: string, nextStatus: DeliveryStatus, assignedDriver?: string, driverPhone?: string) => void;
  onVerifyPickupPin?: (orderId: string, pin: string) => Promise<{ ok: boolean; error?: string }>;
  canEdit?: boolean;
  canDelete?: boolean;
  canApprove?: boolean;
}

const FILTERS: ('all' | OrderStatus)[] = [
  'all',
  'new',
  'accepted',
  'preparing',
  'ready',
  'served',
  'completed',
  'cancelled',
];

export function OrdersView({
  restaurant,
  orders,
  products,
  auditLogs,
  tableSessions = [],
  onAdvanceStatus,
  onCancelOrder,
  onAddItemToOrder,
  onPrintKot,
  onOpenSettlement,
  onUpdateDeliveryStatus,
  onVerifyPickupPin,
  canEdit = true,
  canDelete = true,
  canApprove = true,
}: OrdersViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState<'all' | OrderType>('all');
  const [queryText, setQueryText] = useState('');
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [showAuditFor, setShowAuditFor] = useState<OrderRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancellingOrder, setCancellingOrder] = useState<OrderRecord | null>(null);
  const [validatingOrder, setValidatingOrder] = useState<OrderRecord | null>(null);
  const [verifyingPickupFor, setVerifyingPickupFor] = useState<OrderRecord | null>(null);
  const [pickupPinInput, setPickupPinInput] = useState('');
  const [pickupVerifyError, setPickupVerifyError] = useState('');
  const [pickupVerifyBusy, setPickupVerifyBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return orders
      .filter((o) => (orderTypeFilter === 'all' ? true : getEffectiveOrderType(o) === orderTypeFilter))
      .filter((o) => (statusFilter === 'all' ? true : o.status === statusFilter))
      .filter((o) =>
        !q
          ? true
          : o.orderNumber.toLowerCase().includes(q) ||
            o.tableNumber.toLowerCase().includes(q) ||
            o.customerName.toLowerCase().includes(q) ||
            (o.pickupPin || '').includes(q),
      )
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [orders, statusFilter, orderTypeFilter, queryText]);

  const activeAudit = useMemo(() => {
    if (!showAuditFor) return [];
    return auditLogs.filter((l) => l.entityId === showAuditFor.id);
  }, [showAuditFor, auditLogs]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Live Order Management</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track, modify, print kitchen tickets, and audit every order lifecycle change
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search order #, table, or guest..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
          />
        </div>
      </div>

      {/* Order Type Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { key: 'all', label: 'All Channels' },
            { key: 'dine_in', label: 'Dine-In' },
            { key: 'delivery', label: 'Delivery' },
            { key: 'takeaway', label: 'Takeaway / Pickup' },
          ] as const
        ).map((ch) => {
          const count =
            ch.key === 'all'
              ? orders.length
              : orders.filter((o) => getEffectiveOrderType(o) === ch.key).length;
          const active = orderTypeFilter === ch.key;
          return (
            <button
              key={ch.key}
              type="button"
              onClick={() => setOrderTypeFilter(ch.key)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                active
                  ? ch.key === 'delivery'
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : ch.key === 'takeaway'
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {ch.key === 'delivery' && <Bike className="w-3.5 h-3.5" />}
              {ch.key === 'takeaway' && <ShoppingBag className="w-3.5 h-3.5" />}
              {ch.label}
              <span className={`font-mono text-[11px] ${active ? 'text-white/80' : 'text-slate-400'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Interactive Filter Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        {FILTERS.map((key) => {
          const count =
            key === 'all' ? orders.length : orders.filter((o) => o.status === key).length;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {key === 'all' ? 'All' : ORDER_STATUS_META[key].label}{' '}
              <span className="font-mono tabular-nums text-slate-400 ml-1">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Orders Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 text-left">
              <tr>
                <th className="py-3 px-4 font-medium">Order</th>
                <th className="py-3 px-3 font-medium">Channel / Table</th>
                <th className="py-3 px-3 font-medium">Guest &amp; Items</th>
                <th className="py-3 px-3 font-medium">Status</th>
                <th className="py-3 px-3 font-medium text-right">Total</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 text-sm">
                    No orders match your current filter.
                  </td>
                </tr>
              ) : (
                filtered.map((order) => {
                  const statusMeta = ORDER_STATUS_META[order.status];
                  const isTerminal = order.status === 'completed' || order.status === 'cancelled';
                  const effType = getEffectiveOrderType(order);
                  const typeMeta = ORDER_TYPE_META[effType];
                  const linkedSession =
                    effType === 'dine_in'
                      ? tableSessions.find(
                          (s) =>
                            (order.tableSessionId && s.id === order.tableSessionId) ||
                            (s.tableId === order.tableId && (s.status === 'open' || s.status === 'billing')),
                        )
                      : undefined;

                  return (
                    <tr key={order.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900">
                          {order.orderNumber}
                        </div>
                        <div className="text-xs text-slate-500 capitalize">
                          {order.source} ·{' '}
                          {new Date(order.createdAtMs).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${typeMeta.badgeClass}`}>
                            {typeMeta.shortLabel}
                          </span>
                          {effType === 'dine_in' && (order.roundNumber || linkedSession) && (
                            <span className="inline-block rounded border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold font-mono text-orange-800">
                              {order.roundNumber ? `R${order.roundNumber}` : 'Sess'}
                              {order.sessionCode || linkedSession?.sessionCode
                                ? ` · ${order.sessionCode || linkedSession?.sessionCode}`
                                : ''}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs font-mono font-bold text-slate-900">
                          {effType === 'dine_in'
                            ? order.tableNumber
                            : effType === 'takeaway'
                              ? order.pickupPin
                                ? `PIN ${order.pickupPin}`
                                : 'Pickup'
                              : order.assignedDriver || 'Unassigned'}
                        </div>
                        {linkedSession && (
                          <div className="text-[10px] font-mono text-orange-700">
                            Session Due {formatMoney(linkedSession.remainingBalance, restaurant.currency)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 min-w-[200px]">
                        <div className="font-medium text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>{order.customerName}</span>
                          {order.customerPhone && (
                            <span className="text-xs font-mono font-normal text-slate-500">
                              · {order.customerPhone}
                            </span>
                          )}
                          {order.whatsappUpdatesConsent && (
                            <span className="text-[11px] font-medium text-emerald-700">
                              · WhatsApp Updates
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 line-clamp-1">
                          {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className={`text-xs font-semibold ${statusMeta.colorClass}`}>
                          {statusMeta.label}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {order.estimatedPrepMinutes ? `${order.estimatedPrepMinutes}m ETA · ` : ''}
                          {order.orderType === 'delivery' || order.deliveryStatus ? (
                            <span className="text-sky-700 font-medium">
                              Delivery: {DELIVERY_STATUS_META[order.deliveryStatus || 'pending_preparation'].label}
                            </span>
                          ) : order.orderType === 'takeaway' ? (
                            <span className="text-emerald-700 font-medium">
                              {TAKEAWAY_STATUS_META[order.takeawayStatus || 'new'].label}
                              {order.pickupSlot ? ` · ${order.pickupSlot}` : ''}
                            </span>
                          ) : (
                            <span className="capitalize">Supplier: {order.supplierStatus || 'received'}</span>
                          )}
                        </div>
                        {(order.orderType === 'delivery' || order.promisedDeliveryAtMs) && (() => {
                          const risk = assessDeliveryDelayRisk(order, orders, products);
                          if (risk.riskLevel === 'on_track') return null;
                          return (
                            <div className={`text-[11px] font-semibold ${risk.riskLevel === 'delayed' ? 'text-red-700' : 'text-amber-700'}`}>
                              {risk.riskLevel === 'delayed' ? 'Delayed Risk' : 'At Risk'} · {risk.remainingDeadlineMinutes !== null ? `${risk.remainingDeadlineMinutes}m` : 'Check KDS'}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatMoney(order.totalAmount, restaurant.currency)}
                        {order.deliveryCharge ? (
                          <div className="text-[10px] font-normal text-sky-700">
                            incl. {formatMoney(order.deliveryCharge, restaurant.currency)} fee
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {effType === 'takeaway' && !isTerminal && onVerifyPickupPin && !order.pickupVerifiedAt && (
                            <button
                              type="button"
                              onClick={() => {
                                setVerifyingPickupFor(order);
                                setPickupPinInput('');
                                setPickupVerifyError('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-md hover:bg-emerald-700 transition-colors"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              Verify Pickup
                            </button>
                          )}
                          {effType === 'delivery' && !isTerminal && onUpdateDeliveryStatus && (() => {
                            const cur = order.deliveryStatus || 'pending_preparation';
                            const meta = DELIVERY_STATUS_META[cur];
                            if (!meta?.next) return null;
                            return (
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateDeliveryStatus(
                                    order.id,
                                    meta.next!,
                                    order.assignedDriver || 'Rider 1',
                                    order.deliveryDriverPhone,
                                  )
                                }
                                className="px-2.5 py-1.5 text-xs font-semibold bg-sky-600 text-white rounded-md hover:bg-sky-700 transition-colors"
                              >
                                {meta.nextLabel}
                              </button>
                            );
                          })()}
                          {statusMeta.next && canApprove && (
                            <button
                              type="button"
                              onClick={() => onAdvanceStatus(order.id, statusMeta.next!, 'Manager')}
                              className="px-2.5 py-1.5 text-xs font-medium bg-violet-600 text-white rounded-md hover:bg-violet-700 transition-colors"
                            >
                              {statusMeta.nextLabel}
                            </button>
                          )}
                          {effType === 'dine_in' && linkedSession && (linkedSession.status === 'open' || linkedSession.status === 'billing') && onOpenSettlement && (
                            <button
                              type="button"
                              onClick={onOpenSettlement}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold border border-orange-300 bg-orange-50 text-orange-800 rounded-md hover:bg-orange-100"
                              title="Open Running Bill / Split Pay in Settlement"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              Running Bill
                            </button>
                          )}
                          {!isTerminal && canEdit && (
                            <button
                              type="button"
                              onClick={() => setEditingOrder(order)}
                              className="p-1.5 border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                              title="Add items to order"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onPrintKot(order)}
                            className="p-1.5 border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                            title="Print KOT"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setValidatingOrder(order)}
                            className="p-1.5 border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                            title="Run Order Validation Check"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowAuditFor(order)}
                            className="p-1.5 border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                            title="View Audit History"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                          {!isTerminal && canDelete && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancellingOrder(order);
                                setCancelReason('');
                              }}
                              className="p-1.5 border border-red-200 rounded-md text-red-600 hover:bg-red-50"
                              title="Cancel order"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Items Modal */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-5 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Add Items · {editingOrder.orderNumber} ({editingOrder.tableNumber})
                </h2>
                <p className="text-xs text-slate-500">Tax and audit log update automatically</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto divide-y divide-slate-100 mt-2">
              {products
                .filter((p) => p.available)
                .map((p) => (
                  <div key={p.id} className="flex items-center justify-between py-2.5 gap-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {formatMoney(p.discountPrice ?? p.price, restaurant.currency)} ·{' '}
                        {p.isVeg ? 'Veg' : 'Non-Veg'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onAddItemToOrder(editingOrder.id, p);
                        setEditingOrder(null);
                      }}
                      className="px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
                    >
                      Add +1
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* Cancel Order Modal */}
      {cancellingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              Cancel {cancellingOrder.orderNumber}?
            </h2>
            <p className="text-xs text-slate-600">
              This locks the order in a cancelled state and writes an entry to the immutable audit trail.
            </p>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Reason (e.g., guest changed mind, duplicate ticket)"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancellingOrder(null)}
                className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700"
              >
                Keep Order
              </button>
              <button
                type="button"
                onClick={() => {
                  onCancelOrder(cancellingOrder.id, cancelReason.trim() || 'Cancelled by staff');
                  setCancellingOrder(null);
                }}
                className="px-3 py-2 text-xs font-semibold bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                Confirm Cancellation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Audit History Drawer Modal */}
      {showAuditFor && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Audit History · {showAuditFor.orderNumber}
                </h2>
                <p className="text-xs text-slate-500">Status transitions and recorded modifications</p>
              </div>
              <button
                type="button"
                onClick={() => setShowAuditFor(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 max-h-72 overflow-y-auto">
              {showAuditFor.statusHistory.map((h, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100">
                  <span className="font-medium text-slate-900 capitalize">
                    Status → {h.status} <span className="text-slate-500 font-normal">by {h.by}</span>
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
              {activeAudit.map((l) => (
                <div key={l.id} className="text-xs py-1.5 border-b border-slate-100 text-slate-700">
                  <span className="font-mono text-slate-500 mr-2">{l.action}</span>
                  {l.summary}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* AI Order Validation Check Modal (Advisory Only — Never Alters Confirmed Orders or Prices) */}
      {validatingOrder && (() => {
        const report = validateOrderForAnomalies(validatingOrder, orders, products);
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-5 space-y-4 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Order Validation · {validatingOrder.orderNumber}
                  </h2>
                  <p className="text-slate-500">
                    Advisory checks only — prices and confirmed orders are never modified automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setValidatingOrder(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <p className="text-slate-500">Result</p>
                  <p className={`font-semibold mt-0.5 ${report.valid ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {report.valid ? 'Clean' : 'Needs Review'}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <p className="text-slate-500">Predicted Prep</p>
                  <p className="font-mono font-semibold text-slate-900 mt-0.5">{report.predictedPrepMinutes} min</p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <p className="text-slate-500">Suggested Priority</p>
                  <p className="font-semibold capitalize text-slate-900 mt-0.5">{report.recommendedPriority}</p>
                </div>
              </div>

              <p className="text-slate-600">{report.prepBreakdown}</p>

              {report.warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1 text-amber-900">
                  <p className="font-semibold">Warnings</p>
                  {report.warnings.map((w, i) => <p key={i}>• {w}</p>)}
                </div>
              )}

              {report.missingModifierHints.length > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 text-slate-700">
                  <p className="font-semibold">Modifier Checks</p>
                  {report.missingModifierHints.map((m, i) => <p key={i}>• {m}</p>)}
                </div>
              )}

              <div className="space-y-1.5">
                <p className="font-semibold text-slate-800">Recommended Station Routing</p>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {report.suggestedStations.map((s, i) => (
                    <div key={i} className="flex justify-between px-3 py-2">
                      <span className="text-slate-800">{s.itemName}</span>
                      <span className="text-slate-600 font-medium">{s.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Cashier Takeaway Pickup PIN Verification Modal */}
      {verifyingPickupFor && onVerifyPickupPin && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!/^\d{6}$/.test(pickupPinInput.trim())) {
                setPickupVerifyError('Enter the 6-digit pickup PIN shown on the customer QR/receipt.');
                return;
              }
              setPickupVerifyBusy(true);
              setPickupVerifyError('');
              try {
                const res = await onVerifyPickupPin(verifyingPickupFor.id, pickupPinInput.trim());
                if (!res.ok) {
                  setPickupVerifyError(res.error || 'PIN verification failed.');
                  return;
                }
                setVerifyingPickupFor(null);
              } finally {
                setPickupVerifyBusy(false);
              }
            }}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-emerald-600" />
                  Verify Takeaway Pickup
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {verifyingPickupFor.orderNumber} · {verifyingPickupFor.customerName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVerifyingPickupFor(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Customer 6-Digit Pickup PIN
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                value={pickupPinInput}
                onChange={(e) => setPickupPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-center font-mono text-xl font-black tracking-[0.3em] text-slate-900"
              />
            </div>
            {pickupVerifyError && (
              <p className="text-xs font-semibold text-rose-600">{pickupVerifyError}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVerifyingPickupFor(null)}
                className="px-3.5 py-2 text-xs font-semibold border border-slate-200 rounded-lg text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pickupVerifyBusy || pickupPinInput.length !== 6}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {pickupVerifyBusy ? 'Verifying…' : 'Confirm Handover'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
