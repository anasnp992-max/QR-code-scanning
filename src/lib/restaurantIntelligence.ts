import type {
  AdvancedState,
  DeliveryStatus,
  KitchenStation,
  MenuProduct,
  OrderItem,
  OrderRecord,
  OrderStatus,
} from '../types.ts';

export const KITCHEN_STATIONS: { key: KitchenStation; label: string; shortLabel: string; capacityHint: number }[] = [
  { key: 'grill', label: 'Grill Station', shortLabel: 'Grill', capacityHint: 6 },
  { key: 'fry', label: 'Fry Station', shortLabel: 'Fry', capacityHint: 8 },
  { key: 'main', label: 'Main Kitchen', shortLabel: 'Main', capacityHint: 10 },
  { key: 'beverage', label: 'Beverage Station', shortLabel: 'Beverage', capacityHint: 12 },
  { key: 'dessert', label: 'Dessert Station', shortLabel: 'Dessert', capacityHint: 6 },
];

export const KITCHEN_STATION_LABEL: Record<KitchenStation, string> = {
  grill: 'Grill Station',
  fry: 'Fry Station',
  main: 'Main Kitchen',
  beverage: 'Beverage Station',
  dessert: 'Dessert Station',
};

export const DELIVERY_STATUS_META: Record<
  DeliveryStatus,
  { label: string; toneClass: string; next?: DeliveryStatus; nextLabel?: string }
> = {
  pending_preparation: {
    label: 'Pending Preparation',
    toneClass: 'text-slate-600',
    next: 'preparing',
    nextLabel: 'Start Kitchen Prep',
  },
  preparing: {
    label: 'Preparing',
    toneClass: 'text-amber-700',
    next: 'ready_for_pickup',
    nextLabel: 'Mark Ready for Pickup',
  },
  ready_for_pickup: {
    label: 'Ready for Pickup',
    toneClass: 'text-emerald-700',
    next: 'assigned',
    nextLabel: 'Assign Driver',
  },
  assigned: {
    label: 'Assigned to Delivery Staff',
    toneClass: 'text-blue-700',
    next: 'picked_up',
    nextLabel: 'Confirm Handover / Picked Up',
  },
  picked_up: {
    label: 'Picked Up',
    toneClass: 'text-sky-700',
    next: 'out_for_delivery',
    nextLabel: 'Out for Delivery',
  },
  out_for_delivery: {
    label: 'Out for Delivery',
    toneClass: 'text-indigo-700',
    next: 'delivered',
    nextLabel: 'Confirm Delivered',
  },
  delivered: {
    label: 'Delivered',
    toneClass: 'text-emerald-800',
  },
  failed: {
    label: 'Delivery Failed',
    toneClass: 'text-red-700',
    next: 'returned_cancelled',
    nextLabel: 'Mark Returned',
  },
  returned_cancelled: {
    label: 'Returned / Cancelled',
    toneClass: 'text-red-800',
  },
};

// Strict state transition matrix for waiter-mediated QR + manual kitchen orders
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ['accepted', 'accepted_by_kitchen', 'preparing', 'on_hold', 'cancelled'],
  waiting_for_waiter: ['accepted_by_waiter', 'cancelled'],
  accepted_by_waiter: ['sent_to_kitchen', 'cancelled'],
  sent_to_kitchen: ['accepted_by_kitchen', 'accepted', 'preparing', 'on_hold', 'cancelled'],
  accepted: ['preparing', 'on_hold', 'partially_ready', 'ready', 'cancelled'],
  accepted_by_kitchen: ['preparing', 'on_hold', 'partially_ready', 'ready', 'cancelled'],
  preparing: ['on_hold', 'partially_ready', 'ready', 'cancelled'],
  on_hold: ['accepted', 'accepted_by_kitchen', 'preparing', 'partially_ready', 'cancelled'],
  partially_ready: ['preparing', 'on_hold', 'ready', 'cancelled'],
  ready: ['collected_by_waiter', 'handed_over', 'served', 'on_hold', 'cancelled'],
  collected_by_waiter: ['served', 'completed'],
  handed_over: ['served', 'completed'],
  served: ['completed'],
  completed: [],
  cancelled: [],
};

export const KITCHEN_VISIBLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'sent_to_kitchen',
  'accepted_by_kitchen',
  'accepted',
  'preparing',
  'on_hold',
  'partially_ready',
  'ready',
  'collected_by_waiter',
  'handed_over',
  'served',
  'completed',
]);

