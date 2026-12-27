import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChefHat,
  Heart,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu as MenuIcon,
  Package,
  Printer,
  QrCode,
  ReceiptText,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  TrendingUp,
  UtensilsCrossed,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AdvancedState,
  AppNotification,
  AuditLogRecord,
  BillingAnalyticsReport,
  CartItem,
  DeliveryStatus,
  FulfillmentSettings,
  KitchenStation,
  MenuCategory,
  MenuProduct,
  OrderItem,
  OrderRecord,
  OrderStatus,
  OrderType,
  PaymentMethodKey,
  PriorityChangeEntry,
  PurchaseOrder,
  Restaurant,
  RestaurantTable,
  ServiceRequestRecord,
  SettlementLeg,
  SettlementRecord,
  SplitBillMode,
  StaffTask,
  StockTransfer,
  TableSession,
  UserRole,
  WasteLog,
  Branch,
} from './types.ts';
import {
  connectRealtimeWs,
  getSoundMuted,
  playRealtimeAlertChime,
  resolveChimeKindForNotification,
  setSoundMuted as persistSoundMuted,
} from './lib/realtimeClient.ts';
import {
  DEFAULT_FULFILLMENT_SETTINGS,
  buildPickupQrPayload,
  generatePickupPin,
} from './lib/fulfillment.ts';
import {
  INITIAL_AUDIT_LOGS,
  INITIAL_BRANCHES,
  INITIAL_CATEGORIES,
  INITIAL_ORDERS,
  INITIAL_PRODUCTS,
  INITIAL_RESTAURANTS,
  INITIAL_SERVICE_REQUESTS,
  INITIAL_STAFF,
  INITIAL_TABLES,
} from './lib/demoData.ts';
import { loadAdvancedState, saveAdvancedState } from './lib/advancedData.ts';
import { calculateLocalTax, ROLE_LABELS } from './lib/format.ts';
import {
  canTransitionDeliveryStatus,
  canTransitionOrderStatus,
  classifyItemStation,
  computeParentStatusFromItems,
  isOrderVisibleToKitchen,
} from './lib/restaurantIntelligence.ts';
import type { CsvImportPreview } from './lib/menuCsv.ts';
import type { User } from 'firebase/auth';
import {
  deleteLocalDoc,
  loadLocalPublicMenu,
  loadLocalWorkspace,
  saveLocalCollection,
  saveLocalDoc,
  submitServiceRequestToLocalDb,
} from './lib/localDbClient.ts';
import {
  signInWithGoogleFirebase,
  signOutFirebase,
  subscribeFirebaseAuth,
} from './lib/firebase.ts';
import {
  isFirebaseAdminUser,
  subscribeOrdersFromFirestore,
  syncCatalogSnapshotToFirestore,
  syncFirebaseUserProfile,
  syncOrderToFirestore,
  syncServiceRequestToFirestore,
} from './lib/firebaseSync.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { OrdersView } from './components/OrdersView.tsx';
import { KitchenView } from './components/KitchenView.tsx';
import { TablesQrView } from './components/TablesQrView.tsx';
import { MenuManagerView } from './components/MenuManagerView.tsx';
import { WaiterView } from './components/WaiterView.tsx';
import { AdminPanelView } from './components/AdminPanelView.tsx';
import { CustomerMenuView } from './components/CustomerMenuView.tsx';
import { AiStudioView } from './components/AiStudioView.tsx';
import { SettlementView } from './components/SettlementView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { CrmView } from './components/CrmView.tsx';
import { AnalyticsOpsView } from './components/AnalyticsOpsView.tsx';
import { PermissionCenterView } from './components/PermissionCenterView.tsx';
import { AccessDeniedView } from './components/AccessDeniedView.tsx';
import { ChangePasswordModal, StaffAuthView } from './components/StaffAuthView.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import {
  NAV_PERMISSION_MAP,
  hasEffectivePermission,
  type EffectiveRbacSession,
  type RbacAuthStatus,
} from './lib/rbacCatalog.ts';

type NavKey =
  | 'dashboard'
  | 'orders'
  | 'kitchen'
  | 'waiter'
  | 'tables'
  | 'menu'
  | 'settlement'
  | 'inventory'
  | 'ai_studio'
  | 'crm'
  | 'analytics_ops'
  | 'customer'
  | 'permissions'
  | 'admin_panel';

const ROLE_DEFAULT_NAV: Record<UserRole, NavKey> = {
  admin: 'admin_panel',
  owner: 'dashboard',
  manager: 'orders',
  cashier: 'settlement',
  waiter: 'waiter',
  kitchen: 'kitchen',
  customer: 'customer',
};

const NAV_ITEMS: { key: NavKey; label: string; icon: typeof LayoutDashboard; roles: UserRole[] }[] = [
  { key: 'admin_panel', label: 'Admin Panel', icon: Shield, roles: ['admin', 'owner'] },
  { key: 'dashboard', label: 'Overview', icon: LayoutDashboard, roles: ['owner', 'manager', 'admin'] },
  { key: 'orders', label: 'Live Orders', icon: ReceiptText, roles: ['owner', 'manager', 'cashier', 'waiter', 'admin'] },
  { key: 'kitchen', label: 'Kitchen Display', icon: ChefHat, roles: ['owner', 'manager', 'kitchen', 'admin'] },
  { key: 'waiter', label: 'Waiter Floor', icon: Users, roles: ['owner', 'manager', 'waiter', 'admin'] },
  { key: 'tables', label: 'Tables & QR', icon: QrCode, roles: ['owner', 'manager', 'waiter', 'admin'] },
  { key: 'menu', label: 'Digital Menu', icon: UtensilsCrossed, roles: ['owner', 'manager', 'admin'] },
  { key: 'settlement', label: 'Split & Settle', icon: Wallet, roles: ['owner', 'manager', 'cashier', 'admin'] },
  { key: 'inventory', label: 'Inventory & Supply', icon: Package, roles: ['owner', 'manager', 'kitchen', 'admin'] },
  { key: 'ai_studio', label: 'AI Hub', icon: Sparkles, roles: ['owner', 'manager', 'admin'] },
  { key: 'crm', label: 'CRM & WhatsApp', icon: Heart, roles: ['owner', 'manager', 'admin'] },
  { key: 'analytics_ops', label: 'Analytics & Ops', icon: TrendingUp, roles: ['owner', 'manager', 'admin'] },
  { key: 'permissions', label: 'Permissions & RBAC', icon: ShieldCheck, roles: ['owner', 'manager', 'admin'] },
  { key: 'customer', label: 'Customer QR View', icon: Smartphone, roles: ['owner', 'manager', 'cashier', 'waiter', 'kitchen', 'customer', 'admin'] },
];

