import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type {
  AuditLogRecord,
  Branch,
  Ingredient,
  MenuCategory,
  MenuProduct,
  OrderRecord,
  Restaurant,
  RestaurantTable,
  StaffShift,
  StockTransfer,
} from '../types.ts';
import type { PermissionKey, RbacRole } from './rbacCatalog.ts';
import {
  INITIAL_AUDIT_LOGS,
  INITIAL_BRANCHES,
  INITIAL_CATEGORIES,
  INITIAL_INVOICES,
  INITIAL_ORDERS,
  INITIAL_PAYMENTS,
  INITIAL_PRODUCTS,
  INITIAL_RESERVATIONS,
  INITIAL_RESTAURANTS,
  INITIAL_SERVICE_REQUESTS,
  INITIAL_STAFF,
  INITIAL_TABLES,
} from './demoData.ts';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';

export async function syncUserProfile(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const userPath = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || user.email?.split('@')[0] || 'DineFlow User',
        preferredCurrency: 'INR',
        defaultRestaurantId: 'spice-route-mumbai',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: user.displayName || snap.data().displayName || 'DineFlow User',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

// Explicit, one-time demo seed triggered by user action (guarded by sentinel doc)
export async function seedDemoWorkspaceToFirestore(): Promise<{ seeded: boolean; message: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in with Google first to initialize cloud storage.');
  }
  const restId = INITIAL_RESTAURANTS[0].restaurantId;
  const sentinelRef = doc(db, 'restaurants', restId, 'meta', 'seeded');

  try {
    const sentinel = await getDoc(sentinelRef);
    if (sentinel.exists()) {
      return { seeded: false, message: 'Cloud workspace is already initialized with demo data.' };
    }

    const batch = writeBatch(db);

    for (const rest of INITIAL_RESTAURANTS) {
      batch.set(doc(db, 'restaurants', rest.restaurantId), {
        ...rest,
        ownerId: rest.restaurantId === restId ? user.uid : rest.ownerId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const branch of INITIAL_BRANCHES) {
      batch.set(doc(db, 'restaurants', restId, 'branches', branch.id), {
        restaurantId: branch.restaurantId,
        name: branch.name,
        branchCode: branch.branchCode || '',
        city: branch.city,
        address: branch.address || '',
        phone: branch.phone || '',
        managerName: branch.managerName || '',
        taxRate: branch.taxRate ?? 5,
        openingHours: branch.openingHours || '',
        isActive: branch.isActive,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const staff of INITIAL_STAFF) {
      batch.set(doc(db, 'restaurants', restId, 'staff', staff.id), {
        restaurantId: staff.restaurantId,
        userId: staff.userId,
        name: staff.name,
        email: staff.email || '',
        role: staff.role,
        assignedTables: staff.assignedTables,
        active: staff.active,
        createdAt: serverTimestamp(),
      });
    }

    for (const table of INITIAL_TABLES) {
      batch.set(doc(db, 'restaurants', restId, 'tables', table.id), {
        restaurantId: table.restaurantId,
        ...(table.branchId ? { branchId: table.branchId } : {}),
        tableNumber: table.tableNumber,
        label: table.label,
        capacity: table.capacity,
        section: table.section,
        status: table.status,
        qrActive: table.qrActive,
        assignedWaiterName: table.assignedWaiterName || '',
        ...(table.activeOrderId ? { activeOrderId: table.activeOrderId } : {}),
        updatedAt: serverTimestamp(),
      });
    }

    for (const cat of INITIAL_CATEGORIES) {
      batch.set(doc(db, 'restaurants', restId, 'categories', cat.id), {
        restaurantId: cat.restaurantId,
        name: cat.name,
        slug: cat.slug,
        sortOrder: cat.sortOrder,
        active: cat.active,
      });
    }

    for (const prod of INITIAL_PRODUCTS) {
      batch.set(doc(db, 'restaurants', restId, 'products', prod.id), {
        restaurantId: prod.restaurantId,
        categoryId: prod.categoryId,
        name: prod.name,
        description: prod.description || '',
        price: prod.price,
        ...(prod.discountPrice !== undefined ? { discountPrice: prod.discountPrice } : {}),
        isVeg: prod.isVeg,
        available: prod.available,
        ...(prod.branchAvailability ? { branchAvailability: prod.branchAvailability } : {}),
        prepMinutes: prod.prepMinutes,
        ...(prod.imageUrl ? { imageUrl: prod.imageUrl } : {}),
        spiceLevel: prod.spiceLevel || 'none',
        variants: prod.variants,
        addons: prod.addons,
        sortOrder: prod.sortOrder,
        updatedAt: serverTimestamp(),
      });
    }

    for (const order of INITIAL_ORDERS) {
      batch.set(doc(db, 'restaurants', restId, 'orders', order.id), {
        restaurantId: order.restaurantId,
        ...(order.branchId ? { branchId: order.branchId } : {}),
        orderNumber: order.orderNumber,
        tableId: order.tableId,
        tableNumber: order.tableNumber,
        customerId: order.customerId,
        customerName: order.customerName,
        status: order.status,
        paymentStatus: order.paymentStatus,
        ...(order.paymentMethod ? { paymentMethod: order.paymentMethod } : {}),
        items: order.items,
        subtotal: order.subtotal,
        taxAmount: order.taxAmount,
        discountAmount: order.discountAmount || 0,
        totalAmount: order.totalAmount,
        paidAmount: order.paidAmount,
        ...(order.cookingNotes ? { cookingNotes: order.cookingNotes } : {}),
        source: order.source,
        ...(order.supplierStatus ? { supplierStatus: order.supplierStatus } : {}),
        ...(order.supplierNotifiedAt ? { supplierNotifiedAt: order.supplierNotifiedAt } : {}),
        ...(order.waiterNotifiedAt ? { waiterNotifiedAt: order.waiterNotifiedAt } : {}),
        ...(order.estimatedPrepMinutes !== undefined ? { estimatedPrepMinutes: order.estimatedPrepMinutes } : {}),
        ...(order.estimatedReadyAt !== undefined ? { estimatedReadyAt: order.estimatedReadyAt } : {}),
        ...(order.approvedAt ? { approvedAt: order.approvedAt } : {}),
        ...(order.approvedBy ? { approvedBy: order.approvedBy } : {}),
        ...(order.customerNotifiedAt ? { customerNotifiedAt: order.customerNotifiedAt } : {}),
        statusHistory: order.statusHistory,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const pay of INITIAL_PAYMENTS) {
      batch.set(doc(db, 'restaurants', restId, 'payments', pay.id), {
        restaurantId: pay.restaurantId,
        orderId: pay.orderId,
        orderNumber: pay.orderNumber,
        amount: pay.amount,
        currency: pay.currency,
        gateway: pay.gateway,
        method: pay.method,
        status: pay.status,
        gatewayRef: pay.gatewayRef,
        ...(pay.verifiedBy ? { verifiedBy: pay.verifiedBy } : {}),
        ...(pay.invoiceNumber ? { invoiceNumber: pay.invoiceNumber } : {}),
        createdAt: serverTimestamp(),
      });
    }

    for (const inv of INITIAL_INVOICES) {
      batch.set(doc(db, 'restaurants', restId, 'invoices', inv.id), {
        restaurantId: inv.restaurantId,
        orderId: inv.orderId,
        invoiceNumber: inv.invoiceNumber,
        tableNumber: inv.tableNumber,
        customerName: inv.customerName || 'Walk-in Guest',
        subtotal: inv.subtotal,
        cgstAmount: inv.cgstAmount,
        sgstAmount: inv.sgstAmount,
        taxRate: inv.taxRate,
        totalAmount: inv.totalAmount,
        currency: inv.currency,
        paymentStatus: inv.paymentStatus,
        issuedAt: serverTimestamp(),
      });
    }

    for (const req of INITIAL_SERVICE_REQUESTS) {
      batch.set(doc(db, 'restaurants', restId, 'serviceRequests', req.id), {
        restaurantId: req.restaurantId,
        tableId: req.tableId,
        tableNumber: req.tableNumber,
        type: req.type,
        note: req.note || '',
        status: req.status,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
    }

    for (const resv of INITIAL_RESERVATIONS) {
      batch.set(doc(db, 'restaurants', restId, 'reservations', resv.id), {
        restaurantId: resv.restaurantId,
        tableId: resv.tableId,
        guestName: resv.guestName,
        guestCount: resv.guestCount,
        reservedFor: resv.reservedFor,
        status: resv.status,
        notes: resv.notes || '',
        createdAt: serverTimestamp(),
      });
    }

    for (const log of INITIAL_AUDIT_LOGS) {
      batch.set(doc(db, 'restaurants', restId, 'auditLogs', log.id), {
        restaurantId: log.restaurantId,
        actorUid: user.uid,
        actorRole: log.actorRole,
        action: log.action,
        entityType: log.entityType,
        entityId: log.entityId,
        summary: log.summary,
        createdAt: serverTimestamp(),
      });
    }

    batch.set(sentinelRef, { seededAt: serverTimestamp(), seededBy: user.uid });
    await batch.commit();
    return { seeded: true, message: 'Demo multi-restaurant workspace synced to Cloud Firestore.' };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `restaurants/${restId}`);
  }
}

export async function persistBranchToCloud(branch: Branch, isNew = false): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const ref = doc(db, 'restaurants', branch.restaurantId, 'branches', branch.id);
    const payload = {
      restaurantId: branch.restaurantId,
      name: branch.name.slice(0, 80),
      branchCode: (branch.branchCode || '').slice(0, 24),
      city: branch.city.slice(0, 60),
      address: (branch.address || '').slice(0, 220),
      phone: (branch.phone || '').slice(0, 32),
      managerName: (branch.managerName || '').slice(0, 80),
      taxRate: Math.max(0, Math.min(30, branch.taxRate ?? 5)),
      openingHours: (branch.openingHours || '').slice(0, 80),
      isActive: branch.isActive,
      updatedAt: serverTimestamp(),
    };
    if (isNew) {
      await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
    } else {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          name: payload.name,
          branchCode: payload.branchCode,
          city: payload.city,
          address: payload.address,
          phone: payload.phone,
          managerName: payload.managerName,
          taxRate: payload.taxRate,
          openingHours: payload.openingHours,
          isActive: payload.isActive,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
      }
    }
  } catch (error) {
    console.warn('Branch cloud sync skipped:', error);
  }
}

export async function loadBranchesFromCloud(restaurantId: string): Promise<Branch[] | null> {
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'branches'), limit(50));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => ({ ...(d.data() as Branch), id: d.id }));
  } catch {
    return null;
  }
}