export function isOrderVisibleToKitchen(
  order: Pick<OrderRecord, 'status' | 'source' | 'forwardedToKitchenAt' | 'kitchenTicketId' | 'orderType'>,
): boolean {
  if (order.orderType === 'delivery' || order.orderType === 'takeaway') {
    return order.status !== 'waiting_for_waiter' && order.status !== 'accepted_by_waiter';
  }
  if (order.status === 'waiting_for_waiter' || order.status === 'accepted_by_waiter') {
    return false;
  }
  if (order.source === 'qr' || order.source === 'kiosk') {
    return Boolean(order.forwardedToKitchenAt || order.kitchenTicketId);
  }
  return order.status === 'new' || order.status === 'cancelled' || KITCHEN_VISIBLE_STATUSES.has(order.status);
}

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true;
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export const DELIVERY_TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  pending_preparation: ['preparing', 'returned_cancelled'],
  preparing: ['ready_for_pickup', 'returned_cancelled'],
  ready_for_pickup: ['assigned', 'picked_up', 'returned_cancelled'],
  assigned: ['picked_up', 'failed', 'returned_cancelled'],
  picked_up: ['out_for_delivery', 'delivered', 'failed', 'returned_cancelled'],
  out_for_delivery: ['delivered', 'failed', 'returned_cancelled'],
  delivered: [],
  failed: ['assigned', 'returned_cancelled'],
  returned_cancelled: [],
};

export function canTransitionDeliveryStatus(from: DeliveryStatus, to: DeliveryStatus): boolean {
  if (from === to) return true;
  return DELIVERY_TRANSITIONS[from]?.includes(to) ?? false;
}

export function classifyItemStation(
  item: Pick<OrderItem, 'name' | 'station'>,
  product?: Pick<MenuProduct, 'station' | 'name' | 'description'>,
): KitchenStation {
  if (item.station) return item.station;
  if (product?.station) return product.station;
  const text = `${item.name} ${product?.description || ''}`.toLowerCase();
  if (/\b(juice|cooler|tea|chai|coffee|latte|shake|mojito|soda|water|drink|lassi|smoothie|cola|mocktail)\b/.test(text)) {
    return 'beverage';
  }
  if (/\b(cake|brownie|ice cream|kulfi|gulab|jamun|dessert|halwa|pudding|waffle|pastry|tiramisu|sweet|falooda|kunafa)\b/.test(text)) {
    return 'dessert';
  }
  if (/\b(fries|fry|fried|nugget|pakora|samosa|wings|crispy|tempura|cutlet|rings|chips|popcorn|broast)\b/.test(text)) {
    return 'fry';
  }
  if (/\b(burger|grill|grilled|tikka|kebab|steak|shawarma|bbq|tandoor|alfaham|peri|roast|seekh|skewer|naan|roti)\b/.test(text)) {
    return 'grill';
  }
  return 'main';
}

export function computeParentStatusFromItems(order: OrderRecord): OrderStatus {
  const activeKeys: string[] = [];
  order.items.forEach((item, idx) => {
    const key = `${item.productId}-${idx}`;
    const itemSt = order.itemStatuses?.[key];
    if (!item.cancelled && itemSt !== 'cancelled') {
      activeKeys.push(key);
    }
  });
  if (activeKeys.length === 0) return 'cancelled';
  if (
    order.status === 'on_hold' ||
    order.status === 'waiting_for_waiter' ||
    order.status === 'accepted_by_waiter' ||
    order.status === 'collected_by_waiter' ||
    order.status === 'handed_over' ||
    order.status === 'served' ||
    order.status === 'completed'
  ) {
    return order.status;
  }
  const statuses = activeKeys.map((k) => order.itemStatuses?.[k] || 'pending');
  const readyCount = statuses.filter((s) => s === 'ready').length;
  const prepCount = statuses.filter((s) => s === 'preparing').length;
  if (readyCount === activeKeys.length) return 'ready';
  if (readyCount > 0) return 'partially_ready';
  if (prepCount > 0) return 'preparing';
  if (order.status === 'sent_to_kitchen') return 'sent_to_kitchen';
  if (order.status === 'accepted_by_kitchen') return 'accepted_by_kitchen';
  return order.status === 'new' ? 'new' : 'accepted';
}

export interface KitchenWorkloadSnapshot {
  totalActiveOrders: number;
  pendingItems: number;
  delayedOrders: number;
  stations: {
    station: KitchenStation;
    label: string;
    activeItems: number;
    capacityHint: number;
    utilizationPct: number;
    overloaded: boolean;
  }[];
  bottleneckStation: KitchenStation | null;
  recommendation: string;
}

