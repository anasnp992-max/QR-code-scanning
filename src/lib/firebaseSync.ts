import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  clampFirestoreString,
  db,
  FIREBASE_ADMIN_EMAIL,
  FIREBASE_FIELD_LIMITS,
  handleFirestoreError,
  OperationType,
  sanitizeFirestoreId,
} from './firebase.ts';
import type {
  Branch,
  DeliveryStatus,
  FulfillmentSettings,
  MenuCategory,
  MenuProduct,
  OrderRecord,
  OrderStatus,
  Restaurant,
  RestaurantTable,
  SavedAddress,
  ServiceRequestRecord,
} from '../types.ts';

export function isFirebaseAdminUser(user: User | null): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email?.toLowerCase() === FIREBASE_ADMIN_EMAIL.toLowerCase(),
  );
}

function toMillis(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts && typeof ts === 'object' && 'seconds' in ts) {
    const sec = Number((ts as { seconds?: unknown }).seconds);
    if (Number.isFinite(sec)) return sec * 1000;
  }
  return Date.now();
}

function mapDeliveryStatusForFirestore(
  ds: DeliveryStatus | undefined,
): 'new' | 'accepted' | 'preparing' | 'ready' | 'out_for_delivery' | 'delivered' | 'cancelled' | undefined {
  if (!ds) return undefined;
  switch (ds) {
    case 'pending_preparation':
      return 'new';
    case 'assigned':
      return 'accepted';
    case 'preparing':
      return 'preparing';
    case 'ready_for_pickup':
      return 'ready';
    case 'picked_up':
    case 'out_for_delivery':
      return 'out_for_delivery';
    case 'delivered':
      return 'delivered';
    case 'failed':
    case 'returned_cancelled':
      return 'cancelled';
    default:
      return 'new';
  }
}

