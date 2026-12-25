import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Minus,
  Plus,
  QrCode,
  Send,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { GroupCartEntry, Restaurant, RestaurantTable } from '../types.ts';
import { formatMoney } from '../lib/format.ts';

interface GroupOrderPanelProps {
  restaurant: Restaurant;
  table: RestaurantTable;
  guestName: string;
  groupCart: GroupCartEntry[];
  groupMembers: string[];
  onChangeGuestName: (name: string) => void;
  onJoinGroup: (name: string) => void;
  onUpdateItemQty: (itemId: string, nextQty: number) => void;
  onRemoveItem: (itemId: string) => void;
  onClearGroupCart: () => void;
  onImportGroupCart: (entries: GroupCartEntry[]) => void;
  onSendCombinedOrder?: (entries: GroupCartEntry[], participants: string[]) => void;
}

export function GroupOrderPanel({
  restaurant,
  table,
  guestName,
  groupCart,
  groupMembers,
  onChangeGuestName,
  onJoinGroup,
  onUpdateItemQty,
  onRemoveItem,
  onClearGroupCart,
  onImportGroupCart,
  onSendCombinedOrder,
}: GroupOrderPanelProps) {
  const [nameInput, setNameInput] = useState(guestName);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setNameInput(guestName);
  }, [guestName]);

  const joinUrl = useMemo(() => {
    const base = window.location.origin;
    const params = new URLSearchParams({
      view: 'customer',
      r: restaurant.restaurantId,
      t: table.id,
      group: '1',
    });
    if (table.qrToken) params.set('token', table.qrToken);
    return `${base}/?${params.toString()}`;
  }, [restaurant.restaurantId, table.id, table.qrToken]);

  useEffect(() => {
    if (!showQr) return;
    QRCode.toDataURL(joinUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [showQr, joinUrl]);

  const groupedByGuest = useMemo(() => {
    const map = new Map<string, GroupCartEntry[]>();
    for (const item of groupCart) {
      const list = map.get(item.participantName) ?? [];
      list.push(item);
      map.set(item.participantName, list);
    }
    return Array.from(map.entries()).map(([participant, items]) => ({
      participant,
      items,
      subtotal: items.reduce((s, i) => s + i.unitPrice * i.quantity, 0),
    }));
  }, [groupCart]);

  const combinedTotal = useMemo(
    () => groupCart.reduce((s, i) => s + i.unitPrice * i.quantity, 0),
    [groupCart],
  );
  const totalItems = useMemo(
    () => groupCart.reduce((s, i) => s + i.quantity, 0),
    [groupCart],
  );

  const participantNames = useMemo(
    () =>
      Array.from(
        new Set([...groupMembers, ...groupCart.map((g) => g.participantName)]),
      ).filter(Boolean),
    [groupMembers, groupCart],
  );

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleJoinSubmit = () => {
    const clean = nameInput.trim();
    if (!clean) return;
    onChangeGuestName(clean);
    onJoinGroup(clean);
  };

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(
    `Join our Table ${table.tableNumber} group order at ${restaurant.name}: ${joinUrl}`,
  )}`;

  return (
    <div className="bg-white border border-blue-200 rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-600" />
            Group Ordering · Table {table.tableNumber}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Multiple phones at this table order together live and send one combined ticket to the kitchen.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowQr((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              showQr
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" /> {showQr ? 'Hide QR' : 'Show Join QR'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy Link'}
          </button>
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-emerald-200 bg-emerald-50 text-emerald-800 rounded-lg hover:bg-emerald-100"
          >
            <Share2 className="w-3.5 h-3.5" /> Invite
          </a>
        </div>
      </div>

      {/* Scannable Table Group QR Code */}
      {showQr && (
        <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-4 flex flex-col sm:flex-row items-center gap-4">
          <div className="bg-white p-2 rounded-xl border border-slate-200 shrink-0">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`Group order QR for Table ${table.tableNumber}`}
                className="w-36 h-36"
              />
            ) : (
              <div className="w-36 h-36 flex items-center justify-center text-xs text-slate-400">
                Generating QR…
              </div>
            )}
          </div>
          <div className="space-y-1.5 text-center sm:text-left min-w-0">
            <p className="text-sm font-bold text-slate-900">
              Scan on another phone to join Table {table.tableNumber}
            </p>
            <p className="text-xs text-slate-600">
              Ask friends at your table to point their camera or Google Lens at this QR code. Every dish they tap &ldquo;+ Group&rdquo; on appears here automatically.
            </p>
            <p className="text-[11px] font-mono text-slate-500 break-all bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
              {joinUrl}
            </p>
          </div>
        </div>
      )}

      {/* Guest Name / Join Session Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3">
        <div className="flex-1 flex items-center gap-2">
          <input
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleJoinSubmit();
            }}
            placeholder="Your name (e.g. Aarav, Nadia)"
            className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
          <button
            type="button"
            disabled={!nameInput.trim()}
            onClick={handleJoinSubmit}
            className="px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
          >
            Join Table
          </button>
        </div>
        {participantNames.length > 0 && (
          <div className="text-[11px] text-slate-600 sm:text-right">
            <span className="font-semibold text-blue-700">{participantNames.length} at table:</span>{' '}
            {participantNames.join(', ')}
          </div>
        )}
      </div>

      {/* Shared Cart Grouped by Participant */}
      {groupedByGuest.length === 0 ? (
        <div className="text-center py-6 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 space-y-1">
          <p className="text-xs font-semibold text-slate-700">
            Table {table.tableNumber} shared basket is ready
          </p>
          <p className="text-xs text-slate-500">
            Enter your name above, share the QR/link with tablemates, and tap <strong>+ Group</strong> on any dish to add it here live.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {groupedByGuest.map((group) => (
            <div key={group.participant} className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 flex items-center justify-between text-xs border-b border-slate-200">
                <span className="font-bold text-slate-900 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-600" />
                  {group.participant}
                </span>
                <span className="font-mono font-semibold text-slate-700">
                  {formatMoney(group.subtotal, restaurant.currency)}
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {group.items.map((item) => (
                  <div
                    key={item.id}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-white"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{item.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {formatMoney(item.unitPrice * item.quantity, restaurant.currency)}
                        {item.note ? ` · ${item.note}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdateItemQty(item.id, item.quantity - 1)}
                        className="w-6 h-6 inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        aria-label="Decrease quantity"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="font-mono font-bold text-slate-900 w-5 text-center">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateItemQty(item.id, item.quantity + 1)}
                        className="w-6 h-6 inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        aria-label="Increase quantity"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(item.id)}
                        className="w-6 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-red-600"
                        aria-label="Remove item"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {/* Totals & Actions */}
          <div className="flex items-center justify-between px-1 pt-1 text-xs">
            <span className="text-slate-600">
              Combined total · {totalItems} item{totalItems > 1 ? 's' : ''} · {groupedByGuest.length} guest{groupedByGuest.length > 1 ? 's' : ''}
            </span>
            <span className="text-sm font-mono font-bold text-slate-900">
              {formatMoney(combinedTotal, restaurant.currency)}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => onImportGroupCart(groupCart)}
              className="py-2.5 px-3 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
            >
              Load into My Cart
            </button>
            {onSendCombinedOrder && table.qrActive && (
              <button
                type="button"
                onClick={() => onSendCombinedOrder(groupCart, participantNames)}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 sm:col-span-1"
              >
                <Send className="w-3.5 h-3.5" /> Send Combined Order
              </button>
            )}
            <button
              type="button"
              onClick={onClearGroupCart}
              className="inline-flex items-center justify-center gap-1 py-2.5 px-3 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear Table Cart
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
