import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  ChefHat,
  Clock,
  Eye,
  Plus,
  Send,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppNotification,
  MenuProduct,
  OrderRecord,
  OrderStatus,
  Restaurant,
  RestaurantTable,
  ServiceRequestRecord,
  TableSession,
} from '../types.ts';
import { formatCountdown, formatMoney, ORDER_STATUS_META, TABLE_STATUS_META } from '../lib/format.ts';

interface WaiterViewProps {
  restaurant: Restaurant;
  tables: RestaurantTable[];
  orders: OrderRecord[];
  tableSessions?: TableSession[];
  products: MenuProduct[];
  serviceRequests: ServiceRequestRecord[];
  notifications?: AppNotification[];
  staffNames?: string[];
  canRejectOrders?: boolean;
  canAssignWaiter?: boolean;
  currentActorName?: string;
  onAdvanceStatus: (orderId: string, nextStatus: OrderStatus, actorName: string) => void;
  onAcceptWaiterOrder?: (orderId: string, actorName: string) => void;
  onForwardToKitchen?: (orderId: string, actorName: string) => void;
  onRejectOrder?: (orderId: string, reason: string, actorName: string) => void;
  onCollectOrder?: (orderId: string, actorName: string) => void;
  onServeOrder?: (orderId: string, actorName: string) => void;
  onAssignWaiter?: (orderId: string, waiterName: string) => void;
  onUpdateServiceRequest: (reqId: string, status: ServiceRequestRecord['status']) => void;
  onPlaceManualOrder: (
    table: RestaurantTable,
    items: { product: MenuProduct; qty: number }[],
    guestName: string,
    note: string,
  ) => void;
  onAcknowledgeOrder?: (orderId: string, waiterName: string) => void;
  onAckNotification?: (id: string, by: string) => void;
}

const REQUEST_LABELS: Record<ServiceRequestRecord['type'], string> = {
  call_waiter: 'Waiter Assistance',
  water: 'Drinking Water',
  bill: 'Request Bill',
  cutlery: 'Extra Cutlery',
  issue: 'Report Issue',
};

const REQUEST_STATUS_LABEL: Record<ServiceRequestRecord['status'], string> = {
  open: 'Received',
  acknowledged: 'In Progress',
  resolved: 'Completed',
};

function playAlertTone(freq = 660) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
  } catch {
    // Browser autoplay policies may block sound before interaction
  }
}

