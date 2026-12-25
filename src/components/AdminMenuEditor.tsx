import { useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Edit3,
  Plus,
  Search,
  Trash2,
  Upload,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  Branch,
  MenuCategory,
  MenuProduct,
  ProductAddon,
  ProductVariant,
  Restaurant,
} from '../types.ts';
import { formatMoney, slugify } from '../lib/format.ts';
import {
  exportMenuToCsv,
  parseMenuCsv,
  triggerCsvDownload,
  type CsvImportPreview,
} from '../lib/menuCsv.ts';
import { SmartImage } from './SmartImage.tsx';

const STUDIO_DISH_PRESETS = [
  { label: 'Biryani', url: '/src/assets/images/dish_biriyani_1798041632313.jpg' },
  { label: 'Curry', url: '/src/assets/images/dish_main_curry_1798041632809.jpg' },
  { label: 'Starters', url: '/src/assets/images/dish_starters_chinese_1798041632326.jpg' },
  { label: 'Pizza / Burger', url: '/src/assets/images/dish_pizza_burger_1798041631570.jpg' },
  { label: 'Beverage / Dessert', url: '/src/assets/images/dish_beverages_dessert_1798041630644.jpg' },
];

interface AdminMenuEditorProps {
  restaurant: Restaurant;
  branches: Branch[];
  categories: MenuCategory[];
  products: MenuProduct[];
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  onAddProduct: (product: MenuProduct) => void;
  onUpdateProduct: (productId: string, patch: Partial<MenuProduct>) => void;
  onDeleteProduct: (productId: string) => void;
  onToggleProductBranchAvailability: (productId: string, branchId: string) => void;
  onAddCategory: (category: MenuCategory) => void;
  onUpdateCategory: (categoryId: string, patch: Partial<MenuCategory>) => void;
  onDeleteCategory: (categoryId: string) => void;
  onBulkImport?: (preview: CsvImportPreview) => void;
}

