import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bell,
  BellOff,
  CheckCircle2,
  ChefHat,
  Clock,
  Edit3,
  Layers,
  Minus,
  PackageCheck,
  Pause,
  Play,
  Plus,
  Printer,
  Truck,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  DeliveryStatus,
  Ingredient,
  KitchenStation,
  MenuProduct,
  OrderItem,
  OrderRecord,
  OrderStatus,
  OrderType,
  RestaurantTable,
  TableSession,
} from '../types.ts';
import { formatCountdown, formatElapsed, ORDER_STATUS_META } from '../lib/format.ts';
import {
  analyzeKitchenWorkload,
  assessDeliveryDelayRisk,
  classifyItemStation,
  DELIVERY_STATUS_META,
  isOrderVisibleToKitchen,
  KITCHEN_STATION_LABEL,
  KITCHEN_STATIONS,
} from '../lib/restaurantIntelligence.ts';

interface ManualOrderInput {
  orderType: OrderType;
  tableId: string;
  tableNumber: string;
  customerName: string;
  customerPhone?: string;
  deliveryAddress?: string;
  promisedDeliveryMinutes?: number;
  cookingNotes: string;
  priority: 'normal' | 'high' | 'urgent';
  items: {
    product: MenuProduct;
    quantity: number;
    variantName?: string;
    note?: string;
    station: KitchenStation;
  }[];
}

interface KitchenViewProps {
  orders: OrderRecord[];
  products: MenuProduct[];
  tables?: RestaurantTable[];
  tableSessions?: TableSession[];
  ingredients?: Ingredient[];
  staffNames?: string[];
  onApproveOrderWithEta: (orderId: string, prepMinutes: number, actorName: string) => void;
  onUpdateSupplierStatus: (
    orderId: string,
    supplierStatus: NonNullable<OrderRecord['supplierStatus']>,
  ) => void;
  onAdvanceStatus: (orderId: string, nextStatus: OrderStatus, actorName: string) => void;
  onPrintKot: (order: OrderRecord) => void;
  onStartPrep?: (orderId: string, prepMinutes: number, actorName: string) => void;
  onPauseResumePrep?: (orderId: string, actorName: string) => void;
  onUpdatePrepTime?: (orderId: string, prepMinutes: number, actorName: string) => void;
  onToggleItemPrepStatus?: (orderId: string, itemKey: string) => void;
  onCancelOrder?: (orderId: string, reason: string, actorName: string) => void;
  // Complete manual kitchen & delivery controls
  onCreateManualOrder?: (input: ManualOrderInput) => void;
  onEditOrderItems?: (
    orderId: string,
    items: OrderItem[],
    cookingNotes: string,
    actorName: string,
  ) => void;
  onHoldResumeOrder?: (orderId: string, hold: boolean, reason: string, actorName: string) => void;
  onTransferStation?: (orderId: string, station: KitchenStation, actorName: string) => void;
  onAssignStaff?: (orderId: string, staffName: string, actorName: string) => void;
  onChangePriority?: (
    orderId: string,
    nextPriority: 'normal' | 'high' | 'urgent',
    reason: string,
    actorName: string,
  ) => void;
  onUpdateDeliveryStatus?: (
    orderId: string,
    nextDeliveryStatus: DeliveryStatus,
    actorName: string,
    details?: { assignedDriver?: string; failureReason?: string },
  ) => void;
}

const QUICK_MINUTES = [10, 15, 20, 25, 30, 45];
const ITEM_STATUS_NEXT: Record<
  'pending' | 'preparing' | 'ready' | 'cancelled',
  'pending' | 'preparing' | 'ready'
> = {
  pending: 'preparing',
  preparing: 'ready',
  ready: 'pending',
  cancelled: 'pending',
};

const DEFAULT_STAFF = ['Chef Ravi', 'Chef Meera', 'Chef Tariq', 'Chef Anil', 'Pass Lead'];

function computeEffectiveCountdown(order: OrderRecord, nowMs: number) {
  if (!order.estimatedReadyAt) return null;
  if (order.prepPausedAtMs) {
    return formatCountdown(order.estimatedReadyAt, order.prepPausedAtMs);
  }
  return formatCountdown(order.estimatedReadyAt, nowMs);
}

function priorityBadgeLabel(priority?: OrderRecord['priority']): string | null {
  if (!priority || priority === 'normal') return null;
  if (priority === 'urgent' || priority === 'rush') return 'URGENT';
  if (priority === 'high' || priority === 'vip') return 'HIGH';
  return priority.toUpperCase();
}