export function analyzeKitchenWorkload(
  orders: OrderRecord[],
  products: MenuProduct[],
  nowMs: number = Date.now(),
): KitchenWorkloadSnapshot {
  const activeOrders = orders.filter((o) =>
    ['new', 'sent_to_kitchen', 'accepted', 'accepted_by_kitchen', 'preparing', 'on_hold', 'partially_ready'].includes(
      o.status,
    ),
  );
  const stationCounts: Record<KitchenStation, number> = {
    grill: 0,
    fry: 0,
    main: 0,
    beverage: 0,
    dessert: 0,
  };
  let pendingItems = 0;
  let delayedOrders = 0;

  for (const order of activeOrders) {
    if (
      !order.prepPausedAtMs &&
      order.status !== 'on_hold' &&
      ((order.estimatedReadyAt && nowMs > order.estimatedReadyAt) ||
        (order.promisedDeliveryAtMs && nowMs > order.promisedDeliveryAtMs) ||
        (!order.estimatedReadyAt && nowMs - order.createdAtMs > 15 * 60_000))
    ) {
      delayedOrders++;
    }
    order.items.forEach((item, idx) => {
      const key = `${item.productId}-${idx}`;
      const st = order.itemStatuses?.[key];
      if (item.cancelled || st === 'cancelled' || st === 'ready') return;
      pendingItems += item.quantity;
      const product = products.find((p) => p.id === item.productId);
      const station = order.itemStations?.[key] || classifyItemStation(item, product);
      stationCounts[station] += item.quantity;
    });
  }

  const stations = KITCHEN_STATIONS.map((s) => {
    const activeItems = stationCounts[s.key];
    const utilizationPct = Math.min(100, Math.round((activeItems / Math.max(1, s.capacityHint)) * 100));
    return {
      station: s.key,
      label: s.label,
      activeItems,
      capacityHint: s.capacityHint,
      utilizationPct,
      overloaded: utilizationPct >= 85,
    };
  });

  const sorted = [...stations].sort((a, b) => b.utilizationPct - a.utilizationPct);
  const top = sorted[0];
  const bottleneckStation = top && top.activeItems >= 4 && top.utilizationPct >= 75 ? top.station : null;

  const recommendation = bottleneckStation
    ? `${KITCHEN_STATION_LABEL[bottleneckStation]} is at ${top.utilizationPct}% load (${top.activeItems} pending items). Shift prep support or stagger low-priority walk-in tickets.`
    : delayedOrders > 0
      ? `${delayedOrders} order${delayedOrders > 1 ? 's are' : ' is'} running past target time. Prioritize overdue delivery and ready-to-pass items first.`
      : 'All kitchen stations are operating within balanced capacity.';

  return {
    totalActiveOrders: activeOrders.length,
    pendingItems,
    delayedOrders,
    stations,
    bottleneckStation,
    recommendation,
  };
}

export function predictOrderPrepMinutes(
  order: Pick<OrderRecord, 'items' | 'orderType' | 'priority'>,
  allActiveOrders: OrderRecord[],
  products: MenuProduct[],
): { estimatedMinutes: number; breakdown: string } {
  const activeItems = order.items.filter((i) => !i.cancelled);
  if (activeItems.length === 0) return { estimatedMinutes: 5, breakdown: 'No active items' };

  const maxBasePrep = activeItems.reduce((max, item) => {
    const prod = products.find((p) => p.id === item.productId);
    return Math.max(max, prod?.prepMinutes ?? 14);
  }, 10);

  const totalQty = activeItems.reduce((sum, i) => sum + i.quantity, 0);
  const complexityAddon = Math.min(18, Math.max(0, (totalQty - 2) * 2));

  const pendingQueue = allActiveOrders.filter((o) =>
    ['new', 'accepted', 'preparing', 'partially_ready'].includes(o.status),
  ).length;
  const workloadAddon = Math.min(20, Math.floor(pendingQueue / 2) * 3);

  const priorityReduction =
    order.priority === 'urgent' || order.priority === 'rush' ? 3 : 0;

  const estimatedMinutes = Math.max(
    6,
    Math.min(90, maxBasePrep + complexityAddon + workloadAddon - priorityReduction),
  );

  return {
    estimatedMinutes,
    breakdown: `Base ${maxBasePrep}m + complexity ${complexityAddon}m + queue load ${workloadAddon}m${
      priorityReduction ? ` − priority ${priorityReduction}m` : ''
    }`,
  };
}