export async function persistIngredientToCloud(ing: Ingredient): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', ing.restaurantId, 'ingredients', ing.id), {
      restaurantId: ing.restaurantId,
      branchId: ing.branchId || 'br-bandra',
      name: ing.name.slice(0, 80),
      unit: ing.unit,
      stockQty: Math.max(0, ing.stockQty),
      reorderLevel: Math.max(0, ing.reorderLevel),
      avgDailyUsage: Math.max(0, ing.avgDailyUsage),
      unitCost: Math.max(0, ing.unitCost),
      supplierId: ing.supplierId.slice(0, 80),
      batchCode: ing.batchCode.slice(0, 40),
      expiryDate: ing.expiryDate.slice(0, 20),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Ingredient cloud sync skipped:', error);
  }
}

export async function loadIngredientsFromCloud(restaurantId: string): Promise<Ingredient[] | null> {
  if (!auth.currentUser) return null;
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'ingredients'), limit(200));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => ({ ...(d.data() as Ingredient), id: d.id }));
  } catch {
    return null;
  }
}

export async function persistStockTransferToCloud(
  restaurantId: string,
  transfer: StockTransfer,
  isStatusOnly = false,
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const ref = doc(db, 'restaurants', restaurantId, 'stockTransfers', transfer.id);
    if (isStatusOnly) {
      await updateDoc(ref, {
        status: transfer.status,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        restaurantId,
        fromRestaurantId: transfer.fromRestaurantId,
        toRestaurantId: transfer.toRestaurantId,
        ingredientName: transfer.ingredientName.slice(0, 80),
        qty: Math.max(0.01, transfer.qty),
        unit: transfer.unit.slice(0, 16),
        status: transfer.status,
        createdAt: transfer.createdAt.slice(0, 24),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    console.warn('Stock transfer cloud sync skipped:', error);
  }
}

export async function loadStockTransfersFromCloud(
  restaurantId: string,
): Promise<StockTransfer[] | null> {
  if (!auth.currentUser) return null;
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'stockTransfers'), limit(100));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => ({ ...(d.data() as StockTransfer), id: d.id }));
  } catch {
    return null;
  }
}

