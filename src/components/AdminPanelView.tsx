import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  Archive,
  ArrowRightLeft,
  Bike,
  Building2,
  Check,
  CloudUpload,
  Edit3,
  KeyRound,
  LayoutGrid,
  PauseCircle,
  PlayCircle,
  Plus,
  ShieldCheck,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  AuditLogRecord,
  Branch,
  FulfillmentSettings,
  MenuCategory,
  MenuProduct,
  OrderRecord,
  Restaurant,
  RestaurantTable,
  StockTransfer,
} from '../types.ts';
import { hasEffectivePermission, type EffectiveRbacSession } from '../lib/rbacCatalog.ts';
import type { CsvImportPreview } from '../lib/menuCsv.ts';
import { formatMoney } from '../lib/format.ts';
import { DEFAULT_FULFILLMENT_SETTINGS } from '../lib/fulfillment.ts';
import { AdminBackupCenter } from './AdminBackupCenter.tsx';
import { AdminFulfillmentSettings } from './AdminFulfillmentSettings.tsx';
import { AdminMenuEditor } from './AdminMenuEditor.tsx';
import { AdminRolePermissions } from './AdminRolePermissions.tsx';

interface AdminPanelViewProps {
  restaurant: Restaurant;
  branches: Branch[];
  activeBranchId: string; // 'all' or specific branch id
  orders: OrderRecord[];
  tables: RestaurantTable[];
  categories: MenuCategory[];
  products: MenuProduct[];
  transfers: StockTransfer[];
  auditLogs: AuditLogRecord[];
  staffCount: number;
  rbacToken?: string;
  rbacSession?: EffectiveRbacSession | null;
  canCreateMenu?: boolean;
  canEditMenu?: boolean;
  canDeleteMenu?: boolean;
  canViewRbac?: boolean;
  onRefreshSession?: () => void;
  onSelectBranch: (branchId: string) => void;
  onCreateBranch: (branch: Branch) => void;
  onUpdateBranch: (branchId: string, patch: Partial<Branch>) => void;
  onUpdateRestaurant: (patch: Partial<Restaurant>) => void;
  onToggleProductBranchAvailability: (productId: string, branchId: string) => void;
  onAddProduct: (product: MenuProduct) => void;
  onUpdateProduct: (productId: string, patch: Partial<MenuProduct>) => void;
  onDeleteProduct: (productId: string) => void;
  onAddCategory: (category: MenuCategory) => void;
  onUpdateCategory: (categoryId: string, patch: Partial<MenuCategory>) => void;
  onDeleteCategory: (categoryId: string) => void;
  onBulkImportMenu?: (preview: CsvImportPreview) => void;
  onBackupRestored?: () => void;
  fulfillmentSettings?: FulfillmentSettings;
  onSaveFulfillmentSettings?: (next: FulfillmentSettings) => Promise<void>;
  onSyncCatalogToFirestore?: () => Promise<void>;
  firebaseCatalogBusy?: boolean;
  onNavigate: (target: 'orders' | 'inventory' | 'permissions' | 'tables' | 'menu') => void;
}