export async function syncFirebaseUserProfile(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = sanitizeFirestoreId(user.uid, 'user');
  const userPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;

  try {
    const userRef = doc(db, 'users', uid);
    const privateRef = doc(db, 'users', uid, 'private', 'profile');
    const existing = await getDoc(userRef);

    const displayName =
      clampFirestoreString(
        user.displayName || user.email?.split('@')[0] || 'Guest User',
        FIREBASE_FIELD_LIMITS.displayNameMax,
      ) || 'Guest User';
    const email =
      clampFirestoreString(
        user.email || `${uid}@dineflow.local`,
        FIREBASE_FIELD_LIMITS.emailMax,
      ) || `${uid}@dineflow.local`;

    if (!existing.exists()) {
      const batch = writeBatch(db);
      batch.set(userRef, {
        uid,
        displayName,
        role: isFirebaseAdminUser(user) ? 'admin' : 'customer',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(privateRef, {
        uid,
        email,
        phone: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (isFirebaseAdminUser(user)) {
        batch.set(doc(db, 'admins', uid), {
          uid,
          email,
          grantedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } else {
      await updateDoc(userRef, {
        displayName,
        updatedAt: serverTimestamp(),
      });
      const privSnap = await getDoc(privateRef);
      if (privSnap.exists()) {
        await updateDoc(privateRef, {
          email,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privateRef, {
          uid,
          email,
          phone: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${userPath} | ${privatePath}`);
  }
}

export async function loadUserAddressesFromFirestore(uid: string): Promise<SavedAddress[]> {
  const cleanUid = sanitizeFirestoreId(uid, 'user');
  const path = `users/${cleanUid}/addresses`;
  try {
    const snap = await getDocs(query(collection(db, 'users', cleanUid, 'addresses'), limit(20)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        label: String(data.label || 'Saved'),
        addressLine: String(data.addressLine || ''),
        landmark: data.landmark ? String(data.landmark) : undefined,
        lat: typeof data.lat === 'number' ? data.lat : undefined,
        lng: typeof data.lng === 'number' ? data.lng : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserAddressToFirestore(
  uid: string,
  address: SavedAddress,
): Promise<void> {
  const cleanUid = sanitizeFirestoreId(uid, 'user');
  const addrId = sanitizeFirestoreId(address.id, 'addr');
  const path = `users/${cleanUid}/addresses/${addrId}`;
  try {
    const ref = doc(db, 'users', cleanUid, 'addresses', addrId);
    const existing = await getDoc(ref);
    const payload: Record<string, unknown> = {
      id: addrId,
      uid: cleanUid,
      label: clampFirestoreString(address.label || 'Home', FIREBASE_FIELD_LIMITS.labelMax) || 'Home',
      addressLine: clampFirestoreString(address.addressLine, FIREBASE_FIELD_LIMITS.addressLineMax),
      updatedAt: serverTimestamp(),
    };
    if (address.landmark) {
      payload.landmark = clampFirestoreString(address.landmark, FIREBASE_FIELD_LIMITS.landmarkMax);
    }
    if (typeof address.lat === 'number' && Number.isFinite(address.lat)) {
      payload.lat = Math.max(-90, Math.min(90, address.lat));
    }
    if (typeof address.lng === 'number' && Number.isFinite(address.lng)) {
      payload.lng = Math.max(-180, Math.min(180, address.lng));
    }
    if (existing.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserAddressFromFirestore(uid: string, addressId: string): Promise<void> {
  const cleanUid = sanitizeFirestoreId(uid, 'user');
  const addrId = sanitizeFirestoreId(addressId, 'addr');
  const path = `users/${cleanUid}/addresses/${addrId}`;
  try {
    await deleteDoc(doc(db, 'users', cleanUid, 'addresses', addrId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncCatalogSnapshotToFirestore(
  user: User,
  payload: {
    restaurant: Restaurant;
    branches: Branch[];
    categories: MenuCategory[];
    products: MenuProduct[];
    tables: RestaurantTable[];
    fulfillmentSettings: FulfillmentSettings;
  },
): Promise<{ syncedCount: number }> {
  if (!isFirebaseAdminUser(user)) {
    throw new Error('Only the verified Firebase Admin account can publish catalog data to Firestore.');
  }

  const uid = sanitizeFirestoreId(user.uid, 'admin');
  const rId = sanitizeFirestoreId(payload.restaurant.restaurantId, 'rest');

  try {
    const restRef = doc(db, 'restaurants', rId);
    const restSnap = await getDoc(restRef);
    const restBody = {
      restaurantId: rId,
      name: clampFirestoreString(payload.restaurant.name || 'DineFlow', FIREBASE_FIELD_LIMITS.nameMax) || 'DineFlow',
      currency: payload.restaurant.currency,
      taxRatePct: Math.max(0, Math.min(50, Number(payload.restaurant.taxRate) || 0)),
      tagline: clampFirestoreString(payload.restaurant.cuisine || '', FIREBASE_FIELD_LIMITS.taglineMax),
      ownerUid: restSnap.exists() ? String(restSnap.data().ownerUid || uid) : uid,
      isPublic: true,
      updatedAt: serverTimestamp(),
    };

    if (restSnap.exists()) {
      await updateDoc(restRef, restBody);
    } else {
      await setDoc(restRef, { ...restBody, createdAt: serverTimestamp() });
    }

    let syncedCount = 1;

    const fsRef = doc(db, 'fulfillmentSettings', rId);
    await setDoc(fsRef, {
      restaurantId: rId,
      deliveryEnabled: Boolean(payload.fulfillmentSettings.deliveryEnabled),
      takeawayEnabled: Boolean(payload.fulfillmentSettings.takeawayEnabled),
      deliveryCharge: Math.max(0, Number(payload.fulfillmentSettings.deliveryCharge) || 0),
      freeDeliveryThreshold: Math.max(0, Number(payload.fulfillmentSettings.freeDeliveryThreshold) || 0),
      deliveryRadiusKm: Math.max(0, Number(payload.fulfillmentSettings.deliveryRadiusKm) || 0),
      minDeliveryOrderAmount: Math.max(0, Number(payload.fulfillmentSettings.minDeliveryOrderAmount) || 0),
      estimatedDeliveryMins: Math.max(1, Number(payload.fulfillmentSettings.estimatedDeliveryMinutes) || 30),
      pickupPrepMins: Math.max(1, Number(payload.fulfillmentSettings.pickupPrepMinutes) || 15),
      isPublic: true,
      updatedAt: serverTimestamp(),
    });
    syncedCount += 1;

    const ops: { col: string; id: string; data: Record<string, unknown> }[] = [];

    for (const br of payload.branches.slice(0, 20)) {
      const id = sanitizeFirestoreId(br.id, 'br');
      ops.push({
        col: 'branches',
        id,
        data: {
          id,
          restaurantId: rId,
          name: clampFirestoreString(br.name || 'Main Branch', FIREBASE_FIELD_LIMITS.nameMax) || 'Main Branch',
          branchCode: clampFirestoreString(br.branchCode || id, FIREBASE_FIELD_LIMITS.branchCodeMax) || id,
          city: clampFirestoreString(br.city || 'Main', FIREBASE_FIELD_LIMITS.cityMax) || 'Main',
          isActive: Boolean(br.isActive),
          deliveryEnabled: br.deliveryEnabled !== false,
          takeawayEnabled: br.takeawayEnabled !== false,
          isPublic: true,
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const cat of payload.categories.slice(0, 40)) {
      const id = sanitizeFirestoreId(cat.id, 'cat');
      ops.push({
        col: 'categories',
        id,
        data: {
          id,
          restaurantId: rId,
          name: clampFirestoreString(cat.name || 'Category', 80) || 'Category',
          sortOrder: Math.max(0, Number(cat.sortOrder) || 0),
          isPublic: true,
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const prod of payload.products.slice(0, 80)) {
      const id = sanitizeFirestoreId(prod.id, 'prod');
      ops.push({
        col: 'products',
        id,
        data: {
          id,
          restaurantId: rId,
          categoryId: sanitizeFirestoreId(prod.categoryId, 'cat'),
          name: clampFirestoreString(prod.name || 'Menu Item', FIREBASE_FIELD_LIMITS.nameMax) || 'Menu Item',
          description: clampFirestoreString(prod.description, FIREBASE_FIELD_LIMITS.descriptionMax),
          price: Math.max(0, Number(prod.price) || 0),
          isVeg: Boolean(prod.isVeg),
          available: Boolean(prod.available),
          prepTimeMins: Math.max(0, Number(prod.prepMinutes) || 12),
          isPublic: true,
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const tbl of payload.tables.slice(0, 40)) {
      const id = sanitizeFirestoreId(tbl.id, 'tbl');
      ops.push({
        col: 'tables',
        id,
        data: {
          id,
          restaurantId: rId,
          branchId: sanitizeFirestoreId(tbl.branchId || payload.branches[0]?.id || 'br-bandra', 'br'),
          tableNumber: clampFirestoreString(tbl.tableNumber || '1', FIREBASE_FIELD_LIMITS.tableNumberMax) || '1',
          seats: Math.max(1, Math.min(50, Number(tbl.capacity) || 4)),
          status: ['available', 'occupied', 'reserved'].includes(tbl.status)
            ? tbl.status
            : 'available',
          isPublic: true,
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const op of ops) {
      const ref = doc(db, op.col, op.id);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, op.data);
      } else {
        await setDoc(ref, { ...op.data, createdAt: serverTimestamp() });
      }
      syncedCount += 1;
    }

    return { syncedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `restaurants/${rId}`);
  }
}

export async function syncOrderToFirestore(order: OrderRecord, user: User): Promise<void> {
  if (!user.emailVerified) return;
  const orderId = sanitizeFirestoreId(order.id, 'ord');
  const rId = sanitizeFirestoreId(order.restaurantId, 'rest');
  const brId = sanitizeFirestoreId(order.branchId || 'br-bandra', 'br');
  const tblId = sanitizeFirestoreId(order.tableId || order.orderType || 'dine_in', 'tbl');
  const actorUid = sanitizeFirestoreId(user.uid, 'user');
  const path = `orders/${orderId}`;

  try {
    const restRef = doc(db, 'restaurants', rId);
    const restSnap = await getDoc(restRef);
    if (!restSnap.exists()) {
      return;
    }

    const orderRef = doc(db, 'orders', orderId);
    const existing = await getDoc(orderRef);
    const ownerUid = existing.exists()
      ? sanitizeFirestoreId(String(existing.data().customerUid || actorUid), 'user')
      : actorUid;

    const itemSummary =
      clampFirestoreString(
        order.items.map((it) => `${it.quantity}x ${it.name}`).join(', ') || 'Order items',
        FIREBASE_FIELD_LIMITS.itemSummaryMax,
      ) || 'Order items';
    const totalQty = Math.max(
      1,
      Math.min(
        100,
        order.items.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0),
      ),
    );

    const mappedStatus =
      order.status === 'accepted_by_waiter'
        ? 'waiter_accepted'
        : order.status === 'sent_to_kitchen' || order.status === 'accepted_by_kitchen'
          ? 'accepted'
          : order.status === 'partially_ready'
            ? 'preparing'
            : order.status === 'collected_by_waiter' || order.status === 'handed_over'
              ? 'picked_up'
              : order.status;

    const orderDoc: Record<string, unknown> = {
      id: orderId,
      restaurantId: rId,
      branchId: brId,
      orderNumber:
        clampFirestoreString(order.orderNumber || orderId, FIREBASE_FIELD_LIMITS.orderNumberMax) ||
        orderId,
      orderType: order.orderType || 'dine_in',
      tableId: tblId,
      tableNumber:
        clampFirestoreString(order.tableNumber || 'DLV', FIREBASE_FIELD_LIMITS.tableNumberMax) ||
        'DLV',
      customerUid: ownerUid,
      customerName:
        clampFirestoreString(order.customerName || 'Guest', FIREBASE_FIELD_LIMITS.customerNameMax) ||
        'Guest',
      customerPhone: clampFirestoreString(order.customerPhone, FIREBASE_FIELD_LIMITS.phoneMax),
      deliveryAddressLine: clampFirestoreString(
        order.deliveryAddress,
        FIREBASE_FIELD_LIMITS.addressLineMax,
      ),
      deliveryInstructions: clampFirestoreString(
        order.deliveryInstructions,
        FIREBASE_FIELD_LIMITS.noteMax,
      ),
      pickupPin: clampFirestoreString(order.pickupPin, FIREBASE_FIELD_LIMITS.pickupPinMax),
      pickupTimeSlot: clampFirestoreString(
        order.pickupSlot,
        FIREBASE_FIELD_LIMITS.pickupTimeSlotMax,
      ),
      status: mappedStatus,
      paymentStatus: existing.exists() ? order.paymentStatus : 'unpaid',
      paymentMethod:
        clampFirestoreString(
          order.paymentGatewaySelected || order.paymentMethod || 'cash',
          FIREBASE_FIELD_LIMITS.paymentMethodMax,
        ) || 'cash',
      subtotal: Math.max(0, Number(order.subtotal) || 0),
      taxAmount: Math.max(0, Number(order.taxAmount) || 0),
      deliveryCharge: Math.max(0, Number(order.deliveryCharge) || 0),
      totalAmount: Math.max(0, Number(order.totalAmount) || 0),
      itemSummary,
      itemCount: totalQty,
      updatedAt: serverTimestamp(),
    };
    const fsDeliveryStatus = mapDeliveryStatusForFirestore(order.deliveryStatus);
    if (fsDeliveryStatus) {
      orderDoc.deliveryStatus = fsDeliveryStatus;
    }

    if (existing.exists()) {
      await updateDoc(orderRef, orderDoc);
      return;
    }

    const batch = writeBatch(db);
    batch.set(orderRef, {
      ...orderDoc,
      createdAt: serverTimestamp(),
    });

    for (let idx = 0; idx < Math.min(order.items.length, 30); idx += 1) {
      const it = order.items[idx];
      const itemId = sanitizeFirestoreId(`${orderId}-it-${idx + 1}`, 'item');
      const qty = Math.max(1, Math.min(100, Number(it.quantity) || 1));
      const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
      batch.set(doc(db, 'orders', orderId, 'items', itemId), {
        id: itemId,
        orderId,
        productId: sanitizeFirestoreId(it.productId || itemId, 'prod'),
        name: clampFirestoreString(it.name || 'Item', FIREBASE_FIELD_LIMITS.nameMax) || 'Item',
        quantity: qty,
        unitPrice,
        lineTotal: Math.round(unitPrice * qty * 100) / 100,
        isVeg: Boolean(it.isVeg),
        notes: clampFirestoreString(it.note, FIREBASE_FIELD_LIMITS.itemNotesMax),
        prepStatus: 'queued',
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateOrderStatusInFirestore(
  orderId: string,
  nextStatus: OrderStatus,
  user: User,
  extra?: { paymentStatus?: 'unpaid' | 'partial' | 'paid' | 'refunded' },
): Promise<void> {
  if (!user.emailVerified) return;
  const cleanId = sanitizeFirestoreId(orderId, 'ord');
  const path = `orders/${cleanId}`;
  try {
    const ref = doc(db, 'orders', cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;

    const mappedStatus =
      nextStatus === 'accepted_by_waiter'
        ? 'waiter_accepted'
        : nextStatus === 'sent_to_kitchen' || nextStatus === 'accepted_by_kitchen'
          ? 'accepted'
          : nextStatus === 'partially_ready'
            ? 'preparing'
            : nextStatus === 'collected_by_waiter' || nextStatus === 'handed_over'
              ? 'picked_up'
              : nextStatus;

    const patch: Record<string, unknown> = {
      status: mappedStatus,
      updatedAt: serverTimestamp(),
    };
    if (extra?.paymentStatus && isFirebaseAdminUser(user)) {
      patch.paymentStatus = extra.paymentStatus;
    }
    await updateDoc(ref, patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncServiceRequestToFirestore(
  req: ServiceRequestRecord,
  user: User,
): Promise<void> {
  if (!user.emailVerified) return;
  const reqId = sanitizeFirestoreId(req.id, 'req');
  const rId = sanitizeFirestoreId(req.restaurantId, 'rest');
  const path = `serviceRequests/${reqId}`;

  try {
    const restSnap = await getDoc(doc(db, 'restaurants', rId));
    if (!restSnap.exists()) return;

    const ref = doc(db, 'serviceRequests', reqId);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        status: req.status,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id: reqId,
        restaurantId: rId,
        tableId: sanitizeFirestoreId(req.tableId, 'tbl'),
        tableNumber:
          clampFirestoreString(req.tableNumber || '1', FIREBASE_FIELD_LIMITS.tableNumberMax) || '1',
        type: req.type,
        note:
          clampFirestoreString(req.note || 'Guest assistance requested', FIREBASE_FIELD_LIMITS.noteMax) ||
          'Guest assistance requested',
        status: 'open',
        customerUid: sanitizeFirestoreId(user.uid, 'user'),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface FirestoreOrderSummary {
  id: string;
  orderNumber: string;
  status: string;
  totalAmount: number;
  orderType: 'dine_in' | 'delivery' | 'takeaway';
  customerName: string;
  createdAtMs: number;
}

export function subscribeOrdersFromFirestore(
  user: User,
  onUpdate: (orders: FirestoreOrderSummary[]) => void,
): () => void {
  const path = 'orders';
  const admin = isFirebaseAdminUser(user);
  const q = admin
    ? query(collection(db, path), limit(50))
    : query(collection(db, path), where('customerUid', '==', user.uid), limit(50));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: FirestoreOrderSummary[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            orderNumber: String(data.orderNumber || d.id),
            status: String(data.status || 'new'),
            totalAmount: Number(data.totalAmount) || 0,
            orderType: (data.orderType || 'dine_in') as 'dine_in' | 'delivery' | 'takeaway',
            customerName: String(data.customerName || 'Guest'),
            createdAtMs: toMillis(data.createdAt),
          };
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      onUpdate(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}