export interface DeliveryRiskAssessment {
  riskLevel: 'on_track' | 'at_risk' | 'delayed';
  remainingDeadlineMinutes: number | null;
  estimatedPrepRemainingMinutes: number;
  expectedHandoverAtMs: number;
  reason: string;
  correctiveAction: string;
  recommendedPriority: 'normal' | 'high' | 'urgent';
  priorityScore: number;
}

export function assessDeliveryDelayRisk(
  order: OrderRecord,
  allActiveOrders: OrderRecord[],
  products: MenuProduct[],
  nowMs: number = Date.now(),
): DeliveryRiskAssessment {
  const alreadyDone =
    ['ready', 'handed_over', 'served', 'completed', 'cancelled'].includes(order.status) ||
    ['ready_for_pickup', 'assigned', 'picked_up', 'out_for_delivery', 'delivered', 'returned_cancelled'].includes(
      order.deliveryStatus || '',
    );

  const predicted = predictOrderPrepMinutes(order, allActiveOrders, products);
  const estimatedPrepRemainingMinutes = alreadyDone
    ? 0
    : order.estimatedReadyAt
      ? Math.max(1, Math.ceil((order.estimatedReadyAt - nowMs) / 60_000))
      : predicted.estimatedMinutes;

  const expectedHandoverAtMs = nowMs + estimatedPrepRemainingMinutes * 60_000;
  const deadline = order.promisedDeliveryAtMs ?? null;
  const remainingDeadlineMinutes =
    deadline !== null ? Math.round((deadline - nowMs) / 60_000) : null;

  const waitingMins = Math.max(0, Math.round((nowMs - order.createdAtMs) / 60_000));
  let riskLevel: DeliveryRiskAssessment['riskLevel'] = 'on_track';
  let reason = 'On schedule relative to kitchen load.';
  let correctiveAction = 'Maintain normal station queue.';
  let recommendedPriority: DeliveryRiskAssessment['recommendedPriority'] = 'normal';

  if (!alreadyDone) {
    if (remainingDeadlineMinutes !== null) {
      const slack = remainingDeadlineMinutes - estimatedPrepRemainingMinutes;
      if (slack < 0 || remainingDeadlineMinutes <= 0) {
        riskLevel = 'delayed';
        reason =
          remainingDeadlineMinutes <= 0
            ? `Past promised delivery time by ${Math.abs(remainingDeadlineMinutes)} min.`
            : `Estimated prep (${estimatedPrepRemainingMinutes}m) exceeds remaining deadline (${remainingDeadlineMinutes}m).`;
        correctiveAction =
          'Escalate to Urgent, assign dedicated cook to pending station, and prepare rider handover immediately.';
        recommendedPriority = 'urgent';
      } else if (slack <= 8) {
        riskLevel = 'at_risk';
        reason = `Only ${slack} min buffer left before promised delivery deadline.`;
        correctiveAction = 'Elevate to High priority and monitor station bottlenecks.';
        recommendedPriority = 'high';
      }
    } else if (waitingMins >= 22) {
      riskLevel = 'delayed';
      reason = `Order waiting ${waitingMins} min without completion.`;
      correctiveAction = 'Prioritize ticket and confirm missing item status with station lead.';
      recommendedPriority = 'urgent';
    } else if (waitingMins >= 14) {
      riskLevel = 'at_risk';
      reason = `Order approaching 15+ min prep threshold (${waitingMins}m elapsed).`;
      correctiveAction = 'Check station workload and keep delivery rider informed.';
      recommendedPriority = 'high';
    }
  }

  const priorityScore =
    (riskLevel === 'delayed' ? 100 : riskLevel === 'at_risk' ? 60 : 20) +
    waitingMins +
    (order.orderType === 'delivery' ? 25 : 0) +
    (order.priority === 'urgent' || order.priority === 'rush' ? 30 : order.priority === 'high' || order.priority === 'vip' ? 15 : 0);

  return {
    riskLevel,
    remainingDeadlineMinutes,
    estimatedPrepRemainingMinutes,
    expectedHandoverAtMs,
    reason,
    correctiveAction,
    recommendedPriority,
    priorityScore,
  };
}

export interface OrderValidationReport {
  valid: boolean;
  warnings: string[];
  duplicateOrderNumbers: string[];
  unavailableItems: string[];
  missingModifierHints: string[];
  suggestedStations: { itemName: string; station: KitchenStation; label: string }[];
  predictedPrepMinutes: number;
  prepBreakdown: string;
  recommendedPriority: 'normal' | 'high' | 'urgent';
}

