import type { Branch, MenuCategory, MenuProduct, ProductAddon, ProductVariant } from '../types.ts';
import { slugify } from './format.ts';

function csvEscape(value: string | number | boolean | undefined): string {
  const s = value === undefined || value === null ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

function serializeVariants(variants: ProductVariant[]): string {
  return (variants || [])
    .slice(0, 6)
    .map((v) => `${v.name.replace(/[;:]/g, ' ').trim()}:${v.priceDelta}`)
    .join(';');
}

function parseVariants(raw: string): ProductVariant[] {
  if (!raw?.trim()) return [];
  return raw
    .split(';')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((pair, idx) => {
      const [namePart, deltaPart] = pair.split(':');
      const name = (namePart || '').trim().slice(0, 40);
      const priceDelta = Number(deltaPart);
      return {
        id: `var-csv-${idx + 1}-${slugify(name)}`,
        name: name || `Option ${idx + 1}`,
        priceDelta: Number.isFinite(priceDelta) ? Math.max(-5000, Math.min(100000, priceDelta)) : 0,
      };
    })
    .filter((v) => Boolean(v.name));
}

function serializeAddons(addons: ProductAddon[]): string {
  return (addons || [])
    .slice(0, 8)
    .map((a) => `${a.name.replace(/[;:]/g, ' ').trim()}:${a.price}`)
    .join(';');
}

function parseAddons(raw: string): ProductAddon[] {
  if (!raw?.trim()) return [];
  return raw
    .split(';')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((pair, idx) => {
      const [namePart, pricePart] = pair.split(':');
      const name = (namePart || '').trim().slice(0, 40);
      const price = Number(pricePart);
      return {
        id: `add-csv-${idx + 1}-${slugify(name)}`,
        name: name || `Add-on ${idx + 1}`,
        price: Number.isFinite(price) && price >= 0 ? Math.min(100000, price) : 0,
      };
    })
    .filter((a) => Boolean(a.name));
}

export function exportMenuToCsv(
  products: MenuProduct[],
  categories: MenuCategory[],
  branches: Branch[],
): string {
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const headers = [
    'id',
    'name',
    'category',
    'description',
    'price',
    'discountPrice',
    'isVeg',
    'available',
    'prepMinutes',
    'spiceLevel',
    'variants',
    'addons',
    'imageUrl',
    ...branches.map((b) => `price_${b.id}`),
    ...branches.map((b) => `avail_${b.id}`),
  ];

  const rows = products.map((p) => [
    p.id,
    p.name,
    catMap.get(p.categoryId) || p.categoryId,
    p.description || '',
    p.price,
    p.discountPrice ?? '',
    p.isVeg ? 'true' : 'false',
    p.available ? 'true' : 'false',
    p.prepMinutes,
    p.spiceLevel || 'none',
    serializeVariants(p.variants),
    serializeAddons(p.addons),
    p.imageUrl || '',
    ...branches.map((b) => p.branchPrices?.[b.id] ?? ''),
    ...branches.map((b) => {
      const v =
        p.branchAvailability && b.id in p.branchAvailability
          ? p.branchAvailability[b.id]
          : p.available;
      return v ? 'true' : 'false';
    }),
  ]);

  return [headers, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
}

export function triggerCsvDownload(filename: string, csvText: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface CsvImportPreview {
  toCreate: MenuProduct[];
  toUpdate: { productId: string; patch: Partial<MenuProduct>; name: string }[];
  newCategories: MenuCategory[];
  errors: string[];
}

export function parseMenuCsv(
  csvText: string,
  restaurantId: string,
  existingProducts: MenuProduct[],
  existingCategories: MenuCategory[],
  branches: Branch[],
): CsvImportPreview {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      toCreate: [],
      toUpdate: [],
      newCategories: [],
      errors: ['CSV must include a header row and at least one dish row.'],
    };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim());
  const colIndex = (name: string) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());

  const iId = colIndex('id');
  const iName = colIndex('name');
  const iCategory = colIndex('category');
  const iDesc = colIndex('description');
  const iPrice = colIndex('price');
  const iDiscount = colIndex('discountPrice');
  const iVeg = colIndex('isVeg');
  const iAvail = colIndex('available');
  const iPrep = colIndex('prepMinutes');
  const iSpice = colIndex('spiceLevel');
  const iVariants = colIndex('variants');
  const iAddons = colIndex('addons');
  const iImg = colIndex('imageUrl');

  if (iName < 0 || iPrice < 0) {
    return {
      toCreate: [],
      toUpdate: [],
      newCategories: [],
      errors: ['CSV header must include at least "name" and "price" columns.'],
    };
  }

  const catByKey = new Map<string, MenuCategory>();
  for (const c of existingCategories) {
    catByKey.set(c.id.toLowerCase(), c);
    catByKey.set(c.name.toLowerCase(), c);
    catByKey.set(c.slug.toLowerCase(), c);
  }
  const prodById = new Map(existingProducts.map((p) => [p.id, p]));
  const prodByName = new Map(existingProducts.map((p) => [p.name.toLowerCase(), p]));

  const toCreate: MenuProduct[] = [];
  const toUpdate: { productId: string; patch: Partial<MenuProduct>; name: string }[] = [];
  const newCategories: MenuCategory[] = [];
  const errors: string[] = [];

  for (let rowIdx = 1; rowIdx < Math.min(lines.length, 251); rowIdx += 1) {
    const cells = parseCsvLine(lines[rowIdx]);
    const rawName = (cells[iName] || '').trim().slice(0, 90);
    if (!rawName) {
      errors.push(`Row ${rowIdx + 1}: Missing dish name.`);
      continue;
    }
    const priceNum = Number((cells[iPrice] || '').trim());
    if (!Number.isFinite(priceNum) || priceNum <= 0 || priceNum > 100000) {
      errors.push(`Row ${rowIdx + 1} (${rawName}): Invalid price.`);
      continue;
    }
    const rawDiscount = iDiscount >= 0 ? (cells[iDiscount] || '').trim() : '';
    const discountNum = rawDiscount ? Number(rawDiscount) : undefined;
    if (
      discountNum !== undefined &&
      (!Number.isFinite(discountNum) || discountNum < 0 || discountNum >= priceNum)
    ) {
      errors.push(`Row ${rowIdx + 1} (${rawName}): Discount price must be lower than price.`);
      continue;
    }

    const rawCat = iCategory >= 0 ? (cells[iCategory] || '').trim() : 'General';
    const catKey = (rawCat || 'General').toLowerCase();
    let cat = catByKey.get(catKey);
    if (!cat) {
      const catSlug = slugify(rawCat || 'General').slice(0, 60) || 'general';
      cat = {
        id: `cat-${catSlug}-${Date.now().toString().slice(-3)}${newCategories.length}`,
        restaurantId,
        name: (rawCat || 'General').slice(0, 60),
        slug: catSlug,
        sortOrder: existingCategories.length + newCategories.length + 1,
        active: true,
      };
      newCategories.push(cat);
      catByKey.set(catKey, cat);
      catByKey.set(cat.id.toLowerCase(), cat);
    }

    const rawPrep = iPrep >= 0 ? Number(cells[iPrep]) : 12;
    const prepMinutes = Number.isFinite(rawPrep)
      ? Math.max(1, Math.min(240, Math.round(rawPrep)))
      : 12;
    const rawSpice = (iSpice >= 0 ? cells[iSpice] : 'none').trim().toLowerCase();
    const spiceLevel: MenuProduct['spiceLevel'] = ['none', 'mild', 'medium', 'spicy'].includes(rawSpice)
      ? (rawSpice as MenuProduct['spiceLevel'])
      : 'none';
    const isVeg = iVeg >= 0 ? !['false', '0', 'no', 'non-veg', 'nonveg'].includes((cells[iVeg] || '').trim().toLowerCase()) : true;
    const available = iAvail >= 0 ? !['false', '0', 'no', 'off'].includes((cells[iAvail] || '').trim().toLowerCase()) : true;
    const description = iDesc >= 0 ? (cells[iDesc] || '').trim().slice(0, 280) : '';
    const imageUrl = iImg >= 0 ? (cells[iImg] || '').trim().slice(0, 300) : '';
    const variants = iVariants >= 0 ? parseVariants(cells[iVariants] || '') : [];
    const addons = iAddons >= 0 ? parseAddons(cells[iAddons] || '') : [];

    const branchPrices: Record<string, number> = {};
    const branchAvailability: Record<string, boolean> = {};
    for (const br of branches) {
      const iBp = colIndex(`price_${br.id}`);
      if (iBp >= 0) {
        const rawBp = (cells[iBp] || '').trim();
        if (rawBp) {
          const bpNum = Number(rawBp);
          if (Number.isFinite(bpNum) && bpNum > 0 && bpNum <= 100000) {
            branchPrices[br.id] = Math.round(bpNum * 100) / 100;
          }
        }
      }
      const iBa = colIndex(`avail_${br.id}`);
      if (iBa >= 0) {
        const rawBa = (cells[iBa] || '').trim().toLowerCase();
        if (rawBa) {
          branchAvailability[br.id] = !['false', '0', 'no', 'off'].includes(rawBa);
        }
      }
    }

    const rawId = iId >= 0 ? (cells[iId] || '').trim() : '';
    const match = (rawId && prodById.get(rawId)) || prodByName.get(rawName.toLowerCase());

    if (match) {
      toUpdate.push({
        productId: match.id,
        name: rawName,
        patch: {
          name: rawName,
          categoryId: cat.id,
          description: description || match.description,
          price: Math.round(priceNum * 100) / 100,
          discountPrice: discountNum !== undefined ? Math.round(discountNum * 100) / 100 : undefined,
          isVeg,
          available,
          prepMinutes,
          spiceLevel,
          ...(iVariants >= 0 ? { variants } : {}),
          ...(iAddons >= 0 ? { addons } : {}),
          ...(imageUrl ? { imageUrl } : {}),
          ...(Object.keys(branchPrices).length > 0 ? { branchPrices } : {}),
          ...(Object.keys(branchAvailability).length > 0 ? { branchAvailability } : {}),
        },
      });
    } else {
      toCreate.push({
        id: `prod-${slugify(rawName)}-${Date.now().toString().slice(-4)}${toCreate.length}`,
        restaurantId,
        categoryId: cat.id,
        name: rawName,
        description,
        price: Math.round(priceNum * 100) / 100,
        ...(discountNum !== undefined ? { discountPrice: Math.round(discountNum * 100) / 100 } : {}),
        isVeg,
        available,
        ...(Object.keys(branchAvailability).length > 0 ? { branchAvailability } : {}),
        ...(Object.keys(branchPrices).length > 0 ? { branchPrices } : {}),
        prepMinutes,
        ...(imageUrl ? { imageUrl } : {}),
        spiceLevel,
        variants,
        addons,
        sortOrder: existingProducts.length + toCreate.length + 1,
      });
    }
  }

  return { toCreate, toUpdate, newCategories, errors };
}