export function AdminPanelView({
  restaurant,
  branches,
  activeBranchId,
  orders,
  tables,
  categories,
  products,
  transfers,
  auditLogs,
  staffCount,
  rbacToken,
  rbacSession,
  canCreateMenu = true,
  canEditMenu = true,
  canDeleteMenu = true,
  canViewRbac = true,
  onRefreshSession,
  onSelectBranch,
  onCreateBranch,
  onUpdateBranch,
  onUpdateRestaurant,
  onToggleProductBranchAvailability,
  onAddProduct,
  onUpdateProduct,
  onDeleteProduct,
  onAddCategory,
  onUpdateCategory,
  onDeleteCategory,
  onBulkImportMenu,
  onBackupRestored,
  fulfillmentSettings,
  onSaveFulfillmentSettings,
  onSyncCatalogToFirestore,
  firebaseCatalogBusy = false,
  onNavigate,
}: AdminPanelViewProps) {
  const canViewOverview =
    !rbacSession ||
    hasEffectivePermission(rbacSession, 'branch_management', 'view') ||
    hasEffectivePermission(rbacSession, 'dashboard', 'view');
  const canViewMenu =
    !rbacSession || hasEffectivePermission(rbacSession, 'food_products', 'view');
  const canViewRoles = Boolean(canViewRbac && rbacSession && rbacToken);
  const canViewBackups = Boolean(rbacSession?.isSuperAdmin && rbacToken);
  const canViewFulfillment = Boolean(onSaveFulfillmentSettings);

  const allowedTabs = useMemo(() => {
    const list: ('overview' | 'menu' | 'fulfillment' | 'roles' | 'backups')[] = [];
    if (canViewOverview) list.push('overview');
    if (canViewMenu) list.push('menu');
    if (canViewFulfillment) list.push('fulfillment');
    if (canViewRoles) list.push('roles');
    if (canViewBackups) list.push('backups');
    return list;
  }, [canViewOverview, canViewMenu, canViewFulfillment, canViewRoles, canViewBackups]);

  const [activeTab, setActiveTab] = useState<'overview' | 'menu' | 'fulfillment' | 'roles' | 'backups'>(
    () => allowedTabs[0] || 'overview',
  );

  useEffect(() => {
    if (allowedTabs.length > 0 && !allowedTabs.includes(activeTab)) {
      setActiveTab(allowedTabs[0]);
    }
  }, [allowedTabs, activeTab]);

  const [branchModal, setBranchModal] = useState<{ mode: 'create' | 'edit'; target?: Branch } | null>(null);
  const [showBrandEdit, setShowBrandEdit] = useState(false);

  // Branch form state
  const [bName, setBName] = useState('');
  const [bCode, setBCode] = useState('');
  const [bCity, setBCity] = useState('');
  const [bAddress, setBAddress] = useState('');
  const [bPhone, setBPhone] = useState('');
  const [bManager, setBManager] = useState('');
  const [bTax, setBTax] = useState('5');
  const [bHours, setBHours] = useState('11:00 AM – 11:30 PM');

  // Brand edit state
  const [brandName, setBrandName] = useState(restaurant.name);
  const [brandCuisine, setBrandCuisine] = useState(restaurant.cuisine || '');
  const [brandPhone, setBrandPhone] = useState(restaurant.businessPhone || '');
  const [brandGstin, setBrandGstin] = useState(restaurant.gstin || '');

  const primaryBranchId = branches[0]?.id || 'br-bandra';

  const branchStats = useMemo(() => {
    return branches.map((br) => {
      const brOrders = orders.filter((o) => (o.branchId || primaryBranchId) === br.id);
      const validOrders = brOrders.filter((o) => o.status !== 'cancelled');
      const liveOrders = brOrders.filter((o) =>
        ['new', 'accepted', 'preparing', 'ready'].includes(o.status),
      );
      const revenue = validOrders.reduce((s, o) => s + o.totalAmount, 0);
      const brTables = tables.filter((t) => (t.branchId || primaryBranchId) === br.id);
      return {
        branch: br,
        name: br.name,
        shortName: br.branchCode || br.city,
        ordersCount: validOrders.length,
        liveCount: liveOrders.length,
        revenue,
        tablesCount: brTables.length,
      };
    });
  }, [branches, orders, tables, primaryBranchId]);

  const totals = useMemo(() => {
    const valid = orders.filter((o) => o.status !== 'cancelled');
    const live = orders.filter((o) => ['new', 'accepted', 'preparing', 'ready'].includes(o.status));
    const revenue = valid.reduce((s, o) => s + o.totalAmount, 0);
    const activeBranches = branches.filter((b) => b.isActive).length;
    return {
      revenue,
      liveOrders: live.length,
      totalOrders: valid.length,
      activeBranches,
      totalBranches: branches.length,
    };
  }, [orders, branches]);

  const openCreateBranch = () => {
    setBName('');
    setBCode(`BR-0${branches.length + 1}`);
    setBCity('');
    setBAddress('');
    setBPhone('');
    setBManager('');
    setBTax(String(restaurant.taxRate || 5));
    setBHours('11:00 AM – 11:30 PM');
    setBranchModal({ mode: 'create' });
  };

  const openEditBranch = (branch: Branch) => {
    setBName(branch.name);
    setBCode(branch.branchCode || '');
    setBCity(branch.city);
    setBAddress(branch.address || '');
    setBPhone(branch.phone || '');
    setBManager(branch.managerName || '');
    setBTax(String(branch.taxRate ?? restaurant.taxRate ?? 5));
    setBHours(branch.openingHours || '11:00 AM – 11:30 PM');
    setBranchModal({ mode: 'edit', target: branch });
  };

  const handleSaveBranch = () => {
    if (!bName.trim() || !bCity.trim()) return;
    const taxNum = Math.max(0, Math.min(30, Number(bTax) || 5));
    if (branchModal?.mode === 'edit' && branchModal.target) {
      onUpdateBranch(branchModal.target.id, {
        name: bName.trim(),
        branchCode: bCode.trim().toUpperCase() || undefined,
        city: bCity.trim(),
        address: bAddress.trim() || undefined,
        phone: bPhone.trim() || undefined,
        managerName: bManager.trim() || undefined,
        taxRate: taxNum,
        openingHours: bHours.trim() || undefined,
      });
    } else {
      const slug = bName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      onCreateBranch({
        id: `br-${slug || 'loc'}-${Date.now().toString().slice(-4)}`,
        restaurantId: restaurant.restaurantId,
        name: bName.trim(),
        branchCode: bCode.trim().toUpperCase() || `BR-0${branches.length + 1}`,
        city: bCity.trim(),
        address: bAddress.trim() || undefined,
        phone: bPhone.trim() || undefined,
        managerName: bManager.trim() || undefined,
        taxRate: taxNum,
        openingHours: bHours.trim() || '11:00 AM – 11:30 PM',
        isActive: true,
      });
    }
    setBranchModal(null);
  };

  const handleSaveBrand = () => {
    if (!brandName.trim()) return;
    onUpdateRestaurant({
      name: brandName.trim(),
      cuisine: brandCuisine.trim() || undefined,
      businessPhone: brandPhone.trim() || undefined,
      gstin: brandGstin.trim() || undefined,
    });
    setShowBrandEdit(false);
  };

  const featuredProducts = products.slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Admin Panel
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {restaurant.name} · Connected multi-branch control, shared menu sync, staff access &amp; live sales
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canViewOverview && (
            <button
              type="button"
              onClick={() => {
                setBrandName(restaurant.name);
                setBrandCuisine(restaurant.cuisine || '');
                setBrandPhone(restaurant.businessPhone || '');
                setBrandGstin(restaurant.gstin || '');
                setShowBrandEdit(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" /> Brand Profile
            </button>
          )}
          {canViewRoles && (
            <button
              type="button"
              onClick={() => onNavigate('permissions')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Users &amp; Passwords
            </button>
          )}
          {canViewOverview && onSyncCatalogToFirestore && (
            <button
              type="button"
              disabled={firebaseCatalogBusy}
              onClick={() => void onSyncCatalogToFirestore()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-violet-200 bg-violet-50 text-violet-800 rounded-lg hover:bg-violet-100 disabled:opacity-60 whitespace-nowrap"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              {firebaseCatalogBusy ? 'Syncing...' : 'Sync Catalog to Cloud'}
            </button>
          )}
          {canViewOverview && (
            <button
              type="button"
              onClick={openCreateBranch}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> Add Branch
            </button>
          )}
        </div>
      </div>

      {allowedTabs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <ShieldCheck className="w-8 h-8 text-slate-300 mx-auto" />
          <h2 className="text-base font-semibold text-slate-900">No Admin Tabs Permitted</h2>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Your role does not currently have view access to Branches, Menu Updates, or Role Permissions. Ask an Admin to update your role template.
          </p>
        </div>
      ) : (
        <>
          {/* Admin Panel Section Tabs */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto">
            {canViewOverview && (
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'overview'
                    ? 'bg-white text-violet-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> Branches &amp; Overview
              </button>
            )}
            {canViewMenu && (
              <button
                type="button"
                onClick={() => setActiveTab('menu')}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'menu'
                    ? 'bg-white text-violet-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UtensilsCrossed className="w-3.5 h-3.5" /> Menu Updates ({products.length})
              </button>
            )}
            {canViewFulfillment && (
              <button
                type="button"
                onClick={() => setActiveTab('fulfillment')}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'fulfillment'
                    ? 'bg-white text-sky-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Bike className="w-3.5 h-3.5" /> Delivery &amp; Takeaway
              </button>
            )}
            {canViewRoles && (
              <button
                type="button"
                onClick={() => setActiveTab('roles')}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'roles'
                    ? 'bg-white text-violet-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" /> Role Permissions
              </button>
            )}
            {canViewBackups && (
              <button
                type="button"
                onClick={() => setActiveTab('backups')}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === 'backups'
                    ? 'bg-white text-violet-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Archive className="w-3.5 h-3.5" /> Backups &amp; Exports
              </button>
            )}
          </div>

          {activeTab === 'menu' && canViewMenu && (
            <AdminMenuEditor
              restaurant={restaurant}
              branches={branches}
              categories={categories}
              products={products}
              canCreate={canCreateMenu}
              canEdit={canEditMenu}
              canDelete={canDeleteMenu}
              onAddProduct={onAddProduct}
              onUpdateProduct={onUpdateProduct}
              onDeleteProduct={onDeleteProduct}
              onToggleProductBranchAvailability={onToggleProductBranchAvailability}
              onAddCategory={onAddCategory}
              onUpdateCategory={onUpdateCategory}
              onDeleteCategory={onDeleteCategory}
              onBulkImport={onBulkImportMenu}
            />
          )}

          {activeTab === 'roles' && canViewRoles && rbacSession && rbacToken && (
            <AdminRolePermissions
              token={rbacToken}
              session={rbacSession}
              restaurantId={restaurant.restaurantId}
              branches={branches}
              onRefreshSession={() => onRefreshSession?.()}
              onOpenFullPermissionCenter={() => onNavigate('permissions')}
            />
          )}

          {activeTab === 'fulfillment' && canViewFulfillment && onSaveFulfillmentSettings && (
            <AdminFulfillmentSettings
              restaurantId={restaurant.restaurantId}
              currency={restaurant.currency}
              branches={branches}
              settings={fulfillmentSettings || DEFAULT_FULFILLMENT_SETTINGS}
              onSaveSettings={onSaveFulfillmentSettings}
            />
          )}

          {activeTab === 'backups' && canViewBackups && rbacToken && (
            <AdminBackupCenter
              token={rbacToken}
              restaurant={restaurant}
              branches={branches}
              onBackupRestored={onBackupRestored}
              onRefreshSession={onRefreshSession}
            />
          )}

          {activeTab === 'overview' && canViewOverview && (
        <>
      {/* All-Branch KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 font-medium">Combined Branch Revenue</p>
          <p className="mt-1.5 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {formatMoney(totals.revenue, restaurant.currency)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {totals.totalOrders} total orders
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 font-medium">Active Live Orders</p>
          <p className="mt-1.5 text-xl font-bold text-violet-700 font-mono tabular-nums">
            {totals.liveOrders}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">Across all connected kitchens</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 font-medium">Connected Branches</p>
          <p className="mt-1.5 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {totals.activeBranches}
            <span className="text-xs font-normal text-slate-500 ml-1">/ {totals.totalBranches}</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1">No branch limit</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 font-medium">Tables &amp; Staff</p>
          <p className="mt-1.5 text-xl font-bold text-slate-900 font-mono tabular-nums">
            {tables.length}
            <span className="text-xs font-normal text-slate-500 ml-1">tables · {staffCount} staff</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1">Unlimited QR tables</p>
        </div>
      </div>

      {/* Branch Directory */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Connected Branches</h2>
            <p className="text-xs text-slate-500">
              Select any branch to focus live operations or view All Branches combined
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSelectBranch('all')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors self-start whitespace-nowrap ${
              activeBranchId === 'all'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            All Branches View
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 text-left">
              <tr>
                <th className="py-3 px-4 font-medium">Branch</th>
                <th className="py-3 px-3 font-medium">Manager &amp; Hours</th>
                <th className="py-3 px-3 font-medium text-right">Tax</th>
                <th className="py-3 px-3 font-medium text-right">Live</th>
                <th className="py-3 px-3 font-medium text-right">Sales</th>
                <th className="py-3 px-3 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {branchStats.map(({ branch, liveCount, ordersCount, revenue }) => {
                const isSelected = activeBranchId === branch.id;
                return (
                  <tr
                    key={branch.id}
                    className={`hover:bg-slate-50/70 ${isSelected ? 'bg-violet-50/50' : ''}`}
                  >
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{branch.name}</div>
                      <div className="text-xs text-slate-500">
                        {branch.branchCode || branch.id} · {branch.city}
                        {branch.address ? ` · ${branch.address}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600">
                      <div className="font-medium text-slate-800">
                        {branch.managerName || 'Unassigned'}
                      </div>
                      <div className="text-slate-500">
                        {branch.openingHours || '11:00 AM – 11:30 PM'}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-slate-700">
                      {branch.taxRate ?? restaurant.taxRate}%
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs font-semibold text-violet-700">
                      {liveCount}
                      <span className="font-normal text-slate-400"> / {ordersCount}</span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs font-semibold text-slate-900">
                      {formatMoney(revenue, restaurant.currency)}
                    </td>
                    <td className="py-3 px-3 text-xs font-semibold">
                      <span className={branch.isActive ? 'text-emerald-700' : 'text-amber-700'}>
                        {branch.isActive ? 'Open' : 'Paused'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectBranch(branch.id)}
                          className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors ${
                            isSelected
                              ? 'bg-violet-600 text-white border-violet-600'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {isSelected ? 'Active' : 'Focus'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditBranch(branch)}
                          className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md bg-white"
                          title="Edit branch"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateBranch(branch.id, { isActive: !branch.isActive })
                          }
                          className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md bg-white"
                          title={branch.isActive ? 'Pause branch' : 'Resume branch'}
                        >
                          {branch.isActive ? (
                            <PauseCircle className="w-3.5 h-3.5" />
                          ) : (
                            <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Analytics + Transfers Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Branch Sales Comparison</h2>
              <p className="text-xs text-slate-500">Live revenue across connected branches</p>
            </div>
            <Building2 className="w-4 h-4 text-slate-400" />
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={branchStats}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="shortName" tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 12, fill: '#475569' }} />
                <Tooltip
                  formatter={(value: unknown) => [
                    formatMoney(Number(value) || 0, restaurant.currency),
                    'Revenue',
                  ]}
                />
                <Bar dataKey="revenue" fill="#7C3AED" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Connected Stock Transfers</h2>
                <p className="text-xs text-slate-500">Recent movements between branches</p>
              </div>
              <ArrowRightLeft className="w-4 h-4 text-slate-400" />
            </div>
            {transfers.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                No branch transfers recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {transfers.slice(0, 5).map((tr) => (
                  <div key={tr.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">{tr.ingredientName}</p>
                      <p className="text-slate-500 truncate">
                        {tr.fromRestaurantId} → {tr.toRestaurantId}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums font-semibold text-slate-900">
                        {tr.qty} {tr.unit}
                      </p>
                      <p className="text-slate-500">
                        {tr.status === 'completed' ? 'Completed' : 'In Transit'}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="pt-4 mt-3 border-t border-slate-100 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg text-slate-800 hover:bg-slate-50"
            >
              Manage Stock Transfers
            </button>
            <button
              type="button"
              onClick={() => onNavigate('orders')}
              className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg text-slate-800 hover:bg-slate-50"
            >
              View Live Orders
            </button>
          </div>
        </div>
      </div>

      {/* Shared Menu Availability Sync Across Branches */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <UtensilsCrossed className="w-4 h-4 text-violet-600 mt-1 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Shared Menu Availability Sync
              </h2>
              <p className="text-xs text-slate-500">
                One master menu connected across all locations — pause sold-out items per branch without affecting others
              </p>
            </div>
          </div>
          {canViewMenu && (
            <button
              type="button"
              onClick={() => setActiveTab('menu')}
              className="text-xs font-semibold text-violet-700 hover:underline self-start whitespace-nowrap"
            >
              Update Master Menu
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Dish</th>
                <th className="py-2.5 px-3 text-right font-medium">Price</th>
                {branches.map((br) => (
                  <th key={br.id} className="py-2.5 px-3 text-center font-medium whitespace-nowrap">
                    {br.branchCode || br.city}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {featuredProducts.map((prod) => (
                <tr key={prod.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                    {prod.name}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                    {formatMoney(prod.discountPrice || prod.price, restaurant.currency)}
                  </td>
                  {branches.map((br) => {
                    const isAvail =
                      prod.branchAvailability && br.id in prod.branchAvailability
                        ? prod.branchAvailability[br.id]
                        : prod.available;
                    return (
                      <td key={br.id} className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => onToggleProductBranchAvailability(prod.id, br.id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors ${
                            isAvail
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                              : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                          }`}
                        >
                          {isAvail ? <Check className="w-3 h-3" /> : null}
                          {isAvail ? 'In Stock' : 'Paused'}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Backups & Exports shortcut (Admin only) */}
      {canViewBackups && (
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Backups &amp; Exports</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Download JSON, CSV, PDF, ZIP, or raw SQLite backups, view automatic daily snapshots, and preview restores.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('backups')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 self-start sm:self-auto whitespace-nowrap"
          >
            <Archive className="w-3.5 h-3.5" /> Open Backups &amp; Exports
          </button>
        </div>
      )}

      {/* Recent Admin Activity */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h2 className="text-base font-semibold text-slate-900 mb-3">Recent Operations Log</h2>
        <div className="divide-y divide-slate-100">
          {auditLogs.slice(0, 6).map((log) => (
            <div key={log.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs">
              <div>
                <span className="font-semibold text-slate-900">{log.actorRole}</span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span className="text-slate-700">{log.summary}</span>
              </div>
              <span className="font-mono tabular-nums text-slate-500 shrink-0">
                {new Date(log.createdAtMs).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          ))}
        </div>
      </div>
        </>
          )}
        </>
      )}

      {/* Add / Edit Branch Modal */}
      {branchModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {branchModal.mode === 'create' ? 'Add Connected Branch' : 'Edit Branch'}
              </h3>
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={bName}
                  onChange={(e) => setBName(e.target.value)}
                  placeholder="Branch Name"
                  className="col-span-2 px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                <input
                  value={bCode}
                  onChange={(e) => setBCode(e.target.value.toUpperCase())}
                  placeholder="Code"
                  className="px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={bCity}
                  onChange={(e) => setBCity(e.target.value)}
                  placeholder="City"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={bTax}
                  onChange={(e) => setBTax(e.target.value)}
                  placeholder="Tax %"
                  className="px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <input
                value={bAddress}
                onChange={(e) => setBAddress(e.target.value)}
                placeholder="Street address"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={bPhone}
                  onChange={(e) => setBPhone(e.target.value)}
                  placeholder="Phone"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                <input
                  value={bManager}
                  onChange={(e) => setBManager(e.target.value)}
                  placeholder="Branch manager"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <input
                value={bHours}
                onChange={(e) => setBHours(e.target.value)}
                placeholder="Opening hours (e.g. 11:00 AM – 11:30 PM)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveBranch}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                {branchModal.mode === 'create' ? 'Connect Branch' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Brand Profile Modal */}
      {showBrandEdit && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">Restaurant Brand Profile</h3>
              <button
                type="button"
                onClick={() => setShowBrandEdit(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                placeholder="Restaurant Name"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                value={brandCuisine}
                onChange={(e) => setBrandCuisine(e.target.value)}
                placeholder="Cuisine (e.g. Modern Indian · Pan-Asian)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                value={brandPhone}
                onChange={(e) => setBrandPhone(e.target.value)}
                placeholder="Head office phone"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                value={brandGstin}
                onChange={(e) => setBrandGstin(e.target.value)}
                placeholder="GSTIN / Tax Registration"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowBrandEdit(false)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveBrand}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                Save Brand
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