export function validateOrderForAnomalies(
  order: OrderRecord,
  existingOrders: OrderRecord[],
  products: MenuProduct[],
): OrderValidationReport {
  const warnings: string[] = [];
  const duplicateOrderNumbers: string[] = [];
  const unavailableItems: string[] = [];
  const missingModifierHints: string[] = [];

  const sig = order.items
    .map((i) => `${i.productId}:${i.quantity}`)
    .sort()
    .join('|');

  for (const other of existingOrders) {
    if (other.id === order.id || other.status === 'cancelled') continue;
    const otherSig = other.items
      .map((i) => `${i.productId}:${i.quantity}`)
      .sort()
      .join('|');
    const closeInTime = Math.abs(other.createdAtMs - order.createdAtMs) <= 10 * 60_000;
    const sameParty =
      other.customerName.toLowerCase() === order.customerName.toLowerCase() &&
      other.tableNumber === order.tableNumber;
    if (closeInTime && sameParty && otherSig === sig) {
      duplicateOrderNumbers.push(other.orderNumber);
    }
  }

  if (duplicateOrderNumbers.length > 0) {
    warnings.push(`Possible duplicate of ${duplicateOrderNumbers.join(', ')} placed within 10 minutes.`);
  }

  const suggestedStations = order.items.map((item) => {
    const product = products.find((p) => p.id === item.productId);
    if (product && !product.available) {
      unavailableItems.push(item.name);
      warnings.push(`${item.name} is currently marked unavailable in the menu.`);
    }
    if (product && product.variants.length > 0 && !item.variantName) {
      missingModifierHints.push(`${item.name} has variants available — verify guest selection.`);
    }
    const station = classifyItemStation(item, product);
    return { itemName: item.name, station, label: KITCHEN_STATION_LABEL[station] };
  });

  if (order.totalAmount <= 0) {
    warnings.push('Order total is zero — verify pricing rules before kitchen confirmation.');
  }

  const predicted = predictOrderPrepMinutes(order, existingOrders, products);
  const risk = assessDeliveryDelayRisk(order, existingOrders, products);

  return {
    valid: unavailableItems.length === 0 && duplicateOrderNumbers.length === 0 && order.totalAmount > 0,
    warnings,
    duplicateOrderNumbers,
    unavailableItems,
    missingModifierHints,
    suggestedStations,
    predictedPrepMinutes: predicted.estimatedMinutes,
    prepBreakdown: predicted.breakdown,
    recommendedPriority: risk.recommendedPriority,
  };
}

export interface InventoryForecastReport {
  generatedAt: string;
  lowStockAlerts: {
    ingredientId: string;
    name: string;
    stockQty: number;
    unit: string;
    daysLeft: number;
    suggestedOrderQty: number;
    estimatedCost: number;
    supplierId: string;
    urgency: 'critical' | 'warning';
  }[];
  expiryAlerts: {
    ingredientId: string;
    name: string;
    expiryDate: string;
    daysUntilExpiry: number;
  }[];
  totalWasteLoss: number;
  topWasteReasons: { reason: string; loss: number }[];
  recipeDemandNote: string;
  requiresHumanApproval: true;
}

