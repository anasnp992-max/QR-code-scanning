import type {
  Branch,
  BranchFulfillmentConfig,
  DeliveryStatus,
  FulfillmentSettings,
  OrderRecord,
  OrderType,
  PaymentMethodKey,
  TakeawayStatus,
} from '../types.ts';

export const DEFAULT_PICKUP_SLOTS: string[] = [
  '11:30 – 12:00',
  '12:00 – 12:30',
  '12:30 – 13:00',
  '13:00 – 13:30',
  '13:30 – 14:00',
  '18:00 – 18:30',
  '18:30 – 19:00',
  '19:00 – 19:30',
  '19:30 – 20:00',
  '20:00 – 20:30',
  '20:30 – 21:00',
  '21:00 – 21:30',
  '21:30 – 22:00',
];

export const DEFAULT_BRANCH_COORDS: Record<string, { lat: number; lng: number }> = {
  'br-bandra': { lat: 19.0607, lng: 72.8362 },
  'br-indiranagar': { lat: 12.9784, lng: 77.6408 },
  'br-kochi': { lat: 9.9746, lng: 76.2771 },
};

export const DEFAULT_FULFILLMENT_SETTINGS: FulfillmentSettings = {
  deliveryEnabled: true,
  takeawayEnabled: true,
  deliveryCharge: 40,
  freeDeliveryThreshold: 500,
  deliveryRadiusKm: 10,
  minDeliveryOrderAmount: 150,
  estimatedDeliveryMinutes: 35,
  pickupPrepMinutes: 20,
  pickupTimeSlots: DEFAULT_PICKUP_SLOTS,
  paymentMethods: {
    cash: true,
    card: true,
    online: true,
    cod: true,
    cop: true,
    upi: true,
    apple_pay: true,
    mada: true,
    stc_pay: true,
    tap: true,
    hyperpay: false,
    paytabs: false,
    tabby: false,
    tamara: false,
  },
  branchOverrides: {},
};

export const PAYMENT_METHOD_CATALOG: {
  key: PaymentMethodKey;
  label: string;
  shortLabel: string;
  group: 'standard' | 'gcc';
  orderTypes: OrderType[];
  isCashOnFulfillment?: boolean;
}[] = [
  { key: 'online', label: 'Online Payment (Card / Wallet)', shortLabel: 'Online', group: 'standard', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'card', label: 'Card Payment (POS / Debit / Credit)', shortLabel: 'Card', group: 'standard', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'upi', label: 'UPI / Instant QR Pay', shortLabel: 'UPI', group: 'standard', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'cash', label: 'Cash at Counter', shortLabel: 'Cash', group: 'standard', orderTypes: ['dine_in'] },
  { key: 'cod', label: 'Cash on Delivery (COD)', shortLabel: 'COD', group: 'standard', orderTypes: ['delivery'], isCashOnFulfillment: true },
  { key: 'cop', label: 'Cash on Pickup', shortLabel: 'Cash on Pickup', group: 'standard', orderTypes: ['takeaway'], isCashOnFulfillment: true },
  { key: 'mada', label: 'mada (Saudi Debit)', shortLabel: 'mada', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'apple_pay', label: 'Apple Pay', shortLabel: 'Apple Pay', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'stc_pay', label: 'STC Pay', shortLabel: 'STC Pay', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'tap', label: 'Tap Payments (GCC)', shortLabel: 'Tap', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'hyperpay', label: 'HyperPay (GCC)', shortLabel: 'HyperPay', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'paytabs', label: 'PayTabs (GCC)', shortLabel: 'PayTabs', group: 'gcc', orderTypes: ['dine_in', 'delivery', 'takeaway'] },
  { key: 'tabby', label: 'Tabby (BNPL)', shortLabel: 'Tabby', group: 'gcc', orderTypes: ['delivery', 'takeaway'] },
  { key: 'tamara', label: 'Tamara (BNPL)', shortLabel: 'Tamara', group: 'gcc', orderTypes: ['delivery', 'takeaway'] },
];

export const ORDER_TYPE_META: Record<
  OrderType,
  {
    label: string;
    shortLabel: string;
    badgeClass: string;
    kdsBorderClass: string;
    kdsHeaderClass: string;
  }