export function KitchenView({
  orders,
  products,
  tables = [],
  tableSessions = [],
  ingredients = [],
  staffNames = DEFAULT_STAFF,
  onApproveOrderWithEta,
  onUpdateSupplierStatus,
  onAdvanceStatus,
  onPrintKot,
  onStartPrep,
  onPauseResumePrep,
  onUpdatePrepTime,
  onToggleItemPrepStatus,
  onCancelOrder,
  onCreateManualOrder,
  onEditOrderItems,
  onHoldResumeOrder,
  onTransferStation,
  onAssignStaff,
  onChangePriority,
  onUpdateDeliveryStatus,
}: KitchenViewProps) {
  const [viewMode, setViewMode] = useState<'board' | 'rounds' | 'manager' | 'delivery'>('board');
  const [stationFilter, setStationFilter] = useState<'all' | KitchenStation>('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState<'all' | OrderType>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [prepDrafts, setPrepDrafts] = useState<Record<string, number>>({});
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [holdingId, setHoldingId] = useState<string | null>(null);
  const [holdReason, setHoldReason] = useState('');
  const [priorityDraftFor, setPriorityDraftFor] = useState<string | null>(null);
  const [priorityChoice, setPriorityChoice] = useState<'normal' | 'high' | 'urgent'>('high');
  const [priorityReason, setPriorityReason] = useState('');
  const [driverDrafts, setDriverDrafts] = useState<Record<string, string>>({});
  const [lastNewCount, setLastNewCount] = useState(() =>
    orders.filter((o) => isOrderVisibleToKitchen(o) && (o.status === 'sent_to_kitchen' || o.status === 'new')).length,
  );

  // Manual Order Creation Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newOrderType, setNewOrderType] = useState<OrderType>('dine_in');
  const [newTableId, setNewTableId] = useState(tables[0]?.id || 'walk-in');
  const [newGuestName, setNewGuestName] = useState('');
  const [newGuestPhone, setNewGuestPhone] = useState('');
  const [newDeliveryAddr, setNewDeliveryAddr] = useState('');
  const [newDeadlineMins, setNewDeadlineMins] = useState(35);
  const [newOrderNotes, setNewOrderNotes] = useState('');
  const [newOrderPriority, setNewOrderPriority] = useState<'normal' | 'high' | 'urgent'>('normal');
  const [newDraftItems, setNewDraftItems] = useState<ManualOrderInput['items']>([]);
  const [createItemSearch, setCreateItemSearch] = useState('');

  // Manual Order Edit Modal
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  const [editNotes, setEditNotes] = useState('');
  const [editAddSearch, setEditAddSearch] = useState('');
  const [editItemCancelIdx, setEditItemCancelIdx] = useState<number | null>(null);
  const [editItemCancelReason, setEditItemCancelReason] = useState('');

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const workload = useMemo(
    () => analyzeKitchenWorkload(orders, products, nowMs),
    [orders, products, nowMs],
  );

  const lowStockWarnings = useMemo(
    () =>
      ingredients
        .filter((i) => i.stockQty <= i.reorderLevel)
        .slice(0, 3)
        .map((i) => `${i.name} (${i.stockQty}${i.unit} left)`),
    [ingredients],
  );

  const isOrderDelayed = (o: OrderRecord) => {
    if (!['accepted', 'accepted_by_kitchen', 'preparing', 'partially_ready'].includes(o.status) || o.prepPausedAtMs) {
      return false;
    }
    if (o.promisedDeliveryAtMs && nowMs > o.promisedDeliveryAtMs) return true;
    const cd = computeEffectiveCountdown(o, nowMs);
    if (cd?.overdue) return true;
    const elapsedMins = (nowMs - o.createdAtMs) / 60_000;
    return !o.estimatedReadyAt && elapsedMins >= 15;
  };

  const stationMatches = (order: OrderRecord) => {
    if (stationFilter === 'all') return true;
    if (order.assignedStation === stationFilter) return true;
    return order.items.some((item, idx) => {
      const key = `${item.productId}-${idx}`;
      const prod = products.find((p) => p.id === item.productId);
      const st = order.itemStations?.[key] || classifyItemStation(item, prod);
      return st === stationFilter;
    });
  };

  // Kitchen must ONLY see orders forwarded by waiters (never waiting_for_waiter or accepted_by_waiter QR orders)
  const kitchenVisibleOrders = useMemo(
    () => orders.filter((o) => isOrderVisibleToKitchen(o)),
    [orders],
  );
  const scopedOrders = useMemo(
    () =>
      kitchenVisibleOrders
        .filter(stationMatches)
        .filter((o) =>
          orderTypeFilter === 'all' ? true : (o.orderType || 'dine_in') === orderTypeFilter,
        ),
    [kitchenVisibleOrders, stationFilter, orderTypeFilter, products],
  );

  const newOrders = scopedOrders
    .filter((o) => o.status === 'sent_to_kitchen' || o.status === 'new')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const acceptedOrders = scopedOrders
    .filter((o) => (o.status === 'accepted_by_kitchen' || o.status === 'accepted') && !isOrderDelayed(o))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const preparingOrders = scopedOrders
    .filter((o) => (o.status === 'preparing' || o.status === 'partially_ready') && !isOrderDelayed(o))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const onHoldOrders = scopedOrders
    .filter((o) => o.status === 'on_hold')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const delayedOrders = scopedOrders
    .filter((o) => isOrderDelayed(o))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const readyOrders = scopedOrders
    .filter((o) => o.status === 'ready')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const completedOrders = scopedOrders
    .filter((o) => ['collected_by_waiter', 'handed_over', 'served', 'completed'].includes(o.status))
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 12);

  const deliveryOrders = useMemo(
    () =>
      orders
        .filter((o) => o.orderType === 'delivery' || Boolean(o.promisedDeliveryAtMs) || Boolean(o.deliveryStatus))
        .map((o) => ({
          order: o,
          risk: assessDeliveryDelayRisk(o, orders, products, nowMs),
        }))
        .sort((a, b) => b.risk.priorityScore - a.risk.priorityScore),
    [orders, products, nowMs],
  );

  const activeCount =
    newOrders.length +
    acceptedOrders.length +
    preparingOrders.length +
    onHoldOrders.length +
    delayedOrders.length +
    readyOrders.length;

  useEffect(() => {
    if (soundEnabled && newOrders.length > lastNewCount) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(784, ctx.currentTime);
          gain.gain.setValueAtTime(0.08, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.35);
        }
      } catch {
        // Ignore audio autoplay blocks cleanly
      }
    }
    setLastNewCount(newOrders.length);
  }, [newOrders.length, lastNewCount, soundEnabled]);

  const getSuggestedMinutes = (order: OrderRecord): number => {
    if (prepDrafts[order.id] !== undefined) return prepDrafts[order.id];
    if (order.estimatedPrepMinutes) return order.estimatedPrepMinutes;
    const maxDishPrep = order.items.reduce((max, item) => {
      const p = products.find((prod) => prod.id === item.productId);
      return Math.max(max, p?.prepMinutes ?? 15);
    }, 15);
    return Math.min(90, Math.max(5, Math.round(maxDishPrep)));
  };

  const adjustDraft = (order: OrderRecord, delta: number) => {
    const curr = getSuggestedMinutes(order);
    setPrepDrafts((prev) => ({
      ...prev,
      [order.id]: Math.max(1, Math.min(180, curr + delta)),
    }));
  };

  const openEditModal = (order: OrderRecord) => {
    setEditingOrder(order);
    setEditItems(order.items.map((i) => ({ ...i })));
    setEditNotes(order.cookingNotes || '');
    setEditAddSearch('');
    setEditItemCancelIdx(null);
    setEditItemCancelReason('');
  };

  const handleSubmitManualOrder = () => {
    if (!onCreateManualOrder || newDraftItems.length === 0) return;
    const tbl = tables.find((t) => t.id === newTableId);
    onCreateManualOrder({
      orderType: newOrderType,
      tableId: newOrderType === 'dine_in' && tbl ? tbl.id : `ext-${Date.now()}`,
      tableNumber:
        newOrderType === 'dine_in' && tbl
          ? tbl.tableNumber
          : newOrderType === 'delivery'
            ? 'DLV'
            : 'TW',
      customerName: newGuestName.trim() || (newOrderType === 'delivery' ? 'Delivery Guest' : 'Walk-in Guest'),
      customerPhone: newGuestPhone.trim() || undefined,
      deliveryAddress: newOrderType === 'delivery' ? newDeliveryAddr.trim() || undefined : undefined,
      promisedDeliveryMinutes: newOrderType === 'delivery' ? newDeadlineMins : undefined,
      cookingNotes: newOrderNotes.trim(),
      priority: newOrderPriority,
      items: newDraftItems,
    });
    setShowCreateModal(false);
    setNewDraftItems([]);
    setNewGuestName('');
    setNewGuestPhone('');
    setNewDeliveryAddr('');
    setNewOrderNotes('');
    setNewOrderPriority('normal');
  };

  const columns: {
    key: string;
    title: string;
    orders: OrderRecord[];
    emptyText: string;
    countTone: string;
  }[] = [
    { key: 'new', title: 'New', orders: newOrders, emptyText: 'No incoming tickets.', countTone: 'text-violet-300' },
    { key: 'accepted', title: 'Accepted', orders: acceptedOrders, emptyText: 'No accepted orders.', countTone: 'text-blue-300' },
    { key: 'preparing', title: 'Preparing', orders: preparingOrders, emptyText: 'Stations clear.', countTone: 'text-amber-300' },
    { key: 'delayed', title: 'Delayed', orders: delayedOrders, emptyText: 'Zero delays.', countTone: 'text-red-300' },
    { key: 'ready', title: 'Ready', orders: readyOrders, emptyText: 'Nothing at pass.', countTone: 'text-emerald-300' },
  ];

  const renderTicket = (order: OrderRecord, colKey: string) => {
    const draftMinutes = getSuggestedMinutes(order);
    const supplierStatus = order.supplierStatus || 'received';
    const countdown = computeEffectiveCountdown(order, nowMs);
    const isPaused = Boolean(order.prepPausedAtMs);
    const isOnHold = order.status === 'on_hold';
    const delayed = colKey === 'delayed';
    const isReady = colKey === 'ready';
    const priLabel = priorityBadgeLabel(order.priority);
    const deliveryRisk =
      order.orderType === 'delivery' || order.promisedDeliveryAtMs
        ? assessDeliveryDelayRisk(order, orders, products, nowMs)
        : null;

    const allItemsReady =
      order.items.filter((i) => !i.cancelled).length > 0 &&
      order.items.every(
        (item, idx) =>
          item.cancelled ||
          order.itemStatuses?.[`${item.productId}-${idx}`] === 'ready' ||
          order.itemStatuses?.[`${item.productId}-${idx}`] === 'cancelled',
      );

    return (
      <div
        key={order.id}
        className={`rounded-lg p-3.5 space-y-2.5 border transition-colors ${
          delayed
            ? 'bg-red-950/30 border-red-500/50'
            : isReady
              ? 'bg-emerald-950/25 border-emerald-500/45'
              : isOnHold
                ? 'bg-slate-900 border-slate-600'
                : order.orderType === 'delivery'
                  ? 'bg-sky-950/25 border-sky-500/60'
                  : order.orderType === 'takeaway'
                    ? 'bg-emerald-950/20 border-emerald-500/60'
                    : 'bg-[#111827] border-slate-700/80'
        }`}
      >
        {/* Ticket Header */}
        <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-sm font-bold text-white font-mono tabular-nums">
                {order.orderType === 'delivery' ? 'DLV' : order.orderType === 'takeaway' ? 'TW' : `T-${order.tableNumber}`}
              </span>
              {(!order.orderType || order.orderType === 'dine_in') && (order.roundNumber || order.sessionCode) && (
                <span className="rounded px-1.5 py-0.5 text-[10px] font-bold font-mono bg-orange-500/20 text-orange-200 border border-orange-400/40">
                  {order.roundNumber ? `Round ${order.roundNumber}` : 'Session'}
                  {order.sessionCode ? ` · ${order.sessionCode}` : ''}
                </span>
              )}
              <span className="text-slate-600">·</span>
              <span className="text-xs font-mono text-slate-300">{order.orderNumber}</span>
              {priLabel && (
                <>
                  <span className="text-slate-600">·</span>
                  <span
                    className={`text-[11px] font-semibold ${
                      priLabel === 'URGENT' ? 'text-red-300' : 'text-amber-300'
                    }`}
                  >
                    {priLabel}
                  </span>
                </>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 truncate">
              {order.source === 'kitchen_manual' ? 'Manual Kitchen' : order.source.toUpperCase()} · {order.customerName}
              {order.status === 'partially_ready' ? ' · Partially Ready' : ''}
            </p>
            {order.assignedStaffName && (
              <p className="text-[11px] text-sky-300 mt-0.5 truncate">
                Assigned: {order.assignedStaffName}
                {order.assignedStation ? ` · ${KITCHEN_STATION_LABEL[order.assignedStation]}` : ''}
              </p>
            )}
            {(order.orderType === 'delivery' || order.orderType === 'takeaway') && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                <span
                  className={`rounded px-1.5 py-0.5 border ${
                    order.orderType === 'delivery'
                      ? 'bg-sky-500/20 text-sky-200 border-sky-400/40'
                      : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                  }`}
                >
                  {order.orderType === 'delivery' ? 'DELIVERY ORDER' : 'TAKEAWAY / PICKUP'}
                </span>
                {order.orderType === 'takeaway' && order.pickupSlot && (
                  <span className="text-emerald-200 font-mono">{order.pickupSlot}</span>
                )}
                {order.orderType === 'takeaway' && order.pickupPin && (
                  <span className="text-amber-200 font-mono">PIN: {order.pickupPin}</span>
                )}
                {order.orderType === 'delivery' && order.estimatedPrepMinutes && (
                  <span className="text-sky-200 font-mono">ETA {order.estimatedPrepMinutes}m</span>
                )}
              </div>
            )}
            {order.orderType === 'delivery' && order.deliveryAddress && (
              <p className="text-[11px] text-sky-200/80 mt-0.5 line-clamp-1">
                {order.deliveryAddress}
                {order.deliveryInstructions ? ` · ${order.deliveryInstructions}` : ''}
              </p>
            )}
            {order.orderType === 'takeaway' && order.pickupInstructions && (
              <p className="text-[11px] text-emerald-200/80 mt-0.5 line-clamp-1">
                Pickup note: {order.pickupInstructions}
              </p>
            )}
          </div>
          <div
            className={`inline-flex items-center gap-1 text-xs font-mono tabular-nums font-semibold shrink-0 ${
              delayed ? 'text-red-400' : isReady ? 'text-emerald-400' : 'text-slate-300'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            {formatElapsed(order.createdAtMs, nowMs)}
          </div>
        </div>

        {/* Delivery Deadline Strip */}
        {deliveryRisk && order.promisedDeliveryAtMs && (
          <div
            className={`flex items-center justify-between rounded px-2.5 py-1.5 text-[11px] border ${
              deliveryRisk.riskLevel === 'delayed'
                ? 'bg-red-500/15 border-red-500/40 text-red-200'
                : deliveryRisk.riskLevel === 'at_risk'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                  : 'bg-slate-800 border-slate-700 text-slate-200'
            }`}
          >
            <span className="inline-flex items-center gap-1 font-medium">
              <Truck className="w-3.5 h-3.5" />
              Due {new Date(order.promisedDeliveryAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <span className="font-mono tabular-nums font-semibold">
              {deliveryRisk.riskLevel === 'delayed'
                ? 'DELAYED'
                : deliveryRisk.remainingDeadlineMinutes !== null
                  ? `${deliveryRisk.remainingDeadlineMinutes}m left`
                  : 'On Track'}
            </span>
          </div>
        )}

        {/* Waiter-forwarded ticket banner */}
        {(order.kitchenTicketId || order.forwardedByWaiterName) && (
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] bg-orange-500/10 border border-orange-500/30 rounded px-2.5 py-1.5 text-orange-200">
            <span className="font-mono font-bold">
              {order.kitchenTicketId || 'KOT'}
            </span>
            <span className="truncate">
              Via {order.forwardedByWaiterName || 'Waiter'}
              {order.forwardedToKitchenAt
                ? ` · ${new Date(order.forwardedToKitchenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : ''}
            </span>
          </div>
        )}

        {/* Supplier strip */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              supplierStatus === 'dispatched' ? 'text-emerald-400' : 'text-slate-400'
            }`}
          >
            <PackageCheck className="w-3.5 h-3.5" />
            {supplierStatus === 'dispatched' ? 'Supplier Dispatched' : 'Supplier Notified'}
          </span>
          {supplierStatus !== 'dispatched' && !isReady && (
            <button
              type="button"
              onClick={() => onUpdateSupplierStatus(order.id, 'dispatched')}
              className="text-sky-300 hover:text-sky-200 underline underline-offset-2 font-medium"
            >
              Mark Dispatched
            </button>
          )}
        </div>

        {/* Live Countdown */}
        {order.estimatedPrepMinutes && countdown && colKey !== 'new' && (
          <div
            className={`flex items-center justify-between rounded px-2.5 py-1.5 text-xs border ${
              isPaused || isOnHold
                ? 'bg-slate-800 border-slate-600 text-amber-300'
                : countdown.overdue
                  ? 'bg-red-500/15 border-red-500/40 text-red-200'
                  : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
            }`}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              {delayed ? <AlertTriangle className="w-3.5 h-3.5 text-red-400" /> : <ChefHat className="w-3.5 h-3.5" />}
              {isOnHold ? 'On Hold' : isPaused ? 'Timer Paused' : `ETA ${order.estimatedPrepMinutes}m`}
            </span>
            <span className="font-mono font-bold tabular-nums">{countdown.label}</span>
          </div>
        )}

        {/* Items with station routing & per-item status toggle */}
        <ul className="space-y-1.5">
          {order.items.map((item, idx) => {
            const itemKey = `${item.productId}-${idx}`;
            const status = item.cancelled
              ? 'cancelled'
              : order.itemStatuses?.[itemKey] || (isReady ? 'ready' : 'pending');
            const nextStatus = ITEM_STATUS_NEXT[status];
            const prod = products.find((p) => p.id === item.productId);
            const stKey = order.itemStations?.[itemKey] || classifyItemStation(item, prod);
            return (
              <li
                key={itemKey}
                className="flex items-start justify-between gap-2 rounded bg-slate-800/60 px-2.5 py-2 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <span className="font-mono font-bold text-slate-300 tabular-nums shrink-0">
                    {item.quantity}×
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`font-medium leading-snug ${
                        status === 'cancelled'
                          ? 'text-red-400 line-through'
                          : status === 'ready'
                            ? 'text-emerald-300 line-through'
                            : 'text-slate-100'
                      }`}
                    >
                      {item.name}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {KITCHEN_STATION_LABEL[stKey]}
                      {item.variantName ? ` · ${item.variantName}` : ''}
                      {item.cancelledReason ? ` · Cancelled: ${item.cancelledReason}` : ''}
                    </p>
                    {item.note && <p className="text-[11px] text-amber-300 mt-0.5">Note: {item.note}</p>}
                  </div>
                </div>
                {onToggleItemPrepStatus && colKey !== 'new' && !isReady && status !== 'cancelled' && (
                  <button
                    type="button"
                    onClick={() => onToggleItemPrepStatus(order.id, itemKey)}
                    title={`Mark item as ${nextStatus}`}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium shrink-0 border transition-colors ${
                      status === 'ready'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : status === 'preparing'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-slate-700/70 text-slate-300 border-slate-600'
                    }`}
                  >
                    {status}
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {order.cookingNotes && (
          <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-1.5">
            <span className="font-semibold">Note:</span> {order.cookingNotes}
          </div>
        )}
        {order.holdReason && isOnHold && (
          <div className="text-xs text-slate-200 bg-slate-800 border border-slate-600 rounded px-2.5 py-1.5">
            <span className="font-semibold">Hold reason:</span> {order.holdReason}
          </div>
        )}

        {/* Prep Time Controls */}
        {!isReady && (
          <div className="bg-slate-900/90 border border-slate-800 rounded p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
              <span className="font-medium">Prep ETA (min)</span>
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => adjustDraft(order, -5)}
                  className="w-7 h-7 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 flex items-center justify-center"
                  aria-label="Decrease prep time"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={draftMinutes}
                  onChange={(e) =>
                    setPrepDrafts((prev) => ({
                      ...prev,
                      [order.id]: Math.max(1, Math.min(180, Number(e.target.value) || 15)),
                    }))
                  }
                  className="w-11 text-center font-mono tabular-nums text-xs bg-slate-800 border border-slate-700 rounded py-1 text-white"
                  aria-label={`Prep minutes for ${order.orderNumber}`}
                />
                <button
                  type="button"
                  onClick={() => adjustDraft(order, 5)}
                  className="w-7 h-7 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 flex items-center justify-center"
                  aria-label="Increase prep time"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="flex gap-1">
              {QUICK_MINUTES.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setPrepDrafts((prev) => ({ ...prev, [order.id]: mins }))}
                  className={`flex-1 py-1 text-[10px] font-mono tabular-nums font-medium rounded border transition-colors ${
                    draftMinutes === mins
                      ? 'bg-slate-200 text-slate-900 border-slate-200'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  {mins}m
                </button>
              ))}
            </div>
            {colKey !== 'new' && onUpdatePrepTime && draftMinutes !== order.estimatedPrepMinutes && (
              <button
                type="button"
                onClick={() => onUpdatePrepTime(order.id, draftMinutes, 'Kitchen Chief')}
                className="w-full py-1.5 text-[11px] font-medium rounded bg-slate-800 text-slate-100 border border-slate-600 hover:bg-slate-700"
              >
                Update ETA to {draftMinutes}m
              </button>
            )}
          </div>
        )}

        {/* Primary Action Buttons */}
        <div className="space-y-1.5 pt-0.5">
          {colKey === 'new' && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onApproveOrderWithEta(order.id, draftMinutes, 'Kitchen Chief')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded bg-violet-600 text-white hover:bg-violet-500"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Accept · {draftMinutes}m
              </button>
              <button
                type="button"
                onClick={() => onPrintKot(order)}
                className="p-2 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700"
                title="Print KOT"
              >
                <Printer className="w-4 h-4" />
              </button>
            </div>
          )}

          {(order.status === 'accepted' || order.status === 'accepted_by_kitchen') && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onStartPrep
                    ? onStartPrep(order.id, draftMinutes, 'Kitchen Chief')
                    : onAdvanceStatus(order.id, 'preparing', 'Kitchen Chief')
                }
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded bg-amber-500 text-slate-950 hover:bg-amber-400"
              >
                <Play className="w-3.5 h-3.5" /> Start Prep
              </button>
              <button
                type="button"
                onClick={() => onPrintKot(order)}
                className="p-2 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700"
                title="Print KOT"
              >
                <Printer className="w-4 h-4" />
              </button>
            </div>
          )}

          {(order.status === 'preparing' || order.status === 'partially_ready') && (
            <div className="flex items-center gap-1.5">
              {onPauseResumePrep && (
                <button
                  type="button"
                  onClick={() => onPauseResumePrep(order.id, 'Kitchen Chief')}
                  className="inline-flex items-center justify-center py-2 px-2.5 text-xs rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700"
                  title={isPaused ? 'Resume timer' : 'Pause timer'}
                >
                  {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => onAdvanceStatus(order.id, 'ready', 'Kitchen Chief')}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded ${
                  allItemsReady
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-emerald-600 text-white hover:bg-emerald-500'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Mark Ready
              </button>
              <button
                type="button"
                onClick={() => onPrintKot(order)}
                className="p-2 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700"
                title="Print KOT"
              >
                <Printer className="w-4 h-4" />
              </button>
            </div>
          )}

          {isOnHold && onHoldResumeOrder && (
            <button
              type="button"
              onClick={() => onHoldResumeOrder(order.id, false, 'Resumed by kitchen', 'Kitchen Manager')}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded bg-amber-500 text-slate-950 hover:bg-amber-400"
            >
              <Play className="w-3.5 h-3.5" /> Resume Order
            </button>
          )}

          {isReady && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onAdvanceStatus(
                    order.id,
                    order.orderType === 'delivery' ? 'handed_over' : 'served',
                    'Kitchen Pass',
                  )
                }
                className="flex-1 py-2 px-3 text-xs font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-500"
              >
                {order.orderType === 'delivery' ? 'Confirm Handed to Rider' : 'Confirm Handed Over'}
              </button>
              <button
                type="button"
                onClick={() => onPrintKot(order)}
                className="p-2 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700"
                title="Print KOT"
              >
                <Printer className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Secondary Manual Controls Bar */}
          {!isReady && (onEditOrderItems || onHoldResumeOrder || onChangePriority || onTransferStation || onAssignStaff) && (
            <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-800">
              {onEditOrderItems && (
                <button
                  type="button"
                  onClick={() => openEditModal(order)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                >
                  <Edit3 className="w-3 h-3" /> Edit
                </button>
              )}
              {onHoldResumeOrder && !isOnHold && (
                <button
                  type="button"
                  onClick={() => {
                    setHoldingId(order.id);
                    setHoldReason('');
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                >
                  <Pause className="w-3 h-3" /> Hold
                </button>
              )}
              {onChangePriority && (
                <button
                  type="button"
                  onClick={() => {
                    setPriorityDraftFor(order.id);
                    setPriorityChoice(
                      order.priority === 'urgent' || order.priority === 'rush'
                        ? 'urgent'
                        : order.priority === 'high' || order.priority === 'vip'
                          ? 'high'
                          : 'normal',
                    );
                    setPriorityReason('');
                  }}
                  className="px-2 py-1 text-[11px] rounded bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                >
                  Priority
                </button>
              )}
              {onTransferStation && (
                <select
                  aria-label={`Transfer station for ${order.orderNumber}`}
                  value={order.assignedStation || ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      onTransferStation(order.id, e.target.value as KitchenStation, 'Kitchen Manager');
                    }
                  }}
                  className="px-1.5 py-1 text-[11px] rounded bg-slate-800/80 text-slate-300 border border-slate-700"
                >
                  <option value="">Station…</option>
                  {KITCHEN_STATIONS.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.shortLabel}
                    </option>
                  ))}
                </select>
              )}
              {onAssignStaff && (
                <select
                  aria-label={`Assign staff for ${order.orderNumber}`}
                  value={order.assignedStaffName || ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      onAssignStaff(order.id, e.target.value, 'Kitchen Manager');
                    }
                  }}
                  className="px-1.5 py-1 text-[11px] rounded bg-slate-800/80 text-slate-300 border border-slate-700"
                >
                  <option value="">Assign…</option>
                  {staffNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* Inline Hold Form */}
          {holdingId === order.id && onHoldResumeOrder && (
            <div className="bg-slate-800 border border-slate-600 rounded p-2 space-y-1.5">
              <input
                value={holdReason}
                onChange={(e) => setHoldReason(e.target.value)}
                placeholder="Reason for hold (e.g. awaiting guest confirmation)"
                className="w-full px-2 py-1 text-xs bg-slate-900 border border-slate-600 rounded text-white placeholder:text-slate-500"
              />
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onHoldResumeOrder(order.id, true, holdReason.trim() || 'Held manually by kitchen', 'Kitchen Manager');
                    setHoldingId(null);
                  }}
                  className="flex-1 py-1 text-[11px] font-semibold bg-amber-500 text-slate-950 rounded"
                >
                  Confirm Hold
                </button>
                <button
                  type="button"
                  onClick={() => setHoldingId(null)}
                  className="px-2.5 py-1 text-[11px] text-slate-300 bg-slate-700 rounded"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Inline Priority Override Form */}
          {priorityDraftFor === order.id && onChangePriority && (
            <div className="bg-slate-800 border border-slate-600 rounded p-2 space-y-1.5">
              <div className="flex gap-1">
                {(['normal', 'high', 'urgent'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setPriorityChoice(lvl)}
                    className={`flex-1 py-1 text-[11px] font-medium rounded capitalize border ${
                      priorityChoice === lvl
                        ? 'bg-slate-100 text-slate-900 border-slate-100'
                        : 'bg-slate-900 text-slate-300 border-slate-700'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
              <input
                value={priorityReason}
                onChange={(e) => setPriorityReason(e.target.value)}
                placeholder="Audit reason (e.g. delivery SLA risk)"
                className="w-full px-2 py-1 text-xs bg-slate-900 border border-slate-600 rounded text-white placeholder:text-slate-500"
              />
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onChangePriority(
                      order.id,
                      priorityChoice,
                      priorityReason.trim() || 'Manual manager priority override',
                      'Kitchen Manager',
                    );
                    setPriorityDraftFor(null);
                  }}
                  className="flex-1 py-1 text-[11px] font-semibold bg-violet-600 text-white rounded"
                >
                  Save Priority
                </button>
                <button
                  type="button"
                  onClick={() => setPriorityDraftFor(null)}
                  className="px-2.5 py-1 text-[11px] text-slate-300 bg-slate-700 rounded"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {/* Inline Cancel Order */}
          {onCancelOrder && !isReady && (
            cancellingId === order.id ? (
              <div className="bg-red-950/50 border border-red-500/40 rounded p-2 space-y-1.5">
                <input
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Cancellation reason (e.g. out of stock)"
                  className="w-full px-2 py-1 text-xs bg-slate-900 border border-red-500/40 rounded text-white placeholder:text-slate-500"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onCancelOrder(order.id, cancelReason.trim() || 'Cancelled by kitchen', 'Kitchen Chief');
                      setCancellingId(null);
                      setCancelReason('');
                    }}
                    className="flex-1 py-1 text-[11px] font-semibold bg-red-600 text-white rounded hover:bg-red-500"
                  >
                    Confirm Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCancellingId(null);
                      setCancelReason('');
                    }}
                    className="px-2.5 py-1 text-[11px] text-slate-300 bg-slate-800 rounded hover:bg-slate-700"
                  >
                    Keep
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCancellingId(order.id)}
                className="w-full inline-flex items-center justify-center gap-1 py-1 text-[11px] text-slate-400 hover:text-red-400"
              >
                <XCircle className="w-3 h-3" /> Cancel Order
              </button>
            )
          )}
        </div>
      </div>
    );
  };

  const catalogMatches = products.filter(
    (p) =>
      p.available &&
      (!createItemSearch.trim() || p.name.toLowerCase().includes(createItemSearch.trim().toLowerCase())),
  );

  return (
    <div className="bg-[#0B1221] text-slate-100 rounded-xl p-4 sm:p-6 space-y-5 border border-slate-800">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ChefHat className="w-6 h-6 text-slate-200" />
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Kitchen Display &amp; Operations
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 tabular-nums">
            {activeCount} active tickets · {onHoldOrders.length} on hold · {delayedOrders.length} delayed · {readyOrders.length} ready · {deliveryOrders.filter((d) => d.risk.riskLevel !== 'on_track').length} delivery risks
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onCreateManualOrder && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-lg bg-orange-600 text-white hover:bg-orange-500 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> Manual Order
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCompleted((v) => !v)}
            className="text-xs font-medium px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 whitespace-nowrap"
          >
            {showCompleted ? 'Hide' : 'Show'} Served ({completedOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border whitespace-nowrap ${
              soundEnabled
                ? 'bg-slate-800 border-slate-600 text-slate-100'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            {soundEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
            {soundEnabled ? 'Sound On' : 'Muted'}
          </button>
          <div className="text-xs font-mono tabular-nums text-slate-200 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 whitespace-nowrap">
            {new Date(nowMs).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </div>
        </div>
      </div>

      {/* Mode Switcher, Station & Order Type Filter */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2.5 border-y border-slate-800 py-3">
        <div className="flex items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800 overflow-x-auto max-w-full">
          {[
            { key: 'board', label: 'Live Board' },
            { key: 'rounds', label: `By Session (Rounds)` },
            { key: 'manager', label: 'Manager Control & Stations' },
            { key: 'delivery', label: `Delivery Protection (${deliveryOrders.length})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setViewMode(tab.key as typeof viewMode)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                viewMode === tab.key
                  ? 'bg-slate-100 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setStationFilter('all')}
              className={`px-2.5 py-1.5 min-h-[34px] text-xs rounded-md whitespace-nowrap shrink-0 ${
                stationFilter === 'all' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All Stations
            </button>
            {KITCHEN_STATIONS.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setStationFilter(s.key)}
                className={`px-2.5 py-1.5 min-h-[34px] text-xs rounded-md whitespace-nowrap shrink-0 ${
                  stationFilter === s.key ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {s.shortLabel}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 overflow-x-auto max-w-full xl:border-l xl:border-slate-800 xl:pl-2.5">
          {(
            [
              { key: 'all', label: 'All Types' },
              { key: 'dine_in', label: 'Dine-In' },
              { key: 'delivery', label: 'Delivery' },
              { key: 'takeaway', label: 'Takeaway' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setOrderTypeFilter(t.key)}
              className={`px-2.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 ${
                orderTypeFilter === t.key
                  ? t.key === 'delivery'
                    ? 'bg-sky-600 text-white'
                    : t.key === 'takeaway'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
          </div>
        </div>
      </div>

      {/* Advisory Intelligence Strip (Offline-Safe, Never Overrides Manual Control) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
        <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 space-y-1 lg:col-span-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">Station Workload &amp; Queue Advisory</span>
            <span className="text-slate-400 tabular-nums">{workload.pendingItems} pending items</span>
          </div>
          <p className="text-slate-400">{workload.recommendation}</p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2">
            {workload.stations.map((s) => (
              <div key={s.station} className="space-y-1">
                <div className="flex justify-between text-[11px] tabular-nums">
                  <span className={s.overloaded ? 'text-red-300 font-semibold' : 'text-slate-300'}>
                    {KITCHEN_STATIONS.find((k) => k.key === s.station)?.shortLabel}
                  </span>
                  <span className="font-mono text-slate-400">{s.utilizationPct}%</span>
                </div>
                <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full ${
                      s.overloaded ? 'bg-red-500' : s.utilizationPct >= 60 ? 'bg-amber-400' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.max(4, s.utilizationPct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 space-y-1">
          <span className="font-semibold text-slate-200">Ingredient Availability</span>
          {lowStockWarnings.length === 0 ? (
            <p className="text-slate-400">No active low-stock warnings for kitchen prep.</p>
          ) : (
            <ul className="space-y-1 text-amber-300">
              {lowStockWarnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* VIEW 1: LIVE KDS BOARD */}
      {viewMode === 'board' && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3.5 items-start">
            {columns.map((col) => (
              <div
                key={col.key}
                className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 space-y-3 min-h-[360px]"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <h2 className="text-xs font-semibold text-slate-200">{col.title}</h2>
                  <span className={`text-xs font-mono tabular-nums font-bold ${col.countTone}`}>
                    {col.orders.length}
                  </span>
                </div>

                {col.orders.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500">{col.emptyText}</div>
                ) : (
                  col.orders.map((order) => renderTicket(order, col.key))
                )}
              </div>
            ))}
          </div>

          {onHoldOrders.length > 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-4 space-y-3">
              <h3 className="text-xs font-semibold text-slate-200">
                On Hold Orders ({onHoldOrders.length})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                {onHoldOrders.map((order) => renderTicket(order, 'on_hold'))}
              </div>
            </div>
          )}
        </>
      )}

      {/* VIEW 1B: ROUND-BY-SESSION KDS */}
      {viewMode === 'rounds' && (() => {
        const activeDineIn = scopedOrders.filter(
          (o) => (!o.orderType || o.orderType === 'dine_in') && !['completed', 'cancelled'].includes(o.status),
        );
        const groups = new Map<string, { session?: TableSession; tableNumber: string; tickets: OrderRecord[] }>();
        for (const o of activeDineIn) {
          const sess = tableSessions.find(
            (s) =>
              (o.tableSessionId && s.id === o.tableSessionId) ||
              (s.tableId === o.tableId && (s.status === 'open' || s.status === 'billing')),
          );
          const groupKey = sess ? sess.id : `table:${o.tableId || o.tableNumber}`;
          const existing = groups.get(groupKey);
          if (existing) {
            existing.tickets.push(o);
          } else {
            groups.set(groupKey, {
              session: sess,
              tableNumber: sess?.tableNumber || o.tableNumber,
              tickets: [o],
            });
          }
        }
        const sessionGroups = Array.from(groups.values()).sort((a, b) =>
          a.tableNumber.localeCompare(b.tableNumber),
        );

        const colForOrder = (o: OrderRecord) => {
          if (o.status === 'sent_to_kitchen' || o.status === 'new') return 'new';
          if (o.status === 'ready') return 'ready';
          if (o.status === 'on_hold') return 'on_hold';
          if (isOrderDelayed(o)) return 'delayed';
          if (o.status === 'preparing' || o.status === 'partially_ready') return 'preparing';
          return 'accepted';
        };

        return sessionGroups.length === 0 ? (
          <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-10 text-center space-y-2">
            <Layers className="w-7 h-7 text-slate-500 mx-auto" />
            <p className="text-sm font-medium text-slate-200">No active table sessions in kitchen queue</p>
            <p className="text-xs text-slate-400">
              Multi-round Dine-In orders grouped by table session appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {sessionGroups.map((grp) => {
              const sortedRounds = [...grp.tickets].sort(
                (a, b) => (a.roundNumber || 1) - (b.roundNumber || 1) || a.createdAtMs - b.createdAtMs,
              );
              return (
                <div
                  key={grp.session?.id || grp.tableNumber}
                  className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-white font-mono">
                        Table {grp.tableNumber}
                      </span>
                      {grp.session && (
                        <span className="rounded px-2 py-0.5 text-[11px] font-bold font-mono bg-orange-500/20 text-orange-200 border border-orange-400/40">
                          Session {grp.session.sessionCode}
                        </span>
                      )}
                      <span className="text-xs text-slate-400">
                        {sortedRounds.length} active {sortedRounds.length === 1 ? 'round' : 'rounds'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {sortedRounds.map((t, idx) => (
                        <span
                          key={t.id}
                          className="rounded px-2 py-0.5 text-[10px] font-mono bg-slate-800 text-slate-200 border border-slate-700"
                        >
                          R{t.roundNumber || idx + 1}: {ORDER_STATUS_META[t.status]?.label || t.status}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {sortedRounds.map((t) => renderTicket(t, colForOrder(t)))}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* VIEW 2: KITCHEN MANAGER CONTROL PANEL & STATION QUEUES */}
      {viewMode === 'manager' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
            {[
              { label: 'New', value: newOrders.length, tone: 'text-violet-300' },
              { label: 'Preparing', value: preparingOrders.length, tone: 'text-amber-300' },
              { label: 'Delayed', value: delayedOrders.length, tone: 'text-red-300' },
              { label: 'On Hold', value: onHoldOrders.length, tone: 'text-slate-200' },
              {
                label: 'Partially Ready',
                value: orders.filter((o) => o.status === 'partially_ready').length,
                tone: 'text-sky-300',
              },
              { label: 'Ready', value: readyOrders.length, tone: 'text-emerald-300' },
            ].map((stat) => (
              <div key={stat.label} className="bg-slate-900/70 border border-slate-800 rounded-lg p-3">
                <p className="text-slate-400">{stat.label}</p>
                <p className={`text-2xl font-mono tabular-nums font-bold mt-1 ${stat.tone}`}>{stat.value}</p>
              </div>
            ))}
          </div>

          <div className="bg-slate-900/70 border border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-900 border-b border-slate-800 text-slate-400 text-left">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Order</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Priority</th>
                    <th className="py-2.5 px-3 font-medium">Station</th>
                    <th className="py-2.5 px-3 font-medium">Staff</th>
                    <th className="py-2.5 px-3 font-medium">Timer / Deadline</th>
                    <th className="py-2.5 px-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {scopedOrders
                    .filter((o) => !['completed', 'cancelled'].includes(o.status))
                    .sort((a, b) => a.createdAtMs - b.createdAtMs)
                    .map((order) => {
                      const stMeta = ORDER_STATUS_META[order.status];
                      const cd = computeEffectiveCountdown(order, nowMs);
                      return (
                        <tr key={order.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-mono font-semibold text-white whitespace-nowrap">
                            {order.orderNumber} · {order.orderType === 'delivery' ? 'DLV' : `T-${order.tableNumber}`}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-slate-200">
                            {stMeta.label}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {onChangePriority ? (
                              <select
                                value={
                                  order.priority === 'urgent' || order.priority === 'rush'
                                    ? 'urgent'
                                    : order.priority === 'high' || order.priority === 'vip'
                                      ? 'high'
                                      : 'normal'
                                }
                                onChange={(e) =>
                                  onChangePriority(
                                    order.id,
                                    e.target.value as 'normal' | 'high' | 'urgent',
                                    'Manager table override',
                                    'Kitchen Manager',
                                  )
                                }
                                className="px-2 py-1 text-[11px] bg-slate-800 border border-slate-700 rounded text-white"
                              >
                                <option value="normal">Normal</option>
                                <option value="high">High</option>
                                <option value="urgent">Urgent</option>
                              </select>
                            ) : (
                              <span className="capitalize">{order.priority || 'normal'}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {onTransferStation ? (
                              <select
                                value={order.assignedStation || 'main'}
                                onChange={(e) =>
                                  onTransferStation(order.id, e.target.value as KitchenStation, 'Kitchen Manager')
                                }
                                className="px-2 py-1 text-[11px] bg-slate-800 border border-slate-700 rounded text-white"
                              >
                                {KITCHEN_STATIONS.map((s) => (
                                  <option key={s.key} value={s.key}>
                                    {s.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              KITCHEN_STATION_LABEL[order.assignedStation || 'main']
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {onAssignStaff ? (
                              <select
                                value={order.assignedStaffName || ''}
                                onChange={(e) =>
                                  onAssignStaff(order.id, e.target.value, 'Kitchen Manager')
                                }
                                className="px-2 py-1 text-[11px] bg-slate-800 border border-slate-700 rounded text-white"
                              >
                                <option value="">Unassigned</option>
                                {staffNames.map((n) => (
                                  <option key={n} value={n}>
                                    {n}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              order.assignedStaffName || 'Unassigned'
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className={cd?.overdue ? 'text-red-400 font-bold' : 'text-slate-300'}>
                              {cd ? cd.label : formatElapsed(order.createdAtMs, nowMs)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {onEditOrderItems && (
                                <button
                                  type="button"
                                  onClick={() => openEditModal(order)}
                                  className="px-2 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
                                >
                                  Edit
                                </button>
                              )}
                              {onTransferStation && (
                                <button
                                  type="button"
                                  onClick={() => onPrintKot(order)}
                                  className="px-2 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
                                  title="Print KOT"
                                >
                                  <ArrowRightLeft className="w-3 h-3 inline mr-1" />
                                  KOT
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 3: SMART DELIVERY TIME PROTECTION */}
      {viewMode === 'delivery' && (
        <div className="space-y-3">
          {deliveryOrders.length === 0 ? (
            <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-10 text-center space-y-2">
              <Truck className="w-7 h-7 text-slate-500 mx-auto" />
              <p className="text-sm font-medium text-slate-200">No active delivery orders</p>
              <p className="text-xs text-slate-400">
                Use &ldquo;Manual Order&rdquo; and choose Delivery to track promised deadlines, delay alerts, and rider handover.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
              {deliveryOrders.map(({ order, risk }) => {
                const delivStatus: DeliveryStatus =
                  order.deliveryStatus ||
                  (order.status === 'ready'
                    ? 'ready_for_pickup'
                    : order.status === 'preparing'
                      ? 'preparing'
                      : 'pending_preparation');
                const meta = DELIVERY_STATUS_META[delivStatus];
                const driverInput = driverDrafts[order.id] ?? order.assignedDriver ?? '';
                return (
                  <div
                    key={order.id}
                    className={`rounded-lg border p-4 space-y-3 ${
                      risk.riskLevel === 'delayed'
                        ? 'bg-red-950/25 border-red-500/50'
                        : risk.riskLevel === 'at_risk'
                          ? 'bg-amber-950/20 border-amber-500/45'
                          : 'bg-slate-900/80 border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2.5">
                      <div>
                        <p className="text-sm font-bold text-white font-mono">
                          {order.orderNumber} · {order.customerName}
                        </p>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {order.deliveryAddress || 'Address not specified'}
                          {order.customerPhone ? ` · ${order.customerPhone}` : ''}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold whitespace-nowrap ${
                          risk.riskLevel === 'delayed'
                            ? 'text-red-300'
                            : risk.riskLevel === 'at_risk'
                              ? 'text-amber-300'
                              : 'text-emerald-300'
                        }`}
                      >
                        {risk.riskLevel === 'delayed'
                          ? 'Delayed'
                          : risk.riskLevel === 'at_risk'
                            ? 'At Risk'
                            : 'On Track'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
                      <div>
                        <p className="text-slate-400">Order Time</p>
                        <p className="font-mono text-white">
                          {new Date(order.createdAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-400">Promised Deadline</p>
                        <p className="font-mono text-white">
                          {order.promisedDeliveryAtMs
                            ? new Date(order.promisedDeliveryAtMs).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : 'Not set'}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-400">Est. Prep Left</p>
                        <p className="font-mono text-white">{risk.estimatedPrepRemainingMinutes} min</p>
                      </div>
                      <div>
                        <p className="text-slate-400">Expected Handover</p>
                        <p className="font-mono text-white">
                          {new Date(risk.expectedHandoverAtMs).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                    </div>

                    <div className="text-xs text-slate-300 space-y-0.5">
                      <p>
                        <span className="text-slate-400">Kitchen:</span> {ORDER_STATUS_META[order.status].label} ·{' '}
                        <span className="text-slate-400">Delivery:</span> {meta.label}
                        {order.actualHandoverAtMs
                          ? ` · Handed over ${new Date(order.actualHandoverAtMs).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ''}
                      </p>
                      <p className={risk.riskLevel === 'on_track' ? 'text-slate-400' : 'text-amber-200'}>
                        {risk.reason} {risk.correctiveAction}
                      </p>
                    </div>

                    {onUpdateDeliveryStatus && delivStatus !== 'delivered' && delivStatus !== 'returned_cancelled' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800">
                        <input
                          value={driverInput}
                          onChange={(e) =>
                            setDriverDrafts((prev) => ({ ...prev, [order.id]: e.target.value }))
                          }
                          placeholder="Driver name"
                          className="px-2.5 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded text-white flex-1 min-w-[140px]"
                        />
                        {meta.next && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateDeliveryStatus(order.id, meta.next!, 'Dispatch Desk', {
                                assignedDriver: driverInput.trim() || 'Rider 1',
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-500 whitespace-nowrap"
                          >
                            <UserCheck className="w-3.5 h-3.5" /> {meta.nextLabel}
                          </button>
                        )}
                        {risk.riskLevel !== 'on_track' && onChangePriority && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangePriority(
                                order.id,
                                'urgent',
                                risk.reason,
                                'Delivery Protection',
                              )
                            }
                            className="px-3 py-1.5 text-xs font-semibold rounded bg-red-600 text-white hover:bg-red-500 whitespace-nowrap"
                          >
                            Escalate Urgent
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Completed Strip */}
      {showCompleted && (
        <div className="bg-slate-900/75 border border-slate-800 rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold text-slate-300">
            Handed Over &amp; Served Today ({completedOrders.length})
          </h3>
          {completedOrders.length === 0 ? (
            <p className="text-xs text-slate-500">No served orders yet today.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {completedOrders.map((order) => (
                <div
                  key={order.id}
                  className="rounded bg-slate-800/70 border border-slate-700/70 px-3 py-2 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-bold text-white">
                      {order.orderType === 'delivery' ? 'DLV' : `T-${order.tableNumber}`}
                    </span>
                    <span className="text-emerald-400">{order.orderNumber}</span>
                  </div>
                  <p className="text-slate-400 truncate">
                    {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MANUAL ORDER CREATION MODAL */}
      {showCreateModal && onCreateManualOrder && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden text-slate-100">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
              <div>
                <h2 className="text-base font-bold text-white">Create Manual Kitchen Order</h2>
                <p className="text-xs text-slate-400">
                  Walk-in, dine-in, takeaway, or delivery order (prices and taxes calculated from live menu)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-2">
                {(['dine_in', 'takeaway', 'delivery'] as OrderType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setNewOrderType(t)}
                    className={`py-2 rounded-lg font-medium border capitalize ${
                      newOrderType === t
                        ? 'bg-orange-600 text-white border-orange-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                  >
                    {t.replace('_', ' ')}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {newOrderType === 'dine_in' && tables.length > 0 && (
                  <select
                    value={newTableId}
                    onChange={(e) => setNewTableId(e.target.value)}
                    className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                  >
                    {tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        Table {t.tableNumber} ({t.label})
                      </option>
                    ))}
                  </select>
                )}
                <input
                  value={newGuestName}
                  onChange={(e) => setNewGuestName(e.target.value)}
                  placeholder="Guest / customer name"
                  className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
                <input
                  value={newGuestPhone}
                  onChange={(e) => setNewGuestPhone(e.target.value)}
                  placeholder="Phone (optional)"
                  className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
                <select
                  value={newOrderPriority}
                  onChange={(e) => setNewOrderPriority(e.target.value as 'normal' | 'high' | 'urgent')}
                  className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                >
                  <option value="normal">Priority: Normal</option>
                  <option value="high">Priority: High</option>
                  <option value="urgent">Priority: Urgent</option>
                </select>
              </div>

              {newOrderType === 'delivery' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    value={newDeliveryAddr}
                    onChange={(e) => setNewDeliveryAddr(e.target.value)}
                    placeholder="Delivery address"
                    className="sm:col-span-2 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                  />
                  <div className="flex items-center gap-2">
                    <span className="text-slate-400 whitespace-nowrap">SLA (min)</span>
                    <input
                      type="number"
                      min={10}
                      max={180}
                      value={newDeadlineMins}
                      onChange={(e) => setNewDeadlineMins(Math.max(10, Math.min(180, Number(e.target.value) || 35)))}
                      className="w-full px-2.5 py-2 font-mono bg-slate-950 border border-slate-700 rounded-lg text-white"
                    />
                  </div>
                </div>
              )}

              <textarea
                value={newOrderNotes}
                onChange={(e) => setNewOrderNotes(e.target.value)}
                rows={2}
                placeholder="Preparation instructions or special notes"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
              />

              {/* Item Picker */}
              <div className="space-y-2">
                <input
                  value={createItemSearch}
                  onChange={(e) => setCreateItemSearch(e.target.value)}
                  placeholder="Search menu item to add..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg">
                  {catalogMatches.slice(0, 12).map((p) => (
                    <div key={p.id} className="flex items-center justify-between px-3 py-2">
                      <div>
                        <p className="font-medium text-white">{p.name}</p>
                        <p className="text-[11px] text-slate-400">
                          {p.isVeg ? 'Veg' : 'Non-Veg'} · {KITCHEN_STATION_LABEL[classifyItemStation({ name: p.name }, p)]}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setNewDraftItems((prev) => {
                            const idx = prev.findIndex((x) => x.product.id === p.id);
                            if (idx >= 0) {
                              return prev.map((x, i) =>
                                i === idx ? { ...x, quantity: x.quantity + 1 } : x,
                              );
                            }
                            return [
                              ...prev,
                              {
                                product: p,
                                quantity: 1,
                                station: classifyItemStation({ name: p.name }, p),
                              },
                            ];
                          })
                        }
                        className="px-2.5 py-1 bg-slate-800 border border-slate-600 rounded text-white hover:bg-slate-700"
                      >
                        Add +1
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {newDraftItems.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-800 pt-3">
                  <p className="font-semibold text-slate-200">Order Items ({newDraftItems.length})</p>
                  {newDraftItems.map((entry, idx) => (
                    <div key={`${entry.product.id}-${idx}`} className="flex items-center justify-between gap-2 bg-slate-800/70 rounded px-3 py-2">
                      <span className="truncate font-medium text-white">{entry.product.name}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          value={entry.station}
                          onChange={(e) =>
                            setNewDraftItems((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, station: e.target.value as KitchenStation } : x,
                              ),
                            )
                          }
                          className="px-1.5 py-1 text-[11px] bg-slate-900 border border-slate-700 rounded text-slate-200"
                        >
                          {KITCHEN_STATIONS.map((s) => (
                            <option key={s.key} value={s.key}>{s.shortLabel}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setNewDraftItems((prev) =>
                              prev
                                .map((x, i) => (i === idx ? { ...x, quantity: x.quantity - 1 } : x))
                                .filter((x) => x.quantity > 0),
                            )
                          }
                          className="w-6 h-6 rounded bg-slate-900 border border-slate-700"
                        >
                          -
                        </button>
                        <span className="font-mono tabular-nums w-5 text-center">{entry.quantity}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setNewDraftItems((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, quantity: x.quantity + 1 } : x)),
                            )
                          }
                          className="w-6 h-6 rounded bg-slate-900 border border-slate-700"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-800 bg-slate-950/60">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 text-xs rounded-lg border border-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={newDraftItems.length === 0}
                onClick={handleSubmitManualOrder}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-500 disabled:opacity-45"
              >
                Create Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MANUAL ORDER EDIT MODAL */}
      {editingOrder && onEditOrderItems && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-xl max-h-[88vh] flex flex-col overflow-hidden text-slate-100">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
              <div>
                <h2 className="text-base font-bold text-white">Edit Order · {editingOrder.orderNumber}</h2>
                <p className="text-xs text-slate-400">
                  Adjust quantities, add/cancel items, or update kitchen notes. Taxes recalculate automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="space-y-2">
                {editItems.map((it, idx) => (
                  <div key={`${it.productId}-${idx}`} className="bg-slate-800/70 border border-slate-700/70 rounded-lg p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={it.cancelled ? 'text-red-400 line-through' : 'font-medium text-white'}>
                        {it.name}
                      </span>
                      {!it.cancelled && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setEditItems((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, quantity: Math.max(1, x.quantity - 1) } : x,
                                ),
                              )
                            }
                            className="w-6 h-6 rounded bg-slate-900 border border-slate-700"
                          >
                            -
                          </button>
                          <span className="font-mono w-5 text-center tabular-nums">{it.quantity}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditItems((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, quantity: x.quantity + 1 } : x)),
                              )
                            }
                            className="w-6 h-6 rounded bg-slate-900 border border-slate-700"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditItemCancelIdx(idx);
                              setEditItemCancelReason('');
                            }}
                            className="px-2 py-1 text-[11px] rounded border border-red-500/40 text-red-300 hover:bg-red-950/60"
                          >
                            Cancel item
                          </button>
                        </div>
                      )}
                    </div>
                    {editItemCancelIdx === idx && (
                      <div className="flex gap-1.5 pt-1">
                        <input
                          value={editItemCancelReason}
                          onChange={(e) => setEditItemCancelReason(e.target.value)}
                          placeholder="Reason for cancelling item"
                          className="flex-1 px-2 py-1 bg-slate-950 border border-red-500/40 rounded text-white"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setEditItems((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      cancelled: true,
                                      cancelledReason: editItemCancelReason.trim() || 'Cancelled by kitchen',
                                    }
                                  : x,
                              ),
                            );
                            setEditItemCancelIdx(null);
                          }}
                          className="px-2.5 py-1 bg-red-600 text-white rounded font-semibold"
                        >
                          Confirm
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="space-y-1.5">
                <input
                  value={editAddSearch}
                  onChange={(e) => setEditAddSearch(e.target.value)}
                  placeholder="Add another menu item..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
                {editAddSearch.trim() && (
                  <div className="max-h-32 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg">
                    {products
                      .filter(
                        (p) =>
                          p.available &&
                          p.name.toLowerCase().includes(editAddSearch.trim().toLowerCase()),
                      )
                      .slice(0, 6)
                      .map((p) => (
                        <div key={p.id} className="flex items-center justify-between px-3 py-1.5">
                          <span>{p.name}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditItems((prev) => [
                                ...prev,
                                {
                                  productId: p.id,
                                  name: p.name,
                                  unitPrice: p.discountPrice ?? p.price,
                                  quantity: 1,
                                  isVeg: p.isVeg,
                                  station: classifyItemStation({ name: p.name }, p),
                                },
                              ]);
                              setEditAddSearch('');
                            }}
                            className="px-2 py-0.5 bg-slate-800 border border-slate-600 rounded text-white"
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              <textarea
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                rows={2}
                placeholder="Updated preparation notes"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
              />
            </div>

            <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-800 bg-slate-950/60">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="px-4 py-2 text-xs rounded-lg border border-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onEditOrderItems(editingOrder.id, editItems, editNotes, 'Kitchen Manager');
                  setEditingOrder(null);
                }}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-500"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
