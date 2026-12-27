export type CurrencyCode = 'INR' | 'AED' | 'SAR' | 'USD';

export type UserRole =
  | 'admin'
  | 'owner'
  | 'manager'
  | 'cashier'
  | 'waiter'
  | 'kitchen'
  | 'customer';

export type OrderStatus =
  | 'new'
  | 'waiting_for_waiter'
  | 'accepted_by_waiter'
  | 'sent_to_kitchen'
  | 'accepted'
  | 'accepted_by_kitchen'
  | 'preparing'
  | 'on_hold'
  | 'partially_ready'
  | 'ready'
  | 'collected_by_waiter'
  | 'handed_over'
  | 'served'
  | 'completed'
  | 'cancelled';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';

export type KitchenStation = 'grill' | 'fry' | 'main' | 'beverage' | 'dessert';

export type DeliveryStatus =
  | 'pending_preparation'
  | 'preparing'
  | 'ready_for_pickup'
  | 'assigned'
  | 'picked_up'
  | 'out_for_delivery'
  | 'delivered'
  | 'failed'
  | 'returned_cancelled';

export type TakeawayStatus =
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready_for_pickup'
  | 'picked_up'
  | 'completed'
  | 'cancelled';

export type PaymentMethodKey =
  | 'cash'
  | 'card'
  | 'online'
  | 'cod'
  | 'cop'
  | 'upi'
  | 'apple_pay'
  | 'mada'
  | 'stc_pay'
  | 'tap'
  | 'hyperpay'
  | 'paytabs'
  | 'tabby'
  | 'tamara';

export interface SavedAddress {
  id: string;
  label: string;
  addressLine: string;
  landmark?: string;
  city?: string;
  lat?: number;
  lng?: number;
  instructions?: string;
  isDefault?: boolean;
}

export interface BranchFulfillmentConfig {
  deliveryEnabled?: boolean;
  takeawayEnabled?: boolean;
  deliveryCharge?: number;
  freeDeliveryThreshold?: number;
  deliveryRadiusKm?: number;
  minDeliveryOrderAmount?: number;
  estimatedDeliveryMinutes?: number;
  pickupPrepMinutes?: number;
  pickupTimeSlots?: string[];
  lat?: number;
  lng?: number;
}

export interface FulfillmentSettings {
  deliveryEnabled: boolean;
  takeawayEnabled: boolean;
  deliveryCharge: number;
  freeDeliveryThreshold: number;
  deliveryRadiusKm: number;
  minDeliveryOrderAmount: number;
  estimatedDeliveryMinutes: number;
  pickupPrepMinutes: number;
  pickupTimeSlots: string[];
  paymentMethods: Record<PaymentMethodKey, boolean>;
  branchOverrides: Record<string, BranchFulfillmentConfig>;
}

export interface PriorityChangeEntry {
  at: string;
  by: string;
  previousPriority: NonNullable<OrderRecord['priority']>;
  newPriority: NonNullable<OrderRecord['priority']>;
  reason: string;
}

export type PaymentStatus = 'unpaid' | 'partial' | 'paid' | 'refunded';
export type PaymentGateway = 'razorpay' | 'stripe' | 'cash' | 'upi';
export type TableStatus = 'available' | 'occupied' | 'reserved';
export type RestaurantStatus = 'pending' | 'active' | 'suspended';

export interface ProductVariant {
  id: string;
  name: string;
  priceDelta: number;
}

export interface ProductAddon {
  id: string;
  name: string;
  price: number;
}