export function AdminMenuEditor({
  restaurant,
  branches,
  categories,
  products,
  canCreate = true,
  canEdit = true,
  canDelete = true,
  onAddProduct,
  onUpdateProduct,
  onDeleteProduct,
  onToggleProductBranchAvailability,
  onAddCategory,
  onUpdateCategory,
  onDeleteCategory,
  onBulkImport,
}: AdminMenuEditorProps) {
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [dietFilter, setDietFilter] = useState<'all' | 'veg' | 'nonveg'>('all');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Product modal state
  const [productModal, setProductModal] = useState<{ mode: 'create' | 'edit'; target?: MenuProduct } | null>(null);
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pCategoryId, setPCategoryId] = useState(categories[0]?.id || '');
  const [pPrice, setPPrice] = useState('280');
  const [pDiscount, setPDiscount] = useState('');
  const [pPrep, setPPrep] = useState('12');
  const [pSpice, setPSpice] = useState<'none' | 'mild' | 'medium' | 'spicy'>('mild');
  const [pIsVeg, setPIsVeg] = useState(true);
  const [pAvailable, setPAvailable] = useState(true);
  const [pImageUrl, setPImageUrl] = useState('');
  const [pBranchAvail, setPBranchAvail] = useState<Record<string, boolean>>({});
  const [pBranchPrices, setPBranchPrices] = useState<Record<string, string>>({});
  const [pVariants, setPVariants] = useState<ProductVariant[]>([]);
  const [pAddons, setPAddons] = useState<ProductAddon[]>([]);
  const [pError, setPError] = useState('');

  // Inline new variant / add-on draft rows
  const [newVarName, setNewVarName] = useState('');
  const [newVarDelta, setNewVarDelta] = useState('0');
  const [newAddonName, setNewAddonName] = useState('');
  const [newAddonPrice, setNewAddonPrice] = useState('40');

  // Category modal state
  const [catModal, setCatModal] = useState<{ mode: 'create' | 'edit'; target?: MenuCategory } | null>(null);
  const [cName, setCName] = useState('');
  const [cSortOrder, setCSortOrder] = useState('1');
  const [cActive, setCActive] = useState(true);

  // CSV preview modal state
  const [csvPreview, setCsvPreview] = useState<CsvImportPreview | null>(null);

  // Confirm delete modal (never window.confirm)
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'product'; id: string; label: string }
    | { kind: 'category'; id: string; label: string }
    | null
  >(null);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCat !== 'all' && p.categoryId !== selectedCat) return false;
      if (dietFilter === 'veg' && !p.isVeg) return false;
      if (dietFilter === 'nonveg' && p.isVeg) return false;
      if (q) {
        const hay = `${p.name} ${p.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, selectedCat, dietFilter, query]);

  const openCreateProduct = () => {
    setPName('');
    setPDesc('');
    setPCategoryId(selectedCat !== 'all' ? selectedCat : categories[0]?.id || '');
    setPPrice('280');
    setPDiscount('');
    setPPrep('12');
    setPSpice('mild');
    setPIsVeg(true);
    setPAvailable(true);
    setPImageUrl('');
    const initAvail: Record<string, boolean> = {};
    const initPrices: Record<string, string> = {};
    for (const br of branches) {
      initAvail[br.id] = true;
      initPrices[br.id] = '';
    }
    setPBranchAvail(initAvail);
    setPBranchPrices(initPrices);
    setPVariants([]);
    setPAddons([]);
    setNewVarName('');
    setNewVarDelta('0');
    setNewAddonName('');
    setNewAddonPrice('40');
    setPError('');
    setProductModal({ mode: 'create' });
  };

  const openEditProduct = (prod: MenuProduct) => {
    setPName(prod.name);
    setPDesc(prod.description || '');
    setPCategoryId(prod.categoryId);
    setPPrice(String(prod.price));
    setPDiscount(prod.discountPrice !== undefined ? String(prod.discountPrice) : '');
    setPPrep(String(prod.prepMinutes));
    setPSpice(prod.spiceLevel || 'none');
    setPIsVeg(prod.isVeg);
    setPAvailable(prod.available);
    setPImageUrl(prod.imageUrl || '');
    const initAvail: Record<string, boolean> = {};
    const initPrices: Record<string, string> = {};
    for (const br of branches) {
      initAvail[br.id] =
        prod.branchAvailability && br.id in prod.branchAvailability
          ? prod.branchAvailability[br.id]
          : prod.available;
      initPrices[br.id] =
        prod.branchPrices && prod.branchPrices[br.id] !== undefined
          ? String(prod.branchPrices[br.id])
          : '';
    }
    setPBranchAvail(initAvail);
    setPBranchPrices(initPrices);
    setPVariants([...(prod.variants || [])]);
    setPAddons([...(prod.addons || [])]);
    setNewVarName('');
    setNewVarDelta('0');
    setNewAddonName('');
    setNewAddonPrice('40');
    setPError('');
    setProductModal({ mode: 'edit', target: prod });
  };

  const handleAddVariant = () => {
    const label = newVarName.trim();
    if (!label || pVariants.length >= 6) return;
    const delta = Number(newVarDelta);
    setPVariants((prev) => [
      ...prev,
      {
        id: `var-${slugify(label)}-${Date.now().toString().slice(-3)}`,
        name: label.slice(0, 40),
        priceDelta: Number.isFinite(delta) ? Math.max(-5000, Math.min(100000, delta)) : 0,
      },
    ]);
    setNewVarName('');
    setNewVarDelta('0');
  };

  const handleAddAddon = () => {
    const label = newAddonName.trim();
    if (!label || pAddons.length >= 8) return;
    const price = Number(newAddonPrice);
    setPAddons((prev) => [
      ...prev,
      {
        id: `add-${slugify(label)}-${Date.now().toString().slice(-3)}`,
        name: label.slice(0, 40),
        price: Number.isFinite(price) && price >= 0 ? Math.min(100000, price) : 0,
      },
    ]);
    setNewAddonName('');
    setNewAddonPrice('40');
  };

  const handleSaveProduct = () => {
    const cleanName = pName.trim();
    const numPrice = Number(pPrice);
    const numDiscount = pDiscount.trim() ? Number(pDiscount) : undefined;
    const numPrep = Math.max(1, Math.min(240, Math.round(Number(pPrep) || 12)));

    if (!cleanName) {
      setPError('Dish name is required.');
      return;
    }
    if (!pCategoryId) {
      setPError('Please choose a category.');
      return;
    }
    if (!Number.isFinite(numPrice) || numPrice <= 0 || numPrice > 100000) {
      setPError('Price must be between 1 and 100,000.');
      return;
    }
    if (
      numDiscount !== undefined &&
      (!Number.isFinite(numDiscount) || numDiscount < 0 || numDiscount >= numPrice)
    ) {
      setPError('Discount price must be lower than the base price.');
      return;
    }
    const cleanImg = pImageUrl.trim();
    if (cleanImg.length > 300) {
      setPError('Image URL must be 300 characters or fewer.');
      return;
    }

    const branchPricesMap: Record<string, number> = {};
    for (const br of branches) {
      const raw = (pBranchPrices[br.id] || '').trim();
      if (!raw) continue;
      const bp = Number(raw);
      if (!Number.isFinite(bp) || bp <= 0 || bp > 100000) {
        setPError(`Invalid branch price for ${br.name}.`);
        return;
      }
      branchPricesMap[br.id] = Math.round(bp * 100) / 100;
    }

    const patch: Partial<MenuProduct> = {
      name: cleanName.slice(0, 90),
      description: pDesc.trim().slice(0, 280),
      categoryId: pCategoryId,
      price: Math.round(numPrice * 100) / 100,
      discountPrice: numDiscount !== undefined ? Math.round(numDiscount * 100) / 100 : undefined,
      prepMinutes: numPrep,
      spiceLevel: pSpice,
      isVeg: pIsVeg,
      available: pAvailable,
      imageUrl: cleanImg || undefined,
      branchAvailability: { ...pBranchAvail },
      branchPrices: branchPricesMap,
      variants: pVariants.slice(0, 6),
      addons: pAddons.slice(0, 8),
    };

    if (productModal?.mode === 'edit' && productModal.target) {
      onUpdateProduct(productModal.target.id, patch);
    } else {
      onAddProduct({
        id: `prod-${slugify(cleanName)}-${Date.now().toString().slice(-4)}`,
        restaurantId: restaurant.restaurantId,
        categoryId: pCategoryId,
        name: cleanName.slice(0, 90),
        description: pDesc.trim().slice(0, 280),
        price: Math.round(numPrice * 100) / 100,
        ...(numDiscount !== undefined
          ? { discountPrice: Math.round(numDiscount * 100) / 100 }
          : {}),
        isVeg: pIsVeg,
        available: pAvailable,
        branchAvailability: { ...pBranchAvail },
        ...(Object.keys(branchPricesMap).length > 0 ? { branchPrices: branchPricesMap } : {}),
        prepMinutes: numPrep,
        ...(cleanImg ? { imageUrl: cleanImg } : {}),
        spiceLevel: pSpice,
        variants: pVariants.slice(0, 6),
        addons: pAddons.slice(0, 8),
        sortOrder: products.length + 1,
      });
    }
    setProductModal(null);
  };

  const handleExportCsv = () => {
    const csv = exportMenuToCsv(products, categories, branches);
    triggerCsvDownload(`${slugify(restaurant.name)}-menu.csv`, csv);
  };

  const handleCsvFileSelected = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const preview = parseMenuCsv(
        text,
        restaurant.restaurantId,
        products,
        categories,
        branches,
      );
      setCsvPreview(preview);
    };
    reader.readAsText(file);
  };

  const applyCsvImport = () => {
    if (!csvPreview) return;
    if (onBulkImport) {
      onBulkImport(csvPreview);
    } else {
      for (const c of csvPreview.newCategories) onAddCategory(c);
      for (const p of csvPreview.toCreate) onAddProduct(p);
      for (const u of csvPreview.toUpdate) onUpdateProduct(u.productId, u.patch);
    }
    setCsvPreview(null);
  };

  const openCreateCategory = () => {
    setCName('');
    setCSortOrder(String(categories.length + 1));
    setCActive(true);
    setCatModal({ mode: 'create' });
  };

  const openEditCategory = (cat: MenuCategory) => {
    setCName(cat.name);
    setCSortOrder(String(cat.sortOrder));
    setCActive(cat.active);
    setCatModal({ mode: 'edit', target: cat });
  };

  const handleSaveCategory = () => {
    const clean = cName.trim().slice(0, 60);
    if (!clean) return;
    const order = Math.max(0, Math.min(500, Math.round(Number(cSortOrder) || 1)));
    if (catModal?.mode === 'edit' && catModal.target) {
      onUpdateCategory(catModal.target.id, {
        name: clean,
        slug: slugify(clean).slice(0, 60) || catModal.target.slug,
        sortOrder: order,
        active: cActive,
      });
    } else {
      onAddCategory({
        id: `cat-${slugify(clean)}-${Date.now().toString().slice(-4)}`,
        restaurantId: restaurant.restaurantId,
        name: clean,
        slug: slugify(clean).slice(0, 60) || 'category',
        sortOrder: order,
        active: cActive,
      });
    }
    setCatModal(null);
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <UtensilsCrossed className="w-5 h-5 text-violet-600 mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">Master Menu Management</h2>
              <p className="text-xs text-slate-500">
                Manage dishes, variants, add-ons, branch-specific pricing, and bulk CSV updates across all {branches.length} connected branches.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            {(canCreate || canEdit) && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleCsvFileSelected(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" /> Import CSV
                </button>
              </>
            )}
            {canCreate && (
              <button
                type="button"
                onClick={openCreateCategory}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" /> Category
              </button>
            )}
            {canCreate && (
              <button
                type="button"
                onClick={openCreateProduct}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" /> Add Dish
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search dishes by name or description..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-500"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            {(['all', 'veg', 'nonveg'] as const).map((diet) => (
              <button
                key={diet}
                type="button"
                onClick={() => setDietFilter(diet)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  dietFilter === diet
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {diet === 'all' ? 'All Diet' : diet === 'veg' ? 'Veg' : 'Non-Veg'}
              </button>
            ))}
          </div>
          <span className="text-xs text-slate-500 sm:ml-auto tabular-nums">
            Showing {filteredProducts.length} of {products.length} dishes
          </span>
        </div>

        {/* Category Filter Strip with inline Edit/Delete */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedCat('all')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
              selectedCat === 'all'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            All Categories ({products.length})
          </button>
          {categories.map((cat) => {
            const count = products.filter((p) => p.categoryId === cat.id).length;
            const active = selectedCat === cat.id;
            return (
              <div
                key={cat.id}
                className={`inline-flex items-center gap-1 rounded-lg border pl-3 pr-1.5 py-1 whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-violet-50 border-violet-300 text-violet-900'
                    : 'bg-white border-slate-200 text-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedCat(cat.id)}
                  className="text-xs font-medium"
                >
                  {cat.name}
                  <span className="ml-1 text-[11px] opacity-70 tabular-nums">({count})</span>
                  {!cat.active && <span className="ml-1 text-[10px] text-amber-700">(Hidden)</span>}
                </button>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => openEditCategory(cat)}
                    title={`Edit ${cat.name}`}
                    className="p-1 text-slate-400 hover:text-slate-800 rounded"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                )}
                {canDelete && count === 0 && (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({ kind: 'category', id: cat.id, label: cat.name })}
                    title={`Delete empty category ${cat.name}`}
                    className="p-1 text-slate-400 hover:text-rose-600 rounded"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Menu Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredProducts.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-700">No dishes match your filter.</p>
            {canCreate && (
              <button
                type="button"
                onClick={openCreateProduct}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                <Plus className="w-3.5 h-3.5" /> Add First Dish
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-3 px-4 text-left font-semibold">Dish</th>
                  <th className="py-3 px-3 text-left font-medium">Category</th>
                  <th className="py-3 px-3 text-right font-medium">Price</th>
                  <th className="py-3 px-3 text-center font-medium">Master</th>
                  {branches.map((br) => (
                    <th key={br.id} className="py-3 px-2.5 text-center font-medium whitespace-nowrap">
                      {br.branchCode || br.city}
                    </th>
                  ))}
                  <th className="py-3 px-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProducts.map((prod) => {
                  const cat = categories.find((c) => c.id === prod.categoryId);
                  const branchPriceCount = Object.keys(prod.branchPrices || {}).length;
                  const metaParts = [
                    prod.isVeg ? 'Veg' : 'Non-Veg',
                    `${prod.prepMinutes}m`,
                  ];
                  if (prod.variants?.length) metaParts.push(`${prod.variants.length} size${prod.variants.length > 1 ? 's' : ''}`);
                  if (prod.addons?.length) metaParts.push(`${prod.addons.length} add-on${prod.addons.length > 1 ? 's' : ''}`);
                  return (
                    <tr key={prod.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 min-w-[250px]">
                        <div className="flex items-center gap-3">
                          <SmartImage
                            src={prod.imageUrl}
                            alt={prod.name}
                            fallbackLabel={prod.name}
                            className="w-11 h-11 rounded-lg object-cover shrink-0 border border-slate-100"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 truncate">{prod.name}</p>
                            <p className="text-[11px] text-slate-500 truncate max-w-[240px]">
                              {metaParts.join(' · ')}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                        {cat?.name || 'Uncategorized'}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-slate-900">
                          {formatMoney(prod.discountPrice ?? prod.price, restaurant.currency)}
                        </span>
                        {prod.discountPrice !== undefined && (
                          <span className="block text-[10px] text-slate-400 line-through">
                            {formatMoney(prod.price, restaurant.currency)}
                          </span>
                        )}
                        {branchPriceCount > 0 && (
                          <span className="block text-[10px] text-violet-700 font-sans">
                            {branchPriceCount} branch override{branchPriceCount > 1 ? 's' : ''}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => onUpdateProduct(prod.id, { available: !prod.available })}
                          className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                            prod.available
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                              : 'bg-slate-100 border-slate-200 text-slate-500 hover:bg-slate-200'
                          }`}
                        >
                          {prod.available ? 'Available' : 'Sold Out'}
                        </button>
                      </td>
                      {branches.map((br) => {
                        const isAvail =
                          prod.branchAvailability && br.id in prod.branchAvailability
                            ? prod.branchAvailability[br.id]
                            : prod.available;
                        const customPrice = prod.branchPrices?.[br.id];
                        return (
                          <td key={br.id} className="py-3 px-2.5 text-center whitespace-nowrap">
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() => onToggleProductBranchAvailability(prod.id, br.id)}
                              title={`Toggle ${prod.name} at ${br.name}`}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                                isAvail
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                  : 'bg-slate-50 border-slate-200 text-slate-400 hover:bg-slate-100'
                              }`}
                            >
                              {isAvail ? <Check className="w-3 h-3" /> : null}
                              {isAvail ? 'On' : 'Off'}
                            </button>
                            {customPrice !== undefined && (
                              <span className="block text-[10px] font-mono tabular-nums text-violet-700 mt-0.5">
                                {formatMoney(customPrice, restaurant.currency)}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditProduct(prod)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="w-3 h-3" /> Edit
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDelete({ kind: 'product', id: prod.id, label: prod.name })
                              }
                              title={`Delete ${prod.name}`}
                              className="p-1.5 border border-rose-200 rounded-md bg-white text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
        )}
      </div>

      {/* Add / Edit Dish Modal */}
      {productModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-5 space-y-4 my-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {productModal.mode === 'create' ? 'Add New Dish' : 'Update Menu Dish'}
              </h3>
              <button
                type="button"
                onClick={() => setProductModal(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {pError && (
              <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {pError}
              </p>
            )}

            <div className="space-y-4">
              {/* Basic Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Dish Name</label>
                  <input
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    maxLength={90}
                    placeholder="e.g. Smoked Butter Chicken"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-slate-600">Description</label>
                    <span className="text-[10px] text-slate-400 tabular-nums">{pDesc.length}/280</span>
                  </div>
                  <textarea
                    value={pDesc}
                    onChange={(e) => setPDesc(e.target.value)}
                    maxLength={280}
                    rows={2}
                    placeholder="Short appetizing description shown on QR menu"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Category</label>
                  <select
                    value={pCategoryId}
                    onChange={(e) => setPCategoryId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Spice Level</label>
                  <select
                    value={pSpice}
                    onChange={(e) => setPSpice(e.target.value as typeof pSpice)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="none">No Spice</option>
                    <option value="mild">Mild</option>
                    <option value="medium">Medium</option>
                    <option value="spicy">Spicy</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Master Price ({restaurant.currency})
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={pPrice}
                    onChange={(e) => setPPrice(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Offer Price
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={pDiscount}
                    onChange={(e) => setPDiscount(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Prep (min)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={240}
                    value={pPrep}
                    onChange={(e) => setPPrep(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              {/* Dish Photo + Studio Presets */}
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <label className="block text-[11px] font-semibold text-slate-600">
                  Dish Photo (URL or Studio Preset)
                </label>
                <div className="flex items-center gap-2.5">
                  <input
                    value={pImageUrl}
                    onChange={(e) => setPImageUrl(e.target.value)}
                    maxLength={300}
                    placeholder="https://... or select a studio preset below"
                    className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                  {pImageUrl.trim() && (
                    <SmartImage
                      src={pImageUrl.trim()}
                      alt={pName || 'Preview'}
                      fallbackLabel={pName || 'Dish'}
                      className="w-11 h-11 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {STUDIO_DISH_PRESETS.map((preset) => (
                    <button
                      key={preset.url}
                      type="button"
                      onClick={() => setPImageUrl(preset.url)}
                      className={`inline-flex items-center gap-1.5 pr-2.5 pl-1 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                        pImageUrl === preset.url
                          ? 'bg-violet-50 border-violet-300 text-violet-900'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <img
                        src={preset.url}
                        alt={preset.label}
                        className="w-5 h-5 rounded object-cover"
                      />
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pIsVeg}
                    onChange={(e) => setPIsVeg(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  Vegetarian dish
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pAvailable}
                    onChange={(e) => setPAvailable(e.target.checked)}
                    className="rounded border-slate-300 text-violet-600"
                  />
                  Available on master menu
                </label>
              </div>

              {/* Variants / Portion Sizes (max 6) */}
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold text-slate-700">
                    Portion Sizes &amp; Variants ({pVariants.length}/6)
                  </p>
                  <span className="text-[10px] text-slate-400">Price delta (+/- from master price)</span>
                </div>
                {pVariants.length > 0 && (
                  <div className="space-y-1.5">
                    {pVariants.map((v, idx) => (
                      <div
                        key={v.id}
                        className="flex items-center gap-2 text-xs bg-slate-50 px-3 py-1.5 rounded-lg"
                      >
                        <span className="font-medium text-slate-900 flex-1">{v.name}</span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {v.priceDelta >= 0 ? `+${v.priceDelta}` : v.priceDelta}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPVariants((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-400 hover:text-rose-600"
                          title="Remove variant"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {pVariants.length < 6 && (
                  <div className="flex items-center gap-2">
                    <input
                      value={newVarName}
                      onChange={(e) => setNewVarName(e.target.value)}
                      placeholder="e.g. Half, Full, Large"
                      maxLength={40}
                      className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <input
                      type="number"
                      value={newVarDelta}
                      onChange={(e) => setNewVarDelta(e.target.value)}
                      placeholder="+0"
                      className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={handleAddVariant}
                      className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg bg-white text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      + Size
                    </button>
                  </div>
                )}
              </div>

              {/* Add-ons (max 8) */}
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold text-slate-700">
                    Optional Add-ons ({pAddons.length}/8)
                  </p>
                  <span className="text-[10px] text-slate-400">Extra charge per add-on</span>
                </div>
                {pAddons.length > 0 && (
                  <div className="space-y-1.5">
                    {pAddons.map((a, idx) => (
                      <div
                        key={a.id}
                        className="flex items-center gap-2 text-xs bg-slate-50 px-3 py-1.5 rounded-lg"
                      >
                        <span className="font-medium text-slate-900 flex-1">{a.name}</span>
                        <span className="font-mono tabular-nums text-slate-600">
                          +{formatMoney(a.price, restaurant.currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPAddons((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-400 hover:text-rose-600"
                          title="Remove add-on"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {pAddons.length < 8 && (
                  <div className="flex items-center gap-2">
                    <input
                      value={newAddonName}
                      onChange={(e) => setNewAddonName(e.target.value)}
                      placeholder="e.g. Extra Cheese, Garlic Naan"
                      maxLength={40}
                      className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <input
                      type="number"
                      min={0}
                      value={newAddonPrice}
                      onChange={(e) => setNewAddonPrice(e.target.value)}
                      placeholder="Price"
                      className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={handleAddAddon}
                      className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg bg-white text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      + Add-on
                    </button>
                  </div>
                )}
              </div>

              {/* Branch Pricing & Availability */}
              {branches.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <p className="text-[11px] font-semibold text-slate-700">
                    Branch Availability &amp; Custom Pricing
                  </p>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    {branches.map((br) => {
                      const on = pBranchAvail[br.id] ?? pAvailable;
                      return (
                        <div
                          key={br.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 text-xs bg-white"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <button
                              type="button"
                              onClick={() =>
                                setPBranchAvail((prev) => ({ ...prev, [br.id]: !on }))
                              }
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors shrink-0 ${
                                on
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-slate-50 border-slate-200 text-slate-500'
                              }`}
                            >
                              {on && <Check className="w-3 h-3" />}
                              {on ? 'In Stock' : 'Paused'}
                            </button>
                            <span className="font-medium text-slate-800 truncate">
                              {br.name} <span className="text-slate-400">({br.branchCode || br.city})</span>
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[10px] text-slate-500">Price override:</span>
                            <input
                              type="number"
                              min={1}
                              max={100000}
                              value={pBranchPrices[br.id] || ''}
                              onChange={(e) =>
                                setPBranchPrices((prev) => ({ ...prev, [br.id]: e.target.value }))
                              }
                              placeholder={pPrice || 'Master'}
                              className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 rounded-md"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setProductModal(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveProduct}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                {productModal.mode === 'create' ? 'Add Dish to Menu' : 'Save Dish Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSV Import Preview Modal */}
      {csvPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">CSV Import Preview</h3>
              <button
                type="button"
                onClick={() => setCsvPreview(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                <p className="font-mono font-bold text-lg text-emerald-800 tabular-nums">
                  {csvPreview.toCreate.length}
                </p>
                <p className="text-emerald-700">New Dishes</p>
              </div>
              <div className="bg-violet-50 border border-violet-200 rounded-lg p-3">
                <p className="font-mono font-bold text-lg text-violet-800 tabular-nums">
                  {csvPreview.toUpdate.length}
                </p>
                <p className="text-violet-700">Updates</p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p className="font-mono font-bold text-lg text-slate-800 tabular-nums">
                  {csvPreview.newCategories.length}
                </p>
                <p className="text-slate-600">New Categories</p>
              </div>
            </div>
            {csvPreview.errors.length > 0 && (
              <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 space-y-1 max-h-36 overflow-y-auto text-xs text-rose-800">
                <p className="font-semibold">Skipped rows ({csvPreview.errors.length}):</p>
                {csvPreview.errors.map((err, i) => (
                  <p key={i}>· {err}</p>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCsvPreview(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={csvPreview.toCreate.length === 0 && csvPreview.toUpdate.length === 0}
                onClick={applyCsvImport}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
              >
                Confirm Import
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Category Modal */}
      {catModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {catModal.mode === 'create' ? 'Add Category' : 'Edit Category'}
              </h3>
              <button
                type="button"
                onClick={() => setCatModal(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Category Name</label>
                <input
                  value={cName}
                  onChange={(e) => setCName(e.target.value)}
                  maxLength={60}
                  placeholder="e.g. Chef Specials"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {cName.trim() && (
                  <p className="text-[11px] text-slate-400 mt-1 font-mono">
                    Slug: {slugify(cName)}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Display Order</label>
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={cSortOrder}
                  onChange={(e) => setCSortOrder(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cActive}
                  onChange={(e) => setCActive(e.target.checked)}
                />
                Visible on customer QR menu
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCatModal(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCategory}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                {catModal.mode === 'create' ? 'Save Category' : 'Update Category'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              Delete {confirmDelete.kind === 'product' ? 'Dish' : 'Category'}?
            </h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to remove <span className="font-semibold text-slate-900">{confirmDelete.label}</span> from the master menu across all branches?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmDelete.kind === 'product') {
                    onDeleteProduct(confirmDelete.id);
                  } else {
                    if (selectedCat === confirmDelete.id) setSelectedCat('all');
                    onDeleteCategory(confirmDelete.id);
                  }
                  setConfirmDelete(null);
                }}
                className="px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
