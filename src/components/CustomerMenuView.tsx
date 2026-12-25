import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ChefHat,
  Clock,
  MessageCircle,
  Mic,
  Minus,
  PackageCheck,
  Phone,
  Plus,
  Search,
  ShoppingBag,
  User,
  X,
} from 'lucide-react';
import type {
  CartItem,
  GroupCartEntry,
  MenuCategory,
  MenuProduct,
  OrderRecord,
  ProductAddon,
  ProductVariant,
  Restaurant,
  RestaurantTable,
  ServiceRequestRecord,
} from '../types.ts';
import {
  calculateLocalTax,
  formatCountdown,
  formatMoney,
  ORDER_STATUS_META,
} from '../lib/format.ts';
import { IMG_HERO } from '../lib/demoData.ts';
import { SmartImage } from './SmartImage.tsx';
import { CustomerAiPanel } from './CustomerAiPanel.tsx';

interface CustomerMenuViewProps {
  restaurant: Restaurant;
  branchName?: string;
  branchCode?: string;
  branchCity?: string;
  table: RestaurantTable;
  allTables: RestaurantTable[];
  categories: MenuCategory[];
  products: MenuProduct[];
  orders: OrderRecord[];
  onSwitchTable: (tableId: string) => void;
  onSubmitCustomerOrder: (params: {
    cart: CartItem[];
    customerName: string;
    customerPhone?: string;
    whatsappUpdatesConsent?: boolean;
    whatsappConsentAt?: string;
    cookingNotes: string;
    priority?: OrderRecord['priority'];
    scheduledFor?: string;
    sourceOverride?: OrderRecord['source'];
    groupParticipants?: string[];
    couponCode?: string;
    discountAmount?: number;
  }) => OrderRecord;
  onRaiseServiceRequest: (type: ServiceRequestRecord['type'], note: string) => void;
}

