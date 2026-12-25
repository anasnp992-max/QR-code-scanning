import assert from 'node:assert/strict';
import {
  analyzeKitchenWorkload,
  canTransitionOrderStatus,
  computeParentStatusFromItems,
  isOrderVisibleToKitchen,
} from '../src/lib/restaurantIntelligence.ts';
import type { OrderRecord, OrderStatus } from '../src/types.ts';

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = new Date().toISOString();
  return {
    id: 'ord-qr-1',
    restaurantId: 'org-test',
    orderNumber: 'ORD-1001',
    tableId: 'tbl-1',
    tableNumber: 'T1',
    customerId: 'cust-1',
    customerName: 'Amina',
    status: 'waiting_for_waiter',
    paymentStatus: 'unpaid',
    items: [
      {
        productId: 'p-1',
        name: 'Chicken Mandi',
        unitPrice: 320,
        quantity: 2,
        isVeg: false,
      },
      {
        productId: 'p-2',
        name: 'Mint Lime',
        unitPrice: 90,
        quantity: 2,
        isVeg: true,
      },
    ],
    subtotal: 820,
    taxAmount: 41,
    discountAmount: 0,
    totalAmount: 861,
    paidAmount: 0,
    source: 'qr',
    createdAtMs: Date.now(),
    statusHistory: [{ status: 'waiting_for_waiter', at: now, by: 'Amina', userId: 'cust-1' }],
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('QR order waiting_for_waiter is hidden from kitchen', () => {
  const ord = makeOrder({ status: 'waiting_for_waiter', source: 'qr' });
  assert.equal(isOrderVisibleToKitchen(ord), false);
});

test('QR order accepted_by_waiter is STILL hidden from kitchen until forwarded', () => {
  const ord = makeOrder({ status: 'accepted_by_waiter', source: 'qr' });
  assert.equal(isOrderVisibleToKitchen(ord), false);
});

test('Kiosk order waiting_for_waiter is hidden from kitchen', () => {
  const ord = makeOrder({ status: 'waiting_for_waiter', source: 'kiosk' });
  assert.equal(isOrderVisibleToKitchen(ord), false);
});

test('QR order sent_to_kitchen WITH ticket IS visible to kitchen', () => {
  const ord = makeOrder({
    status: 'sent_to_kitchen',
    source: 'qr',
    kitchenTicketId: 'KOT-1001-AB12',
    forwardedToKitchenAt: new Date().toISOString(),
    forwardedByWaiterId: 'w-1',
    forwardedByWaiterName: 'Ravi',
  });
  assert.equal(isOrderVisibleToKitchen(ord), true);
});

test('QR order forged directly to preparing WITHOUT forwarded metadata is blocked from kitchen', () => {
  const ord = makeOrder({
    status: 'preparing',
    source: 'qr',
  });
  assert.equal(isOrderVisibleToKitchen(ord), false);
});

test('Full waiter-mediated lifecycle transitions are valid in strict sequence', () => {
  const sequence: OrderStatus[] = [
    'waiting_for_waiter',
    'accepted_by_waiter',
    'sent_to_kitchen',
    'accepted_by_kitchen',
    'preparing',
    'ready',
    'collected_by_waiter',
    'served',
    'completed',
  ];
  for (let i = 0; i < sequence.length - 1; i++) {
    assert.equal(
      canTransitionOrderStatus(sequence[i], sequence[i + 1]),
      true,
      `Expected ${sequence[i]} -> ${sequence[i + 1]} to be allowed`,
    );
  }
});

test('Invalid workflow jumps are blocked', () => {
  const forbidden: Array<[OrderStatus, OrderStatus]> = [
    ['waiting_for_waiter', 'sent_to_kitchen'],
    ['waiting_for_waiter', 'accepted_by_kitchen'],
    ['waiting_for_waiter', 'preparing'],
    ['waiting_for_waiter', 'ready'],
    ['waiting_for_waiter', 'served'],
    ['accepted_by_waiter', 'accepted_by_kitchen'],
    ['accepted_by_waiter', 'preparing'],
    ['accepted_by_waiter', 'ready'],
    ['sent_to_kitchen', 'ready'],
    ['sent_to_kitchen', 'served'],
    ['served', 'preparing'],
    ['completed', 'preparing'],
    ['cancelled', 'sent_to_kitchen'],
  ];
  for (const [from, to] of forbidden) {
    assert.equal(
      canTransitionOrderStatus(from, to),
      false,
      `Expected ${from} -> ${to} to be blocked`,
    );
  }
});

test('Rejection (cancelled) is allowed from waiting_for_waiter and accepted_by_waiter', () => {
  assert.equal(canTransitionOrderStatus('waiting_for_waiter', 'cancelled'), true);
  assert.equal(canTransitionOrderStatus('accepted_by_waiter', 'cancelled'), true);
  assert.equal(canTransitionOrderStatus('sent_to_kitchen', 'cancelled'), true);
});

test('computeParentStatusFromItems preserves waiter-mediated pre-kitchen and post-ready states', () => {
  const waiting = makeOrder({ status: 'waiting_for_waiter' });
  assert.equal(computeParentStatusFromItems(waiting), 'waiting_for_waiter');

  const accepted = makeOrder({ status: 'accepted_by_waiter' });
  assert.equal(computeParentStatusFromItems(accepted), 'accepted_by_waiter');

  const collected = makeOrder({ status: 'collected_by_waiter' });
  assert.equal(computeParentStatusFromItems(collected), 'collected_by_waiter');

  const served = makeOrder({ status: 'served' });
  assert.equal(computeParentStatusFromItems(served), 'served');
});

test('computeParentStatusFromItems advances kitchen items to partially_ready and ready', () => {
  const partial = makeOrder({
    status: 'preparing',
    forwardedToKitchenAt: new Date().toISOString(),
    kitchenTicketId: 'KOT-1001-FF00',
    items: [
      { productId: 'p-1', name: 'Mandi', unitPrice: 320, quantity: 1, isVeg: false },
      { productId: 'p-2', name: 'Juice', unitPrice: 90, quantity: 1, isVeg: true },
    ],
    itemStatuses: { 'p-1-0': 'ready', 'p-2-1': 'preparing' },
  });
  assert.equal(computeParentStatusFromItems(partial), 'partially_ready');

  const allReady = makeOrder({
    status: 'partially_ready',
    forwardedToKitchenAt: new Date().toISOString(),
    kitchenTicketId: 'KOT-1001-FF00',
    items: [
      { productId: 'p-1', name: 'Mandi', unitPrice: 320, quantity: 1, isVeg: false },
      { productId: 'p-2', name: 'Juice', unitPrice: 90, quantity: 1, isVeg: true },
    ],
    itemStatuses: { 'p-1-0': 'ready', 'p-2-1': 'ready' },
  });
  assert.equal(computeParentStatusFromItems(allReady), 'ready');
});

test('analyzeKitchenWorkload counts sent_to_kitchen and accepted_by_kitchen orders', () => {
  const orders: OrderRecord[] = [
    makeOrder({ id: 'o1', status: 'sent_to_kitchen', kitchenTicketId: 'KOT-1', forwardedToKitchenAt: new Date().toISOString() }),
    makeOrder({ id: 'o2', status: 'accepted_by_kitchen', kitchenTicketId: 'KOT-2', forwardedToKitchenAt: new Date().toISOString() }),
  ];
  const workload = analyzeKitchenWorkload(orders, [], 15);
  assert.equal(workload.totalActiveOrders, 2);
});

console.log(`\nALL ${passed}/${passed} waiter-mediated flow unit tests passed.`);