export function WaiterView({
  restaurant,
  tables,
  orders,
  tableSessions = [],
  products,
  serviceRequests,
  notifications = [],
  staffNames = [],
  canRejectOrders = true,
  canAssignWaiter = false,
  currentActorName,
  onAdvanceStatus,
  onAcceptWaiterOrder,
  onForwardToKitchen,
  onRejectOrder,
  onCollectOrder,
  onServeOrder,
  onAssignWaiter,
  onUpdateServiceRequest,
  onPlaceManualOrder,
  onAcknowledgeOrder,
  onAckNotification,
}: WaiterViewProps) {
  const [waiterFilter, setWaiterFilter] = useState('All');
  const [selectedTableId, setSelectedTableId] = useState(tables[0]?.id || '');
  const [guestName, setGuestName] = useState('');
  const [orderNote, setOrderNote] = useState('');
  const [draftQty, setDraftQty] = useState<Record<string, number>>({});
  const [viewingOrder, setViewingOrder] = useState<OrderRecord | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [forwardingId, setForwardingId] = useState<string | null>(null);
  const [bannerAlert, setBannerAlert] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const manualFormRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const actorLabel =
    waiterFilter !== 'All' ? waiterFilter : currentActorName || 'Floor Waiter';

  const waiterNames = [
    'All',
    ...Array.from(
      new Set([
        ...tables.map((t) => t.assignedWaiterName).filter(Boolean) as string[],
        ...staffNames,
      ]),
    ),
  ];

  const visibleTables = tables.filter((t) =>
    waiterFilter === 'All' ? true : t.assignedWaiterName === waiterFilter,
  );
  const visibleTableNumbers = new Set(visibleTables.map((t) => t.tableNumber));

  const scopedOrders =
    waiterFilter === 'All'
      ? orders
      : orders.filter(
          (o) =>
            o.assignedWaiterName === waiterFilter ||
            visibleTableNumbers.has(o.tableNumber),
        );

  const waitingForWaiterOrders = scopedOrders
    .filter((o) => o.status === 'waiting_for_waiter' || (o.status === 'new' && (o.source === 'qr' || o.source === 'kiosk')))
    .sort((a, b) => b.createdAtMs - a.createdAtMs);

  const acceptedByWaiterOrders = scopedOrders
    .filter((o) => o.status === 'accepted_by_waiter')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const inKitchenOrders = scopedOrders
    .filter((o) =>
      ['sent_to_kitchen', 'accepted_by_kitchen', 'accepted', 'preparing', 'partially_ready', 'on_hold'].includes(o.status) ||
      (o.status === 'new' && o.source !== 'qr' && o.source !== 'kiosk'),
    )
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const readyToCollectOrders = scopedOrders
    .filter((o) => o.status === 'ready')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const collectedOrders = scopedOrders
    .filter((o) => o.status === 'collected_by_waiter' || o.status === 'handed_over')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const servedOrders = scopedOrders.filter(
    (o) => o.status === 'served' || o.status === 'completed',
  );

  const openRequests = serviceRequests.filter((r) => r.status !== 'resolved');

  const waiterNotifications = notifications
    .filter((n) => n.targetRole === 'waiter' || n.targetRole === 'all')
    .slice(0, 8);
  const unreadNotifsCount = waiterNotifications.filter((n) => !n.acknowledgedAt).length;

  // Immediate sound + banner notification when new QR or ready orders arrive
  const prevWaitingRef = useRef(waitingForWaiterOrders.length);
  const prevReadyRef = useRef(readyToCollectOrders.length);
  useEffect(() => {
    if (waitingForWaiterOrders.length > prevWaitingRef.current) {
      playAlertTone(740);
      setBannerAlert('New QR order waiting for your confirmation.');
    }
    prevWaitingRef.current = waitingForWaiterOrders.length;
  }, [waitingForWaiterOrders.length]);

  useEffect(() => {
    if (readyToCollectOrders.length > prevReadyRef.current) {
      playAlertTone(880);
      setBannerAlert('Food is READY at the kitchen pass — collect and serve!');
    }
    prevReadyRef.current = readyToCollectOrders.length;
  }, [readyToCollectOrders.length]);

  const draftItems = products
    .filter((p) => (draftQty[p.id] || 0) > 0)
    .map((p) => ({ product: p, qty: draftQty[p.id] }));

  const draftTotal = draftItems.reduce(
    (sum, item) => sum + (item.product.discountPrice ?? item.product.price) * item.qty,
    0,
  );

  const handleSubmitManual = () => {
    const table = tables.find((t) => t.id === selectedTableId);
    if (!table || draftItems.length === 0) return;
    onPlaceManualOrder(
      table,
      draftItems,
      guestName.trim() || `Table ${table.tableNumber} Guest`,
      orderNote.trim(),
    );
    setDraftQty({});
    setGuestName('');
    setOrderNote('');
  };

  const handleAcceptClick = (order: OrderRecord) => {
    if (onAcceptWaiterOrder) {
      onAcceptWaiterOrder(order.id, actorLabel);
    } else if (onAcknowledgeOrder) {
      onAcknowledgeOrder(order.id, actorLabel);
      onAdvanceStatus(order.id, 'accepted_by_waiter', actorLabel);
    } else {
      onAdvanceStatus(order.id, 'accepted_by_waiter', actorLabel);
    }
    setBannerAlert(`Accepted ${order.orderNumber} for Table ${order.tableNumber}. Ready to forward to kitchen.`);
  };

  const handleForwardClick = async (order: OrderRecord) => {
    if (order.kitchenTicketId || order.forwardedToKitchenAt || forwardingId === order.id) return;
    setForwardingId(order.id);
    try {
      if (onForwardToKitchen) {
        onForwardToKitchen(order.id, actorLabel);
      } else {
        onAdvanceStatus(order.id, 'sent_to_kitchen', actorLabel);
      }
      setBannerAlert(`Forwarded ${order.orderNumber} (Table ${order.tableNumber}) to Kitchen.`);
    } finally {
      window.setTimeout(() => setForwardingId((prev) => (prev === order.id ? null : prev)), 600);
    }
  };

  const handleRejectSubmit = (order: OrderRecord) => {
    const cleanReason = rejectReason.trim() || 'Rejected by waiter';
    if (onRejectOrder) {
      onRejectOrder(order.id, cleanReason, actorLabel);
    } else {
      onAdvanceStatus(order.id, 'cancelled', actorLabel);
    }
    setRejectingId(null);
    setRejectReason('');
    setBannerAlert(`Rejected ${order.orderNumber}: ${cleanReason}`);
  };

  const handleCollectClick = (order: OrderRecord) => {
    if (onCollectOrder) {
      onCollectOrder(order.id, actorLabel);
    } else {
      onAdvanceStatus(order.id, 'collected_by_waiter', actorLabel);
    }
    setBannerAlert(`Collected ${order.orderNumber} — deliver to Table ${order.tableNumber}.`);
  };

  const handleServeClick = (order: OrderRecord) => {
    if (onServeOrder) {
      onServeOrder(order.id, actorLabel);
    } else {
      onAdvanceStatus(order.id, 'served', actorLabel);
    }
    setBannerAlert(`Confirmed Table ${order.tableNumber} (${order.orderNumber}) served.`);
  };

  const formatTime = (ts: number | string) =>
    new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Waiter Order Console</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {waitingForWaiterOrders.length} waiting approval · {acceptedByWaiterOrders.length} to forward ·{' '}
            {readyToCollectOrders.length} ready to collect · {collectedOrders.length} to serve
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto self-start">
          {waiterNames.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setWaiterFilter(name)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                waiterFilter === name ? 'bg-violet-600 text-white shadow-sm' : 'text-slate-600'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      {/* Live Toast Banner */}
      {bannerAlert && (
        <div className="flex items-center justify-between gap-3 bg-slate-900 text-white px-4 py-3 rounded-xl text-sm">
          <span className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-emerald-400 shrink-0" />
            {bannerAlert}
          </span>
          <button
            type="button"
            onClick={() => setBannerAlert('')}
            className="text-slate-400 hover:text-white p-1"
            aria-label="Dismiss alert"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Simple Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'New QR Orders', value: waitingForWaiterOrders.length, tone: 'text-violet-700' },
          { label: 'Ready to Forward', value: acceptedByWaiterOrders.length, tone: 'text-indigo-700' },
          { label: 'In Kitchen', value: inKitchenOrders.length, tone: 'text-amber-700' },
          { label: 'Ready to Collect', value: readyToCollectOrders.length, tone: 'text-emerald-700' },
          { label: 'To Serve', value: collectedOrders.length, tone: 'text-teal-700' },
          { label: 'Served Today', value: servedOrders.length, tone: 'text-slate-700' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl px-4 py-3">
            <p className="text-[11px] text-slate-500 font-medium">{kpi.label}</p>
            <p className={`mt-1 text-2xl font-bold font-mono tabular-nums ${kpi.tone}`}>
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {/* SECTION 1: NEW QR ORDERS (WAITING_FOR_WAITER) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              1. New QR Orders — Waiting for Waiter ({waitingForWaiterOrders.length})
            </h2>
            <p className="text-xs text-slate-500">
              Customer QR orders arrive here first. They are not sent to the kitchen until you accept and forward them.
            </p>
          </div>
        </div>

        {waitingForWaiterOrders.length === 0 ? (
          <p className="text-sm text-slate-500 py-4 bg-slate-50 rounded-lg text-center border border-dashed border-slate-200">
            No new customer QR orders waiting right now.
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {waitingForWaiterOrders.map((order) => {
              const isRejecting = rejectingId === order.id;
              return (
                <div
                  key={order.id}
                  className="border border-violet-200 bg-violet-50/40 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-base font-bold text-slate-900 font-mono">
                          Table {order.tableNumber} · {order.orderNumber}
                        </p>
                        {(order.roundNumber || order.sessionCode) && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-bold font-mono bg-orange-100 text-orange-800 border border-orange-200">
                            {order.roundNumber ? `Round ${order.roundNumber}` : 'Session'}
                            {order.sessionCode ? ` · ${order.sessionCode}` : ''}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {order.customerName}
                        {order.customerPhone ? ` · ${order.customerPhone}` : ''}
                        {order.whatsappUpdatesConsent ? ' · WhatsApp Updates' : ''} · {formatTime(order.createdAtMs)}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs font-semibold text-violet-700">WAITING_FOR_WAITER</p>
                      <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                        {formatMoney(order.totalAmount, restaurant.currency)}
                      </p>
                    </div>
                  </div>

                  <ul className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 text-sm">
                    {order.items.map((item, idx) => (
                      <li key={`${item.productId}-${idx}`} className="px-3 py-2 flex items-start justify-between gap-2">
                        <div>
                          <span className="font-mono font-bold text-slate-900 mr-1.5">{item.quantity}×</span>
                          <span className="font-medium text-slate-900">{item.name}</span>
                          {item.variantName && <span className="text-xs text-slate-500 ml-1">({item.variantName})</span>}
                          {item.note && <p className="text-xs text-amber-700 mt-0.5">Note: {item.note}</p>}
                        </div>
                        <span className="text-xs font-mono text-slate-600 tabular-nums">
                          {formatMoney(item.unitPrice * item.quantity, restaurant.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  {order.cookingNotes && (
                    <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2">
                      <span className="font-semibold">Special Instructions:</span> {order.cookingNotes}
                    </div>
                  )}

                  {canAssignWaiter && onAssignWaiter && staffNames.length > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <UserCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <select
                        value={order.assignedWaiterName || ''}
                        onChange={(e) => onAssignWaiter(order.id, e.target.value)}
                        className="flex-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Assign waiter...</option>
                        {staffNames.map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {isRejecting ? (
                    <div className="space-y-2 bg-white border border-rose-200 rounded-lg p-3">
                      <input
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Reason for rejecting order (e.g. item out of stock)"
                        className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleRejectSubmit(order)}
                          className="flex-1 py-2.5 text-xs font-bold bg-rose-600 text-white rounded-lg hover:bg-rose-700"
                        >
                          Confirm Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                          className="px-3 py-2.5 text-xs font-semibold border border-slate-200 rounded-lg text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleAcceptClick(order)}
                        className="sm:col-span-2 inline-flex items-center justify-center gap-2 py-3 px-4 text-sm font-bold bg-violet-600 text-white rounded-xl hover:bg-violet-700 active:scale-[0.99]"
                      >
                        <CheckCircle2 className="w-4 h-4" /> Accept Order
                      </button>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setViewingOrder(order)}
                          className="inline-flex items-center justify-center gap-1 py-3 text-xs font-semibold bg-white border border-slate-300 text-slate-800 rounded-xl hover:bg-slate-50"
                        >
                          <Eye className="w-3.5 h-3.5" /> View
                        </button>
                        {canRejectOrders && (
                          <button
                            type="button"
                            onClick={() => setRejectingId(order.id)}
                            className="inline-flex items-center justify-center gap-1 py-3 text-xs font-semibold bg-white border border-rose-200 text-rose-700 rounded-xl hover:bg-rose-50"
                          >
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION 2: ACCEPTED — FORWARD TO KITCHEN */}
      {acceptedByWaiterOrders.length > 0 && (
        <section className="bg-white border border-indigo-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              2. Accepted — Ready to Forward to Kitchen ({acceptedByWaiterOrders.length})
            </h2>
            <p className="text-xs text-slate-500">
              Click Forward to Kitchen to generate the kitchen ticket and alert chefs immediately.
            </p>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {acceptedByWaiterOrders.map((order) => {
              const alreadyForwarded = Boolean(order.kitchenTicketId || order.forwardedToKitchenAt);
              return (
                <div key={order.id} className="border border-indigo-200 bg-indigo-50/40 rounded-xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-base font-bold text-slate-900 font-mono">
                          Table {order.tableNumber} · {order.orderNumber}
                        </p>
                        {(order.roundNumber || order.sessionCode) && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-bold font-mono bg-orange-100 text-orange-800 border border-orange-200">
                            {order.roundNumber ? `Round ${order.roundNumber}` : 'Session'}
                            {order.sessionCode ? ` · ${order.sessionCode}` : ''}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">
                        Accepted by {order.acceptedByWaiterName || actorLabel}
                        {order.acceptedByWaiterAt ? ` at ${formatTime(order.acceptedByWaiterAt)}` : ''}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-indigo-700">ACCEPTED_BY_WAITER</span>
                  </div>
                  <p className="text-sm text-slate-800 bg-white border border-slate-200 rounded-lg px-3 py-2">
                    {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                  </p>
                  {order.cookingNotes && (
                    <p className="text-xs text-amber-800">Note: {order.cookingNotes}</p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={alreadyForwarded || forwardingId === order.id}
                      onClick={() => handleForwardClick(order)}
                      className="sm:col-span-2 inline-flex items-center justify-center gap-2 py-3 px-4 text-sm font-bold bg-orange-600 text-white rounded-xl hover:bg-orange-700 disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                      {alreadyForwarded ? `Forwarded (${order.kitchenTicketId || 'KOT'})` : 'Forward to Kitchen'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewingOrder(order)}
                      className="inline-flex items-center justify-center gap-1 py-3 text-xs font-semibold bg-white border border-slate-300 text-slate-800 rounded-xl hover:bg-slate-50"
                    >
                      <Eye className="w-3.5 h-3.5" /> View Order
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* SECTION 3: READY TO COLLECT & COLLECTED TO SERVE */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section
          className={`border rounded-xl p-5 space-y-3 ${
            readyToCollectOrders.length > 0
              ? 'bg-emerald-50/80 border-emerald-300'
              : 'bg-white border-slate-200'
          }`}
        >
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <CheckCircle2
              className={`w-5 h-5 ${readyToCollectOrders.length > 0 ? 'text-emerald-600' : 'text-slate-400'}`}
            />
            3. Ready to Collect ({readyToCollectOrders.length})
          </h2>
          {readyToCollectOrders.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              No food waiting at the kitchen pass right now.
            </p>
          ) : (
            <div className="space-y-3">
              {readyToCollectOrders.map((order) => (
                <div
                  key={order.id}
                  className="bg-white border border-emerald-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-base font-bold text-emerald-950 font-mono">
                        Table {order.tableNumber} · {order.orderNumber}
                        {order.kitchenTicketId ? ` · ${order.kitchenTicketId}` : ''}
                      </p>
                      {order.roundNumber && (
                        <span className="rounded px-1.5 py-0.5 text-[10px] font-bold font-mono bg-orange-100 text-orange-800">
                          Round {order.roundNumber}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-slate-700 mt-0.5">
                      {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCollectClick(order)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 whitespace-nowrap shrink-0"
                  >
                    <Check className="w-4 h-4" /> Confirm Food Collection
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          className={`border rounded-xl p-5 space-y-3 ${
            collectedOrders.length > 0
              ? 'bg-teal-50/70 border-teal-300'
              : 'bg-white border-slate-200'
          }`}
        >
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <UserCheck
              className={`w-5 h-5 ${collectedOrders.length > 0 ? 'text-teal-600' : 'text-slate-400'}`}
            />
            4. Collected — Confirm Served ({collectedOrders.length})
          </h2>
          {collectedOrders.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              Collected orders awaiting table delivery appear here.
            </p>
          ) : (
            <div className="space-y-3">
              {collectedOrders.map((order) => (
                <div
                  key={order.id}
                  className="bg-white border border-teal-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-base font-bold text-teal-950 font-mono">
                      Table {order.tableNumber} · {order.orderNumber}
                    </p>
                    <p className="text-xs text-slate-600">
                      Collected by {order.collectedByWaiterName || actorLabel}
                      {order.collectedByWaiterAt ? ` at ${formatTime(order.collectedByWaiterAt)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleServeClick(order)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold bg-teal-600 text-white rounded-xl hover:bg-teal-700 whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Confirm Food Served
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* SECTION 4: IN KITCHEN QUEUE */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ChefHat className="w-4 h-4 text-orange-600" />
            Forwarded to Kitchen — Live Status ({inKitchenOrders.length})
          </h2>
        </div>
        {inKitchenOrders.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">
            Orders forwarded to the kitchen will show live prep status and ETA here.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {inKitchenOrders.map((order) => {
              const countdown = order.estimatedReadyAt
                ? formatCountdown(order.estimatedReadyAt, order.prepPausedAtMs || nowMs)
                : null;
              return (
                <div
                  key={order.id}
                  className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-sm text-slate-900">
                      Table {order.tableNumber} · {order.orderNumber}
                      {order.roundNumber ? ` · R${order.roundNumber}` : ''}
                    </span>
                    <span className={`text-[11px] font-semibold ${ORDER_STATUS_META[order.status].colorClass}`}>
                      {ORDER_STATUS_META[order.status].label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 line-clamp-2">
                    {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                  </p>
                  <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-slate-200/70">
                    <span className="text-slate-500 font-mono">
                      {order.kitchenTicketId || 'No ticket ID'}
                    </span>
                    {order.estimatedPrepMinutes && countdown ? (
                      <span
                        className={`inline-flex items-center gap-1 font-mono font-semibold tabular-nums ${
                          countdown.overdue ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        {order.prepPausedAtMs ? `Paused ${countdown.label}` : countdown.label}
                      </span>
                    ) : (
                      <span className="text-amber-700 font-medium">Awaiting kitchen ETA</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setViewingOrder(order)}
                    className="w-full py-1.5 text-xs font-medium text-slate-700 border border-slate-200 bg-white rounded-lg hover:bg-slate-50"
                  >
                    View Timeline
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Notifications + Service Requests */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Bell className="w-4 h-4 text-violet-600" /> Live Alerts
            </h2>
            <span className="text-[11px] font-mono text-slate-500">{unreadNotifsCount} unread</span>
          </div>
          {waiterNotifications.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">No recent alerts.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {waiterNotifications.map((notif) => (
                <div
                  key={notif.id}
                  className={`flex items-start justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs ${
                    notif.acknowledgedAt
                      ? 'bg-slate-50 border-slate-200 text-slate-500'
                      : notif.eventType === 'FOOD_READY'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                        : 'bg-violet-50 border-violet-200 text-slate-900'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{notif.title}</p>
                    <p className="text-[11px] opacity-80">{notif.message}</p>
                    <p className="text-[10px] font-mono opacity-60 mt-0.5">{formatTime(notif.createdAtMs)}</p>
                  </div>
                  {!notif.acknowledgedAt && onAckNotification && (
                    <button
                      type="button"
                      onClick={() => onAckNotification(notif.id, actorLabel)}
                      className="px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white rounded-md shrink-0"
                    >
                      Ack
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <BellRing className="w-4 h-4 text-violet-600" /> Table Service Requests
          </h2>
          {openRequests.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">All guest table requests are completed.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {openRequests.map((req) => (
                <div key={req.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">
                      Table {req.tableNumber} · {REQUEST_LABELS[req.type] || req.type}
                    </p>
                    <p className="text-xs text-slate-500">
                      {req.note || 'Guest requested assistance'} ·{' '}
                      <span className="font-semibold">{REQUEST_STATUS_LABEL[req.status]}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {req.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onUpdateServiceRequest(req.id, 'acknowledged')}
                        className="px-2.5 py-1.5 text-xs font-medium border border-violet-200 bg-violet-50 rounded-lg text-violet-700"
                      >
                        On It
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateServiceRequest(req.id, 'resolved')}
                      className="px-2.5 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg"
                    >
                      Done
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Assigned Tables & Manual Order Taking */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-1 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Assigned Tables ({visibleTables.length})
          </h2>
          <div className="grid grid-cols-2 gap-3">
            {visibleTables.map((t) => {
              const meta = TABLE_STATUS_META[t.status];
              const sess = tableSessions.find(
                (s) =>
                  (s.tableId === t.id || s.id === t.activeSessionId) &&
                  (s.status === 'open' || s.status === 'billing'),
              );
              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTableId(t.id)}
                  className={`text-left border rounded-xl p-3 transition-colors cursor-pointer space-y-1.5 ${meta.surfaceClass} ${
                    selectedTableId === t.id ? 'ring-2 ring-violet-500' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="font-mono font-bold text-slate-900">{t.tableNumber}</div>
                    {sess && (
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded font-mono ${
                          sess.status === 'billing'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-orange-100 text-orange-800'
                        }`}
                      >
                        {sess.status === 'billing' ? 'BILL REQ' : `${sess.roundCount}R`}
                      </span>
                    )}
                  </div>
                  <div className={`text-xs font-semibold ${meta.textClass}`}>{meta.label}</div>
                  {sess ? (
                    <div className="text-[11px] font-mono text-slate-700">
                      Due {formatMoney(sess.remainingBalance, restaurant.currency)}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500">
                      {t.assignedWaiterName || 'Unassigned'}
                    </div>
                  )}
                  {(t.status === 'occupied' || sess) && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTableId(t.id);
                        manualFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }}
                      className="w-full py-1 text-[11px] font-semibold bg-white border border-slate-200 rounded-md text-violet-700 hover:bg-violet-50"
                    >
                      + Add Round {sess ? sess.roundCount + 1 : 2}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div ref={manualFormRef} className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Take Manual Table Order</h2>
              <p className="text-xs text-slate-500">
                Create a waiter-entered order directly for the kitchen queue
              </p>
            </div>
            <select
              value={selectedTableId}
              onChange={(e) => setSelectedTableId(e.target.value)}
              className="text-xs font-medium bg-white border border-slate-200 rounded-lg px-3 py-2"
            >
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {t.tableNumber} · {t.section}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Guest name (optional)"
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
            <input
              value={orderNote}
              onChange={(e) => setOrderNote(e.target.value)}
              placeholder="Special instructions (optional)"
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
            {products
              .filter((p) => p.available)
              .map((p) => {
                const qty = draftQty[p.id] || 0;
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 border border-slate-200 rounded-lg px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-900 truncate">{p.name}</p>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {formatMoney(p.discountPrice ?? p.price, restaurant.currency)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {qty > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftQty((prev) => ({ ...prev, [p.id]: Math.max(0, qty - 1) }))
                            }
                            className="w-7 h-7 rounded border border-slate-200 text-xs font-bold text-slate-700"
                          >
                            -
                          </button>
                          <span className="w-5 text-center text-xs font-mono font-semibold">{qty}</span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setDraftQty((prev) => ({ ...prev, [p.id]: qty + 1 }))}
                        className="w-7 h-7 rounded bg-slate-900 text-white flex items-center justify-center"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-100">
            <span className="text-xs text-slate-600 font-mono tabular-nums">
              {draftItems.reduce((s, x) => s + x.qty, 0)} items · Subtotal{' '}
              {formatMoney(draftTotal, restaurant.currency)}
            </span>
            <button
              type="button"
              disabled={draftItems.length === 0}
              onClick={handleSubmitManual}
              className="px-4 py-2.5 text-xs font-bold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-40"
            >
              Submit to Kitchen
            </button>
          </div>
        </div>
      </div>

      {/* Order Details & Audit Timeline Modal */}
      {viewingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-lg max-h-[85vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 font-mono">
                  {viewingOrder.orderNumber} · Table {viewingOrder.tableNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {viewingOrder.customerName}
                  {viewingOrder.customerPhone ? ` · ${viewingOrder.customerPhone}` : ''}
                  {viewingOrder.whatsappUpdatesConsent ? ' · WhatsApp Updates' : ''} ·{' '}
                  {ORDER_STATUS_META[viewingOrder.status].label}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingOrder(null)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg"
                aria-label="Close order details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {viewingOrder.kitchenTicketId && (
              <div className="text-xs bg-orange-50 border border-orange-200 text-orange-900 rounded-lg px-3 py-2 font-mono">
                Kitchen Ticket: <span className="font-bold">{viewingOrder.kitchenTicketId}</span>
                {viewingOrder.forwardedByWaiterName ? ` · Forwarded by ${viewingOrder.forwardedByWaiterName}` : ''}
              </div>
            )}

            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Items</h4>
              <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                {viewingOrder.items.map((item, idx) => (
                  <li key={`${item.productId}-${idx}`} className="px-3 py-2 flex justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold mr-1.5">{item.quantity}×</span>
                      <span className="font-medium text-slate-900">{item.name}</span>
                      {item.variantName && <span className="text-slate-500 ml-1">({item.variantName})</span>}
                      {item.note && <p className="text-amber-700 mt-0.5">Note: {item.note}</p>}
                    </div>
                    <span className="font-mono tabular-nums">
                      {formatMoney(item.unitPrice * item.quantity, restaurant.currency)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-between text-sm font-bold text-slate-900 pt-1">
                <span>Total</span>
                <span className="font-mono tabular-nums">
                  {formatMoney(viewingOrder.totalAmount, restaurant.currency)}
                </span>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <h4 className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                Status History &amp; Audit Trail
              </h4>
              <ol className="space-y-1.5 text-xs">
                {viewingOrder.statusHistory.map((h, i) => (
                  <li key={i} className="flex items-start justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    <div>
                      <p className="font-semibold text-slate-900">{ORDER_STATUS_META[h.status]?.label || h.status}</p>
                      <p className="text-[11px] text-slate-600">
                        {h.by}
                        {h.userId ? ` (${h.userId})` : ''}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 shrink-0">
                      {new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