export interface Restaurant {
  restaurantId: string;
  ownerId: string;
  name: string;
  slug: string;
  city: string;
  country: string;
  currency: CurrencyCode;
  taxLabel?: string;
  taxRate: number;
  gstin?: string;
  cuisine?: string;
  address?: string;
  businessPhone?: string;
  status: RestaurantStatus;
  heroImage?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Branch {
  id: string;
  restaurantId: string;
  name: string;
  branchCode?: string;
  city: string;
  address?: string;
  phone?: string;
  managerName?: string;
  taxRate?: number;
  openingHours?: string;
  isActive: boolean;
  deliveryEnabled?: boolean;
  takeawayEnabled?: boolean;
  lat?: number;
  lng?: number;
  createdAt?: unknown;
}

export interface StaffMember {
  id: string;
  restaurantId: string;
  userId: string;
  name: string;
  email?: string;
  role: Exclude<UserRole, 'admin' | 'customer'>;
  assignedTables: string[];
  active: boolean;
  createdAt?: unknown;
}

export interface RestaurantTable {
  id: string;
  restaurantId: string;
  branchId?: string;
  tableNumber: string;
  label: string;
  capacity: number;
  section: string;
  status: TableStatus;
  qrToken?: string;
  qrActive: boolean;
  assignedWaiterName?: string;
  mergedWith?: string;
  activeOrderId?: string;
  activeSessionId?: string;
  activeSessionCode?: string;
  runningTotal?: number;
  paidTotal?: number;
  remainingBalance?: number;
  roundCount?: number;
  updatedAt?: unknown;
}

export interface MenuCategory {
  id: string;
  restaurantId: string;
  name: string;
  slug: string;
  sortOrder: number;
  active: boolean;
}

export interface MenuProduct {
  id: string;
  restaurantId: string;
  categoryId: string;
  name: string;
  description?: string;
  ingredients?: string[];
  allergens?: string[];
  station?: KitchenStation;
  price: number;
  discountPrice?: number;
  isVeg: boolean;
  available: boolean;
  branchAvailability?: Record<string, boolean>;
  branchPrices?: Record<string, number>;
  prepMinutes: number;
  imageUrl?: string;
  spiceLevel?: 'mild' | 'medium' | 'spicy' | 'none';
  variants: ProductVariant[];
  addons: ProductAddon[];
  sortOrder: number;
  updatedAt?: unknown;
}

export interface OrderItem {
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  isVeg: boolean;
  variantName?: string;
  addonNames?: string[];
  note?: string;
  station?: KitchenStation;
  cancelled?: boolean;
  cancelledReason?: string;
}

export interface OrderStatusEntry {
  status: OrderStatus;
  at: string;
  by: string;
  userId?: string;
}

export interface OrderRecord {
  id: string;
  restaurantId: string;
  branchId?: string;
  orderNumber: string;
  orderType?: OrderType;
  tableId: string;
  tableNumber: string;
  customerId: string;
  customerName: string;
  customerPhone?: string;
  customerCountryCode?: string;
  customerWhatsapp?: string;
  customerEmail?: string;
  whatsappUpdatesConsent?: boolean;
  whatsappConsentAt?: string;
  whatsappMarketingConsent?: boolean;
  whatsappMarketingConsentAt?: string;
  whatsappConsentVersion?: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  items: OrderItem[];
  subtotal: number;
  taxAmount: number;
  discountAmount?: number;
  totalAmount: number;
  paidAmount: number;
  cookingNotes?: string;
  source: 'qr' | 'waiter' | 'pos' | 'kiosk' | 'kitchen_manual';
  priority?: 'normal' | 'high' | 'urgent' | 'rush' | 'vip' | 'scheduled';
  priorityHistory?: PriorityChangeEntry[];
  scheduledFor?: string;
  groupParticipants?: string[];
  supplierStatus?: 'pending' | 'received' | 'dispatched';
  supplierNotifiedAt?: string;
  waiterNotifiedAt?: string;
  estimatedPrepMinutes?: number;
  estimatedReadyAt?: number;
  prepStartedAtMs?: number;
  prepPausedAtMs?: number;
  pausedAccumulatedMs?: number;
  holdReason?: string;
  previousStatusBeforeHold?: OrderStatus;
  assignedStation?: KitchenStation;
  assignedStaffName?: string;
  promisedDeliveryAtMs?: number;
  deliveryStatus?: DeliveryStatus;
  deliveryAddress?: string;
  deliveryLandmark?: string;
  deliveryLat?: number;
  deliveryLng?: number;
  deliveryDistanceKm?: number;
  deliveryInstructions?: string;
  deliveryCharge?: number;
  deliveryFeeWaived?: boolean;
  assignedDriver?: string;
  deliveryDriverPhone?: string;
  takeawayStatus?: TakeawayStatus;
  pickupType?: 'asap' | 'scheduled';
  pickupSlot?: string;
  pickupInstructions?: string;
  pickupPin?: string;
  pickupQrPayload?: string;
  pickupVerifiedAt?: string;
  pickupVerifiedBy?: string;
  paymentGatewaySelected?: PaymentMethodKey;
  actualHandoverAtMs?: number;
  pickedUpAtMs?: number;
  deliveredAtMs?: number;
  deliveryFailureReason?: string;
  delayReason?: string;
  delayEscalated?: boolean;
  servedAtMs?: number;
  completedAtMs?: number;
  approvedAt?: string;
  approvedBy?: string;
  waiterAcknowledgedAt?: string;
  waiterAcknowledgedBy?: string;
  // Waiter-mediated QR workflow metadata
  assignedWaiterId?: string;
  assignedWaiterName?: string;
  acceptedByWaiterId?: string;
  acceptedByWaiterName?: string;
  acceptedByWaiterAt?: string;
  forwardedByWaiterId?: string;
  forwardedByWaiterName?: string;
  forwardedToKitchenAt?: string;
  kitchenTicketId?: string;
  acceptedByKitchenId?: string;
  acceptedByKitchenName?: string;
  acceptedByKitchenAt?: string;
  collectedByWaiterId?: string;
  collectedByWaiterName?: string;
  collectedByWaiterAt?: string;
  servedByWaiterId?: string;
  servedByWaiterName?: string;
  rejectedReason?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  itemStatuses?: Record<string, 'pending' | 'preparing' | 'ready' | 'cancelled'>;
  itemStations?: Record<string, KitchenStation>;
  couponCode?: string;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountAmount?: number;
  customerNotifiedAt?: string;
  tableSessionId?: string;
  sessionCode?: string;
  roundNumber?: number;
  roundId?: string;
  statusHistory: OrderStatusEntry[];
  createdAtMs: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type RealtimeEventType =
  | 'ORDER_CREATED'
  | 'ORDER_ACCEPTED'
  | 'PREPARATION_STARTED'
  | 'PREPARATION_TIME_UPDATED'
  | 'ORDER_DELAYED'
  | 'FOOD_READY'
  | 'WAITER_ACKNOWLEDGED'
  | 'ORDER_SERVED'
  | 'BILL_REQUESTED'
  | 'PAYMENT_COMPLETED'
  | 'PARTIAL_PAYMENT_COMPLETED'
  | 'WAITER_CALLED'
  | 'SESSION_OPENED'
  | 'ROUND_ORDERED'
  | 'ROUND_STATUS_UPDATED'
  | 'SESSION_CLOSED';

export interface AppNotification {
  id: string;
  restaurantId: string;
  eventType: RealtimeEventType;
  targetRole: 'all' | 'customer' | 'waiter' | 'kitchen' | 'admin';
  orderId?: string;
  orderNumber?: string;
  tableNumber?: string;
  title: string;
  message: string;
  dedupeKey: string;
  acknowledged: boolean;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
  createdAtMs: number;
}

export interface PaymentRecord {
  id: string;
  restaurantId: string;
  orderId: string;
  orderNumber: string;
  amount: number;
  currency: CurrencyCode;
  gateway: PaymentGateway;
  method: string;
  status: 'pending' | 'verified' | 'failed' | 'refunded';
  gatewayRef: string;
  verifiedBy?: string;
  invoiceNumber?: string;
  createdAtMs: number;
  createdAt?: unknown;
}

export interface InvoiceRecord {
  id: string;
  restaurantId: string;
  orderId: string;
  invoiceNumber: string;
  tableNumber: string;
  customerName?: string;
  subtotal: number;
  cgstAmount: number;
  sgstAmount: number;
  taxRate: number;
  totalAmount: number;
  currency: CurrencyCode;
  paymentStatus: PaymentStatus;
  issuedAtMs: number;
  issuedAt?: unknown;
}

export interface ServiceRequestRecord {
  id: string;
  restaurantId: string;
  tableId: string;
  tableNumber: string;
  type: 'call_waiter' | 'water' | 'bill' | 'cutlery' | 'issue';
  note?: string;
  status: 'open' | 'acknowledged' | 'resolved';
  createdBy: string;
  createdAtMs: number;
  createdAt?: unknown;
}

export interface ReservationRecord {
  id: string;
  restaurantId: string;
  tableId: string;
  guestName: string;
  guestCount: number;
  reservedFor: string;
  status: 'confirmed' | 'seated' | 'cancelled';
  notes?: string;
  createdAt?: unknown;
}

export interface AuditLogRecord {
  id: string;
  restaurantId: string;
  actorUid: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAtMs: number;
  createdAt?: unknown;
}

export interface CartItem {
  key: string;
  product: MenuProduct;
  quantity: number;
  selectedVariant?: ProductVariant;
  selectedAddons: ProductAddon[];
  note: string;
  unitPrice: number;
}

export interface GroupCartEntry {
  id: string;
  participantName: string;
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  isVeg: boolean;
  note?: string;
  addedAtMs: number;
}

// ---------- Inventory, Recipes & Supply Chain ----------
export interface Supplier {
  id: string;
  name: string;
  category: string;
  contactName: string;
  phone: string;
  email: string;
  leadTimeDays: number;
  rating: number;
  branchesServed: string[];
}

export interface Ingredient {
  id: string;
  restaurantId: string;
  branchId?: string;
  name: string;
  unit: 'kg' | 'L' | 'pcs' | 'g';
  stockQty: number;
  reorderLevel: number;
  avgDailyUsage: number;
  unitCost: number;
  supplierId: string;
  batchCode: string;
  expiryDate: string; // YYYY-MM-DD
}

export interface RecipeLine {
  productId: string;
  ingredientId: string;
  qtyPerServing: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  restaurantId: string;
  supplierId: string;
  supplierName: string;
  items: { ingredientId: string; name: string; qty: number; unit: string; unitCost: number }[];
  totalCost: number;
  status: 'draft' | 'sent' | 'received';
  autoGenerated: boolean;
  createdAt: string;
}

export interface StockTransfer {
  id: string;
  fromRestaurantId: string;
  toRestaurantId: string;
  ingredientName: string;
  qty: number;
  unit: string;
  status: 'in_transit' | 'completed';
  createdAt: string;
}

export interface WasteLog {
  id: string;
  restaurantId: string;
  branchId?: string;
  ingredientId: string;
  ingredientName: string;
  qty: number;
  unit: string;
  estimatedLoss: number;
  reason: 'Expired' | 'Over-prep' | 'Spoilage' | 'Spill';
  loggedAt: string;
}

// ---------- CRM, Loyalty & Reviews ----------
export interface CustomerProfile {
  id: string;
  name: string;
  phone: string;
  email: string;
  segment: 'VIP' | 'Regular' | 'At-Risk' | 'New';
  tier: 'Bronze' | 'Silver' | 'Gold' | 'Platinum';
  lifetimeValue: number;
  walletBalance: number;
  loyaltyPoints: number;
  visitsCount: number;
  lastVisitDaysAgo: number;
  churnRiskScore: number; // 0-100
  birthday?: string; // MM-DD
  anniversary?: string; // MM-DD
  favoriteDishes: string[];
  referralCode: string;
  referralsCount: number;
}

export interface CustomerReview {
  id: string;
  customerName: string;
  rating: number;
  comment: string;
  source: 'QR Menu' | 'Google' | 'WhatsApp';
  createdAt: string;
}

// ---------- Staff Scheduling, Attendance & Operations ----------
export interface StaffShift {
  id: string;
  staffName: string;
  role: 'Chef' | 'Waiter' | 'Cashier' | 'Manager' | 'Supplier';
  branchId: string;
  day: string;
  slot: 'Morning (08-16)' | 'Evening (16-00)' | 'Full (10-22)';
  autoAssigned: boolean;
}

export interface AttendanceRecord {
  id: string;
  staffName: string;
  role: string;
  status: 'present' | 'late' | 'off_duty';
  checkInTime: string;
  ordersHandled: number;
  commissionEarned: number;
  avgServeMinutes: number;
}

export interface StaffTask {
  id: string;
  title: string;
  assignee: string;
  priority: 'high' | 'medium' | 'low';
  dueLabel: string;
  done: boolean;
  automated?: boolean;
}

// ---------- Split / Multi-Method Settlements & Reconciliation ----------
export interface SettlementLeg {
  payerName: string;
  method:
    | 'upi'
    | 'card'
    | 'cash'
    | 'online'
    | 'cod'
    | 'cop'
    | 'wallet'
    | 'loyalty'
    | 'apple_pay'
    | 'mada'
    | 'stc_pay'
    | 'tap'
    | 'hyperpay'
    | 'paytabs'
    | 'tabby'
    | 'tamara';
  amount: number;
}

export interface SettlementRecord {
  id: string;
  receiptRef: string;
  restaurantId: string;
  orderId: string;
  orderNumber: string;
  billTotal: number;
  loyaltyDiscount: number;
  loyaltyPointsUsed: number;
  tipAmount: number;
  dueAmount: number;
  collected: number;
  remainingBalance: number;
  settlementStatus: 'settled' | 'partial' | 'unpaid';
  reconciled: boolean;
  legs: SettlementLeg[];
  settledAt: string;
}

// ---------- Multi-Branch Pricing, Expenses & Automation ----------
export interface ExpenseEntry {
  id: string;
  restaurantId: string;
  category: 'Rent' | 'Utilities' | 'Staff Payroll' | 'Marketing' | 'Maintenance';
  amount: number;
  month: string;
}

export interface AutomationRule {
  id: string;
  key:
    | 'daily_report'
    | 'low_stock'
    | 'customer_followup'
    | 'promo_campaign'
    | 'feedback_request'
    | 'branch_transfer_sync'
    | 'service_escalation';
  title: string;
  description: string;
  channel: 'WhatsApp' | 'Email' | 'In-App' | 'SMS';
  schedule: string;
  enabled: boolean;
  lastRunAt?: string;
}

export interface AutomationEvent {
  id: string;
  ruleTitle: string;
  channel: string;
  summary: string;
  createdAt: string;
}

export interface AdvancedState {
  suppliers: Supplier[];
  ingredients: Ingredient[];
  recipes: RecipeLine[];
  purchaseOrders: PurchaseOrder[];
  stockTransfers: StockTransfer[];
  wasteLogs: WasteLog[];
  customers: CustomerProfile[];
  reviews: CustomerReview[];
  shifts: StaffShift[];
  attendance: AttendanceRecord[];
  tasks: StaffTask[];
  settlements: SettlementRecord[];
  expenses: ExpenseEntry[];
  branchPriceOverrides: Record<string, Record<string, number>>; // restaurantId -> productId -> price
  franchiseRoyaltyPct: Record<string, number>; // restaurantId -> %
  automationRules: AutomationRule[];
  automationEvents: AutomationEvent[];
}

// ---------- Open Table Session, Multi-Round Ordering & Running Bill ----------
export type TableSessionStatus = 'open' | 'billing' | 'closed' | 'cancelled';
export type SplitBillMode = 'full' | 'partial' | 'equal_split' | 'by_round' | 'by_items' | 'custom';

export interface TableSessionRound {
  id: string;
  sessionId: string;
  restaurantId: string;
  branchId: string;
  orderId: string;
  orderNumber: string;
  roundNumber: number;
  source: OrderRecord['source'];
  placedBy: string;
  status: OrderStatus;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  items: OrderItem[];
  cookingNotes?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PaymentTransaction {
  id: string;
  restaurantId: string;
  branchId: string;
  sessionId?: string;
  orderId?: string;
  roundId?: string;
  receiptRef: string;
  payerName: string;
  method: SettlementLeg['method'];
  gatewayRef?: string;
  amount: number;
  tipAmount: number;
  discountAmount: number;
  status: 'verified' | 'refunded' | 'voided';
  splitMode: SplitBillMode;
  allocatedRoundIds?: string[];
  allocatedItems?: { roundId?: string; itemName: string; qty: number; amount: number }[];
  recordedBy: string;
  createdAtMs: number;
}

export interface TableSession {
  id: string;
  restaurantId: string;
  branchId: string;
  tableId: string;
  tableNumber: string;
  sessionCode: string;
  guestName: string;
  guestPhone?: string;
  guestCount: number;
  status: TableSessionStatus;
  openedBy: string;
  openedAtMs: number;
  closedAtMs?: number;
  closedBy?: string;
  autoClosed: boolean;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  tipAmount: number;
  totalAmount: number;
  paidAmount: number;
  remainingBalance: number;
  paymentStatus: PaymentStatus;
  roundCount: number;
  currency: CurrencyCode;
  notes?: string;
  updatedAtMs: number;
  rounds?: TableSessionRound[];
  transactions?: PaymentTransaction[];
}

export interface BillingAnalyticsReport {
  totalSessions: number;
  openSessions: number;
  closedSessions: number;
  autoClosedSessions: number;
  partialPaymentSessions: number;
  settledSessions: number;
  openOutstandingBalance: number;
  totalBilled: number;
  totalCollected: number;
  totalTips: number;
  totalDiscounts: number;
  avgSpendPerSession: number;
  avgRoundsPerSession: number;
  paymentMethodBreakdown: {
    method: string;
    label: string;
    count: number;
    amount: number;
    tipAmount: number;
  }[];
  branchBreakdown: {
    branchId: string;
    branchName: string;
    sessions: number;
    totalBilled: number;
    totalCollected: number;
    openBalance: number;
  }[];
}