export async function persistStaffShiftToCloud(
  restaurantId: string,
  shift: StaffShift,
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', restaurantId, 'staffShifts', shift.id), {
      restaurantId,
      staffName: shift.staffName.slice(0, 80),
      role: shift.role,
      branchId: shift.branchId || 'br-bandra',
      day: shift.day.slice(0, 40),
      slot: shift.slot,
      autoAssigned: Boolean(shift.autoAssigned),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Staff shift cloud sync skipped:', error);
  }
}

export async function loadStaffShiftsFromCloud(restaurantId: string): Promise<StaffShift[] | null> {
  if (!auth.currentUser) return null;
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'staffShifts'), limit(100));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => ({ ...(d.data() as StaffShift), id: d.id }));
  } catch {
    return null;
  }
}

export async function persistOrderToCloud(order: OrderRecord): Promise<void> {
  if (!auth.currentUser) return;
  const path = `restaurants/${order.restaurantId}/orders/${order.id}`;
  try {
    await setDoc(doc(db, 'restaurants', order.restaurantId, 'orders', order.id), {
      restaurantId: order.restaurantId,
      ...(order.branchId ? { branchId: order.branchId } : {}),
      orderNumber: order.orderNumber,
      tableId: order.tableId,
      tableNumber: order.tableNumber,
      customerId: auth.currentUser.uid,
      customerName: order.customerName.slice(0, 80),
      status: order.status,
      paymentStatus: order.paymentStatus,
      ...(order.paymentMethod ? { paymentMethod: order.paymentMethod } : {}),
      items: order.items.slice(0, 40),
      subtotal: order.subtotal,
      taxAmount: order.taxAmount,
      discountAmount: order.discountAmount || 0,
      totalAmount: order.totalAmount,
      paidAmount: order.paidAmount,
      ...(order.cookingNotes ? { cookingNotes: order.cookingNotes.slice(0, 300) } : {}),
      source: order.source,
      ...(order.supplierStatus ? { supplierStatus: order.supplierStatus } : {}),
      ...(order.supplierNotifiedAt ? { supplierNotifiedAt: order.supplierNotifiedAt } : {}),
      ...(order.waiterNotifiedAt ? { waiterNotifiedAt: order.waiterNotifiedAt } : {}),
      ...(order.estimatedPrepMinutes !== undefined ? { estimatedPrepMinutes: order.estimatedPrepMinutes } : {}),
      ...(order.estimatedReadyAt !== undefined ? { estimatedReadyAt: order.estimatedReadyAt } : {}),
      ...(order.approvedAt ? { approvedAt: order.approvedAt } : {}),
      ...(order.approvedBy ? { approvedBy: order.approvedBy } : {}),
      ...(order.customerNotifiedAt ? { customerNotifiedAt: order.customerNotifiedAt } : {}),
      ...(order.assignedWaiterId ? { assignedWaiterId: order.assignedWaiterId } : {}),
      ...(order.assignedWaiterName ? { assignedWaiterName: order.assignedWaiterName } : {}),
      ...(order.acceptedByWaiterId ? { acceptedByWaiterId: order.acceptedByWaiterId } : {}),
      ...(order.acceptedByWaiterName ? { acceptedByWaiterName: order.acceptedByWaiterName } : {}),
      ...(order.acceptedByWaiterAt ? { acceptedByWaiterAt: order.acceptedByWaiterAt } : {}),
      ...(order.forwardedByWaiterId ? { forwardedByWaiterId: order.forwardedByWaiterId } : {}),
      ...(order.forwardedByWaiterName ? { forwardedByWaiterName: order.forwardedByWaiterName } : {}),
      ...(order.forwardedToKitchenAt ? { forwardedToKitchenAt: order.forwardedToKitchenAt } : {}),
      ...(order.kitchenTicketId ? { kitchenTicketId: order.kitchenTicketId } : {}),
      ...(order.acceptedByKitchenId ? { acceptedByKitchenId: order.acceptedByKitchenId } : {}),
      ...(order.acceptedByKitchenName ? { acceptedByKitchenName: order.acceptedByKitchenName } : {}),
      ...(order.acceptedByKitchenAt ? { acceptedByKitchenAt: order.acceptedByKitchenAt } : {}),
      ...(order.collectedByWaiterId ? { collectedByWaiterId: order.collectedByWaiterId } : {}),
      ...(order.collectedByWaiterName ? { collectedByWaiterName: order.collectedByWaiterName } : {}),
      ...(order.collectedByWaiterAt ? { collectedByWaiterAt: order.collectedByWaiterAt } : {}),
      ...(order.servedByWaiterId ? { servedByWaiterId: order.servedByWaiterId } : {}),
      ...(order.servedByWaiterName ? { servedByWaiterName: order.servedByWaiterName } : {}),
      ...(order.rejectedReason ? { rejectedReason: order.rejectedReason } : {}),
      ...(order.rejectedBy ? { rejectedBy: order.rejectedBy } : {}),
      ...(order.rejectedAt ? { rejectedAt: order.rejectedAt } : {}),
      statusHistory: order.statusHistory.slice(0, 20),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Order persisted locally; cloud sync skipped:', path, error);
  }
}

export async function persistAuditLogToCloud(log: AuditLogRecord): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', log.restaurantId, 'auditLogs', log.id), {
      restaurantId: log.restaurantId,
      actorUid: auth.currentUser.uid,
      actorRole: log.actorRole.slice(0, 32),
      action: log.action.slice(0, 64),
      entityType: log.entityType.slice(0, 40),
      entityId: log.entityId.slice(0, 128),
      summary: log.summary.slice(0, 280),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Audit log cloud write skipped:', error);
  }
}

