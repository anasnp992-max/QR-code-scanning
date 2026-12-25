import type { CurrencyCode, OrderStatus, PaymentStatus, TableStatus, UserRole } from '../types.ts';

export function formatMoney(amount: number, currency: CurrencyCode = 'INR'): string {
  const symbols: Record<CurrencyCode, string> = {
    INR: '₹',
    AED: 'AED ',
    SAR: 'SAR ',
    USD: '$',
  };
  const formatted = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${symbols[currency]}${formatted}`;
}

export function calculateLocalTax(subtotal: number, taxRate: number, currency: CurrencyCode) {
  const cleanSubtotal = Math.max(0, Math.round(subtotal * 100) / 100);
  const taxAmount = Math.round(((cleanSubtotal * taxRate) / 100) * 100) / 100;
  const isGst = currency === 'INR';
  const cgstAmount = isGst ? Math.round((taxAmount / 2) * 100) / 100 : 0;
  const sgstAmount = isGst ? Math.round((taxAmount - cgstAmount) * 100) / 100 : 0;
  return {
    subtotal: cleanSubtotal,
    taxAmount,
    cgstAmount,
    sgstAmount,
    totalAmount: Math.round((cleanSubtotal + taxAmount) * 100) / 100,
  };
}

export const ORDER_STATUS_META: Record<
  OrderStatus,
  { label: string; colorClass: string; next?: OrderStatus; nextLabel?: string }
> = {
  new: { label: 'New Order', colorClass: 'text-orange-700', next: 'accepted', nextLabel: 'Approve' },
  waiting_for_waiter: {
    label: 'Waiting for Waiter',
    colorClass: 'text-violet-700',
    next: 'accepted_by_waiter',
    nextLabel: 'Accept Order',
  },
  accepted_by_waiter: {
    label: 'Accepted by Waiter',
    colorClass: 'text-indigo-700',
    next: 'sent_to_kitchen',
    nextLabel: 'Forward to Kitchen',
  },
  sent_to_kitchen: {
    label: 'Sent to Kitchen',
    colorClass: 'text-orange-700',
    next: 'accepted_by_kitchen',
    nextLabel: 'Kitchen Accept',
  },
  accepted: {
    label: 'Accepted',
    colorClass: 'text-blue-700',
    next: 'preparing',
    nextLabel: 'Start Prep',
  },
  accepted_by_kitchen: {
    label: 'Accepted by Kitchen',
    colorClass: 'text-blue-700',
    next: 'preparing',
    nextLabel: 'Start Prep',
  },
  preparing: {
    label: 'Preparing',
    colorClass: 'text-amber-700',
    next: 'ready',
    nextLabel: 'Mark Ready',
  },
  on_hold: {
    label: 'On Hold',
    colorClass: 'text-slate-700',
    next: 'preparing',
    nextLabel: 'Resume',
  },
  partially_ready: {
    label: 'Partially Ready',
    colorClass: 'text-sky-700',
    next: 'ready',
    nextLabel: 'All Ready',
  },
  ready: {
    label: 'Ready',
    colorClass: 'text-emerald-700',
    next: 'collected_by_waiter',
    nextLabel: 'Collect Food',
  },
  collected_by_waiter: {
    label: 'Collected by Waiter',
    colorClass: 'text-teal-700',
    next: 'served',
    nextLabel: 'Confirm Served',
  },
  handed_over: {
    label: 'Handed Over',
    colorClass: 'text-teal-700',
    next: 'served',
    nextLabel: 'Mark Served',
  },
  served: {
    label: 'Served',
    colorClass: 'text-slate-700',
    next: 'completed',
    nextLabel: 'Complete',
  },
  completed: { label: 'Completed', colorClass: 'text-emerald-800' },
  cancelled: { label: 'Cancelled', colorClass: 'text-red-700' },
};

export const PAYMENT_STATUS_META: Record<PaymentStatus, { label: string; colorClass: string }> = {
  unpaid: { label: 'Unpaid', colorClass: 'text-amber-700' },
  partial: { label: 'Partial', colorClass: 'text-blue-700' },
  paid: { label: 'Paid', colorClass: 'text-emerald-700' },
  refunded: { label: 'Refunded', colorClass: 'text-red-700' },
};

export const TABLE_STATUS_META: Record<TableStatus, { label: string; surfaceClass: string; textClass: string }> = {
  available: {
    label: 'Available',
    surfaceClass: 'bg-white border-emerald-200',
    textClass: 'text-emerald-700',
  },
  occupied: {
    label: 'Occupied',
    surfaceClass: 'bg-orange-50/70 border-orange-200',
    textClass: 'text-orange-700',
  },
  reserved: {
    label: 'Reserved',
    surfaceClass: 'bg-slate-50 border-slate-300',
    textClass: 'text-slate-700',
  },
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  owner: 'Branch Owner',
  manager: 'Branch Manager',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen Staff',
  customer: 'Customer (QR)',
};

export function formatElapsed(createdAtMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatCountdown(targetMs: number, nowMs: number = Date.now()): {
  label: string;
  overdue: boolean;
} {
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  const overdue = diffSec < 0;
  const absSec = Math.abs(diffSec);
  const mins = Math.floor(absSec / 60);
  const secs = absSec % 60;
  const clock = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return {
    label: overdue ? `+${clock} over` : clock,
    overdue,
  };
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}