export function analyzeInventoryForecast(
  advanced: AdvancedState,
  orders: OrderRecord[],
  branchId: string = 'all',
): InventoryForecastReport {
  const ingredients =
    branchId === 'all'
      ? advanced.ingredients
      : advanced.ingredients.filter((i) => (i.branchId || 'br-bandra') === branchId);

  const wasteLogs =
    branchId === 'all'
      ? advanced.wasteLogs
      : advanced.wasteLogs.filter((w) => (w.branchId || 'br-bandra') === branchId);

  // Calculate recipe-driven consumption from recent orders
  const recipeUsage: Record<string, number> = {};
  for (const order of orders) {
    if (order.status === 'cancelled') continue;
    for (const item of order.items) {
      if (item.cancelled) continue;
      for (const r of advanced.recipes) {
        if (r.productId === item.productId) {
          recipeUsage[r.ingredientId] = (recipeUsage[r.ingredientId] || 0) + r.qtyPerServing * item.quantity;
        }
      }
    }
  }

  const lowStockAlerts: InventoryForecastReport['lowStockAlerts'] = [];
  const expiryAlerts: InventoryForecastReport['expiryAlerts'] = [];
  const now = Date.now();

  for (const ing of ingredients) {
    const observedDaily = Math.max(ing.avgDailyUsage, recipeUsage[ing.id] || 0);
    const daysLeft = Number((ing.stockQty / Math.max(0.1, observedDaily)).toFixed(1));
    if (ing.stockQty <= ing.reorderLevel || daysLeft <= 4) {
      const targetQty = Math.max(5, Math.ceil(observedDaily * 7 - ing.stockQty));
      lowStockAlerts.push({
        ingredientId: ing.id,
        name: ing.name,
        stockQty: ing.stockQty,
        unit: ing.unit,
        daysLeft,
        suggestedOrderQty: targetQty,
        estimatedCost: Math.round(targetQty * ing.unitCost),
        supplierId: ing.supplierId,
        urgency: daysLeft <= 2 || ing.stockQty <= ing.reorderLevel * 0.5 ? 'critical' : 'warning',
      });
    }
    const daysUntilExpiry = Math.ceil((new Date(ing.expiryDate).getTime() - now) / 86_400_000);
    if (Number.isFinite(daysUntilExpiry) && daysUntilExpiry <= 7) {
      expiryAlerts.push({
        ingredientId: ing.id,
        name: ing.name,
        expiryDate: ing.expiryDate,
        daysUntilExpiry,
      });
    }
  }

  const wasteByReason: Record<string, number> = {};
  let totalWasteLoss = 0;
  for (const w of wasteLogs) {
    totalWasteLoss += w.estimatedLoss;
    wasteByReason[w.reason] = (wasteByReason[w.reason] || 0) + w.estimatedLoss;
  }

  return {
    generatedAt: new Date().toISOString(),
    lowStockAlerts: lowStockAlerts.sort((a, b) => a.daysLeft - b.daysLeft),
    expiryAlerts: expiryAlerts.sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry),
    totalWasteLoss: Math.round(totalWasteLoss),
    topWasteReasons: Object.entries(wasteByReason)
      .map(([reason, loss]) => ({ reason, loss: Math.round(loss) }))
      .sort((a, b) => b.loss - a.loss),
    recipeDemandNote:
      Object.keys(recipeUsage).length > 0
        ? `Forecast blends historical daily usage with ${Object.keys(recipeUsage).length} recipe-linked ingredients from live orders.`
        : 'Forecast uses historical daily usage averages (no recipe lines matched live orders yet).',
    requiresHumanApproval: true,
  };
}

export interface ExecutiveManagerBrief {
  reportingPeriod: string;
  dataSource: string;
  confidence: 'High' | 'Medium';
  summary: string;
  metrics: {
    totalSales: number;
    orderCount: number;
    avgOrderValue: number;
    delayedCount: number;
    activeKitchenTickets: number;
    lowStockCount: number;
    wasteLoss: number;
    atRiskCustomers: number;
  };
  topDishes: { name: string; qty: number; revenue: number }[];
  lowDishes: { name: string; qty: number }[];
  kitchen: KitchenWorkloadSnapshot;
  riskAlerts: string[];
  recommendedActions: string[];
}