export async function persistTableToCloud(table: RestaurantTable): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', table.restaurantId, 'tables', table.id), {
      restaurantId: table.restaurantId,
      ...(table.branchId ? { branchId: table.branchId } : {}),
      tableNumber: table.tableNumber,
      label: table.label,
      capacity: table.capacity,
      section: table.section,
      status: table.status,
      ...(table.qrToken ? { qrToken: table.qrToken.slice(0, 512) } : {}),
      qrActive: table.qrActive,
      assignedWaiterName: table.assignedWaiterName || '',
      ...(table.mergedWith ? { mergedWith: table.mergedWith } : {}),
      ...(table.activeOrderId ? { activeOrderId: table.activeOrderId } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Table cloud sync skipped:', error);
  }
}

export async function persistProductToCloud(product: MenuProduct): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const cleanImg = product.imageUrl?.trim();
    const cleanDesc = (product.description || '').slice(0, 280);
    const boundedBranchAvail = product.branchAvailability
      ? Object.fromEntries(Object.entries(product.branchAvailability).slice(0, 50))
      : undefined;
    const boundedBranchPrices = product.branchPrices
      ? Object.fromEntries(
          Object.entries(product.branchPrices)
            .filter(([, val]) => typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100000)
            .slice(0, 50),
        )
      : undefined;
    await setDoc(doc(db, 'restaurants', product.restaurantId, 'products', product.id), {
      restaurantId: product.restaurantId,
      categoryId: product.categoryId.slice(0, 64),
      name: product.name.trim().slice(0, 90),
      description: cleanDesc,
      price: Math.max(0, Math.min(100000, Number(product.price) || 0)),
      ...(product.discountPrice !== undefined && product.discountPrice >= 0
        ? { discountPrice: Math.min(100000, Number(product.discountPrice)) }
        : {}),
      isVeg: Boolean(product.isVeg),
      available: Boolean(product.available),
      ...(boundedBranchAvail ? { branchAvailability: boundedBranchAvail } : {}),
      ...(boundedBranchPrices && Object.keys(boundedBranchPrices).length > 0
        ? { branchPrices: boundedBranchPrices }
        : {}),
      prepMinutes: Math.max(1, Math.min(240, Math.round(Number(product.prepMinutes) || 12))),
      ...(cleanImg ? { imageUrl: cleanImg.slice(0, 300) } : {}),
      spiceLevel: product.spiceLevel || 'none',
      variants: (product.variants || []).slice(0, 6),
      addons: (product.addons || []).slice(0, 8),
      sortOrder: Math.max(0, Math.min(500, Math.round(Number(product.sortOrder) || 0))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Product cloud sync skipped:', error);
  }
}

export async function loadProductsFromCloud(restaurantId: string): Promise<MenuProduct[] | null> {
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'products'), limit(250));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs
      .map((d) => ({ ...(d.data() as MenuProduct), id: d.id }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  } catch {
    return null;
  }
}

