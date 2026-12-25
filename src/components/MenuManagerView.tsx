import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { MenuCategory, MenuProduct, Restaurant } from '../types.ts';
import { formatMoney, slugify } from '../lib/format.ts';
import { SmartImage } from './SmartImage.tsx';

interface MenuManagerViewProps {
  restaurant: Restaurant;
  categories: MenuCategory[];
  products: MenuProduct[];
  onToggleAvailability: (productId: string) => void;
  onAddProduct: (product: MenuProduct) => void;
  onAddCategory: (category: MenuCategory) => void;
}

export function MenuManagerView({
  restaurant,
  categories,
  products,
  onToggleAvailability,
  onAddProduct,
  onAddCategory,
}: MenuManagerViewProps) {
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddCat, setShowAddCat] = useState(false);

  const [catName, setCatName] = useState('');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [price, setPrice] = useState('280');
  const [discountPrice, setDiscountPrice] = useState('');
  const [isVeg, setIsVeg] = useState(true);
  const [categoryId, setCategoryId] = useState(categories[0]?.id || 'cat-starters');
  const [prepMinutes, setPrepMinutes] = useState(12);
  const [spiceLevel, setSpiceLevel] = useState<'mild' | 'medium' | 'spicy' | 'none'>('mild');

  const filtered = products.filter((p) =>
    selectedCat === 'all' ? true : p.categoryId === selectedCat,
  );

  const handleSaveCategory = () => {
    if (!catName.trim()) return;
    onAddCategory({
      id: `cat-${slugify(catName)}-${Date.now().toString().slice(-3)}`,
      restaurantId: restaurant.restaurantId,
      name: catName.trim(),
      slug: slugify(catName),
      sortOrder: categories.length + 1,
      active: true,
    });
    setCatName('');
    setShowAddCat(false);
  };

  const handleSaveProduct = () => {
    if (!name.trim() || Number(price) <= 0) return;
    onAddProduct({
      id: `prod-${slugify(name)}-${Date.now().toString().slice(-3)}`,
      restaurantId: restaurant.restaurantId,
      categoryId,
      name: name.trim(),
      description: desc.trim(),
      price: Number(price),
      ...(discountPrice && Number(discountPrice) > 0 ? { discountPrice: Number(discountPrice) } : {}),
      isVeg,
      available: true,
      prepMinutes,
      spiceLevel,
      variants: [],
      addons: [],
      sortOrder: products.length + 1,
    });
    setName('');
    setDesc('');
    setPrice('280');
    setDiscountPrice('');
    setShowAddItem(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Digital Menu Manager</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {categories.length} categories · {products.length} items synced immediately to table QR menus
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddCat(true)}
            className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50"
          >
            + Category
          </button>
          <button
            type="button"
            onClick={() => setShowAddItem(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            <Plus className="w-3.5 h-3.5" /> Add Dish
          </button>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        <button
          type="button"
          onClick={() => setSelectedCat('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
            selectedCat === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          All ({products.length})
        </button>
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCat(cat.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              selectedCat === cat.id
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Product Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map((item) => {
          const cat = categories.find((c) => c.id === item.categoryId);
          return (
            <div
              key={item.id}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
            >
              <SmartImage
                src={item.imageUrl}
                alt={item.name}
                fallbackLabel={item.name}
                className="w-full h-40 object-cover"
              />
              <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className={item.isVeg ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                      {item.isVeg ? 'Veg' : 'Non-Veg'}
                    </span>
                    <span>·</span>
                    <span>{cat?.name || 'Menu'}</span>
                    <span>·</span>
                    <span>{item.prepMinutes} min</span>
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 mt-1">{item.name}</h3>
                  {item.description && (
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">{item.description}</p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <div className="font-mono tabular-nums text-sm">
                    <span className="font-bold text-slate-900">
                      {formatMoney(item.discountPrice ?? item.price, restaurant.currency)}
                    </span>
                    {item.discountPrice && (
                      <span className="ml-1.5 text-xs text-slate-400 line-through">
                        {formatMoney(item.price, restaurant.currency)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleAvailability(item.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                      item.available
                        ? 'border-emerald-200 text-emerald-700 bg-emerald-50/60'
                        : 'border-slate-200 text-slate-500 bg-slate-50'
                    }`}
                  >
                    {item.available ? 'In Stock' : 'Sold Out'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Category Modal */}
      {showAddCat && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-sm w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">New Menu Category</h2>
              <button type="button" onClick={() => setShowAddCat(false)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <input
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="e.g., Chef Specials"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddCat(false)} className="px-3 py-2 text-xs border border-slate-200 rounded-lg">
                Cancel
              </button>
              <button type="button" onClick={handleSaveCategory} className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg">
                Save Category
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Product Modal */}
      {showAddItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Add Menu Item</h2>
              <button type="button" onClick={() => setShowAddItem(false)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Dish name"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <textarea
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="Short appetizing description"
              rows={2}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={spiceLevel}
                onChange={(e) => setSpiceLevel(e.target.value as typeof spiceLevel)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                <option value="none">No spice</option>
                <option value="mild">Mild</option>
                <option value="medium">Medium</option>
                <option value="spicy">Spicy</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="Price"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                type="number"
                value={discountPrice}
                onChange={(e) => setDiscountPrice(e.target.value)}
                placeholder="Discount"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                type="number"
                value={prepMinutes}
                onChange={(e) => setPrepMinutes(Number(e.target.value))}
                placeholder="Min"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input type="checkbox" checked={isVeg} onChange={(e) => setIsVeg(e.target.checked)} />
              Vegetarian dish
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowAddItem(false)} className="px-3 py-2 text-xs border border-slate-200 rounded-lg">
                Cancel
              </button>
              <button type="button" onClick={handleSaveProduct} className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg">
                Add to Menu
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