const TRACKER_STAGES = [
  { key: 'placed', label: 'Order Placed' },
  { key: 'waiter_accepted', label: 'Waiter Accepted' },
  { key: 'sent_kitchen', label: 'Sent to Kitchen' },
  { key: 'kitchen_accepted', label: 'Chef Accepted' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Food Ready' },
  { key: 'collected', label: 'Collected' },
  { key: 'served', label: 'Served' },
] as const;

const COUPON_RULES: Record<string, { label: string; calc: (sub: number) => number }> = {
  FYNTRIC10: { label: '10% off your order', calc: (sub) => Math.round(sub * 0.1 * 100) / 100 },
  WELCOME50: { label: '50 flat off', calc: (sub) => Math.min(50, sub) },
  FEAST15: { label: '15% off on 500+', calc: (sub) => (sub >= 500 ? Math.round(sub * 0.15 * 100) / 100 : 0) },
};

function getStageIndex(order: OrderRecord): number {
  if (order.status === 'served' || order.status === 'completed') return 7;
  if (order.status === 'collected_by_waiter' || order.status === 'handed_over') return 6;
  if (order.status === 'ready') return 5;
  if (order.status === 'preparing' || order.status === 'partially_ready') return 4;
  if (order.status === 'accepted_by_kitchen' || order.status === 'accepted') return 3;
  if (order.status === 'sent_to_kitchen') return 2;
  if (order.status === 'accepted_by_waiter') return 1;
  return 0;
}

export function CustomerMenuView({
  restaurant,
  branchName,
  branchCode,
  branchCity,
  table,
  allTables,
  categories,
  products,
  orders,
  onSwitchTable,
  onSubmitCustomerOrder,
  onRaiseServiceRequest,
}: CustomerMenuViewProps) {
  const [selectedCat, setSelectedCat] = useState('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [customizing, setCustomizing] = useState<MenuProduct | null>(null);
  const [variant, setVariant] = useState<ProductVariant | undefined>(undefined);
  const [addons, setAddons] = useState<ProductAddon[]>([]);
  const [itemNote, setItemNote] = useState('');
  const [itemQty, setItemQty] = useState(1);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCart, setShowCart] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<'cart' | 'checkout' | 'confirmed'>('cart');
  const [guestName, setGuestName] = useState(() => {
    try {
      return localStorage.getItem('dineflow_guest_name') || '';
    } catch {
      return '';
    }
  });
  const [guestPhone, setGuestPhone] = useState(() => {
    try {
      return localStorage.getItem('dineflow_guest_phone') || '';
    } catch {
      return '';
    }
  });
  const [whatsappConsent, setWhatsappConsent] = useState(false);
  const [checkoutErrors, setCheckoutErrors] = useState<{ name?: string; phone?: string }>({});
  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);
  const [cookingNotes, setCookingNotes] = useState('');
  const [placing, setPlacing] = useState(false);
  const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [kioskMode, setKioskMode] = useState(false);
  const [orderPriority, setOrderPriority] = useState<NonNullable<OrderRecord['priority']>>('normal');
  const [scheduledFor, setScheduledFor] = useState('');
  const [groupCart, setGroupCart] = useState<GroupCartEntry[]>([]);
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [groupParticipants, setGroupParticipants] = useState<string[]>([]);
  const [upsells, setUpsells] = useState<{ productId: string; name: string; reason: string; tag: string }[]>([]);
  const [upsellBusy, setUpsellBusy] = useState(false);
  const [openVoiceSignal, setOpenVoiceSignal] = useState(0);
  const [openGroupSignal, setOpenGroupSignal] = useState(0);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [couponMessage, setCouponMessage] = useState('');
  const prevStatusRef = useRef<{ id: string; status: OrderRecord['status']; eta?: number } | null>(null);

  const handleSetGuestName = (nextName: string) => {
    setGuestName(nextName);
    setCheckoutErrors((prev) => (prev.name ? { ...prev, name: undefined } : prev));
    try {
      if (nextName.trim()) localStorage.setItem('dineflow_guest_name', nextName.trim());
    } catch {}
  };

  const handleSetGuestPhone = (nextPhone: string) => {
    setGuestPhone(nextPhone);
    setCheckoutErrors((prev) => (prev.phone ? { ...prev, phone: undefined } : prev));
    try {
      if (nextPhone.trim()) localStorage.setItem('dineflow_guest_phone', nextPhone.trim());
    } catch {}
  };

  const openCartDrawer = (step: 'cart' | 'checkout' = 'cart') => {
    setCheckoutErrors({});
    setCheckoutStep(step);
    setShowCart(true);
  };

  const validateCheckoutFields = (): boolean => {
    const errors: { name?: string; phone?: string } = {};
    const trimmedName = guestName.trim();
    const trimmedPhone = guestPhone.trim();
    const digitsOnly = trimmedPhone.replace(/\D/g, '');
    if (trimmedName.length < 2) {
      errors.name = 'Please enter your full name (at least 2 characters).';
    } else if (trimmedName.length > 80) {
      errors.name = 'Name must be 80 characters or fewer.';
    }
    if (!trimmedPhone) {
      errors.phone = 'Please enter your mobile number.';
    } else if (!/^[+\d\s\-()]+$/.test(trimmedPhone) || digitsOnly.length < 7 || digitsOnly.length > 15) {
      errors.phone = 'Enter a valid mobile number (7–15 digits).';
    }
    setCheckoutErrors(errors);
    return Object.keys(errors).length === 0;
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshGroupCart = useMemo(
    () => () => {
      fetch(
        `/api/group-cart?restaurantId=${encodeURIComponent(restaurant.restaurantId)}&tableId=${encodeURIComponent(table.id)}`,
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { items?: GroupCartEntry[]; members?: string[] } | null) => {
          if (data?.items) setGroupCart(data.items);
          if (data?.members) setGroupMembers(data.members);
        })
        .catch(() => {});
    },
    [restaurant.restaurantId, table.id],
  );

  // Real-time multi-phone Group Cart SSE stream
  useEffect(() => {
    refreshGroupCart();
    let es: EventSource | null = null;
    try {
      es = new EventSource(
        `/api/group-cart/stream?restaurantId=${encodeURIComponent(restaurant.restaurantId)}&tableId=${encodeURIComponent(table.id)}`,
      );
      es.addEventListener('group:updated', (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as {
            items?: GroupCartEntry[];
            members?: string[];
            eventText?: string;
          };
          if (Array.isArray(payload.items)) setGroupCart(payload.items);
          if (Array.isArray(payload.members)) setGroupMembers(payload.members);
          if (payload.eventText) {
            setToast(payload.eventText);
            window.setTimeout(() => setToast(''), 2600);
          }
        } catch {}
      });
    } catch {}
    return () => {
      es?.close();
    };
  }, [restaurant.restaurantId, table.id, refreshGroupCart]);

  // Auto-open Group Ordering panel when a second phone scans a ?group=1 invite QR/link
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('group') === '1') {
      setOpenGroupSignal((n) => n + 1);
    }
  }, []);

  const previousOrderDishNames = useMemo(
    () =>
      Array.from(
        new Set(
          orders
            .filter((o) => o.tableId === table.id || o.status === 'completed')
            .flatMap((o) => o.items.map((i) => i.name)),
        ),
      ).slice(0, 10),
    [orders, table.id],
  );

  const loadUpsells = async () => {
    if (cart.length === 0) return;
    setUpsellBusy(true);
    try {
      const res = await fetch('/api/ai/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'upsell',
          vegOnly,
          cartNames: cart.map((c) => c.product.name),
          menu: products
            .filter((p) => p.available)
            .map((p) => ({
              id: p.id,
              name: p.name,
              price: p.discountPrice ?? p.price,
              isVeg: p.isVeg,
            })),
        }),
      });
      if (!res.ok) return;
      const data = await res.json();
      setUpsells(data.recommendations || []);
    } catch {
      // Ignore silent upsell errors
    } finally {
      setUpsellBusy(false);
    }
  };

  useEffect(() => {
    if (showCart && cart.length > 0 && upsells.length === 0) {
      void loadUpsells();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCart]);

  const visibleProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products
      .filter((p) => (selectedCat === 'all' ? true : p.categoryId === selectedCat))
      .filter((p) => (vegOnly ? p.isVeg : true))
      .filter((p) =>
        !q ? true : p.name.toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q),
      );
  }, [products, selectedCat, vegOnly, searchQuery]);

  const subtotal = useMemo(
    () => cart.reduce((sum, c) => sum + c.unitPrice * c.quantity, 0),
    [cart],
  );
  const discountAmount = useMemo(() => {
    if (!appliedCoupon || !COUPON_RULES[appliedCoupon]) return 0;
    return COUPON_RULES[appliedCoupon].calc(subtotal);
  }, [appliedCoupon, subtotal]);
  const discountedSubtotal = Math.max(0, subtotal - discountAmount);
  const tax = useMemo(
    () => calculateLocalTax(discountedSubtotal, restaurant.taxRate, restaurant.currency),
    [discountedSubtotal, restaurant.taxRate, restaurant.currency],
  );
  const totalCount = cart.reduce((s, c) => s + c.quantity, 0);

  const trackedOrder = orders.find(
    (o) => o.id === placedOrderId || (o.tableId === table.id && !['completed', 'cancelled'].includes(o.status)),
  );

  // Instant customer notification when Kitchen Chief approves with ETA, updates time, or food is ready
  useEffect(() => {
    if (!trackedOrder) {
      prevStatusRef.current = null;
      return;
    }
    const fireBrowserNotif = (title: string, body: string) => {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(title, { body });
        }
      } catch {}
    };
    const prev = prevStatusRef.current;
    if (prev && prev.id === trackedOrder.id) {
      if (prev.status !== trackedOrder.status || prev.eta !== trackedOrder.estimatedPrepMinutes) {
        if (trackedOrder.status === 'accepted' && trackedOrder.estimatedPrepMinutes) {
          const msg = `Kitchen Chief approved! Estimated time: ${trackedOrder.estimatedPrepMinutes} min.`;
          setToast(msg);
          fireBrowserNotif(`Order ${trackedOrder.orderNumber} Accepted`, msg);
          try {
            navigator.vibrate?.([120, 60, 120]);
          } catch {}
        } else if (
          prev.status === trackedOrder.status &&
          prev.eta !== trackedOrder.estimatedPrepMinutes &&
          trackedOrder.estimatedPrepMinutes
        ) {
          const msg = `Updated prep time: ${trackedOrder.estimatedPrepMinutes} min.`;
          setToast(msg);
          fireBrowserNotif(`ETA Updated (${trackedOrder.orderNumber})`, msg);
        } else if (trackedOrder.status === 'ready') {
          const msg = `YOUR FOOD IS READY! Order ${trackedOrder.orderNumber} for Table ${trackedOrder.tableNumber} is coming to your table.`;
          setToast(msg);
          fireBrowserNotif('YOUR FOOD IS READY!', msg);
          try {
            navigator.vibrate?.([220, 80, 220, 80, 220]);
          } catch {}
        } else if (trackedOrder.status === 'served') {
          setToast(`Order ${trackedOrder.orderNumber} served. Enjoy your meal!`);
        }
      }
    }
    prevStatusRef.current = {
      id: trackedOrder.id,
      status: trackedOrder.status,
      eta: trackedOrder.estimatedPrepMinutes,
    };
  }, [trackedOrder]);

  const openCustomize = (p: MenuProduct) => {
    if (!p.available) return;
    setCustomizing(p);
    setVariant(p.variants[0]);
    setAddons([]);
    setItemNote('');
    setItemQty(1);
  };

  const addToCart = () => {
    if (!customizing) return;
    const basePrice = customizing.discountPrice ?? customizing.price;
    const unitPrice =
      basePrice +
      (variant?.priceDelta || 0) +
      addons.reduce((s, a) => s + a.price, 0);
    const key = `${customizing.id}-${variant?.id || 'std'}-${addons.map((a) => a.id).sort().join(',')}-${itemNote}`;

    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) {
        return prev.map((c) => (c.key === key ? { ...c, quantity: c.quantity + itemQty } : c));
      }
      return [
        ...prev,
        {
          key,
          product: customizing,
          quantity: itemQty,
          selectedVariant: variant,
          selectedAddons: addons,
          note: itemNote.trim(),
          unitPrice,
        },
      ];
    });
    setCustomizing(null);
    setToast(`Added ${customizing.name} to cart.`);
    window.setTimeout(() => setToast(''), 2400);
  };

  const quickAddProduct = (prod: MenuProduct, qty: number, note = '') => {
    const unitPrice = prod.discountPrice ?? prod.price;
    const key = `${prod.id}-std--${note}`;
    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) {
        return prev.map((c) => (c.key === key ? { ...c, quantity: c.quantity + qty } : c));
      }
      return [
        ...prev,
        {
          key,
          product: prod,
          quantity: qty,
          selectedAddons: [],
          note,
          unitPrice,
        },
      ];
    });
    setToast(`Added ${qty}× ${prod.name} to cart.`);
    window.setTimeout(() => setToast(''), 2200);
  };

  const addCurrentItemToGroup = (prod: MenuProduct) => {
    const entry: GroupCartEntry = {
      id: `gc-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      participantName: guestName.trim() || `Guest ${table.tableNumber}`,
      productId: prod.id,
      name: prod.name,
      unitPrice: prod.discountPrice ?? prod.price,
      quantity: 1,
      isVeg: prod.isVeg,
      addedAtMs: Date.now(),
    };
    fetch('/api/group-cart/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: restaurant.restaurantId,
        tableId: table.id,
        item: entry,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: GroupCartEntry[]; members?: string[] } | null) => {
        if (data?.items) setGroupCart(data.items);
        if (data?.members) setGroupMembers(data.members);
        setToast(`Added ${prod.name} to Table ${table.tableNumber} Group Cart.`);
      })
      .catch(() => {});
  };

  const handleJoinGroup = (name: string) => {
    handleSetGuestName(name);
    fetch('/api/group-cart/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: restaurant.restaurantId,
        tableId: table.id,
        participantName: name,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: GroupCartEntry[]; members?: string[] } | null) => {
        if (data?.items) setGroupCart(data.items);
        if (data?.members) setGroupMembers(data.members);
        setToast(`${name} joined Table ${table.tableNumber} group order.`);
      })
      .catch(() => {});
  };

  const handleUpdateGroupItemQty = (itemId: string, nextQty: number) => {
    fetch('/api/group-cart/item', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: restaurant.restaurantId,
        tableId: table.id,
        itemId,
        quantity: Math.max(0, nextQty),
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: GroupCartEntry[]; members?: string[] } | null) => {
        if (data?.items) setGroupCart(data.items);
        if (data?.members) setGroupMembers(data.members);
      })
      .catch(() => {});
  };

  const handleRemoveGroupItem = (itemId: string) => {
    fetch('/api/group-cart/item', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: restaurant.restaurantId,
        tableId: table.id,
        itemId,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: GroupCartEntry[]; members?: string[] } | null) => {
        if (data?.items) setGroupCart(data.items);
        if (data?.members) setGroupMembers(data.members);
      })
      .catch(() => {});
  };

  const handleSendCombinedGroupOrder = (entries: GroupCartEntry[], participants: string[]) => {
    if (!entries.length || !table.qrActive) return;
    const combinedCart: CartItem[] = [];
    for (const e of entries) {
      const prod = products.find((p) => p.id === e.productId);
      if (!prod) continue;
      combinedCart.push({
        key: `grp-${e.id}`,
        product: prod,
        quantity: e.quantity,
        selectedAddons: [],
        note: e.note ? `${e.participantName}: ${e.note}` : `For ${e.participantName}`,
        unitPrice: e.unitPrice,
      });
    }
    if (!combinedCart.length) return;
    const createdOrder = onSubmitCustomerOrder({
      cart: combinedCart,
      customerName: participants.length
        ? `${participants.slice(0, 2).join(', ')}${participants.length > 2 ? ` +${participants.length - 2}` : ''}`
        : `Table ${table.tableNumber} Group`,
      cookingNotes: `Group order (${participants.join(', ')})`,
      priority: orderPriority,
      sourceOverride: kioskMode ? 'kiosk' : 'qr',
      groupParticipants: participants,
    });
    setPlacedOrderId(createdOrder.id);
    setGroupCart([]);
    setGroupParticipants([]);
    fetch('/api/group-cart/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: restaurant.restaurantId,
        tableId: table.id,
        reason: `Combined group order ${createdOrder.orderNumber} sent to kitchen!`,
      }),
    }).catch(() => {});
    setToast(`Group order ${createdOrder.orderNumber} sent for Table ${table.tableNumber}!`);
    window.setTimeout(() => setToast(''), 3500);
  };

  const handleApplyCoupon = () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    const rule = COUPON_RULES[code];
    if (!rule) {
      setCouponMessage('Invalid coupon. Try FYNTRIC10, WELCOME50, or FEAST15.');
      return;
    }
    const saved = rule.calc(subtotal);
    if (saved <= 0) {
      setCouponMessage(`${code} requires a higher order total (500+ for FEAST15).`);
      return;
    }
    setAppliedCoupon(code);
    setCouponMessage(`Applied ${code}: ${rule.label}`);
  };

  const handleCheckout = async () => {
    if (!cart.length || !table.qrActive) return;
    if (!validateCheckoutFields()) return;
    setPlacing(true);
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      const trimmedName = guestName.trim();
      const trimmedPhone = guestPhone.trim();
      const consentTimestamp = whatsappConsent ? new Date().toISOString() : undefined;
      const effectivePriority = scheduledFor ? 'scheduled' : orderPriority;
      const createdOrder = onSubmitCustomerOrder({
        cart,
        customerName: trimmedName,
        customerPhone: trimmedPhone,
        whatsappUpdatesConsent: whatsappConsent,
        whatsappConsentAt: consentTimestamp,
        cookingNotes: cookingNotes.trim(),
        priority: effectivePriority,
        scheduledFor: scheduledFor || undefined,
        sourceOverride: kioskMode ? 'kiosk' : 'qr',
        groupParticipants: groupParticipants.length > 0 ? groupParticipants : undefined,
        couponCode: appliedCoupon || undefined,
        discountAmount: discountAmount > 0 ? discountAmount : undefined,
      });
      setPlacedOrderId(createdOrder.id);
      setConfirmedOrder(createdOrder);
      setCart([]);
      setUpsells([]);
      setGroupParticipants([]);
      setScheduledFor('');
      setOrderPriority('normal');
      setAppliedCoupon(null);
      setCouponInput('');
      setCouponMessage('');
      setCookingNotes('');
      setCheckoutErrors({});
      setCheckoutStep('confirmed');
      setToast(`Order ${createdOrder.orderNumber} confirmed and sent to your waiter!`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Unable to submit order.');
    } finally {
      setPlacing(false);
    }
  };

  const handleDirectPlaceVoiceOrder = (
    voiceItems: { product: MenuProduct; quantity: number; note?: string }[],
    voiceCookingNote?: string,
  ) => {
    if (!voiceItems.length || !table.qrActive) return;
    const voiceCart: CartItem[] = voiceItems.map((vi, idx) => ({
      key: `voice-${vi.product.id}-${Date.now()}-${idx}`,
      product: vi.product,
      quantity: vi.quantity,
      selectedAddons: [],
      note: vi.note || '',
      unitPrice: vi.product.discountPrice ?? vi.product.price,
    }));
    const createdOrder = onSubmitCustomerOrder({
      cart: voiceCart,
      customerName: guestName.trim() || `Table ${table.tableNumber} Guest (Voice)`,
      cookingNotes: voiceCookingNote || 'Placed via AI Voice Ordering',
      priority: orderPriority,
      sourceOverride: kioskMode ? 'kiosk' : 'qr',
    });
    setPlacedOrderId(createdOrder.id);
    setToast(`Voice order ${createdOrder.orderNumber} sent to supplier, waiter & Kitchen Chief!`);
    window.setTimeout(() => setToast(''), 3500);
  };

  return (
    <div className={`space-y-6 pb-24 mx-auto ${kioskMode ? 'max-w-7xl px-2' : 'max-w-6xl'}`}>
      {/* Restaurant Hero Card */}
      <div className="relative rounded-2xl overflow-hidden border border-slate-200 min-h-[210px] sm:min-h-[250px] flex items-end">
        <SmartImage
          src={restaurant.heroImage || IMG_HERO}
          alt={restaurant.name}
          className="absolute inset-0 w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/50 to-slate-950/15" />
        <div className="relative z-10 w-full p-5 sm:p-7 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 text-white">
          <div>
            <p className="text-xs font-medium text-orange-300">
              QR Table Ordering · {branchCode ? `${branchCode} · ` : ''}{branchName || table.section} · No app install needed
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">
              {restaurant.name}
            </h1>
            <p className="text-xs sm:text-sm text-slate-200 mt-1">
              {restaurant.cuisine || 'Dining Menu'} · {branchCity || restaurant.city}, {restaurant.country} ·{' '}
              {restaurant.taxLabel || `Tax ${restaurant.taxRate}%`}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="sr-only" htmlFor="qr-table-select">Select Table</label>
            <select
              id="qr-table-select"
              value={table.id}
              onChange={(e) => onSwitchTable(e.target.value)}
              className="text-xs font-semibold bg-white/95 text-slate-900 rounded-lg px-3 py-2 border border-white/40"
            >
              {allTables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {t.tableNumber} ({t.section})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setOpenVoiceSignal((n) => n + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white text-slate-900 rounded-lg hover:bg-orange-50 whitespace-nowrap"
            >
              <Mic className="w-3.5 h-3.5 text-orange-600" /> Voice Order
            </button>
            <button
              type="button"
              onClick={() => {
                onRaiseServiceRequest('call_waiter', `Assistance requested at ${table.tableNumber}`);
                setToast(`Waiter notified for Table ${table.tableNumber}.`);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 whitespace-nowrap"
            >
              <BellRing className="w-3.5 h-3.5" /> Call Waiter
            </button>
          </div>
        </div>
      </div>

      {!table.qrActive && (
        <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-3 text-sm">
          QR ordering for Table {table.tableNumber} is currently paused. Please ask a waiter to reactivate it or switch tables.
        </div>
      )}

      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-xl shadow-lg">
          {toast}
        </div>
      )}

      {/* Live Order Tracker */}
      {trackedOrder && (() => {
        const currentStage = getStageIndex(trackedOrder);
        const isPaused = Boolean(trackedOrder.prepPausedAtMs);
        const countdown = trackedOrder.estimatedReadyAt
          ? formatCountdown(trackedOrder.estimatedReadyAt, trackedOrder.prepPausedAtMs || nowMs)
          : null;
        return (
          <div
            className={`border rounded-xl p-5 space-y-4 ${
              trackedOrder.status === 'ready'
                ? 'bg-emerald-50 border-emerald-400 shadow-md'
                : 'bg-white border-slate-200'
            }`}
          >
            {trackedOrder.status === 'ready' && (
              <div className="bg-emerald-600 text-white rounded-xl px-4 py-3.5 text-center space-y-0.5">
                <p className="text-lg font-extrabold tracking-wide">YOUR FOOD IS READY!</p>
                <p className="text-xs text-emerald-50">
                  Order {trackedOrder.orderNumber} · Table {trackedOrder.tableNumber} — Your waiter has been alerted and is bringing it right over!
                </p>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <p className="text-xs text-violet-600 font-semibold">Live Order Tracker</p>
                <h2 className="text-base font-bold text-slate-900">
                  {trackedOrder.orderNumber} · Table {trackedOrder.tableNumber} ·{' '}
                  {ORDER_STATUS_META[trackedOrder.status].label}
                </h2>
                {(trackedOrder.customerPhone || trackedOrder.whatsappUpdatesConsent) && (
                  <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                    <span>{trackedOrder.customerName}</span>
                    {trackedOrder.customerPhone && (
                      <span className="font-mono">· {trackedOrder.customerPhone}</span>
                    )}
                    {trackedOrder.whatsappUpdatesConsent && (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                        · <MessageCircle className="w-3 h-3" /> WhatsApp updates enabled
                      </span>
                    )}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono font-semibold text-slate-900">
                  {formatMoney(trackedOrder.totalAmount, restaurant.currency)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onRaiseServiceRequest('bill', `Guest requested bill for ${trackedOrder.orderNumber}`);
                    setToast('Bill request sent to waiter.');
                  }}
                  className="px-2.5 py-1 border border-slate-200 bg-white rounded-lg text-slate-700 hover:bg-slate-50"
                >
                  Ask for Bill
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRaiseServiceRequest('issue', `Issue reported on ${trackedOrder.orderNumber} (Table ${table.tableNumber})`);
                    setToast('Issue reported to waiter & floor manager.');
                  }}
                  className="px-2.5 py-1 border border-rose-200 bg-rose-50 rounded-lg text-rose-700 hover:bg-rose-100"
                >
                  Report Issue
                </button>
              </div>
            </div>

            {/* Kitchen Chief ETA Banner */}
            {trackedOrder.estimatedPrepMinutes && countdown && !['served', 'completed', 'cancelled', 'ready'].includes(trackedOrder.status) ? (
              <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-violet-950">
                <div className="flex items-start gap-2.5">
                  <ChefHat className="w-5 h-5 mt-0.5 shrink-0 text-violet-600" />
                  <div>
                    <p className="text-sm font-bold">
                      {isPaused
                        ? `Kitchen paused timer briefly · Est. ${trackedOrder.estimatedPrepMinutes} min`
                        : `Approved by ${trackedOrder.approvedBy || 'Kitchen Chief'} · ${trackedOrder.estimatedPrepMinutes} min prep time`}
                    </p>
                    <p className="text-xs opacity-80">
                      {trackedOrder.estimatedReadyAt
                        ? `Expected by ${new Date(trackedOrder.estimatedReadyAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })} · Kitchen & waiter synced live`
                        : 'Kitchen & waiter synced live'}
                    </p>
                  </div>
                </div>
                <div className="inline-flex items-center gap-1.5 font-mono text-lg font-bold tabular-nums shrink-0 text-violet-700">
                  <Clock className="w-4 h-4" />
                  {isPaused ? `Paused ${countdown.label}` : countdown.label}
                </div>
              </div>
            ) : trackedOrder.status === 'waiting_for_waiter' ? (
              <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 flex items-center gap-2.5 text-violet-900">
                <PackageCheck className="w-5 h-5 shrink-0 text-violet-600" />
                <p className="text-xs sm:text-sm font-medium">
                  Order received! Waiting for your <span className="font-semibold">Waiter</span> to confirm your order and forward it to the kitchen.
                </p>
              </div>
            ) : trackedOrder.status === 'accepted_by_waiter' ? (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 flex items-center gap-2.5 text-indigo-900">
                <PackageCheck className="w-5 h-5 shrink-0 text-indigo-600" />
                <p className="text-xs sm:text-sm font-medium">
                  Confirmed by <span className="font-semibold">{trackedOrder.acceptedByWaiterName || 'your Waiter'}</span>. Forwarding to the kitchen shortly.
                </p>
              </div>
            ) : trackedOrder.status === 'sent_to_kitchen' || trackedOrder.status === 'new' ? (
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 flex items-center gap-2.5 text-blue-900">
                <ChefHat className="w-5 h-5 shrink-0 text-blue-600" />
                <p className="text-xs sm:text-sm font-medium">
                  Sent to <span className="font-semibold">Kitchen</span>
                  {trackedOrder.kitchenTicketId ? ` (Ticket ${trackedOrder.kitchenTicketId})` : ''}. Your countdown will start once the chef accepts.
                </p>
              </div>
            ) : trackedOrder.status === 'collected_by_waiter' ? (
              <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 flex items-center gap-2.5 text-teal-900">
                <PackageCheck className="w-5 h-5 shrink-0 text-teal-600" />
                <p className="text-xs sm:text-sm font-medium">
                  <span className="font-semibold">{trackedOrder.collectedByWaiterName || 'Your waiter'}</span> has collected your food and is bringing it to Table {trackedOrder.tableNumber}!
                </p>
              </div>
            ) : trackedOrder.status === 'cancelled' && trackedOrder.rejectedReason ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-rose-900 text-xs sm:text-sm">
                <span className="font-semibold">Order cancelled:</span> {trackedOrder.rejectedReason}
              </div>
            ) : null}

            <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
              {TRACKER_STAGES.map((stage, idx) => {
                const done = currentStage >= idx;
                return (
                  <div key={stage.key} className="space-y-1.5">
                    <div
                      className={`h-1.5 rounded-full transition-colors ${
                        done
                          ? trackedOrder.status === 'ready'
                            ? 'bg-emerald-600'
                            : 'bg-violet-600'
                          : 'bg-slate-200'
                      }`}
                    />
                    <p className={`text-[11px] font-medium ${done ? 'text-slate-900' : 'text-slate-400'}`}>
                      {stage.label}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* AI Voice Ordering, Recommendations, Smart Reorder, Group Cart & Kiosk */}
      <CustomerAiPanel
        restaurant={restaurant}
        table={table}
        products={products}
        vegOnly={vegOnly}
        guestName={guestName}
        previousOrderDishNames={previousOrderDishNames}
        trackedOrder={trackedOrder || null}
        groupCart={groupCart}
        groupMembers={groupMembers}
        kioskMode={kioskMode}
        openVoiceSignal={openVoiceSignal}
        openGroupSignal={openGroupSignal}
        onToggleKiosk={() => setKioskMode((v) => !v)}
        onChangeGuestName={handleSetGuestName}
        onQuickAddProduct={quickAddProduct}
        onDirectPlaceVoiceOrder={handleDirectPlaceVoiceOrder}
        onRefreshGroupCart={refreshGroupCart}
        onJoinGroup={handleJoinGroup}
        onUpdateGroupItemQty={handleUpdateGroupItemQty}
        onRemoveGroupItem={handleRemoveGroupItem}
        onSendCombinedGroupOrder={handleSendCombinedGroupOrder}
        onClearGroupCart={() => {
          fetch('/api/group-cart/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ restaurantId: restaurant.restaurantId, tableId: table.id }),
          })
            .then(() => setGroupCart([]))
            .catch(() => {});
        }}
        onImportGroupCart={(entries) => {
          entries.forEach((e) => {
            const p = products.find((x) => x.id === e.productId);
            if (p) quickAddProduct(p, e.quantity, e.note || `For ${e.participantName}`);
          });
          setGroupParticipants(Array.from(new Set(entries.map((e) => e.participantName))));
          openCartDrawer('cart');
        }}
      />

      {/* Search & Veg Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search biriyani, pizza, starters, desserts..."
            className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500/30"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setVegOnly((v) => !v)}
            className={`px-4 py-2.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap ${
              vegOnly
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {vegOnly ? 'Veg Only ✓' : 'Veg Only'}
          </button>
          <button
            type="button"
            onClick={() => {
              onRaiseServiceRequest('water', `Water requested at Table ${table.tableNumber}`);
              setToast('Water request sent to your waiter.');
            }}
            className="px-3.5 py-2.5 text-xs font-medium bg-white border border-slate-200 rounded-xl text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            Request Water
          </button>
          <button
            type="button"
            onClick={() => {
              onRaiseServiceRequest('issue', `Issue reported at Table ${table.tableNumber}`);
              setToast('Issue reported to waiter & manager.');
            }}
            className="px-3.5 py-2.5 text-xs font-medium bg-rose-50 border border-rose-200 rounded-xl text-rose-700 hover:bg-rose-100 whitespace-nowrap"
          >
            Report Issue
          </button>
        </div>
      </div>

      {/* Horizontal Categories */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setSelectedCat('all')}
          className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
            selectedCat === 'all'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          All Dishes
        </button>
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCat(cat.id)}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
              selectedCat === cat.id
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Dishes Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {visibleProducts.map((item) => (
          <div
            key={item.id}
            className={`bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col ${
              !item.available ? 'opacity-65' : ''
            }`}
          >
            <SmartImage
              src={item.imageUrl}
              alt={item.name}
              fallbackLabel={item.name}
              className="w-full h-44 object-cover"
            />
            <div className="p-4 flex-1 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className={`font-semibold ${item.isVeg ? 'text-emerald-700' : 'text-red-700'}`}>
                    {item.isVeg ? 'Veg' : 'Non-Veg'}
                  </span>
                  <span>·</span>
                  <span>{item.prepMinutes} min</span>
                  {item.spiceLevel && item.spiceLevel !== 'none' && (
                    <>
                      <span>·</span>
                      <span className="capitalize">{item.spiceLevel}</span>
                    </>
                  )}
                </div>
                <h3 className="text-base font-semibold text-slate-900 mt-1">{item.name}</h3>
                {item.description && (
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{item.description}</p>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <div className="font-mono tabular-nums">
                  <span className="text-base font-bold text-slate-900">
                    {formatMoney(item.discountPrice ?? item.price, restaurant.currency)}
                  </span>
                  {item.discountPrice && (
                    <span className="ml-1.5 text-xs text-slate-400 line-through">
                      {formatMoney(item.price, restaurant.currency)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!item.available || !table.qrActive}
                    onClick={() => addCurrentItemToGroup(item)}
                    className="px-2.5 py-2 text-[11px] font-medium border border-slate-200 text-slate-600 rounded-lg hover:border-blue-300 hover:text-blue-700 disabled:opacity-40 min-h-[38px]"
                    title="Add to shared group table cart"
                  >
                    + Group
                  </button>
                  <button
                    type="button"
                    disabled={!item.available || !table.qrActive}
                    onClick={() => openCustomize(item)}
                    className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-40 min-h-[38px]"
                  >
                    {item.available ? 'Add +' : 'Sold Out'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Floating Cart & Voice Order Bar (compact, respects mobile sticky cap) */}
      <div className="fixed bottom-4 left-4 right-4 z-40 max-w-2xl mx-auto flex items-center gap-2.5">
        {totalCount > 0 ? (
          <button
            type="button"
            onClick={() => openCartDrawer('cart')}
            className="flex-1 h-13 px-5 bg-slate-900 text-white rounded-xl shadow-xl flex items-center justify-between hover:bg-slate-800 transition-colors"
          >
            <span className="flex items-center gap-2.5 text-sm font-semibold">
              <ShoppingBag className="w-4 h-4 text-orange-400" />
              {totalCount} {totalCount === 1 ? 'item' : 'items'} · Table {table.tableNumber}
            </span>
            <span className="text-sm font-mono font-bold tabular-nums">
              {formatMoney(tax.totalAmount, restaurant.currency)} · Checkout →
            </span>
          </button>
        ) : (
          <div className="flex-1" />
        )}
        <button
          type="button"
          onClick={() => setOpenVoiceSignal((n) => n + 1)}
          className="h-13 px-4 bg-orange-600 text-white rounded-xl shadow-xl inline-flex items-center justify-center gap-1.5 text-xs font-semibold hover:bg-orange-700 transition-colors shrink-0"
          aria-label="Open AI Voice Ordering"
        >
          <Mic className="w-4 h-4" />
          <span className={totalCount > 0 ? 'hidden sm:inline' : ''}>Voice Order</span>
        </button>
      </div>

      {/* Dish Customization Modal */}
      {customizing && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-3xl sm:rounded-2xl max-w-md w-full p-5 space-y-4 max-h-[88vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">{customizing.name}</h2>
                <p className="text-xs text-slate-500 mt-0.5">{customizing.description}</p>
              </div>
              <button type="button" onClick={() => setCustomizing(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {customizing.variants.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-800">Select Portion / Variant</p>
                {customizing.variants.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setVariant(v)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg border text-xs ${
                      variant?.id === v.id
                        ? 'border-orange-600 bg-orange-50 text-orange-900 font-semibold'
                        : 'border-slate-200 text-slate-700'
                    }`}
                  >
                    <span>{v.name}</span>
                    <span className="font-mono tabular-nums">
                      {v.priceDelta > 0 ? `+${formatMoney(v.priceDelta, restaurant.currency)}` : 'Included'}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {customizing.addons.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-800">Optional Add-ons</p>
                {customizing.addons.map((a) => {
                  const picked = addons.some((x) => x.id === a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() =>
                        setAddons((prev) =>
                          picked ? prev.filter((x) => x.id !== a.id) : [...prev, a],
                        )
                      }
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg border text-xs ${
                        picked
                          ? 'border-slate-900 bg-slate-50 font-semibold text-slate-900'
                          : 'border-slate-200 text-slate-700'
                      }`}
                    >
                      <span>{a.name}</span>
                      <span className="font-mono tabular-nums">
                        +{formatMoney(a.price, restaurant.currency)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div>
              <label className="text-xs font-semibold text-slate-800">Cooking Instructions</label>
              <input
                value={itemNote}
                onChange={(e) => setItemNote(e.target.value)}
                placeholder="e.g., Less spicy, no onions"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <div className="flex items-center border border-slate-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => setItemQty((q) => Math.max(1, q - 1))}
                  className="p-2.5 text-slate-700"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-8 text-center font-mono font-bold text-sm">{itemQty}</span>
                <button
                  type="button"
                  onClick={() => setItemQty((q) => q + 1)}
                  className="p-2.5 text-slate-700"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={addToCart}
                className="flex-1 py-3 text-sm font-semibold bg-orange-600 text-white rounded-xl hover:bg-orange-700"
              >
                Add ·{' '}
                {formatMoney(
                  ((customizing.discountPrice ?? customizing.price) +
                    (variant?.priceDelta || 0) +
                    addons.reduce((s, a) => s + a.price, 0)) *
                    itemQty,
                  restaurant.currency,
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cart, Checkout & Confirmation Drawer */}
      {showCart && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-3xl sm:rounded-2xl max-w-lg w-full p-5 space-y-4 max-h-[92vh] overflow-y-auto">
            {/* Drawer Header & Step Indicator */}
            <div className="space-y-3 border-b border-slate-100 pb-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {checkoutStep === 'checkout' && (
                    <button
                      type="button"
                      onClick={() => setCheckoutStep('cart')}
                      className="p-1.5 -ml-1.5 text-slate-600 hover:bg-slate-100 rounded-lg"
                      aria-label="Back to cart"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                  )}
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">
                      {checkoutStep === 'cart'
                        ? 'Your Table Order'
                        : checkoutStep === 'checkout'
                          ? 'Checkout Details'
                          : 'Order Confirmed'}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {restaurant.name} · Table {table.tableNumber}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowCart(false);
                    if (checkoutStep === 'confirmed') setCheckoutStep('cart');
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700"
                  aria-label="Close drawer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] font-medium">
                {[
                  { id: 'cart', label: '1. Cart' },
                  { id: 'checkout', label: '2. Checkout' },
                  { id: 'confirmed', label: '3. Confirmed' },
                ].map((step, idx) => {
                  const activeIdx = checkoutStep === 'cart' ? 0 : checkoutStep === 'checkout' ? 1 : 2;
                  const isDone = activeIdx >= idx;
                  return (
                    <div key={step.id} className="space-y-1">
                      <div
                        className={`h-1 rounded-full transition-colors ${
                          isDone
                            ? checkoutStep === 'confirmed'
                              ? 'bg-emerald-600'
                              : 'bg-violet-600'
                            : 'bg-slate-200'
                        }`}
                      />
                      <span className={isDone ? 'text-slate-900 font-semibold' : 'text-slate-400'}>
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {checkoutStep === 'cart' && (
              <>
                {cart.length === 0 ? (
                  <div className="py-10 text-center space-y-2">
                    <ShoppingBag className="w-8 h-8 text-slate-300 mx-auto" />
                    <p className="text-sm font-semibold text-slate-700">Your cart is empty</p>
                    <p className="text-xs text-slate-500">Select dishes from the menu to start your order.</p>
                    <button
                      type="button"
                      onClick={() => setShowCart(false)}
                      className="mt-2 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
                    >
                      Browse Menu
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-slate-100">
                      {cart.map((c) => (
                        <div key={c.key} className="py-2.5 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900">{c.product.name}</p>
                            <p className="text-xs text-slate-500">
                              {[c.selectedVariant?.name, ...c.selectedAddons.map((a) => a.name)]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                            {c.note && <p className="text-xs text-amber-700 mt-0.5">{c.note}</p>}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-xs font-semibold tabular-nums">
                              {formatMoney(c.unitPrice * c.quantity, restaurant.currency)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  c.quantity <= 1
                                    ? prev.filter((x) => x.key !== c.key)
                                    : prev.map((x) =>
                                        x.key === c.key ? { ...x, quantity: x.quantity - 1 } : x,
                                      ),
                                )
                              }
                              className="w-6 h-6 border border-slate-200 rounded text-xs font-bold"
                            >
                              -
                            </button>
                            <span className="w-4 text-center text-xs font-mono">{c.quantity}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((x) =>
                                    x.key === c.key ? { ...x, quantity: x.quantity + 1 } : x,
                                  ),
                                )
                              }
                              className="w-6 h-6 bg-slate-900 text-white rounded text-xs font-bold"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Smart Upselling (Gemini) */}
                    {(upsellBusy || upsells.length > 0) && (
                      <div className="bg-orange-50/70 border border-orange-200/80 rounded-xl p-3 space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-orange-800">
                          <span>Smart Pairings &amp; Upsell Picks</span>
                          {upsellBusy && <span>Loading...</span>}
                        </div>
                        <div className="space-y-1.5">
                          {upsells.map((u) => {
                            const prod = products.find((p) => p.id === u.productId);
                            if (!prod) return null;
                            return (
                              <div key={u.productId} className="flex items-center justify-between gap-2 bg-white border border-orange-200/60 rounded-lg px-2.5 py-1.5 text-xs">
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-900 truncate">{prod.name}</p>
                                  <p className="text-[11px] text-slate-500 truncate">{u.reason}</p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => quickAddProduct(prod, 1)}
                                  className="shrink-0 px-2.5 py-1 bg-orange-600 text-white rounded-md font-semibold text-[11px]"
                                >
                                  + {formatMoney(prod.discountPrice ?? prod.price, restaurant.currency)}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Coupon Code Input */}
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <input
                          value={couponInput}
                          onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                          placeholder="Coupon code (FYNTRIC10, WELCOME50, FEAST15)"
                          className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg uppercase font-mono"
                        />
                        {appliedCoupon ? (
                          <button
                            type="button"
                            onClick={() => {
                              setAppliedCoupon(null);
                              setCouponInput('');
                              setCouponMessage('');
                            }}
                            className="px-3 py-2 text-xs font-semibold border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleApplyCoupon}
                            className="px-3 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
                          >
                            Apply
                          </button>
                        )}
                      </div>
                      {couponMessage && (
                        <p className={`text-[11px] ${appliedCoupon ? 'text-emerald-700' : 'text-rose-600'}`}>
                          {couponMessage}
                        </p>
                      )}
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1 text-xs">
                      <div className="flex justify-between text-slate-600">
                        <span>Subtotal</span>
                        <span className="font-mono tabular-nums">{formatMoney(subtotal, restaurant.currency)}</span>
                      </div>
                      {discountAmount > 0 && (
                        <div className="flex justify-between text-emerald-700 font-medium">
                          <span>Discount ({appliedCoupon})</span>
                          <span className="font-mono tabular-nums">-{formatMoney(discountAmount, restaurant.currency)}</span>
                        </div>
                      )}
                      {restaurant.currency === 'INR' ? (
                        <>
                          <div className="flex justify-between text-slate-600">
                            <span>CGST ({restaurant.taxRate / 2}%)</span>
                            <span className="font-mono tabular-nums">{formatMoney(tax.cgstAmount, restaurant.currency)}</span>
                          </div>
                          <div className="flex justify-between text-slate-600">
                            <span>SGST ({restaurant.taxRate / 2}%)</span>
                            <span className="font-mono tabular-nums">{formatMoney(tax.sgstAmount, restaurant.currency)}</span>
                          </div>
                        </>
                      ) : (
                        <div className="flex justify-between text-slate-600">
                          <span>VAT ({restaurant.taxRate}%)</span>
                          <span className="font-mono tabular-nums">{formatMoney(tax.taxAmount, restaurant.currency)}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                        <span>Total</span>
                        <span className="font-mono tabular-nums">{formatMoney(tax.totalAmount, restaurant.currency)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setCheckoutErrors({});
                        setCheckoutStep('checkout');
                      }}
                      className="w-full py-3.5 text-sm font-semibold bg-violet-600 text-white rounded-xl hover:bg-violet-700 inline-flex items-center justify-center gap-2"
                    >
                      Proceed to Checkout
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </>
                )}
              </>
            )}

            {checkoutStep === 'checkout' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCheckout();
                }}
                className="space-y-4"
                noValidate
              >
                {/* Compact Order Summary */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">
                      {totalCount} {totalCount === 1 ? 'item' : 'items'} · Table {table.tableNumber}
                    </p>
                    <p className="text-slate-500 truncate">
                      {cart.map((c) => `${c.quantity}× ${c.product.name}`).join(', ')}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                      {formatMoney(tax.totalAmount, restaurant.currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCheckoutStep('cart')}
                      className="text-violet-600 font-semibold hover:underline"
                    >
                      Edit
                    </button>
                  </div>
                </div>

                {/* Customer Name & Mobile Number */}
                <div className="space-y-3">
                  <div>
                    <label htmlFor="checkout-customer-name" className="block text-xs font-semibold text-slate-800 mb-1">
                      Customer Name <span className="text-rose-600">*</span>
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="checkout-customer-name"
                        type="text"
                        required
                        autoComplete="name"
                        maxLength={80}
                        value={guestName}
                        onChange={(e) => handleSetGuestName(e.target.value)}
                        placeholder="Enter your full name"
                        className={`w-full pl-9 pr-3 py-2.5 text-sm border rounded-xl focus:outline-none focus:ring-2 ${
                          checkoutErrors.name
                            ? 'border-rose-400 focus:ring-rose-500/20 bg-rose-50/40'
                            : 'border-slate-200 focus:ring-violet-500/25'
                        }`}
                      />
                    </div>
                    {checkoutErrors.name && (
                      <p className="mt-1 text-xs text-rose-600">{checkoutErrors.name}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="checkout-customer-phone" className="block text-xs font-semibold text-slate-800 mb-1">
                      Mobile Number <span className="text-rose-600">*</span>
                    </label>
                    <div className="relative">
                      <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="checkout-customer-phone"
                        type="tel"
                        inputMode="tel"
                        required
                        autoComplete="tel"
                        maxLength={20}
                        value={guestPhone}
                        onChange={(e) => handleSetGuestPhone(e.target.value)}
                        placeholder="+91 98765 43210"
                        className={`w-full pl-9 pr-3 py-2.5 text-sm border rounded-xl font-mono focus:outline-none focus:ring-2 ${
                          checkoutErrors.phone
                            ? 'border-rose-400 focus:ring-rose-500/20 bg-rose-50/40'
                            : 'border-slate-200 focus:ring-violet-500/25'
                        }`}
                      />
                    </div>
                    {checkoutErrors.phone && (
                      <p className="mt-1 text-xs text-rose-600">{checkoutErrors.phone}</p>
                    )}
                  </div>

                  {/* WhatsApp Updates Consent Checkbox */}
                  <label
                    htmlFor="checkout-whatsapp-consent"
                    className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                      whatsappConsent
                        ? 'border-emerald-400 bg-emerald-50/80'
                        : 'border-slate-200 bg-slate-50/70 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      id="checkout-whatsapp-consent"
                      type="checkbox"
                      checked={whatsappConsent}
                      onChange={(e) => setWhatsappConsent(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 accent-emerald-600 shrink-0"
                    />
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        <MessageCircle
                          className={`w-3.5 h-3.5 shrink-0 ${
                            whatsappConsent ? 'text-emerald-600' : 'text-slate-500'
                          }`}
                        />
                        Receive live order updates on WhatsApp
                      </span>
                      <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                        I consent to receive order confirmation, prep time ETA, and food-ready alerts on WhatsApp
                        {guestPhone.trim() ? ` at ${guestPhone.trim()}` : ''}.
                      </p>
                    </div>
                  </label>
                </div>

                {/* Notes, Priority & Scheduled Ordering */}
                <div className="space-y-2.5 pt-1 border-t border-slate-100">
                  <div>
                    <label htmlFor="checkout-kitchen-notes" className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Kitchen Notes (optional)
                    </label>
                    <input
                      id="checkout-kitchen-notes"
                      value={cookingNotes}
                      onChange={(e) => setCookingNotes(e.target.value)}
                      maxLength={300}
                      placeholder="e.g., Less spicy, serve starters first"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="checkout-priority" className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Order Priority
                      </label>
                      <select
                        id="checkout-priority"
                        value={orderPriority}
                        onChange={(e) => setOrderPriority(e.target.value as NonNullable<OrderRecord['priority']>)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="normal">Standard</option>
                        <option value="rush">Rush (Express Prep)</option>
                        <option value="vip">VIP Table</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="checkout-schedule" className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Schedule For (optional)
                      </label>
                      <input
                        id="checkout-schedule"
                        type="datetime-local"
                        value={scheduledFor}
                        onChange={(e) => setScheduledFor(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                </div>

                {/* Final Total Breakdown */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatMoney(subtotal, restaurant.currency)}</span>
                  </div>
                  {discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700 font-medium">
                      <span>Discount ({appliedCoupon})</span>
                      <span className="font-mono tabular-nums">-{formatMoney(discountAmount, restaurant.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600">
                    <span>{restaurant.currency === 'INR' ? `GST (${restaurant.taxRate}%)` : `VAT (${restaurant.taxRate}%)`}</span>
                    <span className="font-mono tabular-nums">{formatMoney(tax.taxAmount, restaurant.currency)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                    <span>Total Payable</span>
                    <span className="font-mono tabular-nums">{formatMoney(tax.totalAmount, restaurant.currency)}</span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={placing || !table.qrActive}
                  className="w-full py-3.5 text-sm font-semibold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {placing
                    ? 'Confirming Order...'
                    : `Confirm Order (${formatMoney(tax.totalAmount, restaurant.currency)})`}
                </button>
              </form>
            )}

            {checkoutStep === 'confirmed' && confirmedOrder && (
              <div className="space-y-4">
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 text-center space-y-1.5">
                  <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                  <h3 className="text-lg font-bold text-emerald-950">Order Confirmed!</h3>
                  <p className="text-xs text-emerald-800">
                    Your order <span className="font-mono font-bold">{confirmedOrder.orderNumber}</span> for Table{' '}
                    <span className="font-semibold">{confirmedOrder.tableNumber}</span> has been sent to your waiter.
                  </p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Customer Name</span>
                    <span className="font-semibold text-slate-900 text-right">{confirmedOrder.customerName}</span>
                  </div>
                  {confirmedOrder.customerPhone && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Mobile Number</span>
                      <span className="font-mono font-semibold text-slate-900">{confirmedOrder.customerPhone}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">WhatsApp Updates</span>
                    <span
                      className={`font-semibold inline-flex items-center gap-1 ${
                        confirmedOrder.whatsappUpdatesConsent ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      {confirmedOrder.whatsappUpdatesConsent ? 'Opted in' : 'Not enabled'}
                    </span>
                  </div>
                  <div className="border-t border-slate-200 pt-2 space-y-1">
                    {confirmedOrder.items.map((it, idx) => (
                      <div key={`${it.productId}-${idx}`} className="flex justify-between text-slate-700">
                        <span>
                          {it.quantity}× {it.name}
                        </span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(it.unitPrice * it.quantity, restaurant.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-between font-bold text-sm text-slate-900 pt-2 border-t border-slate-200">
                    <span>Total</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(confirmedOrder.totalAmount, restaurant.currency)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCart(false);
                      setCheckoutStep('cart');
                    }}
                    className="py-3 text-xs font-semibold border border-slate-200 text-slate-700 rounded-xl hover:bg-slate-50"
                  >
                    Order More
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCart(false);
                      setCheckoutStep('cart');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="py-3 text-xs font-semibold bg-violet-600 text-white rounded-xl hover:bg-violet-700"
                  >
                    Track Order Live
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