export async function deleteProductFromCloud(
  restaurantId: string,
  productId: string,
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'restaurants', restaurantId, 'products', productId));
  } catch (error) {
    console.warn('Product delete cloud sync skipped:', error);
  }
}

export async function persistCategoryToCloud(cat: MenuCategory): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', cat.restaurantId, 'categories', cat.id), {
      restaurantId: cat.restaurantId,
      name: cat.name.trim().slice(0, 60),
      slug: cat.slug.trim().slice(0, 60),
      sortOrder: Math.max(0, Math.min(500, Math.round(Number(cat.sortOrder) || 0))),
      active: Boolean(cat.active),
    });
  } catch (error) {
    console.warn('Category cloud sync skipped:', error);
  }
}

export async function loadCategoriesFromCloud(
  restaurantId: string,
): Promise<MenuCategory[] | null> {
  try {
    const q = query(collection(db, 'restaurants', restaurantId, 'categories'), limit(100));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs
      .map((d) => ({ ...(d.data() as MenuCategory), id: d.id }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  } catch {
    return null;
  }
}

export async function deleteCategoryFromCloud(
  restaurantId: string,
  categoryId: string,
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'restaurants', restaurantId, 'categories', categoryId));
  } catch (error) {
    console.warn('Category delete cloud sync skipped:', error);
  }
}