> = {
  dine_in: {
    label: 'Dine-In',
    shortLabel: 'DINE-IN',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    kdsBorderClass: 'border-slate-700/80',
    kdsHeaderClass: 'text-white',
  },
  delivery: {
    label: 'Delivery',
    shortLabel: 'DELIVERY',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
    kdsBorderClass: 'border-sky-500/70 ring-1 ring-sky-500/25',
    kdsHeaderClass: 'text-sky-300',
  },
  takeaway: {
    label: 'Takeaway / Pickup',
    shortLabel: 'TAKEAWAY',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    kdsBorderClass: 'border-emerald-500/70 ring-1 ring-emerald-500/25',
    kdsHeaderClass: 'text-emerald-300',
  },
};

export const DELIVERY_WORKFLOW_STAGES: { key: string; label: string }[] = [
  { key: 'new', label: 'New' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready' },
  { key: 'out_for_delivery', label: 'Out for Delivery' },
  { key: 'delivered', label: 'Delivered' },
];

export const TAKEAWAY_WORKFLOW_STAGES: { key: TakeawayStatus; label: string }[] = [
  { key: 'new', label: 'New' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready_for_pickup', label: 'Ready for Pickup' },
  { key: 'picked_up', label: 'Picked Up' },
  { key: 'completed', label: 'Completed' },
];

export const TAKEAWAY_STATUS_META: Record<
  TakeawayStatus,
  { label: string; colorClass: string; next?: TakeawayStatus; nextLabel?: string }
> = {
  new: { label: 'New', colorClass: 'text-orange-700', next: 'accepted', nextLabel: 'Accept Order' },
  accepted: { label: 'Accepted', colorClass: 'text-blue-700', next: 'preparing', nextLabel: 'Start Prep' },
  preparing: { label: 'Preparing', colorClass: 'text-amber-700', next: 'ready_for_pickup', nextLabel: 'Ready for Pickup' },
  ready_for_pickup: { label: 'Ready for Pickup', colorClass: 'text-emerald-700', next: 'picked_up', nextLabel: 'Mark Picked Up' },
  picked_up: { label: 'Picked Up', colorClass: 'text-teal-700', next: 'completed', nextLabel: 'Complete Order' },
  completed: { label: 'Completed', colorClass: 'text-emerald-800' },
  cancelled: { label: 'Cancelled', colorClass: 'text-red-700' },
};

export function getEffectiveOrderType(order: Pick<OrderRecord, 'orderType'>): OrderType {
  if (order.orderType === 'delivery' || order.orderType === 'takeaway') return order.orderType;
  return 'dine_in';
}

export function getDeliveryStageIndex(order: Pick<OrderRecord, 'status' | 'deliveryStatus'>): number {
  const ds: DeliveryStatus | undefined = order.deliveryStatus;
  if (ds === 'delivered') return 5;
  if (ds === 'out_for_delivery' || ds === 'picked_up') return 4;
  if (ds === 'ready_for_pickup' || ds === 'assigned' || order.status === 'ready') return 3;
  if (ds === 'preparing' || order.status === 'preparing' || order.status === 'partially_ready') return 2;
  if (order.status === 'accepted' || order.status === 'accepted_by_kitchen' || order.status === 'sent_to_kitchen') return 1;
  return 0;
}

export function getTakeawayStageIndex(order: Pick<OrderRecord, 'status' | 'takeawayStatus'>): number {
  const ts = order.takeawayStatus;
  if (ts === 'completed' || order.status === 'completed') return 5;
  if (ts === 'picked_up' || order.status === 'handed_over' || order.status === 'served') return 4;
  if (ts === 'ready_for_pickup' || order.status === 'ready') return 3;
  if (ts === 'preparing' || order.status === 'preparing' || order.status === 'partially_ready') return 2;
  if (ts === 'accepted' || order.status === 'accepted' || order.status === 'accepted_by_kitchen' || order.status === 'sent_to_kitchen') return 1;
  return 0;
}

export function haversineDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function getEffectiveBranchFulfillment(
  settings: FulfillmentSettings,
  branchId?: string,
  branch?: Branch,
): {
  deliveryEnabled: boolean;
  takeawayEnabled: boolean;
  deliveryCharge: number;
  freeDeliveryThreshold: number;
  deliveryRadiusKm: number;
  minDeliveryOrderAmount: number;
  estimatedDeliveryMinutes: number;
  pickupPrepMinutes: number;
  pickupTimeSlots: string[];
  lat: number;
  lng: number;
} {
  const ov: BranchFulfillmentConfig = (branchId && settings.branchOverrides?.[branchId]) || {};
  const fallbackCoords = (branchId && DEFAULT_BRANCH_COORDS[branchId]) || { lat: 19.0607, lng: 72.8362 };
  return {
    deliveryEnabled: settings.deliveryEnabled && (ov.deliveryEnabled ?? branch?.deliveryEnabled ?? true),
    takeawayEnabled: settings.takeawayEnabled && (ov.takeawayEnabled ?? branch?.takeawayEnabled ?? true),
    deliveryCharge: Math.max(0, ov.deliveryCharge ?? settings.deliveryCharge),
    freeDeliveryThreshold: Math.max(0, ov.freeDeliveryThreshold ?? settings.freeDeliveryThreshold),
    deliveryRadiusKm: Math.max(0.5, ov.deliveryRadiusKm ?? settings.deliveryRadiusKm),
    minDeliveryOrderAmount: Math.max(0, ov.minDeliveryOrderAmount ?? settings.minDeliveryOrderAmount),
    estimatedDeliveryMinutes: Math.max(5, ov.estimatedDeliveryMinutes ?? settings.estimatedDeliveryMinutes),
    pickupPrepMinutes: Math.max(5, ov.pickupPrepMinutes ?? settings.pickupPrepMinutes),
    pickupTimeSlots:
      Array.isArray(ov.pickupTimeSlots) && ov.pickupTimeSlots.length > 0
        ? ov.pickupTimeSlots
        : settings.pickupTimeSlots.length > 0
          ? settings.pickupTimeSlots
          : DEFAULT_PICKUP_SLOTS,
    lat: typeof ov.lat === 'number' ? ov.lat : typeof branch?.lat === 'number' ? branch.lat : fallbackCoords.lat,
    lng: typeof ov.lng === 'number' ? ov.lng : typeof branch?.lng === 'number' ? branch.lng : fallbackCoords.lng,
  };
}

export interface DeliveryQuoteResult {
  deliverable: boolean;
  reason?: string;
  distanceKm: number | null;
  radiusKm: number;
  minOrderAmount: number;
  deliveryCharge: number;
  baseDeliveryCharge: number;
  freeDeliveryThreshold: number;
  freeDeliveryWaived: boolean;
  amountToFreeDelivery: number;
  estimatedDeliveryMinutes: number;
}

export function calculateDeliveryQuote(params: {
  settings: FulfillmentSettings;
  branchId?: string;
  branch?: Branch;
  subtotal: number;
  customerLat?: number;
  customerLng?: number;
}): DeliveryQuoteResult {
  const cfg = getEffectiveBranchFulfillment(params.settings, params.branchId, params.branch);
  const cleanSub = Math.max(0, Math.round(params.subtotal * 100) / 100);
  const hasCoords =
    typeof params.customerLat === 'number' &&
    typeof params.customerLng === 'number' &&
    Number.isFinite(params.customerLat) &&
    Number.isFinite(params.customerLng);
  const distanceKm = hasCoords
    ? haversineDistanceKm(cfg.lat, cfg.lng, params.customerLat!, params.customerLng!)
    : null;

  const freeDeliveryWaived =
    cfg.freeDeliveryThreshold > 0 && cleanSub >= cfg.freeDeliveryThreshold;
  const amountToFreeDelivery =
    cfg.freeDeliveryThreshold > 0 && cleanSub < cfg.freeDeliveryThreshold
      ? Math.round((cfg.freeDeliveryThreshold - cleanSub) * 100) / 100
      : 0;
  const deliveryCharge = freeDeliveryWaived ? 0 : cfg.deliveryCharge;
  // Add ~2 min per km beyond 3 km for realistic ETA
  const distanceEtaBonus = distanceKm !== null && distanceKm > 3 ? Math.round((distanceKm - 3) * 2) : 0;
  const estimatedDeliveryMinutes = Math.min(120, cfg.estimatedDeliveryMinutes + distanceEtaBonus);

  if (!cfg.deliveryEnabled) {
    return {
      deliverable: false,
      reason: 'Delivery is currently disabled for this branch.',
      distanceKm,
      radiusKm: cfg.deliveryRadiusKm,
      minOrderAmount: cfg.minDeliveryOrderAmount,
      deliveryCharge,
      baseDeliveryCharge: cfg.deliveryCharge,
      freeDeliveryThreshold: cfg.freeDeliveryThreshold,
      freeDeliveryWaived,
      amountToFreeDelivery,
      estimatedDeliveryMinutes,
    };
  }
  if (distanceKm !== null && distanceKm > cfg.deliveryRadiusKm) {
    return {
      deliverable: false,
      reason: `Address is ${distanceKm.toFixed(1)} km away, outside the ${cfg.deliveryRadiusKm} km delivery radius.`,
      distanceKm,
      radiusKm: cfg.deliveryRadiusKm,
      minOrderAmount: cfg.minDeliveryOrderAmount,
      deliveryCharge,
      baseDeliveryCharge: cfg.deliveryCharge,
      freeDeliveryThreshold: cfg.freeDeliveryThreshold,
      freeDeliveryWaived,
      amountToFreeDelivery,
      estimatedDeliveryMinutes,
    };
  }
  if (cfg.minDeliveryOrderAmount > 0 && cleanSub < cfg.minDeliveryOrderAmount) {
    return {
      deliverable: false,
      reason: `Minimum delivery order is ${cfg.minDeliveryOrderAmount}. Add ${(cfg.minDeliveryOrderAmount - cleanSub).toFixed(2)} more to continue.`,
      distanceKm,
      radiusKm: cfg.deliveryRadiusKm,
      minOrderAmount: cfg.minDeliveryOrderAmount,
      deliveryCharge,
      baseDeliveryCharge: cfg.deliveryCharge,
      freeDeliveryThreshold: cfg.freeDeliveryThreshold,
      freeDeliveryWaived,
      amountToFreeDelivery,
      estimatedDeliveryMinutes,
    };
  }

  return {
    deliverable: true,
    distanceKm,
    radiusKm: cfg.deliveryRadiusKm,
    minOrderAmount: cfg.minDeliveryOrderAmount,
    deliveryCharge,
    baseDeliveryCharge: cfg.deliveryCharge,
    freeDeliveryThreshold: cfg.freeDeliveryThreshold,
    freeDeliveryWaived,
    amountToFreeDelivery,
    estimatedDeliveryMinutes,
  };
}

export function generatePickupPin(): string {
  const num = Math.floor(100000 + Math.random() * 900000);
  return String(num);
}

export function buildPickupQrPayload(orderId: string, orderNumber: string, pin: string): string {
  return JSON.stringify({
    type: 'dineflow_pickup',
    orderId,
    orderNumber,
    pin,
  });
}

export function getEnabledPaymentMethodsForType(
  settings: FulfillmentSettings,
  orderType: OrderType,
) {
  return PAYMENT_METHOD_CATALOG.filter(
    (m) => m.orderTypes.includes(orderType) && Boolean(settings.paymentMethods?.[m.key]),
  );
}

export interface FulfillmentAnalyticsReport {
  dineInRevenue: number;
  deliveryRevenue: number;
  takeawayRevenue: number;
  totalRevenue: number;
  dineInOrders: number;
  deliveryOrders: number;
  takeawayOrders: number;
  totalOrders: number;
  avgOrderValue: number;
  avgOrderValueByType: Record<OrderType, number>;
  totalDeliveryCharges: number;
  freeDeliveriesCount: number;
  cancelledCount: number;
  cancelledRevenue: number;
  cancellationsByType: Record<OrderType, number>;
  cancellationsByReason: { reason: string; count: number; revenue: number }[];
  branchSales: {
    branchId: string;
    branchName: string;
    branchCode: string;
    totalOrders: number;
    totalRevenue: number;
    dineInRevenue: number;
    deliveryRevenue: number;
    takeawayRevenue: number;
    deliveryCharges: number;
    cancelledCount: number;
  }[];
  ordersByTypeChart: { type: string; orders: number; revenue: number }[];
}

export function buildFulfillmentAnalyticsReport(
  orders: OrderRecord[],
  branches: Branch[],
): FulfillmentAnalyticsReport {
  const fallbackBranchId = branches[0]?.id || 'br-bandra';
  const valid = orders.filter((o) => o.status !== 'cancelled');
  const cancelled = orders.filter((o) => o.status === 'cancelled');

  let dineInRevenue = 0;
  let deliveryRevenue = 0;
  let takeawayRevenue = 0;
  let dineInOrders = 0;
  let deliveryOrders = 0;
  let takeawayOrders = 0;
  let totalDeliveryCharges = 0;
  let freeDeliveriesCount = 0;

  for (const o of valid) {
    const t = getEffectiveOrderType(o);
    if (t === 'delivery') {
      deliveryOrders++;
      deliveryRevenue += o.totalAmount;
      totalDeliveryCharges += o.deliveryCharge || 0;
      if (o.deliveryFeeWaived) freeDeliveriesCount++;
    } else if (t === 'takeaway') {
      takeawayOrders++;
      takeawayRevenue += o.totalAmount;
    } else {
      dineInOrders++;
      dineInRevenue += o.totalAmount;
    }
  }

  const totalOrders = valid.length;
  const totalRevenue = Math.round((dineInRevenue + deliveryRevenue + takeawayRevenue) * 100) / 100;
  const avgOrderValue = totalOrders > 0 ? Math.round((totalRevenue / totalOrders) * 100) / 100 : 0;

  const cancellationsByType: Record<OrderType, number> = {
    dine_in: 0,
    delivery: 0,
    takeaway: 0,
  };
  const reasonMap = new Map<string, { count: number; revenue: number }>();
  let cancelledRevenue = 0;
  for (const c of cancelled) {
    const t = getEffectiveOrderType(c);
    cancellationsByType[t]++;
    cancelledRevenue += c.totalAmount;
    const reason = (c.rejectedReason || 'Cancelled by staff / guest').trim();
    const cur = reasonMap.get(reason) || { count: 0, revenue: 0 };
    cur.count += 1;
    cur.revenue += c.totalAmount;
    reasonMap.set(reason, cur);
  }

  const branchSales = branches.map((b) => {
    const bOrders = orders.filter((o) => (o.branchId || fallbackBranchId) === b.id);
    const bValid = bOrders.filter((o) => o.status !== 'cancelled');
    const bCancelled = bOrders.filter((o) => o.status === 'cancelled');
    let di = 0;
    let dl = 0;
    let tw = 0;
    let charges = 0;
    for (const o of bValid) {
      const t = getEffectiveOrderType(o);
      if (t === 'delivery') {
        dl += o.totalAmount;
        charges += o.deliveryCharge || 0;
      } else if (t === 'takeaway') {
        tw += o.totalAmount;
      } else {
        di += o.totalAmount;
      }
    }
    return {
      branchId: b.id,
      branchName: b.name,
      branchCode: b.branchCode || b.city,
      totalOrders: bValid.length,
      totalRevenue: Math.round((di + dl + tw) * 100) / 100,
      dineInRevenue: Math.round(di * 100) / 100,
      deliveryRevenue: Math.round(dl * 100) / 100,
      takeawayRevenue: Math.round(tw * 100) / 100,
      deliveryCharges: Math.round(charges * 100) / 100,
      cancelledCount: bCancelled.length,
    };
  });

  return {
    dineInRevenue: Math.round(dineInRevenue * 100) / 100,
    deliveryRevenue: Math.round(deliveryRevenue * 100) / 100,
    takeawayRevenue: Math.round(takeawayRevenue * 100) / 100,
    totalRevenue,
    dineInOrders,
    deliveryOrders,
    takeawayOrders,
    totalOrders,
    avgOrderValue,
    avgOrderValueByType: {
      dine_in: dineInOrders > 0 ? Math.round((dineInRevenue / dineInOrders) * 100) / 100 : 0,
      delivery: deliveryOrders > 0 ? Math.round((deliveryRevenue / deliveryOrders) * 100) / 100 : 0,
      takeaway: takeawayOrders > 0 ? Math.round((takeawayRevenue / takeawayOrders) * 100) / 100 : 0,
    },
    totalDeliveryCharges: Math.round(totalDeliveryCharges * 100) / 100,
    freeDeliveriesCount,
    cancelledCount: cancelled.length,
    cancelledRevenue: Math.round(cancelledRevenue * 100) / 100,
    cancellationsByType,
    cancellationsByReason: Array.from(reasonMap.entries())
      .map(([reason, v]) => ({ reason, count: v.count, revenue: Math.round(v.revenue * 100) / 100 }))
      .sort((a, b) => b.count - a.count),
    branchSales,
    ordersByTypeChart: [
      { type: 'Dine-In', orders: dineInOrders, revenue: Math.round(dineInRevenue) },
      { type: 'Delivery', orders: deliveryOrders, revenue: Math.round(deliveryRevenue) },
      { type: 'Takeaway', orders: takeawayOrders, revenue: Math.round(takeawayRevenue) },
    ],
  };
}