export function buildExecutiveBrief(
  orders: OrderRecord[],
  products: MenuProduct[],
  advanced: AdvancedState,
  branchId: string = 'all',
): ExecutiveManagerBrief {
  const validOrders = orders.filter((o) => o.status !== 'cancelled');
  const totalSales = Math.round(validOrders.reduce((s, o) => s + o.totalAmount, 0));
  const orderCount = validOrders.length;
  const avgOrderValue = orderCount > 0 ? Math.round(totalSales / orderCount) : 0;

  const dishStats: Record<string, { qty: number; revenue: number }> = {};
  for (const o of validOrders) {
    for (const i of o.items) {
      if (i.cancelled) continue;
      if (!dishStats[i.name]) dishStats[i.name] = { qty: 0, revenue: 0 };
      dishStats[i.name].qty += i.quantity;
      dishStats[i.name].revenue += i.unitPrice * i.quantity;
    }
  }
  const ranked = Object.entries(dishStats)
    .map(([name, d]) => ({ name, qty: d.qty, revenue: Math.round(d.revenue) }))
    .sort((a, b) => b.revenue - a.revenue);

  const lowDishes = products
    .filter((p) => p.available)
    .map((p) => ({ name: p.name, qty: dishStats[p.name]?.qty || 0 }))
    .sort((a, b) => a.qty - b.qty)
    .slice(0, 5);

  const kitchen = analyzeKitchenWorkload(orders, products);
  const inv = analyzeInventoryForecast(advanced, orders, branchId);
  const atRiskCustomers = advanced.customers.filter((c) => c.segment === 'At-Risk' || c.churnRiskScore >= 60).length;

  const riskAlerts: string[] = [];
  if (kitchen.delayedOrders > 0) {
    riskAlerts.push(`${kitchen.delayedOrders} active order(s) are overdue or at risk of missing deadlines.`);
  }
  if (kitchen.bottleneckStation) {
    riskAlerts.push(`${KITCHEN_STATION_LABEL[kitchen.bottleneckStation]} is overloaded — balance prep capacity.`);
  }
  if (inv.lowStockAlerts.length > 0) {
    riskAlerts.push(
      `${inv.lowStockAlerts.length} ingredient(s) need reorder review (${inv.lowStockAlerts
        .slice(0, 2)
        .map((a) => `${a.name}: ${a.daysLeft}d`)
        .join(', ')}).`,
    );
  }
  if (inv.expiryAlerts.length > 0) {
    riskAlerts.push(`${inv.expiryAlerts.length} ingredient batch(es) expire within 7 days.`);
  }
  if (atRiskCustomers > 0) {
    riskAlerts.push(`${atRiskCustomers} customer profile(s) show elevated churn risk.`);
  }

  const recommendedActions: string[] = [];
  if (kitchen.delayedOrders > 0) {
    recommendedActions.push('Review Delayed & Delivery Deadline tabs inside Kitchen Display and re-prioritize overdue tickets.');
  }
  if (inv.lowStockAlerts.length > 0) {
    recommendedActions.push('Open Inventory & Supply to review AI-suggested draft purchase orders (human approval required).');
  }
  if (ranked[0]) {
    recommendedActions.push(`Promote combo pairings around top earner "${ranked[0].name}" to lift average order value.`);
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push('All operational metrics are nominal. Keep tracking peak-hour station balance.');
  }

  return {
    reportingPeriod: 'Current active workspace records',
    dataSource: 'Live Orders, Menu, Kitchen Queue, Inventory & CRM',
    confidence: orderCount >= 5 ? 'High' : 'Medium',
    summary: `Across ${orderCount} active/completed orders, total sales are ${totalSales.toLocaleString()} (AOV ${avgOrderValue.toLocaleString()}). ${kitchen.totalActiveOrders} kitchen tickets active, ${kitchen.delayedOrders} delayed, and ${inv.lowStockAlerts.length} low-stock alerts requiring review.`,
    metrics: {
      totalSales,
      orderCount,
      avgOrderValue,
      delayedCount: kitchen.delayedOrders,
      activeKitchenTickets: kitchen.totalActiveOrders,
      lowStockCount: inv.lowStockAlerts.length,
      wasteLoss: inv.totalWasteLoss,
      atRiskCustomers,
    },
    topDishes: ranked.slice(0, 5),
    lowDishes,
    kitchen,
    riskAlerts,
    recommendedActions,
  };
}