export async function persistRestaurantStatusToCloud(
  restaurantId: string,
  status: Restaurant['status'],
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await updateDoc(doc(db, 'restaurants', restaurantId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Restaurant status cloud update skipped:', error);
  }
}

// ---------- Cloud RBAC Persistence (Roles, Permissions, Branch Access) ----------
export interface CloudRbacBundle {
  roles: RbacRole[];
  rolePermissions: { roleId: string; permissions: PermissionKey[] }[];
  userRoles: { userId: string; primaryRoleId: string; branchIds?: string[] }[];
}

export async function persistRoleToCloud(role: RbacRole): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'roles', role.id), {
      id: role.id,
      name: role.name.slice(0, 60),
      slug: role.slug.slice(0, 60),
      description: (role.description || '').slice(0, 240),
      isSystem: Boolean(role.isSystem),
      isSuperAdmin: Boolean(role.isSuperAdmin),
      restaurantId: role.restaurantId.slice(0, 128),
      createdAt: role.createdAt || new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Role cloud sync skipped:', error);
  }
}

export async function deleteRoleFromCloud(roleId: string): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'roles', roleId));
    await deleteDoc(doc(db, 'rolePermissions', roleId)).catch(() => {});
  } catch (error) {
    console.warn('Role delete cloud sync skipped:', error);
  }
}

