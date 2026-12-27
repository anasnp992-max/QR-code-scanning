import { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  Layers,
  Link2,
  Merge,
  Plus,
  Printer,
  QrCode,
  Receipt,
  X,
} from 'lucide-react';
import type {
  Branch,
  OrderRecord,
  Restaurant,
  RestaurantTable,
  TableSession,
  TableStatus,
} from '../types.ts';
import { formatMoney, ORDER_STATUS_META, TABLE_STATUS_META } from '../lib/format.ts';
import {
  buildTableQrUrl,
  downloadAllQrsPdf,
  downloadSingleQrPng,
  generateQrDataUrl,
} from '../lib/pdf.ts';

interface TablesQrViewProps {
  restaurant: Restaurant;
  branches?: Branch[];
  activeBranchId?: string;
  tables: RestaurantTable[];
  orders: OrderRecord[];
  tableSessions?: TableSession[];
  onOpenTableSession?: (params: {
    tableId: string;
    tableNumber: string;
    branchId?: string;
    guestName?: string;
    guestCount?: number;
  }) => Promise<TableSession | null>;
  onCloseTableSession?: (sessionId: string, force?: boolean, reason?: string) => Promise<TableSession | null>;
  onOpenSettlementForSession?: (sessionId?: string) => void;
  onCreateTable: (data: {
    tableNumber: string;
    label: string;
    capacity: number;
    section: string;
    branchId?: string;
  }) => Promise<void>;
  onUpdateTable: (tableId: string, patch: Partial<RestaurantTable>, auditSummary: string) => void;
  onMergeTables: (sourceId: string, targetId: string) => void;
  onTransferOrder: (orderId: string, toTableId: string) => void;
  onOpenCustomerForTable: (table: RestaurantTable) => void;
}