// Offline multilingual customer menu Q&A (EN / ML / AR cues) — never fabricates unverified allergens or stock
export function matchCustomerMenuQuery(params: {
  query: string;
  language: 'en' | 'ml' | 'ar';
  vegOnly: boolean;
  products: MenuProduct[];
  trackedOrder?: OrderRecord | null;
}): {
  answer: string;
  matchedProducts: MenuProduct[];
  comboSuggestion: MenuProduct[];
  note: string;
} {
  const q = params.query.trim().toLowerCase();
  const available = params.products.filter((p) => p.available && (!params.vegOnly || p.isVeg));

  if (/(status|where|track|eta|ready|how long|എവിടെ|സമയം|حالة|طلب)/.test(q) && params.trackedOrder) {
    const o = params.trackedOrder;
    const statusLabel = o.status.replace('_', ' ');
    const eta = o.estimatedPrepMinutes ? ` Estimated prep: ${o.estimatedPrepMinutes} min.` : '';
    const replyByLang = {
      en: `Order ${o.orderNumber} is currently "${statusLabel}".${eta}`,
      ml: `ഓർഡർ ${o.orderNumber} ഇപ്പോൾ "${statusLabel}" നിലയിലാണ്.${eta}`,
      ar: `الطلب ${o.orderNumber} حالياً في حالة "${statusLabel}".${eta}`,
    };
    return {
      answer: replyByLang[params.language],
      matchedProducts: [],
      comboSuggestion: [],
      note: 'Grounded in your live order record.',
    };
  }

  if (/(allergen|allergy|nut|dairy|gluten|milk|peanut|egg|അലർജി|حساسية)/.test(q)) {
    const queryWords = q.split(/[\s,?.!]+/).filter((w) => w.length >= 4 && !['allergen', 'allergens', 'allergy', 'does', 'have', 'with', 'contains', 'contain', 'about', 'what', 'this'].includes(w));
    const explicitlyMentioned = available.filter((p) => {
      const pName = p.name.toLowerCase();
      return q.includes(pName) || queryWords.some((w) => pName.includes(w));
    });
    const candidatePool = explicitlyMentioned.length > 0 ? explicitlyMentioned : available;
    const verified = candidatePool.filter(
      (p) => (p.allergens && p.allergens.length > 0) || (p.ingredients && p.ingredients.length > 0),
    );
    if (verified.length === 0) {
      const msg = {
        en: 'Verified allergen and ingredient labels are not attached to these menu items yet. Please confirm directly with your waiter before ordering.',
        ml: 'ഈ വിഭവങ്ങളുടെ സ്ഥിരീകരിച്ച അലർജി വിവരങ്ങൾ മെനുവിൽ ഇപ്പോൾ ഇല്ല. ഓർഡർ ചെയ്യുന്നതിന് മുമ്പ് വെയിറ്ററോട് ഉറപ്പാക്കുക.',
        ar: 'بيانات الحساسية والمكونات الموثقة غير متوفرة حالياً لهذه الأصناف. يرجى التأكد مباشرة من النادل قبل الطلب.',
      };
      return {
        answer: msg[params.language],
        matchedProducts: [],
        comboSuggestion: [],
        note: 'Safety policy: unverified allergen claims are never fabricated.',
      };
    }
    return {
      answer: verified
        .slice(0, 3)
        .map(
          (p) =>
            `${p.name}: Ingredients (${(p.ingredients || []).join(', ') || 'Not listed'}) · Allergens (${(p.allergens || []).join(', ') || 'None listed'})`,
        )
        .join(' | '),
      matchedProducts: verified.slice(0, 3),
      comboSuggestion: [],
      note: 'Verified menu metadata only.',
    };
  }

  const wantsVeg =
    /(?:^|[\s,?.!])(veg|vegetarian|meatless)(?:$|[\s,?.!])/.test(q) ||
    /(വെജ്|സസ്യാഹാരം|نباتي)/.test(q);
  const wantsNonVeg = /(non-veg|non veg|chicken|mutton|fish|beef|prawn|egg|ചിക്കൻ|മട്ടൺ|دجاج|لحم)/.test(q);
  const wantsDrink = /(drink|juice|tea|coffee|cooler|soda|shake|ജ്യൂസ്|ചായ|عصير|مشروب)/.test(q);
  const wantsCombo = /(combo|pair|meal|with|side|കോംബോ|وجبة|كومبو)/.test(q);

  const tokens = q.split(/[\s,?.!]+/).filter((t) => t.length >= 3);
  let matches = available.filter((p) => {
    const hay = `${p.name} ${p.description || ''} ${(p.ingredients || []).join(' ')}`.toLowerCase();
    if (wantsVeg && !p.isVeg) return false;
    if (wantsNonVeg && p.isVeg) return false;
    if (wantsDrink && classifyItemStation({ name: p.name }, p) !== 'beverage') return false;
    return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
  });

  if (matches.length === 0) {
    matches = available
      .filter((p) => (wantsVeg ? p.isVeg : wantsNonVeg ? !p.isVeg : true))
      .slice(0, 3);
  }

  const drinks = available.filter((p) => classifyItemStation({ name: p.name }, p) === 'beverage');
  const friesOrSides = available.filter((p) => classifyItemStation({ name: p.name }, p) === 'fry');
  const comboSuggestion = wantsCombo || matches.length > 0
    ? [...friesOrSides.slice(0, 1), ...drinks.slice(0, 1)].filter(
        (c) => !matches.slice(0, 3).some((m) => m.id === c.id),
      )
    : [];

  const introByLang = {
    en:
      matches.length > 0
        ? `Here are ${Math.min(3, matches.length)} available matches from the live menu.`
        : 'No exact dish match found right now. Try searching by dish name, spice level, or veg preference.',
    ml:
      matches.length > 0
        ? `ലൈവ് മെനുവിൽ നിന്ന് ${Math.min(3, matches.length)} വിഭവങ്ങൾ കണ്ടെത്തി.`
        : 'കൃത്യമായ വിഭവം കണ്ടെത്തിയില്ല. പേര് അല്ലെങ്കിൽ വെജ്/നോൺ-വെജ് ഉപയോഗിച്ച് തിരയുക.',
    ar:
      matches.length > 0
        ? `إليك ${Math.min(3, matches.length)} أصناف متوفرة من القائمة الحالية.`
        : 'لم يتم العثور على مطابقة دقيقة. جرّب البحث باسم الطبق أو التفضيل النباتي.',
  };

  return {
    answer: introByLang[params.language],
    matchedProducts: matches.slice(0, 3),
    comboSuggestion: comboSuggestion.slice(0, 2),
    note: 'Matched directly against live menu availability.',
  };
}
