import { jsPDF } from 'jspdf';
import type { Branch, Restaurant } from '../types.ts';
import type { BackupModuleKey } from './localDbClient.ts';

export const ALL_CLIENT_BACKUP_MODULES: BackupModuleKey[] = [
  'restaurants',
  'branches',
  'categories',
  'products',
  'tables',
  'orders',
  'serviceRequests',
  'notifications',
  'auditLogs',
  'advanced',
];

export const BACKUP_MODULE_LABELS: Record<BackupModuleKey, string> = {
  restaurants: 'Brand Profile',
  branches: 'Branches',
  categories: 'Menu Categories',
  products: 'Menu Dishes',
  tables: 'QR Tables',
  orders: 'Orders & Bills',
  serviceRequests: 'Guest Service Requests',
  notifications: 'Notifications',
  auditLogs: 'Activity Audit Logs',
  advanced: 'Inventory, Staff & Loyalty',
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadBackupSummaryPdf(params: {
  restaurant: Restaurant;
  branches: Branch[];
  payload: Record<string, unknown>;
}): void {
  const { restaurant, branches, payload } = params;
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 16;
  let y = 18;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 18) {
      pdf.addPage();
      y = 18;
    }
  };

  const exportedAt =
    typeof payload.exportedAt === 'string'
      ? new Date(payload.exportedAt).toLocaleString()
      : new Date().toLocaleString();
  const format = typeof payload.format === 'string' ? payload.format : 'dineflow-local-backup-v1';
  const scope = (payload.scope && typeof payload.scope === 'object'
    ? payload.scope
    : {}) as { branchIds?: string[]; modules?: string[]; includeRoles?: boolean };
  const collections = (payload.collections && typeof payload.collections === 'object'
    ? payload.collections
    : {}) as Record<string, unknown[]>;
  const rbac = (payload.rbac && typeof payload.rbac === 'object'
    ? payload.rbac
    : undefined) as { roles?: { name?: string; slug?: string }[]; role_permissions?: unknown[] } | undefined;

  const selectedBranchIds = Array.isArray(scope.branchIds) ? scope.branchIds : [];
  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));
  const scopeBranchesLabel =
    selectedBranchIds.length === 0
      ? `All Branches (${branches.length})`
      : selectedBranchIds.map((id) => branchNameById.get(id) || id).join(', ');

  // Header
  pdf.setFillColor(15, 23, 42);
  pdf.rect(0, 0, pageW, 30, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(17);
  pdf.setTextColor(255, 255, 255);
  pdf.text(`${restaurant.name} — Backup Summary Report`, margin, 14);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9.5);
  pdf.setTextColor(203, 213, 225);
  pdf.text(`Generated ${exportedAt}  |  Format ${format}`, margin, 22);
  y = 40;

  // Scope block
  pdf.setDrawColor(226, 232, 240);
  pdf.setFillColor(248, 250, 252);
  pdf.roundedRect(margin, y, pageW - margin * 2, 24, 2, 2, 'FD');

  let totalRecords = 0;
  for (const key of ALL_CLIENT_BACKUP_MODULES) {
    if (Array.isArray(collections[key])) {
      totalRecords += collections[key].length;
    }
  }
  const roleCount = Array.isArray(rbac?.roles) ? rbac.roles.length : 0;
  const permCount = Array.isArray(rbac?.role_permissions) ? rbac.role_permissions.length : 0;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  pdf.setTextColor(71, 85, 105);
  pdf.text('BRANCH SCOPE', margin + 5, y + 7);
  pdf.text('TOTAL RECORDS', margin + 96, y + 7);
  pdf.text('ROLE TEMPLATES', margin + 138, y + 7);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.setTextColor(15, 23, 42);
  pdf.text(scopeBranchesLabel.slice(0, 52), margin + 5, y + 15);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.text(String(totalRecords + roleCount), margin + 96, y + 15.5);
  pdf.text(scope.includeRoles === false ? 'Excluded' : `${roleCount} roles`, margin + 138, y + 15.5);
  y += 33;

  // Module Breakdown Table
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.setTextColor(15, 23, 42);
  pdf.text('Module Record Counts', margin, y);
  y += 5;

  pdf.setFillColor(241, 245, 249);
  pdf.rect(margin, y, pageW - margin * 2, 8, 'F');
  pdf.setFontSize(8.5);
  pdf.setTextColor(71, 85, 105);
  pdf.text('MODULE', margin + 4, y + 5.5);
  pdf.text('COLLECTION KEY', margin + 84, y + 5.5);
  pdf.text('RECORDS', pageW - margin - 4, y + 5.5, { align: 'right' });
  y += 8;

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9.5);
  for (const mod of ALL_CLIENT_BACKUP_MODULES) {
    if (!Array.isArray(collections[mod])) continue;
    ensureSpace(8);
    pdf.setDrawColor(241, 245, 249);
    pdf.line(margin, y + 7.5, pageW - margin, y + 7.5);
    pdf.setTextColor(15, 23, 42);
    pdf.text(BACKUP_MODULE_LABELS[mod], margin + 4, y + 5.2);
    pdf.setTextColor(100, 116, 139);
    pdf.text(mod, margin + 84, y + 5.2);
    pdf.setTextColor(15, 23, 42);
    pdf.setFont('helvetica', 'bold');
    pdf.text(String(collections[mod].length), pageW - margin - 4, y + 5.2, { align: 'right' });
    pdf.setFont('helvetica', 'normal');
    y += 7.5;
  }

  // Branch Breakdown
  const exportedBranches = Array.isArray(collections.branches)
    ? (collections.branches as { id?: string; name?: string; city?: string; branchCode?: string }[])
    : [];
  if (exportedBranches.length > 0) {
    y += 10;
    ensureSpace(22);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(15, 23, 42);
    pdf.text('Included Branches', margin, y);
    y += 6;
    const exportedOrders = Array.isArray(collections.orders)
      ? (collections.orders as { branchId?: string }[])
      : [];
    const exportedTables = Array.isArray(collections.tables)
      ? (collections.tables as { branchId?: string }[])
      : [];

    pdf.setFontSize(9);
    for (const br of exportedBranches) {
      ensureSpace(7);
      const tCount = exportedTables.filter((t) => t.branchId === br.id).length;
      const oCount = exportedOrders.filter((o) => o.branchId === br.id).length;
      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(15, 23, 42);
      pdf.text(`${br.name || br.id || 'Branch'} (${br.branchCode || br.city || '—'})`, margin + 2, y);
      pdf.setFont('helvetica', 'normal');
      pdf.setTextColor(71, 85, 105);
      pdf.text(`${tCount} tables  ·  ${oCount} orders`, pageW - margin - 2, y, { align: 'right' });
      y += 6.2;
    }
  }

  // Role Template Summary
  if (rbac && Array.isArray(rbac.roles) && rbac.roles.length > 0) {
    y += 8;
    ensureSpace(20);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(15, 23, 42);
    pdf.text('Role Templates & Permissions', margin, y);
    y += 6;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(51, 65, 85);
    const names = rbac.roles.map((r) => r.name || r.slug || 'Role').join(', ');
    const lines = pdf.splitTextToSize(
      `Included ${roleCount} role template(s) with ${permCount} permission assignment(s): ${names}.`,
      pageW - margin * 2,
    ) as string[];
    pdf.text(lines, margin + 2, y);
    y += lines.length * 5 + 4;
  }

  // Security Notice Footer
  y += 6;
  ensureSpace(18);
  pdf.setDrawColor(226, 232, 240);
  pdf.setFillColor(248, 250, 252);
  pdf.roundedRect(margin, y, pageW - margin * 2, 16, 2, 2, 'FD');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(15, 23, 42);
  pdf.text('Security & Privacy Note', margin + 4, y + 6);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(71, 85, 105);
  pdf.text(
    'Password hashes, login credentials, and active session tokens are permanently excluded from all portable backup exports.',
    margin + 4,
    y + 11.5,
  );

  // Page footer
  pdf.setFontSize(7.5);
  pdf.setTextColor(148, 163, 184);
  pdf.text(`${restaurant.name} · Local Backup Summary`, margin, pageH - 8);

  const dateSlug = new Date().toISOString().slice(0, 10);
  pdf.save(`${restaurant.slug || 'dineflow'}-backup-summary-${dateSlug}.pdf`);
}