export function TablesQrView({
  restaurant,
  branches = [],
  activeBranchId = 'all',
  tables,
  orders,
  tableSessions = [],
  onOpenTableSession,
  onCloseTableSession,
  onOpenSettlementForSession,
  onCreateTable,
  onUpdateTable,
  onMergeTables,
  onTransferOrder,
  onOpenCustomerForTable,
}: TablesQrViewProps) {
  const [qrModalTable, setQrModalTable] = useState<RestaurantTable | null>(null);
  const [qrImageUrl, setQrImageUrl] = useState<string>('');
  const [showCreate, setShowCreate] = useState(false);
  const [newNumber, setNewNumber] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newCapacity, setNewCapacity] = useState(4);
  const [newSection, setNewSection] = useState('Main Hall');
  const [newBranchId, setNewBranchId] = useState(
    activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || 'br-bandra',
  );
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [transferOrderId, setTransferOrderId] = useState('');
  const [transferTableId, setTransferTableId] = useState('');
  const [busyPdf, setBusyPdf] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [sessionModalId, setSessionModalId] = useState<string | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [publicOrigin, setPublicOrigin] = useState(() => {
    try {
      return localStorage.getItem('dineflow_qr_origin') || window.location.origin;
    } catch {
      return window.location.origin;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('dineflow_qr_origin', publicOrigin);
    } catch {}
  }, [publicOrigin]);

  useEffect(() => {
    if (!qrModalTable) {
      setQrImageUrl('');
      return;
    }
    const url = buildTableQrUrl(restaurant.restaurantId, qrModalTable, publicOrigin);
    generateQrDataUrl(url).then(setQrImageUrl).catch(() => setQrImageUrl(''));
  }, [qrModalTable, restaurant.restaurantId, publicOrigin]);

  const activeOrders = orders.filter((o) => !['completed', 'cancelled'].includes(o.status));

  const handleBulkPdf = async () => {
    setBusyPdf(true);
    try {
      await downloadAllQrsPdf(restaurant, tables, publicOrigin);
      setFeedback('Printable Google Lens QR sheet PDF downloaded.');
    } catch {
      setFeedback('Unable to generate PDF sheet.');
    } finally {
      setBusyPdf(false);
    }
  };

  useEffect(() => {
    if (activeBranchId !== 'all') {
      setNewBranchId(activeBranchId);
    }
  }, [activeBranchId]);

  const branchLabel = (branchId?: string) => {
    const br = branches.find((b) => b.id === branchId);
    if (!br) return '';
    return br.branchCode ? `${br.branchCode} · ${br.name}` : br.name;
  };

  const handleCreate = async () => {
    if (!newNumber.trim()) return;
    await onCreateTable({
      tableNumber: newNumber.trim().toUpperCase(),
      label: newLabel.trim() || `Table ${newNumber.trim().toUpperCase()}`,
      capacity: Math.max(1, Math.min(40, newCapacity)),
      section: newSection.trim() || 'Main Hall',
      branchId: newBranchId || branches[0]?.id || 'br-bandra',
    });
    setShowCreate(false);
    setNewNumber('');
    setNewLabel('');
    setFeedback('Table created with branch-scoped signed QR token.');
  };

  const handleSignQr = async (table: RestaurantTable) => {
    try {
      const res = await fetch('/api/qr/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restaurantId: restaurant.restaurantId,
          tableId: table.id,
          tableNumber: table.tableNumber,
        }),
      });
      if (!res.ok) throw new Error('Sign failed');
      const data = (await res.json()) as { token: string };
      const updated = { ...table, qrToken: data.token };
      onUpdateTable(table.id, { qrToken: data.token }, `Regenerated signed QR for ${table.tableNumber}`);
      setQrModalTable(updated);
      setFeedback(`Signed QR token regenerated for ${table.tableNumber}.`);
    } catch {
      setQrModalTable(table);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Tables &amp; QR Code Management
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {tables.length} active tables · Unlimited tables · Signed QR links prevent unauthorized access
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleBulkPdf}
            disabled={busyPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {busyPdf ? 'Generating...' : 'All QRs PDF'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 whitespace-nowrap no-print"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Table
          </button>
        </div>
      </div>

      {feedback && (
        <div className="flex items-center justify-between text-xs bg-slate-900 text-white px-4 py-2.5 rounded-lg">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-slate-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Public URL for Google Lens Automatic Scanning */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex items-start gap-2.5 flex-1">
          <Link2 className="w-4 h-4 text-orange-600 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">
              Google Lens &amp; Camera Scan Link Domain
            </p>
            <p className="text-[11px] text-slate-500">
              QR codes encode this full HTTPS link so Google Lens opens the table menu directly in the browser. For phone scanning outside this computer, paste your public shared app URL.
            </p>
          </div>
        </div>
        <input
          type="url"
          value={publicOrigin}
          onChange={(e) => setPublicOrigin(e.target.value)}
          placeholder="https://your-app-domain.com"
          aria-label="Public HTTPS domain for QR codes"
          className="w-full md:w-80 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
        />
      </div>

      {/* Tables Grid */}
      {tables.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">No tables assigned to this branch yet</p>
          <p className="text-xs text-slate-500">Add a table to generate its branch-scoped QR code immediately.</p>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            <Plus className="w-3.5 h-3.5" /> Add First Table
          </button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {tables.map((table) => {
          const meta = TABLE_STATUS_META[table.status];
          const tableOrder = activeOrders.find(
            (o) => o.tableId === table.id || o.id === table.activeOrderId,
          );
          const tableSession = tableSessions.find(
            (s) =>
              (s.tableId === table.id || s.id === table.activeSessionId) &&
              (s.status === 'open' || s.status === 'billing'),
          );
          const bLabel = branchLabel(table.branchId);

          return (
            <div
              key={table.id}
              className={`border rounded-xl p-4 space-y-3 transition-colors ${meta.surfaceClass}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-lg font-bold font-mono text-slate-900">
                      {table.tableNumber}
                    </span>
                    <span className={`text-xs font-semibold ${meta.textClass}`}>{meta.label}</span>
                    {tableSession && (
                      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold font-mono bg-orange-100 text-orange-800 border border-orange-200">
                        {tableSession.roundCount}R
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {table.label} · {table.section} · {table.capacity} seats
                  </p>
                  {bLabel && (
                    <p className="text-[11px] text-slate-500 mt-0.5">{bLabel}</p>
                  )}
                  {table.mergedWith && (
                    <p className="text-xs text-slate-500 mt-0.5">Merged with {table.mergedWith}</p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleSignQr(table)}
                  className="p-2 rounded-lg bg-white border border-slate-200 text-slate-700 hover:border-orange-400 hover:text-orange-600 transition-colors"
                  title="Inspect & Download QR Code"
                >
                  <QrCode className="w-4 h-4" />
                </button>
              </div>

              {tableSession && (
                <div className="bg-white/90 border border-slate-200 rounded-lg px-2.5 py-2 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono font-bold text-slate-900">{tableSession.sessionCode}</span>
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                        tableSession.status === 'billing'
                          ? 'bg-amber-100 text-amber-800'
                          : tableSession.paymentStatus === 'partial'
                            ? 'bg-sky-100 text-sky-800'
                            : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {tableSession.status === 'billing'
                        ? 'Bill Requested'
                        : tableSession.paymentStatus === 'partial'
                          ? 'Partial Paid'
                          : `${tableSession.roundCount} Rounds`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span className="text-slate-500">
                      Bill {formatMoney(tableSession.totalAmount, restaurant.currency)}
                    </span>
                    <span className="font-bold text-orange-700">
                      Due {formatMoney(tableSession.remainingBalance, restaurant.currency)}
                    </span>
                  </div>
                </div>
              )}

              <div className="text-xs text-slate-600 border-t border-slate-200/70 pt-2.5 flex items-center justify-between">
                <span>
                  {tableOrder ? `Active: ${tableOrder.orderNumber}` : table.assignedWaiterName || 'Unassigned'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateTable(
                      table.id,
                      { qrActive: !table.qrActive },
                      `${table.qrActive ? 'Deactivated' : 'Activated'} QR for ${table.tableNumber}`,
                    )
                  }
                  className={`font-medium ${
                    table.qrActive ? 'text-emerald-700 hover:underline' : 'text-red-700 hover:underline'
                  }`}
                >
                  {table.qrActive ? 'QR Active' : 'QR Paused'}
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  aria-label={`Table ${table.tableNumber} status`}
                  value={table.status}
                  onChange={(e) =>
                    onUpdateTable(
                      table.id,
                      {
                        status: e.target.value as TableStatus,
                        ...(e.target.value === 'available' ? { activeOrderId: '', mergedWith: '' } : {}),
                      },
                      `Set ${table.tableNumber} status to ${e.target.value}`,
                    )
                  }
                  className="flex-1 text-xs bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-slate-700"
                >
                  <option value="available">Available</option>
                  <option value="occupied">Occupied</option>
                  <option value="reserved">Reserved</option>
                </select>
                {tableSession ? (
                  <button
                    type="button"
                    onClick={() => setSessionModalId(tableSession.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 whitespace-nowrap"
                  >
                    <Receipt className="w-3 h-3" /> Running Bill
                  </button>
                ) : onOpenTableSession ? (
                  <button
                    type="button"
                    onClick={async () => {
                      setSessionBusy(true);
                      try {
                        const created = await onOpenTableSession({
                          tableId: table.id,
                          tableNumber: table.tableNumber,
                          branchId: table.branchId,
                          guestName: `Table ${table.tableNumber} Guest`,
                          guestCount: table.capacity,
                        });
                        if (created) {
                          setFeedback(`Opened Session ${created.sessionCode} on Table ${table.tableNumber}.`);
                        }
                      } catch (err) {
                        setFeedback(err instanceof Error ? err.message : 'Unable to open table session.');
                      } finally {
                        setSessionBusy(false);
                      }
                    }}
                    disabled={sessionBusy}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Layers className="w-3 h-3 text-orange-600" /> Open Session
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onOpenCustomerForTable(table)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
                >
                  Scan <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Floor Operations: Merge Tables & Transfer Order */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Merge className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-900">Merge Tables</h2>
          </div>
          <p className="text-xs text-slate-500">Combine seating capacity for larger dining parties.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={mergeSource}
              onChange={(e) => setMergeSource(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
            >
              <option value="">Source table</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.tableNumber} ({t.capacity} seats)
                </option>
              ))}
            </select>
            <select
              value={mergeTarget}
              onChange={(e) => setMergeTarget(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
            >
              <option value="">Merge into</option>
              {tables
                .filter((t) => t.id !== mergeSource)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.tableNumber} ({t.capacity} seats)
                  </option>
                ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (mergeSource && mergeTarget && mergeSource !== mergeTarget) {
                  onMergeTables(mergeSource, mergeTarget);
                  setMergeSource('');
                  setMergeTarget('');
                  setFeedback('Tables merged successfully.');
                }
              }}
              className="px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
            >
              Merge
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-900">Transfer Active Order</h2>
          </div>
          <p className="text-xs text-slate-500">Move an open dine-in order to another table with audit logging.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={transferOrderId}
              onChange={(e) => setTransferOrderId(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
            >
              <option value="">Select order</option>
              {activeOrders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.orderNumber} ({o.tableNumber})
                </option>
              ))}
            </select>
            <select
              value={transferTableId}
              onChange={(e) => setTransferTableId(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
            >
              <option value="">Destination table</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.tableNumber} · {t.status}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (transferOrderId && transferTableId) {
                  onTransferOrder(transferOrderId, transferTableId);
                  setTransferOrderId('');
                  setTransferTableId('');
                  setFeedback('Order transferred to new table.');
                }
              }}
              className="px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
            >
              Transfer
            </button>
          </div>
        </div>
      </div>

      {/* Add Table Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Create Dining Table</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-700">Table Number</label>
                <input
                  value={newNumber}
                  onChange={(e) => setNewNumber(e.target.value)}
                  placeholder="T11"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-700">Label</label>
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Courtyard Booth"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-700">Seats</label>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={newCapacity}
                    onChange={(e) => setNewCapacity(Number(e.target.value))}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700">Section</label>
                  <input
                    value={newSection}
                    onChange={(e) => setNewSection(e.target.value)}
                    placeholder="Main Hall"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              {branches.length > 0 && (
                <div>
                  <label className="text-xs font-medium text-slate-700">Connected Branch</label>
                  <select
                    value={newBranchId}
                    onChange={(e) => setNewBranchId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.branchCode ? `${b.branchCode} · ` : ''}{b.name} ({b.city})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
              >
                Create &amp; Sign QR
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QR Code Preview Modal */}
      {qrModalTable && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-sm w-full p-6 text-center space-y-4">
            <div className="flex items-center justify-between text-left">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {restaurant.name} · {qrModalTable.tableNumber}
                </h2>
                <p className="text-xs text-slate-500">
                  {qrModalTable.section} · {qrModalTable.capacity} seats
                </p>
              </div>
              <button type="button" onClick={() => setQrModalTable(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 inline-flex items-center justify-center">
              {qrImageUrl ? (
                <img src={qrImageUrl} alt={`QR Code for table ${qrModalTable.tableNumber}`} className="w-52 h-52" />
              ) : (
                <div className="w-52 h-52 flex items-center justify-center text-xs text-slate-500">
                  Generating QR...
                </div>
              )}
            </div>
            <p className="text-xs text-slate-600">
              Scan with <span className="font-semibold">Google Lens</span> or any phone camera to open the menu directly in the browser.
            </p>
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-left">
              <span className="text-[11px] font-mono text-slate-600 truncate flex-1">
                {buildTableQrUrl(restaurant.restaurantId, qrModalTable, publicOrigin)}
              </span>
              <button
                type="button"
                onClick={() => {
                  const link = buildTableQrUrl(restaurant.restaurantId, qrModalTable, publicOrigin);
                  navigator.clipboard?.writeText(link).catch(() => {});
                  setCopiedUrl(true);
                  window.setTimeout(() => setCopiedUrl(false), 1800);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-600 hover:text-orange-700 shrink-0"
              >
                {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedUrl ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => downloadSingleQrPng(restaurant, qrModalTable, publicOrigin)}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" /> Download PNG
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = qrModalTable;
                  setQrModalTable(null);
                  onOpenCustomerForTable(t);
                }}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
              >
                Open Menu <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Table Session Running Bill Modal */}
      {sessionModalId && (() => {
        const activeSess = tableSessions.find((s) => s.id === sessionModalId);
        if (!activeSess) return null;
        const rounds = activeSess.rounds || [];
        const txList = activeSess.transactions || [];
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Table {activeSess.tableNumber} · Session {activeSess.sessionCode}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {activeSess.guestName} · {activeSess.roundCount} {activeSess.roundCount === 1 ? 'round' : 'rounds'} · Status: {activeSess.status.toUpperCase()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSessionModalId(null)}
                  className="p-1 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <p className="text-slate-500">Total Bill</p>
                  <p className="font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                    {formatMoney(activeSess.totalAmount, restaurant.currency)}
                  </p>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  <p className="text-emerald-700">Paid</p>
                  <p className="font-mono font-bold text-emerald-900 mt-0.5 tabular-nums">
                    {formatMoney(activeSess.paidAmount, restaurant.currency)}
                  </p>
                </div>
                <div className="bg-orange-50 border border-orange-200 rounded-xl p-3">
                  <p className="text-orange-700">Remaining</p>
                  <p className="font-mono font-bold text-orange-950 mt-0.5 tabular-nums">
                    {formatMoney(activeSess.remainingBalance, restaurant.currency)}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                  Rounds ({rounds.length})
                </h3>
                {rounds.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    No rounds added to this session yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {rounds.map((r) => (
                      <div key={r.id} className="border border-slate-200 rounded-xl p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between font-mono font-semibold">
                          <span>Round {r.roundNumber} · {r.orderNumber}</span>
                          <span>{formatMoney(r.totalAmount, restaurant.currency)}</span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>{ORDER_STATUS_META[r.status]?.label || r.status}</span>
                          <span>{r.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {txList.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                    Partial / Split Payments ({txList.length})
                  </h3>
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                    {txList.map((tx) => (
                      <div key={tx.id} className="px-3 py-2 flex items-center justify-between">
                        <span className="font-mono">{tx.receiptRef} · {tx.method.toUpperCase()} ({tx.payerName})</span>
                        <span className="font-mono font-bold text-emerald-700">
                          {formatMoney(tx.amount, restaurant.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
                {onOpenSettlementForSession && (
                  <button
                    type="button"
                    onClick={() => {
                      const sid = activeSess.id;
                      setSessionModalId(null);
                      onOpenSettlementForSession(sid);
                    }}
                    className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
                  >
                    Settle in POS
                  </button>
                )}
                {onCloseTableSession && (
                  <button
                    type="button"
                    disabled={sessionBusy}
                    onClick={async () => {
                      setSessionBusy(true);
                      try {
                        const needsForce = activeSess.remainingBalance > 0.01;
                        await onCloseTableSession(
                          activeSess.id,
                          needsForce,
                          needsForce ? 'Closed by floor manager from table console' : undefined,
                        );
                        setFeedback(
                          `Session ${activeSess.sessionCode} closed & Table ${activeSess.tableNumber} released.`,
                        );
                        setSessionModalId(null);
                      } catch (err) {
                        setFeedback(err instanceof Error ? err.message : 'Unable to close session.');
                      } finally {
                        setSessionBusy(false);
                      }
                    }}
                    className="px-4 py-2 text-xs font-semibold border border-slate-300 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                  >
                    {activeSess.remainingBalance > 0.01 ? 'Force Close Table' : 'Close Session'}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