export async function persistRolePermissionsToCloud(
  roleId: string,
  permissions: PermissionKey[],
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'rolePermissions', roleId), {
      roleId,
      permissions: permissions.slice(0, 200),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Role permissions cloud sync skipped:', error);
  }
}

export async function persistUserRoleToCloud(
  restaurantId: string,
  userId: string,
  primaryRoleId: string,
  branchIds: string[],
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', restaurantId, 'userRoles', userId), {
      userId,
      primaryRoleId,
      branchIds: branchIds.slice(0, 30),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('User role cloud sync skipped:', error);
  }
}

export async function persistBranchAccessToCloud(
  restaurantId: string,
  userId: string,
  branchIds: string[],
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, 'restaurants', restaurantId, 'branchAssignments', `ba-${userId}`), {
      userId,
      restaurantId,
      branchIds: branchIds.slice(0, 30),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Branch access cloud sync skipped:', error);
  }
}

export async function loadRbacFromCloud(restaurantId: string): Promise<CloudRbacBundle | null> {
  if (!auth.currentUser) return null;
  try {
    const [rolesSnap, rpSnap, urSnap, baSnap] = await Promise.all([
      getDocs(query(collection(db, 'roles'), limit(60))),
      getDocs(query(collection(db, 'rolePermissions'), limit(60))),
      getDocs(query(collection(db, 'restaurants', restaurantId, 'userRoles'), limit(120))),
      getDocs(query(collection(db, 'restaurants', restaurantId, 'branchAssignments'), limit(120))),
    ]);
    if (rolesSnap.empty && rpSnap.empty && urSnap.empty && baSnap.empty) return null;
    const branchMap = new Map<string, string[]>();
    for (const d of baSnap.docs) {
      const data = d.data() as { userId?: string; branchIds?: string[] };
      if (data.userId && Array.isArray(data.branchIds)) {
        branchMap.set(data.userId, data.branchIds);
      }
    }
    const roles: RbacRole[] = rolesSnap.docs.map((d) => {
      const data = d.data() as Partial<RbacRole>;
      return {
        id: d.id,
        name: data.name || d.id,
        slug: data.slug || d.id,
        description: data.description || '',
        isSystem: Boolean(data.isSystem),
        isSuperAdmin: Boolean(data.isSuperAdmin),
        restaurantId: data.restaurantId || 'global',
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
      };
    });
    const rolePermissions = rpSnap.docs
      .map((d) => {
        const data = d.data() as { roleId?: string; permissions?: PermissionKey[] };
        return {
          roleId: data.roleId || d.id,
          permissions: Array.isArray(data.permissions) ? data.permissions : [],
        };
      })
      .filter((x) => x.roleId);
    const userRoles = urSnap.docs.map((d) => {
      const data = d.data() as {
        userId?: string;
        primaryRoleId?: string;
        branchIds?: string[];
      };
      const uid = data.userId || d.id;
      return {
        userId: uid,
        primaryRoleId: data.primaryRoleId || 'role-custom',
        branchIds: branchMap.get(uid) || (Array.isArray(data.branchIds) ? data.branchIds : undefined),
      };
    });
    return { roles, rolePermissions, userRoles };
  } catch {
    return null;
  }
}