export default function App() {
  const [role, setRole] = useState<UserRole>('admin');
  const [activeNav, setActiveNav] = useState<NavKey>('admin_panel');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');

  // Domain State (Connected single-brand multi-branch)
  const [restaurants, setRestaurants] = useState<Restaurant[]>(INITIAL_RESTAURANTS);
  const [activeRestaurantId, setActiveRestaurantId] = useState<string>(INITIAL_RESTAURANTS[0].restaurantId);
  const [branches, setBranches] = useState<Branch[]>(INITIAL_BRANCHES);
  const [activeBranchId, setActiveBranchId] = useState<string>('all');
  const [categories, setCategories] = useState<MenuCategory[]>(INITIAL_CATEGORIES);
  const [products, setProducts] = useState<MenuProduct[]>(INITIAL_PRODUCTS);
  const [tables, setTables] = useState<RestaurantTable[]>(INITIAL_TABLES);
  const [orders, setOrders] = useState<OrderRecord[]>(INITIAL_ORDERS);
  const [serviceRequests, setServiceRequests] = useState<ServiceRequestRecord[]>(INITIAL_SERVICE_REQUESTS);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [tableSessions, setTableSessions] = useState<TableSession[]>([]);
  const [billingReport, setBillingReport] = useState<BillingAnalyticsReport | null>(null);
  const [soundMuted, setSoundMutedState] = useState<boolean>(() => getSoundMuted());
  const [liveAlertToast, setLiveAlertToast] = useState<{ title: string; message: string; eventType: string } | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>(INITIAL_AUDIT_LOGS);
  const [advanced, setAdvanced] = useState<AdvancedState>(() => loadAdvancedState());

  // Dynamic RBAC State (session token held strictly in memory, never localStorage)
  const [rbacToken, setRbacToken] = useState('');
  const [rbacSession, setRbacSession] = useState<EffectiveRbacSession | null>(null);
  const [rbacAuthStatus, setRbacAuthStatus] = useState<RbacAuthStatus | null>(null);
  const [rbacAuthChecked, setRbacAuthChecked] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const rbacTokenRef = useRef(rbacToken);
  rbacTokenRef.current = rbacToken;
  const localDbHydratedRef = useRef(false);

  // Firebase Auth & Firestore Cloud Sync State
  const [firebaseAuthReady, setFirebaseAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [firebaseCatalogBusy, setFirebaseCatalogBusy] = useState(false);
  const [firebaseFatalError, setFirebaseFatalError] = useState<Error | null>(null);
  const firebaseUserRef = useRef<User | null>(null);
  firebaseUserRef.current = firebaseUser;

  useEffect(() => {
    const unsubscribe = subscribeFirebaseAuth(({ authReady, user }) => {
      setFirebaseAuthReady(authReady);
      setFirebaseUser(user);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!firebaseAuthReady || !firebaseUser) return;
    let active = true;
    void syncFirebaseUserProfile(firebaseUser).catch((err) => {
      if (active) {
        setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
      }
    });
    const unsubscribeOrders = subscribeOrdersFromFirestore(firebaseUser, (cloudOrders) => {
      if (!active || cloudOrders.length === 0) return;
      setOrders((prev) => {
        const cloudById = new Map(cloudOrders.map((o) => [o.id, o]));
        let changed = false;
        const next = prev.map((existing) => {
          const match = cloudById.get(existing.id);
          if (!match) return existing;
          if (match.status !== existing.status) {
            changed = true;
            return { ...existing, status: match.status as OrderStatus };
          }
          return existing;
        });
        return changed ? next : prev;
      });
    });
    return () => {
      active = false;
      unsubscribeOrders();
    };
  }, [firebaseAuthReady, firebaseUser?.uid]);

  if (firebaseFatalError) {
    throw firebaseFatalError;
  }

  useEffect(() => {
    saveAdvancedState(advanced);
    const activeToken = rbacTokenRef.current;
    if (!activeToken || !localDbHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      void saveLocalDoc('advanced', 'default', advanced, activeToken);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [advanced]);

  const [customerTableId, setCustomerTableId] = useState<string>(INITIAL_TABLES[0].id);
  const [fulfillmentSettings, setFulfillmentSettings] = useState<FulfillmentSettings>(DEFAULT_FULFILLMENT_SETTINGS);
  const [kotOrder, setKotOrder] = useState<OrderRecord | null>(null);
  const [qrBanner, setQrBanner] = useState('');
  const broadcastRef = useRef<BroadcastChannel | null>(null);
  const roleRef = useRef<UserRole>(role);
  roleRef.current = role;

  const activeRestaurant = useMemo(
    () => restaurants.find((r) => r.restaurantId === activeRestaurantId) || restaurants[0],
    [restaurants, activeRestaurantId],
  );
  const activeCustomerTable = useMemo(
    () => tables.find((t) => t.id === customerTableId) || tables[0],
    [tables, customerTableId],
  );
  const activeCustomerBranch = useMemo(
    () =>
      branches.find((b) => b.id === (activeCustomerTable.branchId || 'br-bandra')) ||
      branches[0],
    [branches, activeCustomerTable.branchId],
  );

  useEffect(() => {
    const rId = activeRestaurant.restaurantId;
    if (!rId) return;
    let active = true;
    fetch(`/api/fulfillment/settings?restaurantId=${encodeURIComponent(rId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { settings?: FulfillmentSettings } | null) => {
        if (active && data?.settings) {
          setFulfillmentSettings(data.settings);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeRestaurant.restaurantId]);

  const handleSaveFulfillmentSettings = async (next: FulfillmentSettings) => {
    const token = rbacTokenRef.current;
    const res = await fetch('/api/fulfillment/settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        ...next,
      }),
    });
    const data = (await res.json().catch(() => null)) as { settings?: FulfillmentSettings; error?: string } | null;
    if (!res.ok) {
      throw new Error(data?.error || 'Unable to save fulfillment settings.');
    }
    if (data?.settings) {
      setFulfillmentSettings(data.settings);
    } else {
      setFulfillmentSettings(next);
    }
  };

  const handleVerifyPickupPin = async (orderId: string, pin: string): Promise<{ ok: boolean; error?: string }> => {
    const token = rbacTokenRef.current;
    try {
      const res = await fetch(`/api/orders/live/${encodeURIComponent(orderId)}/verify-pickup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          restaurantId: activeRestaurant.restaurantId,
          pin,
          markCompleted: true,
        }),
      });
      const data = (await res.json().catch(() => null)) as { order?: OrderRecord; error?: string } | null;
      if (!res.ok || !data?.order) {
        return { ok: false, error: data?.error || 'Invalid pickup PIN.' };
      }
      setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order! : o)));
      setSyncMessage(`Takeaway pickup verified for ${data.order.orderNumber}.`);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error while verifying pickup PIN.' };
    }
  };

  const handleFirebaseSignIn = async () => {
    const user = await signInWithGoogleFirebase();
    setFirebaseUser(user);
    setSyncMessage(`Google connected: ${user.email || user.displayName || 'Firebase User'}.`);
  };

  const handleFirebaseSignOut = async () => {
    await signOutFirebase();
    setFirebaseUser(null);
    setSyncMessage('Disconnected Google Firebase session.');
  };

  const handlePublishCatalogToFirestore = async () => {
    setFirebaseCatalogBusy(true);
    try {
      let activeUser = firebaseUserRef.current;
      if (!activeUser) {
        activeUser = await signInWithGoogleFirebase();
        setFirebaseUser(activeUser);
      }
      if (!isFirebaseAdminUser(activeUser)) {
        setSyncMessage('Sign in with the admin Google account (fyntrictech@gmail.com) to publish the catalog to Firestore.');
        return;
      }
      const result = await syncCatalogSnapshotToFirestore(activeUser, {
        restaurant: activeRestaurant,
        branches,
        categories,
        products,
        tables,
        fulfillmentSettings,
      });
      setSyncMessage(`Synced ${result.syncedCount} restaurant catalog documents to Cloud Firestore.`);
    } catch (err) {
      setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setFirebaseCatalogBusy(false);
    }
  };
  const filteredTables = useMemo(() => {
    if (activeBranchId === 'all') return tables;
    return tables.filter((t) => (t.branchId || 'br-bandra') === activeBranchId);
  }, [tables, activeBranchId]);
  const filteredOrders = useMemo(() => {
    if (activeBranchId === 'all') return orders;
    return orders.filter((o) => (o.branchId || 'br-bandra') === activeBranchId);
  }, [orders, activeBranchId]);
  const filteredServiceRequests = useMemo(() => {
    if (activeBranchId === 'all') return serviceRequests;
    const allowedTableIds = new Set(filteredTables.map((t) => t.id));
    return serviceRequests.filter((sr) => allowedTableIds.has(sr.tableId));
  }, [serviceRequests, filteredTables, activeBranchId]);
  const effectiveProducts = useMemo(() => {
    const scopeKey = activeBranchId !== 'all' ? activeBranchId : activeRestaurantId;
    const overrides =
      advanced.branchPriceOverrides[scopeKey] ||
      advanced.branchPriceOverrides[activeRestaurantId] ||
      {};
    return products.map((p) => {
      const explicitBranchPrice =
        activeBranchId !== 'all' ? p.branchPrices?.[activeBranchId] : undefined;
      const withPrice =
        explicitBranchPrice !== undefined
          ? { ...p, price: explicitBranchPrice, discountPrice: undefined }
          : overrides[p.id] !== undefined
            ? { ...p, price: overrides[p.id], discountPrice: undefined }
            : p;
      if (activeBranchId === 'all') return withPrice;
      const brAvail = p.branchAvailability?.[activeBranchId];
      return {
        ...withPrice,
        available: brAvail !== undefined ? brAvail : withPrice.available,
      };
    });
  }, [products, advanced.branchPriceOverrides, activeRestaurantId, activeBranchId]);
  const customerProducts = useMemo(() => {
    const brId = activeCustomerBranch?.id || 'br-bandra';
    const overrides =
      advanced.branchPriceOverrides[brId] ||
      advanced.branchPriceOverrides[activeRestaurantId] ||
      {};
    return products.map((p) => {
      const explicitBranchPrice = p.branchPrices?.[brId];
      const withPrice =
        explicitBranchPrice !== undefined
          ? { ...p, price: explicitBranchPrice, discountPrice: undefined }
          : overrides[p.id] !== undefined
            ? { ...p, price: overrides[p.id], discountPrice: undefined }
            : p;
      const brAvail = p.branchAvailability?.[brId];
      return {
        ...withPrice,
        available: brAvail !== undefined ? brAvail : withPrice.available,
      };
    });
  }, [products, advanced.branchPriceOverrides, activeRestaurantId, activeCustomerBranch]);

  const deductIngredientsForItems = (
    items: { productId: string; quantity: number }[],
    restaurantId: string,
  ) => {
    setAdvanced((prev) => {
      const deltas = new Map<string, number>();
      for (const item of items) {
        const recipeLines = prev.recipes.filter((r) => r.productId === item.productId);
        for (const line of recipeLines) {
          deltas.set(
            line.ingredientId,
            (deltas.get(line.ingredientId) || 0) + line.qtyPerServing * item.quantity,
          );
        }
      }
      if (deltas.size === 0) return prev;

      const lowAlerts: string[] = [];
      const nextIngredients = prev.ingredients.map((ing) => {
        const isBranchMatch = ing.restaurantId === restaurantId;
        const delta = deltas.get(ing.id);
        if (!delta) return ing;
        if (!isBranchMatch && prev.ingredients.some((other) => other.restaurantId === restaurantId && other.id === ing.id)) {
          return ing;
        }
        const nextQty = Math.max(0, Math.round((ing.stockQty - delta) * 100) / 100);
        if (nextQty <= ing.reorderLevel && ing.stockQty > ing.reorderLevel) {
          lowAlerts.push(`${ing.name} (${nextQty} ${ing.unit} remaining)`);
        }
        return { ...ing, stockQty: nextQty };
      });

      const nextEvents = lowAlerts.length
        ? [
            ...lowAlerts.map((msg, idx) => ({
              id: `evt-auto-${Date.now()}-${idx}`,
              ruleTitle: 'Automatic Low-Stock Notifications',
              channel: 'WhatsApp',
              summary: `Auto-deducted recipe stock: ${msg} fell below reorder threshold.`,
              createdAt: new Date().toISOString(),
            })),
            ...prev.automationEvents,
          ].slice(0, 40)
        : prev.automationEvents;

      return {
        ...prev,
        ingredients: nextIngredients,
        automationEvents: nextEvents,
      };
    });
  };

  // Startup URL QR parameter handling
  useEffect(() => {

    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view');
    const rParam = params.get('r');
    const bParam = params.get('b');
    const tParam = params.get('t') || params.get('table');
    const tokenParam = params.get('token');

    const navParam = params.get('nav') as NavKey | null;
    if (navParam && NAV_ITEMS.some((i) => i.key === navParam)) {
      setActiveNav(navParam);
    }

    if (viewParam === 'customer' || Boolean(tParam)) {
      setRole('customer');
      setActiveNav('customer');
      if (rParam) setActiveRestaurantId(rParam);
      if (bParam) setActiveBranchId(bParam);
      if (tParam) setCustomerTableId(tParam);
      if (tokenParam) {
        fetch(`/api/qr/verify?token=${encodeURIComponent(tokenParam)}`)
          .then((r) => r.json())
          .then((data: { valid?: boolean; restaurantId?: string; tableId?: string; tableNumber?: string }) => {
            if (data.valid && data.restaurantId && data.tableId) {
              setActiveRestaurantId(data.restaurantId);
              setCustomerTableId(data.tableId);
              setQrBanner(`Table ${data.tableNumber || data.tableId} detected automatically — browse & order.`);
            } else {
              setQrBanner('QR signature could not be verified. Select your table manually.');
            }
          })
          .catch(() => {});
      }
    }

    // Check whether initial Admin credentials have been configured
    fetch('/api/rbac/auth/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((status: RbacAuthStatus | null) => {
        if (status) setRbacAuthStatus(status);
      })
      .catch(() => {})
      .finally(() => setRbacAuthChecked(true));
  }, []);

  // Load persisted public menu data (branches, categories, products, tables, restaurants) from local SQLite DB on startup
  useEffect(() => {
    let cancelled = false;
    loadLocalPublicMenu()
      .then((menu) => {
        if (cancelled || !menu) return;
        if (menu.restaurants.length > 0) setRestaurants(menu.restaurants);
        if (menu.branches.length > 0) setBranches(menu.branches);
        if (menu.categories.length > 0) setCategories(menu.categories);
        if (menu.products.length > 0) setProducts(menu.products);
        if (menu.tables.length > 0) setTables(menu.tables);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Load full staff workspace from local SQLite DB once authenticated
  useEffect(() => {
    if (!rbacToken || !rbacSession) return;
    if (localDbHydratedRef.current) return;
    localDbHydratedRef.current = true;
    let cancelled = false;
    loadLocalWorkspace(rbacToken)
      .then((ws) => {
        if (cancelled || !ws) return;
        if (ws.restaurants.length > 0) {
          setRestaurants(ws.restaurants);
        } else {
          void saveLocalCollection(
            'restaurants',
            restaurants.map((r) => ({ id: r.restaurantId, data: r })),
            rbacToken,
          );
        }
        if (ws.branches.length > 0) {
          setBranches(ws.branches);
        } else {
          void saveLocalCollection(
            'branches',
            branches.map((b) => ({ id: b.id, data: b })),
            rbacToken,
          );
        }
        if (ws.categories.length > 0) {
          setCategories(ws.categories);
        } else {
          void saveLocalCollection(
            'categories',
            categories.map((c) => ({ id: c.id, data: c })),
            rbacToken,
          );
        }
        if (ws.products.length > 0) {
          setProducts(ws.products);
        } else {
          void saveLocalCollection(
            'products',
            products.map((p) => ({ id: p.id, data: p })),
            rbacToken,
          );
        }
        if (ws.tables.length > 0) {
          setTables(ws.tables);
        } else {
          void saveLocalCollection(
            'tables',
            tables.map((t) => ({ id: t.id, data: t })),
            rbacToken,
          );
        }
        if (ws.orders.length > 0) {
          setOrders((prev) => {
            const map = new Map<string, OrderRecord>();
            for (const o of prev) map.set(o.id, o);
            for (const lo of ws.orders) map.set(lo.id, { ...(map.get(lo.id) || lo), ...lo });
            return Array.from(map.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
          });
        }
        if (ws.serviceRequests.length > 0) setServiceRequests(ws.serviceRequests);
        if (ws.auditLogs.length > 0) setAuditLogs(ws.auditLogs);
        if (ws.advanced) {
          setAdvanced((prev) => ({ ...prev, ...ws.advanced }));
        } else {
          void saveLocalDoc('advanced', 'default', advanced, rbacToken);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [rbacToken, rbacSession]);

  // Real-time order synchronization across devices (SSE) and browser tabs (BroadcastChannel)
  useEffect(() => {
    const mergeIncomingOrder = (incoming: OrderRecord, isNew: boolean) => {
      setOrders((prev) => {
        const exists = prev.some((o) => o.id === incoming.id);
        if (exists) {
          return prev.map((o) => (o.id === incoming.id ? { ...o, ...incoming } : o));
        }
        return [incoming, ...prev];
      });
      if (isNew) {
        setTables((prev) =>
          prev.map((t) =>
            t.id === incoming.tableId ? { ...t, status: 'occupied', activeOrderId: incoming.id } : t,
          ),
        );
        if (roleRef.current !== 'customer') {
          setSyncMessage(
            `New ${incoming.source === 'qr' ? 'Google Lens QR' : incoming.source} order ${incoming.orderNumber} (Table ${incoming.tableNumber}) sent to Supplier & Kitchen Chief.`,
          );
        }
      }
    };

    // Hydrate any live orders already submitted to the server relay
    fetch(`/api/orders/live?restaurantId=${encodeURIComponent(activeRestaurantId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { orders?: OrderRecord[] } | null) => {
        if (!data?.orders?.length) return;
        setOrders((prev) => {
          const map = new Map<string, OrderRecord>();
          for (const o of prev) map.set(o.id, o);
          for (const live of data.orders!) {
            map.set(live.id, { ...(map.get(live.id) || live), ...live });
          }
          return Array.from(map.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
        });
      })
      .catch(() => {});

    // Hydrate persistent notifications for active restaurant
    fetch(`/api/notifications?restaurantId=${encodeURIComponent(activeRestaurantId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { notifications?: AppNotification[] } | null) => {
        if (Array.isArray(data?.notifications)) {
          setNotifications(data.notifications);
        }
      })
      .catch(() => {});

    // Server-Sent Events stream for real-time cross-device updates
    let es: EventSource | null = null;
    try {
      es = new EventSource(`/api/orders/stream?restaurantId=${encodeURIComponent(activeRestaurantId)}`);
      es.addEventListener('order:created', (evt) => {
        try {
          const order = JSON.parse((evt as MessageEvent).data) as OrderRecord;
          mergeIncomingOrder(order, true);
        } catch {}
      });
      es.addEventListener('order:updated', (evt) => {
        try {
          const order = JSON.parse((evt as MessageEvent).data) as OrderRecord;
          mergeIncomingOrder(order, false);
        } catch {}
      });
      es.addEventListener('notification', (evt) => {
        try {
          const notif = JSON.parse((evt as MessageEvent).data) as AppNotification;
          setNotifications((prev) =>
            prev.some((n) => n.dedupeKey === notif.dedupeKey || n.id === notif.id)
              ? prev
              : [notif, ...prev].slice(0, 200),
          );
        } catch {}
      });
      es.addEventListener('notification:updated', (evt) => {
        try {
          const notif = JSON.parse((evt as MessageEvent).data) as AppNotification;
          setNotifications((prev) => prev.map((n) => (n.id === notif.id ? notif : n)));
        } catch {}
      });
      es.addEventListener('rbac:updated', () => {
        const activeToken = rbacTokenRef.current;
        if (!activeToken) return;
        fetch('/api/rbac/me', { headers: { Authorization: `Bearer ${activeToken}` } })
          .then(async (r) => {
            if (r.status === 401) {
              setRbacToken('');
              setRbacSession(null);
              setSyncMessage('Your session ended because credentials or account status changed. Please sign in again.');
              return;
            }
            if (!r.ok) return;
            const data = (await r.json()) as { session?: EffectiveRbacSession };
            if (data?.session) setRbacSession(data.session);
          })
          .catch(() => {});
      });
    } catch {}

    // BroadcastChannel for zero-latency multi-tab updates in same browser
    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel('dineflow-orders');
      broadcastRef.current = ch;
      ch.onmessage = (evt) => {
        const msg = evt.data as { type?: string; order?: OrderRecord };
        if (!msg?.order || msg.order.restaurantId !== activeRestaurantId) return;
        mergeIncomingOrder(msg.order, msg.type === 'order:created');
      };
    }

    return () => {
      es?.close();
      ch?.close();
      broadcastRef.current = null;
    };
  }, [activeRestaurantId]);

  const upsertTableSession = (sess: TableSession) => {
    setTableSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === sess.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = sess;
        return next;
      }
      return [sess, ...prev];
    });
    setTables((prev) =>
      prev.map((t) => {
        if (t.id !== sess.tableId) return t;
        if (sess.status === 'closed' || sess.status === 'cancelled') {
          if (t.activeSessionId && t.activeSessionId !== sess.id) return t;
          return {
            ...t,
            status: 'available',
            activeSessionId: undefined,
            activeSessionCode: undefined,
            activeOrderId: undefined,
            runningTotal: 0,
            paidTotal: 0,
            remainingBalance: 0,
            roundCount: 0,
          };
        }
        return {
          ...t,
          status: 'occupied',
          activeSessionId: sess.id,
          activeSessionCode: sess.sessionCode,
          runningTotal: sess.totalAmount,
          paidTotal: sess.paidAmount,
          remainingBalance: sess.remainingBalance,
          roundCount: sess.roundCount,
        };
      }),
    );
  };

  const refreshTableSessionsAndBilling = () => {
    const rId = activeRestaurantId;
    if (!rId) return;
    const headers: Record<string, string> = rbacTokenRef.current
      ? { Authorization: `Bearer ${rbacTokenRef.current}` }
      : {};
    fetch(`/api/table-sessions?restaurantId=${encodeURIComponent(rId)}`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { sessions?: TableSession[] } | null) => {
        if (Array.isArray(data?.sessions)) {
          setTableSessions(data.sessions);
        }
      })
      .catch(() => {});
    const brQuery = activeBranchId !== 'all' ? `&branchId=${encodeURIComponent(activeBranchId)}` : '';
    fetch(`/api/analytics/billing?restaurantId=${encodeURIComponent(rId)}${brQuery}`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { report?: BillingAnalyticsReport } | null) => {
        if (data?.report) setBillingReport(data.report);
      })
      .catch(() => {});
  };

  useEffect(() => {
    refreshTableSessionsAndBilling();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRestaurantId, activeBranchId, rbacToken]);

  // Bidirectional /ws/realtime socket for Table Sessions, Rounds, Partial Payments & Sound Alerts
  useEffect(() => {
    let toastTimer: number | null = null;
    const disconnect = connectRealtimeWs({
      restaurantId: activeRestaurantId,
      role,
      tableId: role === 'customer' ? customerTableId : undefined,
      onOrderCreated: (incoming) => {
        setOrders((prev) =>
          prev.some((o) => o.id === incoming.id) ? prev : [incoming, ...prev],
        );
      },
      onOrderUpdated: (incoming) => {
        setOrders((prev) =>
          prev.map((o) => (o.id === incoming.id ? { ...o, ...incoming } : o)),
        );
      },
      onSessionUpdated: (sess) => {
        upsertTableSession(sess);
        const brQuery = activeBranchId !== 'all' ? `&branchId=${encodeURIComponent(activeBranchId)}` : '';
        fetch(`/api/analytics/billing?restaurantId=${encodeURIComponent(activeRestaurantId)}${brQuery}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { report?: BillingAnalyticsReport } | null) => {
            if (d?.report) setBillingReport(d.report);
          })
          .catch(() => {});
      },
      onTableUpdated: (tbl) => {
        setTables((prev) => prev.map((t) => (t.id === tbl.id ? { ...t, ...tbl } : t)));
      },
      onNotification: (notif) => {
        let isNewNotif = false;
        setNotifications((prev) => {
          if (prev.some((n) => n.dedupeKey === notif.dedupeKey || n.id === notif.id)) {
            return prev;
          }
          isNewNotif = true;
          return [notif, ...prev].slice(0, 200);
        });
        if (!isNewNotif) return;
        const currentRole = roleRef.current;
        const matchesRole =
          notif.targetRole === 'all' ||
          notif.targetRole === currentRole ||
          (currentRole === 'owner' && notif.targetRole === 'admin') ||
          (currentRole === 'manager' && notif.targetRole === 'admin');
        if (matchesRole) {
          playRealtimeAlertChime(resolveChimeKindForNotification(notif));
          setLiveAlertToast({
            title: notif.title,
            message: notif.message,
            eventType: notif.eventType,
          });
          if (toastTimer) window.clearTimeout(toastTimer);
          toastTimer = window.setTimeout(() => setLiveAlertToast(null), 5000);
        }
      },
      onNotificationUpdated: (notif) => {
        setNotifications((prev) => prev.map((n) => (n.id === notif.id ? notif : n)));
      },
    });
    return () => {
      if (toastTimer) window.clearTimeout(toastTimer);
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRestaurantId, role, customerTableId]);

  const toggleSoundMute = () => {
    setSoundMutedState((prev) => {
      const next = !prev;
      persistSoundMuted(next);
      return next;
    });
  };

  const PENDING_ORDERS_STORAGE_KEY = 'dineflow_pending_qr_orders_v1';

  const enqueuePendingOrder = (order: OrderRecord) => {
    try {
      const raw = window.localStorage.getItem(PENDING_ORDERS_STORAGE_KEY);
      const list = raw ? (JSON.parse(raw) as OrderRecord[]) : [];
      const next = [order, ...list.filter((o) => o.id !== order.id)].slice(0, 25);
      window.localStorage.setItem(PENDING_ORDERS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const dequeuePendingOrder = (orderId: string) => {
    try {
      const raw = window.localStorage.getItem(PENDING_ORDERS_STORAGE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw) as OrderRecord[];
      const next = list.filter((o) => o.id !== orderId);
      window.localStorage.setItem(PENDING_ORDERS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const flushPendingOrders = () => {
    try {
      const raw = window.localStorage.getItem(PENDING_ORDERS_STORAGE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw) as OrderRecord[];
      if (!Array.isArray(list) || list.length === 0) return;
      list.forEach((ord) => {
        fetch('/api/orders/live', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ord),
        })
          .then((res) => {
            if (res.ok) dequeuePendingOrder(ord.id);
          })
          .catch(() => {});
      });
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    flushPendingOrders();
    const onOnline = () => flushPendingOrders();
    window.addEventListener('online', onOnline);
    const retryTimer = window.setInterval(flushPendingOrders, 15_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.clearInterval(retryTimer);
    };
  }, []);

  const relayNewOrder = (order: OrderRecord) => {
    broadcastRef.current?.postMessage({ type: 'order:created', order });
    if (firebaseUserRef.current) {
      void syncOrderToFirestore(order, firebaseUserRef.current).catch((err) => {
        setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
      });
    }
    fetch('/api/orders/live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(order),
    })
      .then(async (res) => {
        if (!res.ok) {
          enqueuePendingOrder(order);
          return;
        }
        dequeuePendingOrder(order.id);
        const body = (await res.json().catch(() => null)) as {
          order?: OrderRecord;
          session?: TableSession;
          consentToken?: string;
        } | null;
        if (body?.order) {
          setOrders((prev) => prev.map((o) => (o.id === body.order!.id ? body.order! : o)));
        }
        if (body?.session) {
          upsertTableSession(body.session);
        }
        if (body?.consentToken) {
          window.dispatchEvent(
            new CustomEvent('dineflow:consent-token', {
              detail: { orderId: order.id, token: body.consentToken },
            }),
          );
        }
      })
      .catch(() => {
        enqueuePendingOrder(order);
        setSyncMessage('Network hiccup — order saved safely and will retry automatically.');
      });
  };

  const relayOrderUpdate = (
    updated: OrderRecord,
    patch: Omit<Partial<OrderRecord>, 'prepPausedAtMs'> & { prepPausedAtMs?: number | null },
  ) => {
    broadcastRef.current?.postMessage({ type: 'order:updated', order: updated });
    if (firebaseUserRef.current) {
      void syncOrderToFirestore(updated, firebaseUserRef.current).catch((err) => {
        setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
      });
    }
    fetch(`/api/orders/live/${encodeURIComponent(updated.id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(rbacTokenRef.current ? { Authorization: `Bearer ${rbacTokenRef.current}` } : {}),
      },
      body: JSON.stringify({
        restaurantId: updated.restaurantId,
        ...patch,
        order: updated,
      }),
    })
      .then(async (res) => {
        if (res.status === 403 || res.status === 409) {
          const err = await res.json().catch(() => ({ error: 'Action blocked by server.' }));
          setSyncMessage(err.error || 'Action denied by server RBAC.');
          return;
        }
        const data = (await res.json().catch(() => null)) as { session?: TableSession } | null;
        if (data?.session) upsertTableSession(data.session);
      })
      .catch(() => {});
  };

  const executeServerOrderTransition = (
    orderId: string,
    nextStatus: OrderStatus,
    extra: {
      reason?: string;
      estimatedPrepMinutes?: number;
      actorLabel: string;
      auditAction: string;
      auditSummary: string;
    },
  ) => {
    const target = orders.find((o) => o.id === orderId);
    if (!target) return;
    if (!canTransitionOrderStatus(target.status, nextStatus)) {
      setSyncMessage(`Invalid transition from "${target.status}" to "${nextStatus}".`);
      return;
    }
    if (
      nextStatus === 'sent_to_kitchen' &&
      (target.kitchenTicketId || target.forwardedToKitchenAt)
    ) {
      setSyncMessage(`Order ${target.orderNumber} was already forwarded to the kitchen.`);
      return;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actorId = rbacSession?.user.id || 'staff';
    const localTicketId =
      nextStatus === 'sent_to_kitchen'
        ? `KOT-${target.orderNumber.replace(/[^A-Z0-9]/gi, '').slice(-4)}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`
        : undefined;

    const endpoint =
      nextStatus === 'sent_to_kitchen'
        ? `/api/orders/live/${encodeURIComponent(orderId)}/forward`
        : `/api/orders/live/${encodeURIComponent(orderId)}/transition`;

    fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(rbacTokenRef.current ? { Authorization: `Bearer ${rbacTokenRef.current}` } : {}),
      },
      body: JSON.stringify({
        restaurantId: target.restaurantId,
        nextStatus,
        reason: extra.reason,
        estimatedPrepMinutes: extra.estimatedPrepMinutes,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setSyncMessage(data?.error || 'Transition denied by server.');
          return;
        }
        if (data?.order) {
          const serverOrder = data.order as OrderRecord;
          setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...serverOrder } : o)));
          broadcastRef.current?.postMessage({ type: 'order:updated', order: serverOrder });
        }
        if (data?.session) {
          upsertTableSession(data.session as TableSession);
        }
      })
      .catch(() => {
        // Optimistic offline fallback so staff are never blocked during transient disconnects
        setOrders((prev) =>
          prev.map((order) => {
            if (order.id !== orderId) return order;
            const optimistic: OrderRecord = {
              ...order,
              status: nextStatus,
              ...(nextStatus === 'accepted_by_waiter'
                ? { acceptedByWaiterId: actorId, acceptedByWaiterName: extra.actorLabel, acceptedByWaiterAt: nowIso }
                : {}),
              ...(nextStatus === 'sent_to_kitchen'
                ? {
                    kitchenTicketId: order.kitchenTicketId || localTicketId,
                    forwardedByWaiterId: actorId,
                    forwardedByWaiterName: extra.actorLabel,
                    forwardedToKitchenAt: nowIso,
                  }
                : {}),
              ...(nextStatus === 'collected_by_waiter'
                ? { collectedByWaiterId: actorId, collectedByWaiterName: extra.actorLabel, collectedByWaiterAt: nowIso }
                : {}),
              ...(nextStatus === 'served'
                ? { servedAtMs: nowMs, servedByWaiterId: actorId, servedByWaiterName: extra.actorLabel }
                : {}),
              ...(nextStatus === 'cancelled'
                ? { rejectedReason: extra.reason, rejectedBy: extra.actorLabel, rejectedAt: nowIso }
                : {}),
              statusHistory: [
                ...order.statusHistory,
                { status: nextStatus, at: nowIso, by: extra.actorLabel, userId: actorId },
              ],
              updatedAt: nowIso,
            };
            broadcastRef.current?.postMessage({ type: 'order:updated', order: optimistic });
            return optimistic;
          }),
        );
      });
    pushAudit(extra.auditAction, 'order', orderId, extra.auditSummary);
  };

  const handleAcceptWaiterOrder = (orderId: string, actorName: string) => {
    executeServerOrderTransition(orderId, 'accepted_by_waiter', {
      actorLabel: actorName,
      auditAction: 'order.accepted_by_waiter',
      auditSummary: `Waiter ${actorName} accepted QR order.`,
    });
  };

  const handleForwardToKitchen = (orderId: string, actorName: string) => {
    executeServerOrderTransition(orderId, 'sent_to_kitchen', {
      actorLabel: actorName,
      auditAction: 'order.forwarded_to_kitchen',
      auditSummary: `Waiter ${actorName} forwarded order to kitchen.`,
    });
  };

  const handleRejectWaiterOrder = (orderId: string, reason: string, actorName: string) => {
    executeServerOrderTransition(orderId, 'cancelled', {
      reason,
      actorLabel: actorName,
      auditAction: 'order.rejected_by_waiter',
      auditSummary: `${actorName} rejected order: ${reason}`,
    });
  };

  const handleCollectOrder = (orderId: string, actorName: string) => {
    executeServerOrderTransition(orderId, 'collected_by_waiter', {
      actorLabel: actorName,
      auditAction: 'order.collected_by_waiter',
      auditSummary: `${actorName} confirmed food collection from kitchen.`,
    });
  };

  const handleServeOrder = (orderId: string, actorName: string) => {
    executeServerOrderTransition(orderId, 'served', {
      actorLabel: actorName,
      auditAction: 'order.served',
      auditSummary: `${actorName} confirmed food served to table.`,
    });
  };

  const handleAssignWaiter = (orderId: string, waiterName: string) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          assignedWaiterName: waiterName || undefined,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, { assignedWaiterName: waiterName || undefined });
        return updated;
      }),
    );
    pushAudit('order.waiter_assigned', 'order', orderId, `Assigned waiter: ${waiterName || 'unassigned'}.`);
  };

  const refreshRbacSession = () => {
    const activeToken = rbacTokenRef.current;
    if (!activeToken) return;
    fetch('/api/rbac/me', { headers: { Authorization: `Bearer ${activeToken}` } })
      .then(async (r) => {
        if (r.status === 401) {
          setRbacToken('');
          setRbacSession(null);
          return;
        }
        if (!r.ok) return;
        const data = (await r.json()) as { session?: EffectiveRbacSession };
        if (data?.session) setRbacSession(data.session);
      })
      .catch(() => {});
  };

  const handleRbacAuthenticated = (token: string, session: EffectiveRbacSession) => {
    setRbacToken(token);
    setRbacSession(session);
    setRbacAuthStatus((prev) =>
      prev ? { ...prev, initialized: true } : { initialized: true, hasEnvAdminPassword: false, superAdminUsername: session.user.username },
    );
    const primarySlug = session.roles[0]?.slug as UserRole | undefined;
    if (primarySlug && ROLE_DEFAULT_NAV[primarySlug]) {
      setRole(primarySlug);
      setActiveNav(ROLE_DEFAULT_NAV[primarySlug]);
    } else {
      const firstAllowed = NAV_ITEMS.find((item) => {
        if (item.key === 'customer') return true;
        const req = NAV_PERMISSION_MAP[item.key];
        return !req || hasEffectivePermission(session, req.module, req.action);
      });
      if (firstAllowed) setActiveNav(firstAllowed.key);
    }
    setSyncMessage(`Signed in as ${session.user.name} (@${session.user.username}).`);
  };

  const handleRbacSignOut = () => {
    localDbHydratedRef.current = false;
    setRbacToken('');
    setRbacSession(null);
    setShowChangePassword(false);
    setSyncMessage('');
    fetch('/api/rbac/auth/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((status: RbacAuthStatus | null) => {
        if (status) setRbacAuthStatus(status);
      })
      .catch(() => {});
  };

  const emitNotification = (params: {
    eventType: AppNotification['eventType'];
    targetRole: AppNotification['targetRole'];
    orderId?: string;
    orderNumber?: string;
    tableNumber?: string;
    title: string;
    message: string;
    dedupeKey: string;
  }) => {
    fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        ...params,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { notification?: AppNotification } | null) => {
        if (!data?.notification) return;
        const notif = data.notification;
        setNotifications((prev) =>
          prev.some((n) => n.dedupeKey === notif.dedupeKey || n.id === notif.id)
            ? prev
            : [notif, ...prev].slice(0, 200),
        );
      })
      .catch(() => {});
  };

  const handleAckNotification = (id: string, by: string) => {
    const nowIso = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) =>
        n.id === id ? { ...n, acknowledgedAt: n.acknowledgedAt || nowIso, acknowledgedBy: n.acknowledgedBy || by } : n,
      ),
    );
    fetch(`/api/notifications/${encodeURIComponent(id)}/ack`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        acknowledgedBy: by,
      }),
    }).catch(() => {});
  };

  const pushAudit = (action: string, entityType: string, entityId: string, summary: string) => {
    const entry: AuditLogRecord = {
      id: `aud-${Date.now()}-${Math.floor(Math.random() * 99)}`,
      restaurantId: activeRestaurant.restaurantId,
      actorUid: rbacSession?.user.id || 'local-session',
      actorRole: role,
      action,
      entityType,
      entityId,
      summary,
      createdAtMs: Date.now(),
    };
    setAuditLogs((prev) => [entry, ...prev]);
    void saveLocalDoc('auditLogs', entry.id, entry, rbacTokenRef.current);
  };

  const handleRoleChange = (nextRole: UserRole) => {
    setRole(nextRole);
    setActiveNav(ROLE_DEFAULT_NAV[nextRole]);
    setMobileMenuOpen(false);
  };

  const handleAdvanceStatus = (orderId: string, nextStatus: OrderStatus, actorName: string) => {
    const target = orders.find((o) => o.id === orderId);
    if (!target) return;
    if (!canTransitionOrderStatus(target.status, nextStatus)) {
      setSyncMessage(`Invalid order transition from "${target.status}" to "${nextStatus}".`);
      return;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        // Synchronize delivery status up to ready_for_pickup or picked_up, never auto-mark Delivered
        const nextDeliveryStatus: DeliveryStatus | undefined =
          order.orderType === 'delivery'
            ? nextStatus === 'preparing' && (!order.deliveryStatus || order.deliveryStatus === 'pending_preparation')
              ? 'preparing'
              : nextStatus === 'ready' && (!order.deliveryStatus || order.deliveryStatus === 'pending_preparation' || order.deliveryStatus === 'preparing')
                ? 'ready_for_pickup'
                : order.deliveryStatus
            : order.deliveryStatus;
        const patch: Partial<OrderRecord> = {
          status: nextStatus,
          ...(nextDeliveryStatus ? { deliveryStatus: nextDeliveryStatus } : {}),
          ...(nextStatus === 'preparing' && !order.prepStartedAtMs ? { prepStartedAtMs: nowMs } : {}),
          ...(nextStatus === 'ready' ? { waiterNotifiedAt: nowIso, customerNotifiedAt: nowIso } : {}),
          ...(nextStatus === 'served' ? { servedAtMs: nowMs } : {}),
          ...(nextStatus === 'completed' ? { completedAtMs: nowMs } : {}),
          statusHistory: [
            ...order.statusHistory,
            { status: nextStatus, at: nowIso, by: actorName },
          ],
          updatedAt: nowIso,
        };
        const updated: OrderRecord = { ...order, ...patch };
        relayOrderUpdate(updated, {
          status: patch.status,
          deliveryStatus: patch.deliveryStatus,
          prepStartedAtMs: patch.prepStartedAtMs,
          waiterNotifiedAt: patch.waiterNotifiedAt,
          customerNotifiedAt: patch.customerNotifiedAt,
          servedAtMs: patch.servedAtMs,
          completedAtMs: patch.completedAtMs,
          statusHistory: patch.statusHistory,
        });
        return updated;
      }),
    );
    pushAudit('order.status_changed', 'order', orderId, `Order moved to ${nextStatus} by ${actorName}.`);
  };

  const handleStartPrep = (orderId: string, prepMinutes: number, actorName: string) => {
    const cleanMins = Math.max(1, Math.min(180, Math.round(prepMinutes)));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const estimatedReadyAt = nowMs + cleanMins * 60_000;
    const target = orders.find((o) => o.id === orderId);
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const statusHistory = [
          ...order.statusHistory,
          { status: 'preparing' as OrderStatus, at: nowIso, by: `${actorName} (Started · ${cleanMins}m)` },
        ];
        const updated: OrderRecord = {
          ...order,
          status: 'preparing',
          prepStartedAtMs: order.prepStartedAtMs || nowMs,
          prepPausedAtMs: undefined,
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
          statusHistory,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          status: 'preparing',
          prepStartedAtMs: updated.prepStartedAtMs,
          prepPausedAtMs: null,
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
          statusHistory,
        });
        return updated;
      }),
    );
    if (target) {
      emitNotification({
        eventType: 'PREPARATION_STARTED',
        targetRole: 'all',
        orderId: target.id,
        orderNumber: target.orderNumber,
        tableNumber: target.tableNumber,
        title: `Preparing ${target.orderNumber}`,
        message: `Table ${target.tableNumber} preparation started (${cleanMins}m ETA).`,
        dedupeKey: `PREPARATION_STARTED:${target.id}`,
      });
    }
  };

  const handlePauseResumePrep = (orderId: string, actorName: string) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        if (order.prepPausedAtMs) {
          const pausedDelta = Math.max(0, nowMs - order.prepPausedAtMs);
          const pausedAccumulatedMs = (order.pausedAccumulatedMs || 0) + pausedDelta;
          const estimatedReadyAt = order.estimatedReadyAt
            ? order.estimatedReadyAt + pausedDelta
            : undefined;
          const updated: OrderRecord = {
            ...order,
            prepPausedAtMs: undefined,
            pausedAccumulatedMs,
            estimatedReadyAt,
            updatedAt: nowIso,
          };
          relayOrderUpdate(updated, {
            prepPausedAtMs: null,
            pausedAccumulatedMs,
            estimatedReadyAt,
          });
          return updated;
        }
        const updated: OrderRecord = {
          ...order,
          prepPausedAtMs: nowMs,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, { prepPausedAtMs: nowMs });
        return updated;
      }),
    );
    pushAudit('order.timer_toggled', 'order', orderId, `${actorName} toggled prep timer.`);
  };

  const handleUpdatePrepTime = (orderId: string, prepMinutes: number, actorName: string) => {
    const cleanMins = Math.max(1, Math.min(180, Math.round(prepMinutes)));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const estimatedReadyAt = nowMs + cleanMins * 60_000;
    const target = orders.find((o) => o.id === orderId);
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
        });
        return updated;
      }),
    );
    if (target) {
      emitNotification({
        eventType: 'PREPARATION_TIME_UPDATED',
        targetRole: 'all',
        orderId: target.id,
        orderNumber: target.orderNumber,
        tableNumber: target.tableNumber,
        title: `ETA Updated (${target.orderNumber})`,
        message: `${actorName} updated prep time for Table ${target.tableNumber} to ${cleanMins} min.`,
        dedupeKey: `PREPARATION_TIME_UPDATED:${target.id}:${cleanMins}`,
      });
    }
  };

  const handleToggleItemPrepStatus = (orderId: string, itemKey: string) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const current = order.itemStatuses?.[itemKey] || 'pending';
        if (current === 'cancelled') return order;
        const next: 'pending' | 'preparing' | 'ready' =
          current === 'pending' ? 'preparing' : current === 'preparing' ? 'ready' : 'pending';
        const itemStatuses = { ...(order.itemStatuses || {}), [itemKey]: next };
        const draft: OrderRecord = { ...order, itemStatuses };
        const syncedStatus =
          order.status === 'on_hold' || order.status === 'handed_over' || order.status === 'served' || order.status === 'completed' || order.status === 'cancelled'
            ? order.status
            : computeParentStatusFromItems(draft);
        const deliveryStatus: DeliveryStatus | undefined =
          order.orderType === 'delivery' && syncedStatus === 'ready' && (!order.deliveryStatus || order.deliveryStatus === 'pending_preparation' || order.deliveryStatus === 'preparing')
            ? 'ready_for_pickup'
            : order.deliveryStatus;
        const statusHistory =
          syncedStatus !== order.status
            ? [...order.statusHistory, { status: syncedStatus, at: nowIso, by: 'Kitchen Item Sync' }]
            : order.statusHistory;
        const updated: OrderRecord = {
          ...draft,
          status: syncedStatus,
          ...(deliveryStatus ? { deliveryStatus } : {}),
          statusHistory,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          itemStatuses,
          status: syncedStatus,
          deliveryStatus,
          statusHistory,
        });
        return updated;
      }),
    );
  };

  const handleCreateManualOrder = (input: {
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
  }) => {
    if (!input.items.length) return;
    const rawSubtotal = input.items.reduce(
      (s, it) => s + (it.product.discountPrice ?? it.product.price) * it.quantity,
      0,
    );
    const tax = calculateLocalTax(rawSubtotal, activeRestaurant.taxRate, activeRestaurant.currency);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const orderNum = `KDS-${Math.floor(1050 + Math.random() * 8900)}`;
    const orderId = `ord-kds-${nowMs}`;
    const itemStatuses: NonNullable<OrderRecord['itemStatuses']> = {};
    const itemStations: NonNullable<OrderRecord['itemStations']> = {};
    const orderItems: OrderItem[] = input.items.map((it, idx) => {
      const key = `${it.product.id}-${idx}`;
      const st = it.station || classifyItemStation({ name: it.product.name }, it.product);
      itemStatuses[key] = 'pending';
      itemStations[key] = st;
      return {
        productId: it.product.id,
        name: it.product.name,
        unitPrice: it.product.discountPrice ?? it.product.price,
        quantity: it.quantity,
        isVeg: it.product.isVeg,
        variantName: it.variantName,
        note: it.note || undefined,
        station: st,
      };
    });
    const isDelivery = input.orderType === 'delivery';
    const promisedDeliveryAtMs =
      isDelivery && input.promisedDeliveryMinutes && input.promisedDeliveryMinutes > 0
        ? nowMs + input.promisedDeliveryMinutes * 60_000
        : undefined;
    const primaryStation = orderItems[0]?.station || 'main';
    const branchId =
      tables.find((t) => t.id === input.tableId)?.branchId ||
      (activeBranchId !== 'all' ? activeBranchId : 'br-bandra');
    const newOrder: OrderRecord = {
      id: orderId,
      restaurantId: activeRestaurant.restaurantId,
      branchId,
      orderNumber: orderNum,
      tableId: input.tableId || 'kitchen-direct',
      tableNumber: input.tableNumber || (isDelivery ? 'DEL' : input.orderType === 'takeaway' ? 'TAW' : 'T01'),
      customerId: 'kitchen-manual',
      customerName: input.customerName || 'Walk-in Guest',
      customerPhone: input.customerPhone || undefined,
      orderType: input.orderType,
      status: 'new',
      paymentStatus: 'unpaid',
      items: orderItems,
      itemStatuses,
      itemStations,
      assignedStation: primaryStation,
      subtotal: tax.subtotal,
      taxAmount: tax.taxAmount,
      discountAmount: 0,
      totalAmount: tax.totalAmount,
      paidAmount: 0,
      cookingNotes: input.cookingNotes || undefined,
      source: 'kitchen_manual',
      priority: input.priority,
      promisedDeliveryAtMs,
      deliveryStatus: isDelivery ? 'pending_preparation' : undefined,
      deliveryAddress: isDelivery ? input.deliveryAddress || undefined : undefined,
      supplierStatus: 'received',
      supplierNotifiedAt: nowIso,
      waiterNotifiedAt: nowIso,
      statusHistory: [{ status: 'new', at: nowIso, by: `Kitchen Manual (${input.orderType})` }],
      createdAtMs: nowMs,
      updatedAt: nowIso,
    };
    setOrders((prev) => [newOrder, ...prev]);
    if (input.orderType === 'dine_in' && input.tableId && input.tableId !== 'kitchen-direct') {
      setTables((prev) =>
        prev.map((t) => (t.id === input.tableId ? { ...t, status: 'occupied', activeOrderId: orderId } : t)),
      );
    }
    deductIngredientsForItems(
      orderItems.map((it) => ({ productId: it.productId, quantity: it.quantity })),
      activeRestaurant.restaurantId,
    );
    relayNewOrder(newOrder);
    pushAudit(
      'order.created_kitchen_manual',
      'order',
      orderId,
      `Manual ${input.orderType} order ${orderNum} created in Kitchen.`,
    );
  };

  const handleEditOrderItems = (
    orderId: string,
    items: OrderItem[],
    cookingNotes: string,
    actorName: string,
  ) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const activeItems = items.filter((it) => !it.cancelled);
        const subtotal = activeItems.reduce((s, it) => s + it.unitPrice * it.quantity, 0);
        const taxableSubtotal = Math.max(0, subtotal - (order.discountAmount || 0));
        const tax = calculateLocalTax(taxableSubtotal, activeRestaurant.taxRate, activeRestaurant.currency);
        const nextItemStatuses: NonNullable<OrderRecord['itemStatuses']> = {};
        const nextItemStations: NonNullable<OrderRecord['itemStations']> = {};
        items.forEach((it, idx) => {
          const key = `${it.productId}-${idx}`;
          if (it.cancelled) {
            nextItemStatuses[key] = 'cancelled';
          } else {
            nextItemStatuses[key] = order.itemStatuses?.[key] === 'cancelled'
              ? 'pending'
              : order.itemStatuses?.[key] || 'pending';
          }
          nextItemStations[key] = it.station || order.itemStations?.[key] || classifyItemStation(it);
        });
        const draft: OrderRecord = {
          ...order,
          items,
          itemStatuses: nextItemStatuses,
          itemStations: nextItemStations,
          cookingNotes: cookingNotes || undefined,
          subtotal,
          taxAmount: tax.taxAmount,
          totalAmount: tax.totalAmount,
          updatedAt: nowIso,
        };
        const syncedStatus =
          order.status === 'on_hold' || order.status === 'completed' || order.status === 'cancelled'
            ? order.status
            : computeParentStatusFromItems(draft);
        const updated: OrderRecord = {
          ...draft,
          status: syncedStatus,
          statusHistory: [
            ...order.statusHistory,
            { status: syncedStatus, at: nowIso, by: `${actorName} (Order Edited)` },
          ],
        };
        relayOrderUpdate(updated, {
          items,
          itemStatuses: nextItemStatuses,
          itemStations: nextItemStations,
          cookingNotes: draft.cookingNotes,
          subtotal,
          taxAmount: tax.taxAmount,
          totalAmount: tax.totalAmount,
          status: syncedStatus,
          statusHistory: updated.statusHistory,
        });
        return updated;
      }),
    );
    pushAudit('order.edited_kitchen', 'order', orderId, `${actorName} updated items/notes on order.`);
  };

  const handleHoldResumeOrder = (
    orderId: string,
    hold: boolean,
    reason: string,
    actorName: string,
  ) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        if (hold) {
          const updated: OrderRecord = {
            ...order,
            previousStatusBeforeHold: order.status === 'on_hold' ? order.previousStatusBeforeHold : order.status,
            status: 'on_hold',
            holdReason: reason || 'Paused by kitchen manager',
            prepPausedAtMs: order.prepPausedAtMs || nowMs,
            statusHistory: [
              ...order.statusHistory,
              { status: 'on_hold', at: nowIso, by: `${actorName} (Hold: ${reason || 'Manual hold'})` },
            ],
            updatedAt: nowIso,
          };
          relayOrderUpdate(updated, {
            status: 'on_hold',
            previousStatusBeforeHold: updated.previousStatusBeforeHold,
            holdReason: updated.holdReason,
            prepPausedAtMs: updated.prepPausedAtMs,
            statusHistory: updated.statusHistory,
          });
          return updated;
        }
        const restoredStatus: OrderStatus = order.previousStatusBeforeHold || 'preparing';
        const pausedDelta = order.prepPausedAtMs ? Math.max(0, nowMs - order.prepPausedAtMs) : 0;
        const pausedAccumulatedMs = (order.pausedAccumulatedMs || 0) + pausedDelta;
        const estimatedReadyAt = order.estimatedReadyAt
          ? order.estimatedReadyAt + pausedDelta
          : undefined;
        const updated: OrderRecord = {
          ...order,
          status: restoredStatus,
          holdReason: undefined,
          previousStatusBeforeHold: undefined,
          prepPausedAtMs: undefined,
          pausedAccumulatedMs,
          estimatedReadyAt,
          statusHistory: [
            ...order.statusHistory,
            { status: restoredStatus, at: nowIso, by: `${actorName} (Resumed from hold)` },
          ],
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          status: restoredStatus,
          holdReason: undefined,
          previousStatusBeforeHold: undefined,
          prepPausedAtMs: null,
          pausedAccumulatedMs,
          estimatedReadyAt,
          statusHistory: updated.statusHistory,
        });
        return updated;
      }),
    );
    pushAudit(
      hold ? 'order.placed_on_hold' : 'order.resumed_from_hold',
      'order',
      orderId,
      `${actorName} ${hold ? `placed order on hold (${reason || 'manual'})` : 'resumed order'}.`,
    );
  };

  const handleTransferStation = (orderId: string, station: KitchenStation, actorName: string) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          assignedStation: station,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, { assignedStation: station });
        return updated;
      }),
    );
    pushAudit('order.station_transferred', 'order', orderId, `${actorName} routed order to ${station} station.`);
  };

  const handleAssignStaff = (orderId: string, staffName: string, actorName: string) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          assignedStaffName: staffName || undefined,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, { assignedStaffName: staffName || undefined });
        return updated;
      }),
    );
    pushAudit('order.staff_assigned', 'order', orderId, `${actorName} assigned ${staffName || 'unassigned'} to order.`);
  };

  const handleChangePriority = (
    orderId: string,
    nextPriority: 'normal' | 'high' | 'urgent',
    reason: string,
    actorName: string,
  ) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const entry: PriorityChangeEntry = {
          at: nowIso,
          by: actorName,
          previousPriority: order.priority || 'normal',
          newPriority: nextPriority,
          reason: reason || 'Kitchen manager override',
        };
        const priorityHistory = [...(order.priorityHistory || []), entry];
        const updated: OrderRecord = {
          ...order,
          priority: nextPriority,
          delayEscalated: nextPriority === 'urgent' ? true : order.delayEscalated,
          priorityHistory,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          priority: nextPriority,
          delayEscalated: updated.delayEscalated,
          priorityHistory,
        });
        return updated;
      }),
    );
    pushAudit(
      'order.priority_changed',
      'order',
      orderId,
      `${actorName} changed priority to ${nextPriority.toUpperCase()} (${reason || 'override'}).`,
    );
  };

  const handleUpdateDeliveryStatus = (
    orderId: string,
    nextDeliveryStatus: DeliveryStatus,
    actorName: string,
    details?: { assignedDriver?: string; failureReason?: string },
  ) => {
    const target = orders.find((o) => o.id === orderId);
    if (!target) return;
    const currentDel: DeliveryStatus = target.deliveryStatus || 'pending_preparation';
    if (!canTransitionDeliveryStatus(currentDel, nextDeliveryStatus)) {
      setSyncMessage(`Invalid delivery transition from "${currentDel}" to "${nextDeliveryStatus}".`);
      return;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const nextKitchenStatus: OrderStatus =
          nextDeliveryStatus === 'picked_up' && order.status === 'ready'
            ? 'handed_over'
            : order.status;
        const patch: Partial<OrderRecord> = {
          deliveryStatus: nextDeliveryStatus,
          status: nextKitchenStatus,
          ...(details?.assignedDriver !== undefined ? { assignedDriver: details.assignedDriver } : {}),
          ...(nextDeliveryStatus === 'picked_up' ? { actualHandoverAtMs: nowMs, pickedUpAtMs: nowMs } : {}),
          ...(nextDeliveryStatus === 'delivered' ? { deliveredAtMs: nowMs } : {}),
          ...(nextDeliveryStatus === 'failed' && details?.failureReason
            ? { deliveryFailureReason: details.failureReason }
            : {}),
          statusHistory:
            nextKitchenStatus !== order.status
              ? [...order.statusHistory, { status: nextKitchenStatus, at: nowIso, by: `${actorName} (Rider handover)` }]
              : order.statusHistory,
          updatedAt: nowIso,
        };
        const updated: OrderRecord = { ...order, ...patch };
        relayOrderUpdate(updated, {
          deliveryStatus: patch.deliveryStatus,
          status: patch.status,
          assignedDriver: patch.assignedDriver,
          actualHandoverAtMs: patch.actualHandoverAtMs,
          pickedUpAtMs: patch.pickedUpAtMs,
          deliveredAtMs: patch.deliveredAtMs,
          deliveryFailureReason: patch.deliveryFailureReason,
          statusHistory: patch.statusHistory,
        });
        return updated;
      }),
    );
    pushAudit(
      'delivery.status_changed',
      'order',
      orderId,
      `${actorName} moved delivery status to ${nextDeliveryStatus}${details?.assignedDriver ? ` (Driver: ${details.assignedDriver})` : ''}.`,
    );
  };

  const handleWaiterAcknowledgeOrder = (orderId: string, waiterName: string) => {
    const nowIso = new Date().toISOString();
    const target = orders.find((o) => o.id === orderId);
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          waiterAcknowledgedAt: nowIso,
          waiterAcknowledgedBy: waiterName,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          waiterAcknowledgedAt: nowIso,
          waiterAcknowledgedBy: waiterName,
        });
        return updated;
      }),
    );
    if (target) {
      emitNotification({
        eventType: 'WAITER_ACKNOWLEDGED',
        targetRole: 'kitchen',
        orderId: target.id,
        orderNumber: target.orderNumber,
        tableNumber: target.tableNumber,
        title: `Waiter Acknowledged (${target.orderNumber})`,
        message: `${waiterName} acknowledged Table ${target.tableNumber}.`,
        dedupeKey: `WAITER_ACKNOWLEDGED:${target.id}`,
      });
    }
  };

  const handleApproveOrderWithEta = (orderId: string, prepMinutes: number, actorName: string) => {
    const cleanMins = Math.max(1, Math.min(180, Math.round(prepMinutes)));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const estimatedReadyAt = nowMs + cleanMins * 60_000;
    const target = orders.find((o) => o.id === orderId);
    const nextKitchenAcceptStatus: OrderStatus =
      target && (target.status === 'sent_to_kitchen' || target.kitchenTicketId)
        ? 'accepted_by_kitchen'
        : 'accepted';
    const actorId = rbacSession?.user.id || 'kitchen';

    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const statusHistory = [
          ...order.statusHistory,
          {
            status: nextKitchenAcceptStatus,
            at: nowIso,
            by: `${actorName} (${cleanMins}m ETA sent to customer & waiter)`,
            userId: actorId,
          },
        ];
        const patch: Partial<OrderRecord> = {
          status: nextKitchenAcceptStatus,
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
          acceptedByKitchenId: actorId,
          acceptedByKitchenName: actorName,
          acceptedByKitchenAt: nowIso,
          approvedAt: nowIso,
          approvedBy: actorName,
          waiterNotifiedAt: nowIso,
          customerNotifiedAt: nowIso,
          statusHistory,
          updatedAt: nowIso,
        };
        const updated: OrderRecord = { ...order, ...patch };
        relayOrderUpdate(updated, {
          status: nextKitchenAcceptStatus,
          estimatedPrepMinutes: cleanMins,
          estimatedReadyAt,
          acceptedByKitchenId: actorId,
          acceptedByKitchenName: actorName,
          acceptedByKitchenAt: nowIso,
          approvedAt: nowIso,
          approvedBy: actorName,
          waiterNotifiedAt: nowIso,
          customerNotifiedAt: nowIso,
          statusHistory,
        });
        return updated;
      }),
    );

    if (target) {
      emitNotification({
        eventType: 'ORDER_ACCEPTED',
        targetRole: 'waiter',
        orderId: target.id,
        orderNumber: target.orderNumber,
        tableNumber: target.tableNumber,
        title: `Kitchen Accepted (${target.orderNumber})`,
        message: `${actorName} accepted Table ${target.tableNumber} with ${cleanMins} min ETA.`,
        dedupeKey: `ORDER_ACCEPTED:${target.id}`,
      });
    }

    setSyncMessage(
      `Accepted by ${actorName} with ${cleanMins} min ETA — notified Waiter & Customer.`,
    );
    pushAudit(
      'order.approved_with_eta',
      'order',
      orderId,
      `${actorName} accepted order with ${cleanMins}m prep time.`,
    );
  };

  const handleUpdateSupplierStatus = (
    orderId: string,
    supplierStatus: NonNullable<OrderRecord['supplierStatus']>,
  ) => {
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated: OrderRecord = {
          ...order,
          supplierStatus,
          supplierNotifiedAt: order.supplierNotifiedAt || nowIso,
          updatedAt: nowIso,
        };
        relayOrderUpdate(updated, {
          supplierStatus,
          supplierNotifiedAt: updated.supplierNotifiedAt,
        });
        return updated;
      }),
    );
    pushAudit('supplier.updated', 'order', orderId, `Supplier status marked as ${supplierStatus}.`);
  };

  const handleCancelOrder = (orderId: string, reason: string) => {
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const statusHistory = [
          ...order.statusHistory,
          { status: 'cancelled' as OrderStatus, at: new Date().toISOString(), by: `${ROLE_LABELS[role]} (${reason})` },
        ];
        const updated: OrderRecord = {
          ...order,
          status: 'cancelled',
          statusHistory,
        };
        relayOrderUpdate(updated, { status: 'cancelled', statusHistory });
        return updated;
      }),
    );
    pushAudit('order.cancelled', 'order', orderId, `Order cancelled: ${reason}`);
  };

  const handleAddItemToOrder = (orderId: string, product: MenuProduct) => {
    const unitPrice = product.discountPrice ?? product.price;
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const existingIdx = order.items.findIndex((i) => i.productId === product.id);
        const items =
          existingIdx >= 0
            ? order.items.map((it, idx) =>
                idx === existingIdx ? { ...it, quantity: it.quantity + 1 } : it,
              )
            : [
                ...order.items,
                {
                  productId: product.id,
                  name: product.name,
                  unitPrice,
                  quantity: 1,
                  isVeg: product.isVeg,
                },
              ];
        const subtotal = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
        const tax = calculateLocalTax(subtotal, activeRestaurant.taxRate, activeRestaurant.currency);
        const updated: OrderRecord = {
          ...order,
          items,
          subtotal: tax.subtotal,
          taxAmount: tax.taxAmount,
          totalAmount: tax.totalAmount,
        };
        relayOrderUpdate(updated, {
          items,
          subtotal: tax.subtotal,
          taxAmount: tax.taxAmount,
          totalAmount: tax.totalAmount,
        });
        return updated;
      }),
    );
    deductIngredientsForItems([{ productId: product.id, quantity: 1 }], activeRestaurant.restaurantId);
    pushAudit('order.modified', 'order', orderId, `Added 1× ${product.name} to existing order.`);
  };

  const handleSubmitCustomerOrder = (params: {
    cart: CartItem[];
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
    cookingNotes: string;
    priority?: OrderRecord['priority'];
    scheduledFor?: string;
    sourceOverride?: OrderRecord['source'];
    groupParticipants?: string[];
    couponCode?: string;
    discountAmount?: number;
    loyaltyPointsRedeemed?: number;
    loyaltyDiscountAmount?: number;
    orderType?: OrderType;
    branchId?: string;
    deliveryAddress?: string;
    deliveryLandmark?: string;
    deliveryLat?: number;
    deliveryLng?: number;
    deliveryDistanceKm?: number;
    deliveryInstructions?: string;
    deliveryCharge?: number;
    deliveryFeeWaived?: boolean;
    pickupType?: 'asap' | 'scheduled';
    pickupSlot?: string;
    pickupInstructions?: string;
    paymentGatewaySelected?: PaymentMethodKey;
    paymentStatus?: OrderRecord['paymentStatus'];
    estimatedPrepMinutes?: number;
  }): OrderRecord => {
    const rawSubtotal = params.cart.reduce((s, c) => s + c.unitPrice * c.quantity, 0);
    const discountAmount = Math.max(0, Math.min(rawSubtotal, params.discountAmount || 0));
    const loyaltyDiscount = Math.max(0, Math.min(rawSubtotal - discountAmount, params.loyaltyDiscountAmount || 0));
    const taxableSubtotal = Math.max(0, rawSubtotal - discountAmount - loyaltyDiscount);
    const tax = calculateLocalTax(taxableSubtotal, activeRestaurant.taxRate, activeRestaurant.currency);
    const orderType: OrderType = params.orderType || 'dine_in';
    const isDelivery = orderType === 'delivery';
    const isTakeaway = orderType === 'takeaway';
    const deliveryCharge = isDelivery ? Math.max(0, params.deliveryCharge || 0) : 0;
    const grandTotal = Math.round((tax.totalAmount + deliveryCharge) * 100) / 100;
    const orderNum = `ORD-${Math.floor(1050 + Math.random() * 8900)}`;
    const orderId = `ord-${Date.now()}`;
    const orderSource = params.sourceOverride || (orderType === 'dine_in' ? 'qr' : 'pos');
    const isWaiterMediated = orderType === 'dine_in' && (orderSource === 'qr' || orderSource === 'kiosk');
    const isOnlinePaid =
      (isDelivery || isTakeaway) &&
      params.paymentStatus === 'paid' &&
      params.paymentGatewaySelected !== 'cod' &&
      params.paymentGatewaySelected !== 'cop';
    const localPickupPin = isTakeaway ? generatePickupPin() : undefined;
    const localPickupQr = localPickupPin ? buildPickupQrPayload(orderId, orderNum, localPickupPin) : undefined;
    const nowIso = new Date().toISOString();
    const customerUid = 'guest-qr';
    const cleanedPhone = params.customerPhone?.trim();
    const cleanedWhatsapp = params.customerWhatsapp?.trim();
    const cleanedEmail = params.customerEmail?.trim();
    const initialStatus: OrderStatus = isWaiterMediated
      ? 'waiting_for_waiter'
      : isOnlinePaid
        ? 'accepted'
        : 'new';
    const activeOpenSession =
      orderType === 'dine_in'
        ? tableSessions.find(
            (s) =>
              s.tableId === activeCustomerTable.id &&
              (s.status === 'open' || s.status === 'billing'),
          )
        : undefined;
    const newOrder: OrderRecord = {
      id: orderId,
      restaurantId: activeRestaurant.restaurantId,
      branchId: params.branchId || activeCustomerTable.branchId || activeCustomerBranch?.id || 'br-bandra',
      orderNumber: orderNum,
      orderType,
      tableId: orderType === 'dine_in' ? activeCustomerTable.id : orderType,
      tableNumber: orderType === 'dine_in' ? activeCustomerTable.tableNumber : isDelivery ? 'DLV' : 'TW',
      tableSessionId: activeOpenSession?.id,
      sessionCode: activeOpenSession?.sessionCode,
      roundNumber: activeOpenSession ? activeOpenSession.roundCount + 1 : orderType === 'dine_in' ? 1 : undefined,
      customerId: customerUid,
      customerName: params.customerName,
      customerPhone: cleanedPhone || undefined,
      customerCountryCode: params.customerCountryCode || undefined,
      customerWhatsapp: cleanedWhatsapp || cleanedPhone || undefined,
      customerEmail: cleanedEmail || undefined,
      whatsappUpdatesConsent: params.whatsappUpdatesConsent ? true : false,
      whatsappConsentAt: params.whatsappUpdatesConsent ? params.whatsappConsentAt || nowIso : undefined,
      whatsappMarketingConsent: params.whatsappMarketingConsent ? true : false,
      whatsappMarketingConsentAt: params.whatsappMarketingConsent ? params.whatsappMarketingConsentAt || nowIso : undefined,
      whatsappConsentVersion: params.whatsappConsentVersion || 'v1.0',
      status: initialStatus,
      paymentStatus: params.paymentStatus || 'unpaid',
      paymentGatewaySelected: params.paymentGatewaySelected,
      items: params.cart.map((c) => ({
        productId: c.product.id,
        name: c.product.name,
        unitPrice: c.unitPrice,
        quantity: c.quantity,
        isVeg: c.product.isVeg,
        variantName: c.selectedVariant?.name,
        addonNames: c.selectedAddons.map((a) => a.name),
        note: c.note || undefined,
      })),
      subtotal: rawSubtotal,
      taxAmount: tax.taxAmount,
      discountAmount,
      couponCode: params.couponCode,
      loyaltyPointsRedeemed: params.loyaltyPointsRedeemed,
      loyaltyDiscountAmount: params.loyaltyDiscountAmount,
      deliveryAddress: isDelivery ? params.deliveryAddress : undefined,
      deliveryLandmark: isDelivery ? params.deliveryLandmark : undefined,
      deliveryLat: isDelivery ? params.deliveryLat : undefined,
      deliveryLng: isDelivery ? params.deliveryLng : undefined,
      deliveryDistanceKm: isDelivery ? params.deliveryDistanceKm : undefined,
      deliveryInstructions: isDelivery ? params.deliveryInstructions : undefined,
      deliveryCharge,
      deliveryFeeWaived: isDelivery ? params.deliveryFeeWaived : undefined,
      deliveryStatus: isDelivery ? 'pending_preparation' : undefined,
      takeawayStatus: isTakeaway ? (isOnlinePaid ? 'accepted' : 'new') : undefined,
      pickupType: isTakeaway ? params.pickupType : undefined,
      pickupSlot: isTakeaway ? params.pickupSlot : undefined,
      pickupInstructions: isTakeaway ? params.pickupInstructions : undefined,
      pickupPin: localPickupPin,
      pickupQrPayload: localPickupQr,
      estimatedPrepMinutes: params.estimatedPrepMinutes,
      totalAmount: grandTotal,
      paidAmount: isOnlinePaid ? grandTotal : 0,
      cookingNotes: params.cookingNotes || undefined,
      source: orderSource,
      priority: params.priority,
      scheduledFor: params.scheduledFor || undefined,
      groupParticipants: params.groupParticipants,
      assignedWaiterName: orderType === 'dine_in' ? activeCustomerTable.assignedWaiterName || undefined : undefined,
      supplierStatus: isWaiterMediated ? 'pending' : 'received',
      supplierNotifiedAt: isWaiterMediated ? undefined : nowIso,
      waiterNotifiedAt: nowIso,
      statusHistory: [
        {
          status: initialStatus,
          at: nowIso,
          by: isDelivery
            ? 'Online Delivery Order'
            : isTakeaway
              ? 'Takeaway / Pickup Order'
              : `${orderSource === 'kiosk' ? 'Self-Service Kiosk' : 'QR Menu'} · Table ${activeCustomerTable.tableNumber} (${isWaiterMediated ? 'Waiting for Waiter' : 'Kitchen notified'})`,
          userId: customerUid,
        },
      ],
      createdAtMs: Date.now(),
    };

    setOrders((prev) => [newOrder, ...prev]);
    if (orderType === 'dine_in') {
      setTables((prev) =>
        prev.map((t) =>
          t.id === activeCustomerTable.id
            ? { ...t, status: 'occupied', activeOrderId: orderId }
            : t,
        ),
      );
    }
    deductIngredientsForItems(
      params.cart.map((c) => ({ productId: c.product.id, quantity: c.quantity })),
      activeRestaurant.restaurantId,
    );
    relayNewOrder(newOrder);

    pushAudit(
      isDelivery ? 'order.created_delivery' : isTakeaway ? 'order.created_takeaway' : 'order.created_qr',
      'order',
      orderId,
      isDelivery
        ? `Delivery order ${orderNum} sent directly to POS & KDS.`
        : isTakeaway
          ? `Takeaway order ${orderNum} confirmed (PIN generated) and sent to POS & KDS.`
          : `${orderSource === 'kiosk' ? 'Kiosk' : 'QR'} order ${orderNum} from Table ${activeCustomerTable.tableNumber} sent to Waiter Dashboard (WAITING_FOR_WAITER).`,
    );
    return newOrder;
  };

  const handleManualOrder = (
    table: RestaurantTable,
    items: { product: MenuProduct; qty: number }[],
    guestName: string,
    note: string,
  ) => {
    const subtotal = items.reduce(
      (s, it) => s + (it.product.discountPrice ?? it.product.price) * it.qty,
      0,
    );
    const tax = calculateLocalTax(subtotal, activeRestaurant.taxRate, activeRestaurant.currency);
    const orderNum = `ORD-${Math.floor(1050 + Math.random() * 8900)}`;
    const orderId = `ord-${Date.now()}`;
    const newOrder: OrderRecord = {
      id: orderId,
      restaurantId: activeRestaurant.restaurantId,
      branchId: table.branchId || (activeBranchId !== 'all' ? activeBranchId : 'br-bandra'),
      orderNumber: orderNum,
      tableId: table.id,
      tableNumber: table.tableNumber,
      customerId: 'waiter-manual',
      customerName: guestName,
      status: 'new',
      paymentStatus: 'unpaid',
      items: items.map((it) => ({
        productId: it.product.id,
        name: it.product.name,
        unitPrice: it.product.discountPrice ?? it.product.price,
        quantity: it.qty,
        isVeg: it.product.isVeg,
      })),
      subtotal: tax.subtotal,
      taxAmount: tax.taxAmount,
      discountAmount: 0,
      totalAmount: tax.totalAmount,
      paidAmount: 0,
      cookingNotes: note || undefined,
      source: 'waiter',
      supplierStatus: 'received',
      supplierNotifiedAt: new Date().toISOString(),
      waiterNotifiedAt: new Date().toISOString(),
      statusHistory: [{ status: 'new', at: new Date().toISOString(), by: 'Waiter Floor (Supplier notified)' }],
      createdAtMs: Date.now(),
    };
    setOrders((prev) => [newOrder, ...prev]);
    setTables((prev) =>
      prev.map((t) => (t.id === table.id ? { ...t, status: 'occupied', activeOrderId: orderId } : t)),
    );
    deductIngredientsForItems(
      items.map((it) => ({ productId: it.product.id, quantity: it.qty })),
      activeRestaurant.restaurantId,
    );
    relayNewOrder(newOrder);
    pushAudit('order.created_waiter', 'order', orderId, `Manual order ${orderNum} punched for ${table.tableNumber}.`);
  };

  const handleRecordSettlement = (record: SettlementRecord, loyaltyCustomerId?: string) => {
    setAdvanced((prev) => ({
      ...prev,
      settlements: [record, ...prev.settlements],
      customers:
        loyaltyCustomerId && record.loyaltyPointsUsed > 0
          ? prev.customers.map((c) =>
              c.id === loyaltyCustomerId
                ? { ...c, loyaltyPoints: Math.max(0, c.loyaltyPoints - record.loyaltyPointsUsed) }
                : c,
            )
          : prev.customers,
    }));
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id !== record.orderId) return o;
        const paidAmount = Math.round(((o.paidAmount || 0) + record.collected) * 100) / 100;
        const paymentStatus: OrderRecord['paymentStatus'] =
          record.remainingBalance <= 0.01 ? 'paid' : 'partial';
        const updated: OrderRecord = { ...o, paidAmount, paymentStatus };
        relayOrderUpdate(updated, { paidAmount, paymentStatus });
        return updated;
      }),
    );
    emitNotification({
      eventType: 'PAYMENT_COMPLETED',
      targetRole: 'admin',
      orderId: record.orderId,
      title: `Payment Recorded (${record.receiptRef})`,
      message: `${record.settlementStatus.toUpperCase()} settlement collected (${record.legs.length} payment leg${record.legs.length > 1 ? 's' : ''}).`,
      dedupeKey: `PAYMENT_COMPLETED:${record.receiptRef}`,
    });
    pushAudit(
      'payment.settled',
      'order',
      record.orderId,
      `Recorded ${record.settlementStatus} split settlement ${record.receiptRef} (${record.legs.length} payment leg${record.legs.length > 1 ? 's' : ''}).`,
    );
    refreshTableSessionsAndBilling();
  };

  const handleOpenTableSession = async (params: {
    tableId: string;
    tableNumber: string;
    branchId?: string;
    guestName?: string;
    guestPhone?: string;
    guestCount?: number;
    notes?: string;
  }): Promise<TableSession | null> => {
    const res = await fetch('/api/table-sessions/open', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(rbacTokenRef.current ? { Authorization: `Bearer ${rbacTokenRef.current}` } : {}),
      },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        ...params,
      }),
    });
    const data = (await res.json().catch(() => null)) as { session?: TableSession; error?: string } | null;
    if (!res.ok || !data?.session) {
      throw new Error(data?.error || 'Unable to open table session.');
    }
    upsertTableSession(data.session);
    return data.session;
  };

  const handleRequestSessionBill = async (sessionId: string): Promise<TableSession | null> => {
    const res = await fetch(`/api/table-sessions/${encodeURIComponent(sessionId)}/request-bill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ restaurantId: activeRestaurant.restaurantId }),
    });
    const data = (await res.json().catch(() => null)) as { session?: TableSession; error?: string } | null;
    if (!res.ok || !data?.session) {
      throw new Error(data?.error || 'Unable to request bill.');
    }
    upsertTableSession(data.session);
    return data.session;
  };

  const handlePayTableSession = async (params: {
    sessionId: string;
    splitMode: SplitBillMode;
    legs: SettlementLeg[];
    tipAmount?: number;
    discountAmount?: number;
    allocatedRoundIds?: string[];
    allocatedItems?: { roundId?: string; itemName: string; qty: number; amount: number }[];
    guestCheckout?: boolean;
    idempotencyKey?: string;
  }): Promise<{ session: TableSession; receiptRef: string; autoClosed: boolean }> => {
    const res = await fetch(`/api/table-sessions/${encodeURIComponent(params.sessionId)}/pay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(rbacTokenRef.current && !params.guestCheckout
          ? { Authorization: `Bearer ${rbacTokenRef.current}` }
          : {}),
      },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        splitMode: params.splitMode,
        legs: params.legs,
        tipAmount: params.tipAmount ?? 0,
        discountAmount: params.discountAmount ?? 0,
        allocatedRoundIds: params.allocatedRoundIds,
        allocatedItems: params.allocatedItems,
        guestCheckout: params.guestCheckout ?? false,
        idempotencyKey: params.idempotencyKey,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      session?: TableSession;
      receiptRef?: string;
      autoClosed?: boolean;
      updatedOrders?: OrderRecord[];
      error?: string;
    } | null;
    if (!res.ok || !data?.session) {
      throw new Error(data?.error || 'Unable to process session payment.');
    }
    upsertTableSession(data.session);
    if (Array.isArray(data.updatedOrders) && data.updatedOrders.length > 0) {
      const updMap = new Map(data.updatedOrders.map((u) => [u.id, u]));
      setOrders((prev) => prev.map((o) => updMap.get(o.id) || o));
    }
    refreshTableSessionsAndBilling();
    setSyncMessage(
      data.autoClosed
        ? `Session ${data.session.sessionCode} settled in full (${data.receiptRef}) & Table ${data.session.tableNumber} auto-closed!`
        : `Partial payment ${data.receiptRef} recorded · Remaining balance ${data.session.remainingBalance.toFixed(2)} ${data.session.currency}.`,
    );
    return {
      session: data.session,
      receiptRef: data.receiptRef || `REC-${Date.now()}`,
      autoClosed: Boolean(data.autoClosed),
    };
  };

  const handleCloseTableSession = async (
    sessionId: string,
    force = false,
    reason?: string,
  ): Promise<TableSession | null> => {
    const res = await fetch(`/api/table-sessions/${encodeURIComponent(sessionId)}/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(rbacTokenRef.current ? { Authorization: `Bearer ${rbacTokenRef.current}` } : {}),
      },
      body: JSON.stringify({
        restaurantId: activeRestaurant.restaurantId,
        force,
        reason,
      }),
    });
    const data = (await res.json().catch(() => null)) as { session?: TableSession; error?: string } | null;
    if (!res.ok || !data?.session) {
      throw new Error(data?.error || 'Unable to close session.');
    }
    upsertTableSession(data.session);
    refreshTableSessionsAndBilling();
    setSyncMessage(`Session ${data.session.sessionCode} closed & Table ${data.session.tableNumber} released.`);
    return data.session;
  };

  const handleCreateTable = async (data: {
    tableNumber: string;
    label: string;
    capacity: number;
    section: string;
    branchId?: string;
  }) => {
    const id = `tbl-${Date.now()}`;
    const targetBranchId =
      data.branchId || (activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || 'br-bandra');
    let qrToken = '';
    try {
      const res = await fetch('/api/qr/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restaurantId: activeRestaurant.restaurantId,
          tableId: id,
          tableNumber: data.tableNumber,
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { token: string };
        qrToken = json.token;
      }
    } catch {}
    const table: RestaurantTable = {
      id,
      restaurantId: activeRestaurant.restaurantId,
      branchId: targetBranchId,
      tableNumber: data.tableNumber,
      label: data.label,
      capacity: data.capacity,
      section: data.section,
      status: 'available',
      qrToken,
      qrActive: true,
    };
    setTables((prev) => [...prev, table]);
    void saveLocalDoc('tables', table.id, table, rbacTokenRef.current);
    const brName = branches.find((b) => b.id === targetBranchId)?.name || targetBranchId;
    pushAudit('table.created', 'table', id, `Created table ${data.tableNumber} at ${brName} with signed QR.`);
  };

  const handleUpdateTable = (tableId: string, patch: Partial<RestaurantTable>, summary: string) => {
    setTables((prev) =>
      prev.map((t) => {
        if (t.id !== tableId) return t;
        const updated = { ...t, ...patch };
        void saveLocalDoc('tables', updated.id, updated, rbacTokenRef.current);
        return updated;
      }),
    );
    pushAudit('table.updated', 'table', tableId, summary);
  };

  const handleMergeTables = (sourceId: string, targetId: string) => {
    const src = tables.find((t) => t.id === sourceId);
    const tgt = tables.find((t) => t.id === targetId);
    if (!src || !tgt) return;
    setTables((prev) =>
      prev.map((t) => {
        if (t.id === targetId) {
          const updated: RestaurantTable = {
            ...t,
            capacity: tgt.capacity + src.capacity,
            mergedWith: src.tableNumber,
          };
          void saveLocalDoc('tables', updated.id, updated, rbacTokenRef.current);
          return updated;
        }
        if (t.id === sourceId) {
          const updated: RestaurantTable = {
            ...t,
            mergedWith: tgt.tableNumber,
            status: 'reserved',
          };
          void saveLocalDoc('tables', updated.id, updated, rbacTokenRef.current);
          return updated;
        }
        return t;
      }),
    );
    pushAudit('table.merged', 'table', targetId, `Merged ${src.tableNumber} into ${tgt.tableNumber}.`);
  };

  const handleTransferOrder = (orderId: string, toTableId: string) => {
    const dest = tables.find((t) => t.id === toTableId);
    if (!dest) return;
    const order = orders.find((o) => o.id === orderId);
    if (!order) return;
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id !== orderId) return o;
        const updated: OrderRecord = { ...o, tableId: dest.id, tableNumber: dest.tableNumber };
        relayOrderUpdate(updated, { tableId: dest.id, tableNumber: dest.tableNumber });
        void saveLocalDoc('orders', updated.id, updated, rbacTokenRef.current);
        return updated;
      }),
    );
    setTables((prev) =>
      prev.map((t) => {
        if (t.id === order.tableId) {
          const updated: RestaurantTable = { ...t, status: 'available', activeOrderId: undefined };
          void saveLocalDoc('tables', updated.id, updated, rbacTokenRef.current);
          return updated;
        }
        if (t.id === dest.id) {
          const updated: RestaurantTable = { ...t, status: 'occupied', activeOrderId: orderId };
          void saveLocalDoc('tables', updated.id, updated, rbacTokenRef.current);
          return updated;
        }
        return t;
      }),
    );
    if (order.tableSessionId && rbacTokenRef.current) {
      fetch(`/api/table-sessions/${encodeURIComponent(order.tableSessionId)}/transfer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${rbacTokenRef.current}`,
        },
        body: JSON.stringify({
          restaurantId: activeRestaurant.restaurantId,
          toTableId: dest.id,
          toTableNumber: dest.tableNumber,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { session?: TableSession } | null) => {
          if (d?.session) upsertTableSession(d.session);
        })
        .catch(() => {});
    }
    pushAudit('order.transferred', 'order', orderId, `Transferred ${order.orderNumber} from ${order.tableNumber} to ${dest.tableNumber}.`);
  };

  const handleReloadLocalWorkspace = () => {
    if (!rbacTokenRef.current) return;
    loadLocalWorkspace(rbacTokenRef.current)
      .then((ws) => {
        if (!ws) return;
        if (ws.restaurants.length > 0) setRestaurants(ws.restaurants);
        if (ws.branches.length > 0) setBranches(ws.branches);
        if (ws.categories.length > 0) setCategories(ws.categories);
        if (ws.products.length > 0) setProducts(ws.products);
        if (ws.tables.length > 0) setTables(ws.tables);
        if (ws.orders.length > 0) setOrders(ws.orders.sort((a, b) => b.createdAtMs - a.createdAtMs));
        if (ws.serviceRequests.length > 0) setServiceRequests(ws.serviceRequests);
        if (ws.auditLogs.length > 0) setAuditLogs(ws.auditLogs);
        if (ws.advanced) setAdvanced((prev) => ({ ...prev, ...ws.advanced }));
        setSyncMessage('Restored local backup and refreshed all views.');
      })
      .catch(() => {});
  };

  const openRequestsCount = serviceRequests.filter((r) => r.status !== 'resolved').length;
  const newKitchenOrdersCount = orders.filter((o) => o.status === 'new').length;
  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.key === 'customer') return true;
    if (!rbacSession) return item.roles.includes(role);
    const req = NAV_PERMISSION_MAP[item.key];
    return req ? hasEffectivePermission(rbacSession, req.module, req.action) : true;
  });

  const activeNavRequirement = NAV_PERMISSION_MAP[activeNav];
  const isCurrentNavDenied = Boolean(
    activeNav !== 'customer' &&
      rbacSession &&
      activeNavRequirement &&
      !hasEffectivePermission(rbacSession, activeNavRequirement.module, activeNavRequirement.action),
  );
  const canEditOrders = hasEffectivePermission(rbacSession, 'order_management', 'edit');
  const canDeleteOrders = hasEffectivePermission(rbacSession, 'order_management', 'delete');
  const canApproveOrders = hasEffectivePermission(rbacSession, 'order_management', 'approve');
  const canCreateMenu = hasEffectivePermission(rbacSession, 'food_products', 'create');
  const canEditMenu = hasEffectivePermission(rbacSession, 'food_products', 'edit');
  const canDeleteMenu = hasEffectivePermission(rbacSession, 'food_products', 'delete');
  const canViewRbac = hasEffectivePermission(rbacSession, 'permission_management', 'view');

  const handleAddProduct = (p: MenuProduct) => {
    setProducts((prev) => [p, ...prev]);
    void saveLocalDoc('products', p.id, p, rbacTokenRef.current);
    pushAudit('menu.product_created', 'menu', p.id, `Added dish "${p.name}" to master menu.`);
    setSyncMessage(`Added "${p.name}" to master menu and synced to QR menus.`);
  };

  const handleUpdateProduct = (productId: string, patch: Partial<MenuProduct>) => {
    let dishName = productId;
    setProducts((prev) =>
      prev.map((p) => {
        if (p.id !== productId) return p;
        const updated = { ...p, ...patch };
        dishName = updated.name;
        void saveLocalDoc('products', updated.id, updated, rbacTokenRef.current);
        return updated;
      }),
    );
    pushAudit('menu.product_updated', 'menu', productId, `Updated dish "${dishName}".`);
    setSyncMessage(`Updated "${dishName}" across connected branches.`);
  };

  const handleDeleteProduct = (productId: string) => {
    const target = products.find((p) => p.id === productId);
    setProducts((prev) => prev.filter((p) => p.id !== productId));
    void deleteLocalDoc('products', productId, rbacTokenRef.current);
    pushAudit('menu.product_deleted', 'menu', productId, `Removed dish "${target?.name || productId}" from menu.`);
    setSyncMessage(`Removed "${target?.name || 'dish'}" from master menu.`);
  };

  const handleAddCategory = (c: MenuCategory) => {
    setCategories((prev) => [...prev, c]);
    void saveLocalDoc('categories', c.id, c, rbacTokenRef.current);
    pushAudit('menu.category_created', 'menu', c.id, `Added category "${c.name}".`);
    setSyncMessage(`Added category "${c.name}".`);
  };

  const handleUpdateCategory = (categoryId: string, patch: Partial<MenuCategory>) => {
    let catName = categoryId;
    setCategories((prev) =>
      prev.map((c) => {
        if (c.id !== categoryId) return c;
        const updated = { ...c, ...patch };
        catName = updated.name;
        void saveLocalDoc('categories', updated.id, updated, rbacTokenRef.current);
        return updated;
      }),
    );
    pushAudit('menu.category_updated', 'menu', categoryId, `Updated category "${catName}".`);
    setSyncMessage(`Updated category "${catName}".`);
  };

  const handleDeleteCategory = (categoryId: string) => {
    const target = categories.find((c) => c.id === categoryId);
    setCategories((prev) => prev.filter((c) => c.id !== categoryId));
    void deleteLocalDoc('categories', categoryId, rbacTokenRef.current);
    pushAudit('menu.category_deleted', 'menu', categoryId, `Deleted category "${target?.name || categoryId}".`);
    setSyncMessage(`Deleted category "${target?.name || 'category'}".`);
  };

  const handleBulkImportMenu = (preview: CsvImportPreview) => {
    if (preview.newCategories.length > 0) {
      setCategories((prev) => [...prev, ...preview.newCategories]);
      for (const c of preview.newCategories) {
        void saveLocalDoc('categories', c.id, c, rbacTokenRef.current);
      }
    }
    setProducts((prev) => {
      const updateMap = new Map(preview.toUpdate.map((u) => [u.productId, u.patch]));
      const updated = prev.map((p) => {
        const patch = updateMap.get(p.id);
        if (!patch) return p;
        const merged = { ...p, ...patch };
        void saveLocalDoc('products', merged.id, merged, rbacTokenRef.current);
        return merged;
      });
      for (const created of preview.toCreate) {
        void saveLocalDoc('products', created.id, created, rbacTokenRef.current);
      }
      return [...preview.toCreate, ...updated];
    });
    const summary = `CSV import applied: ${preview.toCreate.length} created, ${preview.toUpdate.length} updated, ${preview.newCategories.length} categories added.`;
    pushAudit('menu.csv_imported', 'menu', activeRestaurant.restaurantId, summary);
    setSyncMessage(summary);
  };

  // Dedicated mobile-first Customer Browser Experience (no navy SaaS sidebar clutter!)
  if (role === 'customer' && activeNav === 'customer') {
    return (
      <ErrorBoundary>
        <div className="min-h-screen bg-slate-50">
          <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
            <span className="font-display font-bold text-base tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              DineFlow
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden sm:inline text-xs text-slate-500 whitespace-nowrap">
                Table {activeCustomerTable.tableNumber}
              </span>
              <button
                type="button"
                onClick={toggleSoundMute}
                title={soundMuted ? 'Unmute alerts' : 'Mute alert sounds'}
                className="p-1.5 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50"
                aria-label={soundMuted ? 'Unmute alert sounds' : 'Mute alert sounds'}
              >
                {soundMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5 text-violet-600" />}
              </button>
              <PWAInstallButton compact />
              <button
                type="button"
                onClick={() => handleRoleChange('owner')}
                className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Staff Portal
              </button>
            </div>
          </header>
          <OfflineIndicator />
          {liveAlertToast && (
            <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-3">
              <div className="flex items-center justify-between gap-2 bg-violet-900 text-white text-xs px-4 py-2.5 rounded-xl shadow">
                <span className="truncate">
                  <strong className="mr-1.5">{liveAlertToast.title}:</strong>
                  {liveAlertToast.message}
                </span>
                <button type="button" onClick={() => setLiveAlertToast(null)} className="text-violet-200 hover:text-white shrink-0">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          <main className="p-4 sm:p-6">
            {qrBanner && (
              <div className="max-w-6xl mx-auto mb-4 text-xs font-medium bg-slate-900 text-white px-4 py-2.5 rounded-xl">
                {qrBanner}
              </div>
            )}
            <CustomerMenuView
              restaurant={activeRestaurant}
              branchName={activeCustomerBranch?.name}
              branchCode={activeCustomerBranch?.branchCode}
              branchCity={activeCustomerBranch?.city}
              branches={branches}
              activeBranchId={activeCustomerBranch?.id}
              fulfillmentSettings={fulfillmentSettings}
              table={activeCustomerTable}
              allTables={tables}
              categories={categories}
              products={customerProducts}
              orders={orders}
              tableSessions={tableSessions}
              onOpenTableSession={handleOpenTableSession}
              onRequestSessionBill={handleRequestSessionBill}
              onPayTableSession={handlePayTableSession}
              onSwitchTable={setCustomerTableId}
              onSubmitCustomerOrder={handleSubmitCustomerOrder}
              firebaseUser={firebaseUser}
              onFirebaseSignIn={handleFirebaseSignIn}
              onRaiseServiceRequest={(type, note) => {
                const reqId = `req-${Date.now()}`;
                const reqRecord: ServiceRequestRecord = {
                  id: reqId,
                  restaurantId: activeRestaurant.restaurantId,
                  tableId: activeCustomerTable.id,
                  tableNumber: activeCustomerTable.tableNumber,
                  type,
                  note,
                  status: 'open',
                  createdBy: 'guest',
                  createdAtMs: Date.now(),
                };
                setServiceRequests((prev) => [reqRecord, ...prev]);
                void submitServiceRequestToLocalDb(reqRecord);
                if (firebaseUserRef.current) {
                  void syncServiceRequestToFirestore(reqRecord, firebaseUserRef.current).catch((err) => {
                    setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
                  });
                }
                emitNotification({
                  eventType: type === 'bill' ? 'BILL_REQUESTED' : 'WAITER_CALLED',
                  targetRole: 'waiter',
                  tableNumber: activeCustomerTable.tableNumber,
                  title:
                    type === 'bill'
                      ? `Bill Requested · Table ${activeCustomerTable.tableNumber}`
                      : type === 'issue'
                        ? `Issue Reported · Table ${activeCustomerTable.tableNumber}`
                        : `Waiter Alert · Table ${activeCustomerTable.tableNumber}`,
                  message: note,
                  dedupeKey: `${type}:${reqId}`,
                });
              }}
            />
          </main>
        </div>
      </ErrorBoundary>
    );
  }

  // Require real username & password sign-in before entering any staff or admin portal view
  if (!rbacSession || !rbacToken) {
    if (!rbacAuthChecked) {
      return (
        <div className="min-h-screen bg-slate-950 flex items-center justify-center text-sm text-slate-300">
          Checking staff sign-in status...
        </div>
      );
    }
    return (
      <ErrorBoundary>
        <StaffAuthView
          authStatus={rbacAuthStatus}
          onAuthenticated={handleRbacAuthenticated}
          firebaseUser={firebaseUser}
          onFirebaseSignIn={handleFirebaseSignIn}
          onFirebaseSignOut={handleFirebaseSignOut}
          onOpenCustomerMenu={() => {
            setRole('customer');
            setActiveNav('customer');
          }}
        />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex bg-slate-50">
        {/* Dark Navy Sidebar (Desktop) */}
        <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-[#0B1221] text-slate-200 border-r border-slate-800/80">
          <div className="h-16 px-5 flex flex-col justify-center border-b border-slate-800/80">
            <span className="font-display text-lg font-bold tracking-tight text-white leading-none">
              DineFlow
            </span>
            <span className="text-[10px] text-violet-300/90 font-medium mt-1">
              by Fyntric Tech IT Solutions
            </span>
          </div>

          <div className="px-4 py-3 border-b border-slate-800/80 space-y-1.5">
            <p className="text-xs font-semibold text-white truncate">{activeRestaurant.name}</p>
            <label className="block text-[11px] text-slate-400">Connected Branch</label>
            <select
              value={activeBranchId}
              onChange={(e) => setActiveBranchId(e.target.value)}
              className="w-full text-xs font-medium bg-slate-900 border border-slate-700 text-white rounded-lg px-2.5 py-2"
            >
              <option value="all">All Branches ({branches.length})</option>
              {branches.map((br) => (
                <option key={br.id} value={br.id}>
                  {br.name}{br.isActive ? '' : ' (Paused)'}
                </option>
              ))}
            </select>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveNav(item.key)}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-violet-600 text-white shadow-sm'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" strokeWidth={1.8} />
                    {item.label}
                  </span>
                  {item.key === 'kitchen' && newKitchenOrdersCount > 0 && (
                    <span className="text-[11px] font-mono tabular-nums bg-orange-500/20 text-orange-200 px-1.5 py-0.5 rounded">
                      {newKitchenOrdersCount}
                    </span>
                  )}
                  {item.key === 'waiter' && openRequestsCount > 0 && (
                    <span className="text-[11px] font-mono tabular-nums bg-white/15 px-1.5 py-0.5 rounded">
                      {openRequestsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Staff Session Footer */}
          <div className="p-4 border-t border-slate-800/80 space-y-2.5">
            <div className="text-xs">
              <p className="font-medium text-white truncate">{rbacSession.user.name}</p>
              <p className="text-slate-400 truncate">@{rbacSession.user.username} · {rbacSession.roles[0]?.name || 'Staff'}</p>
            </div>
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium bg-slate-800 text-slate-100 rounded-lg hover:bg-slate-700"
            >
              <KeyRound className="w-3.5 h-3.5" /> Change Password
            </button>
            <button
              type="button"
              onClick={handleRbacSignOut}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-400 hover:text-white"
            >
              <LogOut className="w-3.5 h-3.5" /> Sign Out
            </button>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden bg-slate-950/60 flex">
            <div className="w-64 bg-[#0B1221] text-slate-200 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <span className="font-display text-lg font-bold text-white">DineFlow</span>
                <button type="button" onClick={() => setMobileMenuOpen(false)}>
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              <nav className="space-y-1 flex-1">
                {visibleNavItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setActiveNav(item.key);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg ${
                        activeNav === item.key
                          ? 'bg-violet-600 text-white'
                          : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        )}

        {/* Main Content Area */}
        <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
          {/* Clean Top Bar */}
          <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 no-print">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 shrink-0"
                aria-label="Open navigation"
              >
                <MenuIcon className="w-4 h-4" />
              </button>
              <div className="text-xs sm:text-sm text-slate-500 truncate">
                <span className="font-medium text-slate-900">{activeRestaurant.name}</span>
                <span className="mx-1.5 sm:mx-2 text-slate-300">/</span>
                <span>{NAV_ITEMS.find((n) => n.key === activeNav)?.label}</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              <button
                type="button"
                onClick={toggleSoundMute}
                title={soundMuted ? 'Sound alerts muted — click to enable' : 'Sound alerts enabled — click to mute'}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 bg-white rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                {soundMuted ? <VolumeX className="w-3.5 h-3.5 text-slate-400" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-600" />}
                <span className="hidden md:inline">{soundMuted ? 'Muted' : 'Alerts On'}</span>
              </button>
              <PWAInstallButton compact />
              {openRequestsCount > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveNav('waiter')}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-orange-700 bg-orange-50 border border-orange-200 rounded-lg whitespace-nowrap"
                >
                  <Bell className="w-3.5 h-3.5" /> {openRequestsCount} table alerts
                </button>
              )}
              {rbacSession && (
                <div className="flex items-center gap-2">
                  <div className="hidden md:flex items-center gap-1.5 text-xs font-medium bg-violet-50 border border-violet-200 rounded-lg px-2.5 py-1.5 text-violet-900 whitespace-nowrap">
                    <span className="font-mono font-semibold">@{rbacSession.user.username}</span>
                    <span className="text-violet-400">·</span>
                    <span>{rbacSession.roles[0]?.name || 'User'}</span>
                  </div>
                  <button
                    type="button"
                    title="Change my password"
                    onClick={() => setShowChangePassword(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 bg-white rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Password</span>
                  </button>
                  <button
                    type="button"
                    title="Sign out"
                    onClick={handleRbacSignOut}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-rose-200 bg-rose-50 rounded-lg text-rose-800 hover:bg-rose-100 whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Sign Out</span>
                  </button>
                </div>
              )}
              {rbacSession?.isSuperAdmin && (
                <select
                  aria-label="Preview role dashboard"
                  value={role}
                  onChange={(e) => handleRoleChange(e.target.value as UserRole)}
                  className="hidden lg:block text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-slate-800 whitespace-nowrap"
                >
                  {(Object.keys(ROLE_LABELS) as UserRole[]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </header>

          {liveAlertToast && (
            <div className="mx-4 sm:mx-6 mt-3 flex items-center justify-between gap-2 text-xs bg-violet-900 text-white px-4 py-2.5 rounded-lg shadow">
              <span className="flex items-center gap-2 min-w-0">
                <Bell className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span className="truncate">
                  <strong className="mr-1.5">{liveAlertToast.title}:</strong>
                  {liveAlertToast.message}
                </span>
              </span>
              <button type="button" onClick={() => setLiveAlertToast(null)} className="text-violet-200 hover:text-white shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {syncMessage && (
            <div className="mx-4 sm:mx-6 mt-4 flex items-center justify-between text-xs bg-slate-900 text-white px-4 py-2.5 rounded-lg">
              <span>{syncMessage}</span>
              <button type="button" onClick={() => setSyncMessage('')} className="text-slate-300">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
            {isCurrentNavDenied && (
              <AccessDeniedView
                session={rbacSession}
                moduleKey={activeNavRequirement?.module}
                action={activeNavRequirement?.action}
                onGoSafeHome={() => {
                  const first = visibleNavItems[0];
                  if (first) setActiveNav(first.key);
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'permissions' && rbacSession && (
              <PermissionCenterView
                token={rbacToken}
                session={rbacSession}
                restaurants={restaurants}
                tables={tables}
                onRefreshSession={refreshRbacSession}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'dashboard' && (
              <DashboardView
                restaurant={activeRestaurant}
                orders={filteredOrders}
                tables={filteredTables}
                onNavigate={(key) => setActiveNav(key as NavKey)}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'orders' && (
              <OrdersView
                restaurant={activeRestaurant}
                orders={filteredOrders}
                products={effectiveProducts}
                auditLogs={auditLogs}
                tableSessions={tableSessions}
                onAdvanceStatus={handleAdvanceStatus}
                onCancelOrder={handleCancelOrder}
                onAddItemToOrder={handleAddItemToOrder}
                onPrintKot={setKotOrder}
                onOpenSettlement={() => setActiveNav('settlement')}
                onUpdateDeliveryStatus={(orderId, nextStatus, assignedDriver) =>
                  handleUpdateDeliveryStatus(
                    orderId,
                    nextStatus,
                    rbacSession?.user.name || rbacSession?.user.email || ROLE_LABELS[role],
                    { assignedDriver },
                  )
                }
                onVerifyPickupPin={handleVerifyPickupPin}
                canEdit={canEditOrders}
                canDelete={canDeleteOrders}
                canApprove={canApproveOrders}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'kitchen' && (
              <KitchenView
                orders={filteredOrders.filter((o) => isOrderVisibleToKitchen(o))}
                products={effectiveProducts}
                tables={filteredTables}
                tableSessions={tableSessions}
                ingredients={advanced.ingredients}
                staffNames={INITIAL_STAFF.map((s) => s.name)}
                onApproveOrderWithEta={handleApproveOrderWithEta}
                onUpdateSupplierStatus={handleUpdateSupplierStatus}
                onAdvanceStatus={handleAdvanceStatus}
                onPrintKot={setKotOrder}
                onStartPrep={handleStartPrep}
                onPauseResumePrep={handlePauseResumePrep}
                onUpdatePrepTime={handleUpdatePrepTime}
                onToggleItemPrepStatus={handleToggleItemPrepStatus}
                onCancelOrder={(orderId, reason) => handleCancelOrder(orderId, reason)}
                onCreateManualOrder={handleCreateManualOrder}
                onEditOrderItems={handleEditOrderItems}
                onHoldResumeOrder={handleHoldResumeOrder}
                onTransferStation={handleTransferStation}
                onAssignStaff={handleAssignStaff}
                onChangePriority={handleChangePriority}
                onUpdateDeliveryStatus={handleUpdateDeliveryStatus}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'tables' && (
              <TablesQrView
                restaurant={activeRestaurant}
                branches={branches}
                activeBranchId={activeBranchId}
                tables={filteredTables}
                orders={filteredOrders}
                tableSessions={tableSessions}
                onOpenTableSession={handleOpenTableSession}
                onCloseTableSession={handleCloseTableSession}
                onOpenSettlementForSession={() => setActiveNav('settlement')}
                onCreateTable={handleCreateTable}
                onUpdateTable={handleUpdateTable}
                onMergeTables={handleMergeTables}
                onTransferOrder={handleTransferOrder}
                onOpenCustomerForTable={(t) => {
                  setCustomerTableId(t.id);
                  if (t.branchId) setActiveBranchId(t.branchId);
                  setRole('customer');
                  setActiveNav('customer');
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'menu' && (
              <MenuManagerView
                restaurant={activeRestaurant}
                categories={categories}
                products={effectiveProducts}
                onToggleAvailability={(productId) => {
                  const target = products.find((p) => p.id === productId);
                  if (!target) return;
                  handleUpdateProduct(productId, { available: !target.available });
                }}
                onAddProduct={handleAddProduct}
                onAddCategory={handleAddCategory}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'waiter' && (
              <WaiterView
                restaurant={activeRestaurant}
                tables={(() => {
                  if (!rbacSession || rbacSession.isSuperAdmin) return filteredTables;
                  const ba = rbacSession.branchAssignments.find(
                    (b) => b.restaurantId === activeRestaurant.restaurantId,
                  );
                  if (!ba || !ba.assignedTables.length) return filteredTables;
                  return filteredTables.filter((t) => ba.assignedTables.includes(t.tableNumber));
                })()}
                orders={filteredOrders}
                tableSessions={tableSessions}
                products={effectiveProducts}
                serviceRequests={filteredServiceRequests}
                notifications={notifications}
                staffNames={INITIAL_STAFF.filter((s) => s.role === 'waiter' || s.role === 'manager').map((s) => s.name)}
                canRejectOrders={canDeleteOrders || role === 'admin' || role === 'owner' || role === 'manager'}
                canAssignWaiter={Boolean(rbacSession?.isSuperAdmin || role === 'admin' || role === 'owner' || role === 'manager')}
                currentActorName={rbacSession?.user.name || rbacSession?.user.email || ROLE_LABELS[role]}
                onAdvanceStatus={handleAdvanceStatus}
                onAcceptWaiterOrder={handleAcceptWaiterOrder}
                onForwardToKitchen={handleForwardToKitchen}
                onRejectOrder={handleRejectWaiterOrder}
                onCollectOrder={handleCollectOrder}
                onServeOrder={handleServeOrder}
                onAssignWaiter={handleAssignWaiter}
                onUpdateServiceRequest={(reqId, status) =>
                  setServiceRequests((prev) =>
                    prev.map((r) => {
                      if (r.id !== reqId) return r;
                      const updated = { ...r, status };
                      void saveLocalDoc('serviceRequests', updated.id, updated, rbacTokenRef.current);
                      return updated;
                    }),
                  )
                }
                onPlaceManualOrder={handleManualOrder}
                onAcknowledgeOrder={handleWaiterAcknowledgeOrder}
                onAckNotification={handleAckNotification}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'settlement' && (
              <SettlementView
                restaurant={activeRestaurant}
                orders={filteredOrders}
                tableSessions={tableSessions}
                advanced={advanced}
                authToken={rbacToken}
                onRecordSettlement={handleRecordSettlement}
                onPayTableSession={handlePayTableSession}
                onCloseTableSession={handleCloseTableSession}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'inventory' && (
              <InventoryView
                restaurant={activeRestaurant}
                allRestaurants={restaurants}
                branches={branches}
                activeBranchId={activeBranchId}
                products={effectiveProducts}
                orders={filteredOrders}
                advanced={advanced}
                onAutoGeneratePOs={(pos: PurchaseOrder[]) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    purchaseOrders: [...pos, ...prev.purchaseOrders],
                    automationEvents: [
                      {
                        id: `evt-po-${Date.now()}`,
                        ruleTitle: 'Automatic Purchase Order Generation',
                        channel: 'Email',
                        summary: `Generated ${pos.length} auto-PO${pos.length > 1 ? 's' : ''} for low-stock ingredients.`,
                        createdAt: new Date().toISOString(),
                      },
                      ...prev.automationEvents,
                    ].slice(0, 40),
                  }));
                  pushAudit('inventory.auto_po', 'purchase_order', pos[0]?.id || 'batch', `Generated ${pos.length} purchase order(s).`);
                }}
                onReceivePO={(poId: string) => {
                  setAdvanced((prev) => {
                    const po = prev.purchaseOrders.find((x) => x.id === poId);
                    if (!po || po.status === 'received') return prev;
                    const restockMap = new Map(po.items.map((it) => [it.ingredientId, it.qty]));
                    return {
                      ...prev,
                      purchaseOrders: prev.purchaseOrders.map((x) =>
                        x.id === poId ? { ...x, status: 'received' as const } : x,
                      ),
                      ingredients: prev.ingredients.map((ing) =>
                        restockMap.has(ing.id)
                          ? { ...ing, stockQty: Math.round((ing.stockQty + (restockMap.get(ing.id) || 0)) * 100) / 100 }
                          : ing,
                      ),
                    };
                  });
                  pushAudit('inventory.po_received', 'purchase_order', poId, 'Purchase order received and stock replenished.');
                }}
                onLogWaste={(log: WasteLog) => {
                  setAdvanced((prev) => {
                    const nextIngredients = prev.ingredients.map((ing) => {
                      if (ing.id !== log.ingredientId) return ing;
                      const updated = {
                        ...ing,
                        stockQty: Math.max(0, Math.round((ing.stockQty - log.qty) * 100) / 100),
                      };
                      return updated;
                    });
                    return {
                      ...prev,
                      wasteLogs: [log, ...prev.wasteLogs],
                      ingredients: nextIngredients,
                    };
                  });
                  pushAudit('inventory.waste_logged', 'ingredient', log.ingredientId, `Logged ${log.qty}${log.unit} waste (${log.reason}).`);
                }}
                onTransferStock={(transfer: StockTransfer) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    stockTransfers: [transfer, ...prev.stockTransfers],
                  }));
                  pushAudit('inventory.stock_transfer', 'transfer', transfer.id, `Transferred ${transfer.qty}${transfer.unit} ${transfer.ingredientName}.`);
                }}
                onCompleteTransfer={(transferId: string) => {
                  setAdvanced((prev) => {
                    const nextTransfers = prev.stockTransfers.map((tr) => {
                      if (tr.id !== transferId) return tr;
                      const updated = { ...tr, status: 'completed' as const };
                      return updated;
                    });
                    return { ...prev, stockTransfers: nextTransfers };
                  });
                  pushAudit('inventory.transfer_completed', 'transfer', transferId, 'Marked stock transfer received.');
                }}
                onRestockIngredient={(ingredientId: string, addQty: number) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    ingredients: prev.ingredients.map((ing) => {
                      if (ing.id !== ingredientId) return ing;
                      const updated = { ...ing, stockQty: Math.round((ing.stockQty + addQty) * 100) / 100 };
                      return updated;
                    }),
                  }));
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'ai_studio' && (
              <AiStudioView
                restaurant={activeRestaurant}
                orders={orders}
                products={effectiveProducts}
                advanced={advanced}
                rbacToken={rbacToken}
                activeBranchId={activeBranchId}
                userRole={role}
                onAddReview={(name, rating, comment) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    reviews: [
                      {
                        id: `rev-${Date.now()}`,
                        customerName: name,
                        rating,
                        comment,
                        source: 'QR Menu',
                        createdAt: new Date().toISOString().slice(0, 10),
                      },
                      ...prev.reviews,
                    ],
                  }));
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'crm' && (
              <CrmView
                restaurant={activeRestaurant}
                advanced={advanced}
                rbacToken={rbacToken}
                rbacSession={rbacSession}
                onToggleAutomation={(ruleId) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    automationRules: prev.automationRules.map((r) =>
                      r.id === ruleId ? { ...r, enabled: !r.enabled } : r,
                    ),
                  }));
                }}
                onRunAutomationNow={(ruleId) => {
                  setAdvanced((prev) => {
                    const rule = prev.automationRules.find((r) => r.id === ruleId);
                    if (!rule) return prev;
                    const nowIso = new Date().toISOString();
                    return {
                      ...prev,
                      automationRules: prev.automationRules.map((r) =>
                        r.id === ruleId ? { ...r, lastRunAt: nowIso.slice(0, 10) } : r,
                      ),
                      automationEvents: [
                        {
                          id: `evt-run-${Date.now()}`,
                          ruleTitle: rule.title,
                          channel: rule.channel,
                          summary: `Executed manually via ${rule.channel} for ${activeRestaurant.name}.`,
                          createdAt: nowIso,
                        },
                        ...prev.automationEvents,
                      ].slice(0, 40),
                    };
                  });
                }}
                onGrantOffer={(customerId, bonusPoints, summary) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    customers: prev.customers.map((c) =>
                      c.id === customerId ? { ...c, loyaltyPoints: c.loyaltyPoints + bonusPoints } : c,
                    ),
                    automationEvents: [
                      {
                        id: `evt-offer-${Date.now()}`,
                        ruleTitle: 'Personalized Loyalty Offer',
                        channel: 'WhatsApp',
                        summary,
                        createdAt: new Date().toISOString(),
                      },
                      ...prev.automationEvents,
                    ].slice(0, 40),
                  }));
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'analytics_ops' && (
              <AnalyticsOpsView
                restaurant={activeRestaurant}
                allRestaurants={restaurants}
                branches={branches}
                activeBranchId={activeBranchId}
                orders={filteredOrders}
                tableSessions={tableSessions}
                billingReport={billingReport}
                products={effectiveProducts}
                advanced={advanced}
                onAutoScheduleShifts={() => {
                  const targetBr =
                    activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || 'br-bandra';
                  const sh1 = {
                    id: `sh-auto-${Date.now()}`,
                    staffName: 'Meera Iyer',
                    role: 'Waiter' as const,
                    branchId: targetBr,
                    day: 'Fri–Sun',
                    slot: 'Evening (16-00)' as const,
                    autoAssigned: true,
                  };
                  const sh2 = {
                    id: `sh-auto-${Date.now() + 1}`,
                    staffName: 'Vikram Joshi',
                    role: 'Chef' as const,
                    branchId: targetBr,
                    day: 'Fri–Sun',
                    slot: 'Evening (16-00)' as const,
                    autoAssigned: true,
                  };
                  setAdvanced((prev) => ({
                    ...prev,
                    shifts: [...prev.shifts, sh1, sh2],
                  }));
                }}
                onUpdateShiftBranch={(shiftId, branchId) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    shifts: prev.shifts.map((sh) => {
                      if (sh.id !== shiftId) return sh;
                      const updated = { ...sh, branchId };
                      return updated;
                    }),
                  }));
                  pushAudit('staff.shift_moved', 'staff', shiftId, `Assigned shift to branch ${branchId}.`);
                }}
                onToggleTask={(taskId) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    tasks: prev.tasks.map((t) => (t.id === taskId ? { ...t, done: !t.done } : t)),
                  }));
                }}
                onAddTask={(task: StaffTask) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    tasks: [task, ...prev.tasks],
                  }));
                }}
                onSetBranchPrice={(restaurantId, productId, price) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    branchPriceOverrides: {
                      ...prev.branchPriceOverrides,
                      [restaurantId]: {
                        ...(prev.branchPriceOverrides[restaurantId] || {}),
                        [productId]: price,
                      },
                    },
                  }));
                }}
                onSetRoyaltyPct={(restaurantId, pct) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    franchiseRoyaltyPct: {
                      ...prev.franchiseRoyaltyPct,
                      [restaurantId]: pct,
                    },
                  }));
                }}
                onCheckInToggle={(attId) => {
                  setAdvanced((prev) => ({
                    ...prev,
                    attendance: prev.attendance.map((a) => {
                      if (a.id !== attId) return a;
                      const nextStatus =
                        a.status === 'present' ? 'late' : a.status === 'late' ? 'off_duty' : 'present';
                      return { ...a, status: nextStatus };
                    }),
                  }));
                }}
              />
            )}
            {!isCurrentNavDenied && activeNav === 'admin_panel' && (
              <AdminPanelView
                restaurant={activeRestaurant}
                branches={branches}
                activeBranchId={activeBranchId}
                orders={orders}
                tables={tables}
                categories={categories}
                products={products}
                transfers={advanced.stockTransfers}
                auditLogs={auditLogs}
                staffCount={INITIAL_STAFF.length}
                rbacToken={rbacToken}
                rbacSession={rbacSession}
                canCreateMenu={canCreateMenu}
                canEditMenu={canEditMenu}
                canDeleteMenu={canDeleteMenu}
                canViewRbac={canViewRbac}
                fulfillmentSettings={fulfillmentSettings}
                onSaveFulfillmentSettings={handleSaveFulfillmentSettings}
                onSyncCatalogToFirestore={handlePublishCatalogToFirestore}
                firebaseCatalogBusy={firebaseCatalogBusy}
                onRefreshSession={refreshRbacSession}
                onSelectBranch={(brId) => {
                  setActiveBranchId(brId);
                  const chosen = branches.find((b) => b.id === brId);
                  setSyncMessage(
                    brId === 'all'
                      ? 'Showing combined rollup across all connected branches.'
                      : `Switched active context to ${chosen?.name || brId}.`,
                  );
                }}
                onCreateBranch={(branch) => {
                  setBranches((prev) => [...prev, branch]);
                  void saveLocalDoc('branches', branch.id, branch, rbacTokenRef.current);
                  pushAudit('branch.created', 'restaurant', branch.id, `Connected new branch ${branch.name} (${branch.city}).`);
                  setSyncMessage(`Connected branch "${branch.name}" (${branch.branchCode || branch.city}).`);
                }}
                onUpdateBranch={(branchId, patch) => {
                  setBranches((prev) =>
                    prev.map((b) => {
                      if (b.id !== branchId) return b;
                      const updated = { ...b, ...patch };
                      void saveLocalDoc('branches', updated.id, updated, rbacTokenRef.current);
                      return updated;
                    }),
                  );
                  pushAudit('branch.updated', 'restaurant', branchId, `Updated branch (${Object.keys(patch).join(', ')}).`);
                }}
                onUpdateRestaurant={(patch) => {
                  setRestaurants((prev) =>
                    prev.map((r) => {
                      if (r.restaurantId !== activeRestaurant.restaurantId) return r;
                      const updated = { ...r, ...patch };
                      void saveLocalDoc('restaurants', r.restaurantId, updated, rbacTokenRef.current);
                      return updated;
                    }),
                  );
                  pushAudit('brand.updated', 'restaurant', activeRestaurant.restaurantId, `Updated brand profile (${Object.keys(patch).join(', ')}).`);
                  setSyncMessage('Restaurant brand profile updated across all branches.');
                }}
                onToggleProductBranchAvailability={(productId, branchId) => {
                  setProducts((prev) =>
                    prev.map((p) => {
                      if (p.id !== productId) return p;
                      const currentMap = p.branchAvailability || {};
                      const currentVal =
                        branchId in currentMap ? currentMap[branchId] : p.available;
                      const updated = {
                        ...p,
                        branchAvailability: { ...currentMap, [branchId]: !currentVal },
                      };
                      void saveLocalDoc('products', updated.id, updated, rbacTokenRef.current);
                      return updated;
                    }),
                  );
                  const brName = branches.find((b) => b.id === branchId)?.name || branchId;
                  pushAudit('menu.branch_sync', 'menu', productId, `Toggled dish availability for ${brName}.`);
                }}
                onAddProduct={handleAddProduct}
                onUpdateProduct={handleUpdateProduct}
                onDeleteProduct={handleDeleteProduct}
                onAddCategory={handleAddCategory}
                onUpdateCategory={handleUpdateCategory}
                onDeleteCategory={handleDeleteCategory}
                onBulkImportMenu={handleBulkImportMenu}
                onBackupRestored={handleReloadLocalWorkspace}
                onNavigate={(target) => setActiveNav(target)}
              />
            )}
            {activeNav === 'customer' && (
              <CustomerMenuView
                restaurant={activeRestaurant}
                branchName={activeCustomerBranch?.name}
                branchCode={activeCustomerBranch?.branchCode}
                branchCity={activeCustomerBranch?.city}
                branches={branches}
                activeBranchId={activeCustomerBranch?.id}
                fulfillmentSettings={fulfillmentSettings}
                table={activeCustomerTable}
                allTables={tables}
                categories={categories}
                products={customerProducts}
                orders={orders}
                tableSessions={tableSessions}
                onOpenTableSession={handleOpenTableSession}
                onRequestSessionBill={handleRequestSessionBill}
                onPayTableSession={handlePayTableSession}
                onSwitchTable={setCustomerTableId}
                onSubmitCustomerOrder={handleSubmitCustomerOrder}
                firebaseUser={firebaseUser}
                onFirebaseSignIn={handleFirebaseSignIn}
                onRaiseServiceRequest={(type, note) => {
                  const reqRecord: ServiceRequestRecord = {
                    id: `req-${Date.now()}`,
                    restaurantId: activeRestaurant.restaurantId,
                    tableId: activeCustomerTable.id,
                    tableNumber: activeCustomerTable.tableNumber,
                    type,
                    note,
                    status: 'open',
                    createdBy: 'guest',
                    createdAtMs: Date.now(),
                  };
                  setServiceRequests((prev) => [reqRecord, ...prev]);
                  void submitServiceRequestToLocalDb(reqRecord);
                  if (firebaseUserRef.current) {
                    void syncServiceRequestToFirestore(reqRecord, firebaseUserRef.current).catch((err) => {
                      setFirebaseFatalError(err instanceof Error ? err : new Error(String(err)));
                    });
                  }
                }}
              />
            )}
          </main>
        </div>

        {/* Printable Kitchen Order Ticket (KOT) Modal */}
        {kotOrder && (
          <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-xl border border-slate-200 max-w-xs w-full p-5 space-y-3 font-mono text-xs">
              <div className="text-center border-b border-dashed border-slate-300 pb-2.5">
                <p className="text-sm font-bold text-slate-900">KITCHEN TICKET (KOT)</p>
                <p className="text-slate-600">{activeRestaurant.name}</p>
                <p className="mt-1 font-bold text-slate-900">
                  {kotOrder.orderNumber} · TABLE {kotOrder.tableNumber}
                </p>
                <p className="text-slate-500">
                  {new Date(kotOrder.createdAtMs).toLocaleTimeString()} · {kotOrder.source.toUpperCase()}
                </p>
              </div>
              <div className="space-y-2 py-1">
                {kotOrder.items.map((item, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {item.quantity}x {item.name}
                    </span>
                    <span className="text-slate-500">{item.isVeg ? 'V' : 'NV'}</span>
                  </div>
                ))}
              </div>
              {kotOrder.cookingNotes && (
                <div className="border-t border-dashed border-slate-300 pt-2 text-slate-700">
                  NOTE: {kotOrder.cookingNotes}
                </div>
              )}
              <div className="flex gap-2 pt-2 no-print">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 bg-slate-900 text-white rounded-lg font-sans font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" /> Print KOT
                </button>
                <button
                  type="button"
                  onClick={() => setKotOrder(null)}
                  className="px-3 py-2 border border-slate-200 rounded-lg font-sans text-slate-700"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {(showChangePassword || rbacSession?.user.mustChangePassword) && rbacSession && rbacToken && (
          <ChangePasswordModal
            token={rbacToken}
            username={rbacSession.user.username}
            forced={Boolean(rbacSession.user.mustChangePassword)}
            onClose={() => setShowChangePassword(false)}
            onUpdated={(newToken, newSession) => {
              setRbacToken(newToken);
              setRbacSession(newSession);
              setSyncMessage(`Password updated for @${newSession.user.username}.`);
            }}
          />
        )}
        <OfflineIndicator />
      </div>
    </ErrorBoundary>
  );
}
