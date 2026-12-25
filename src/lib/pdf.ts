import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { InvoiceRecord, OrderRecord, Restaurant, RestaurantTable } from '../types.ts';
import { formatMoney } from './format.ts';

export async function generateQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    width: 320,
    margin: 2,
    color: { dark: '#0F172A', light: '#FFFFFF' },
    errorCorrectionLevel: 'M',
  });
}

export function buildTableQrUrl(
  restaurantId: string,
  table: RestaurantTable,
  publicOrigin?: string,
): string {
  const cleanOrigin = (publicOrigin || `${window.location.origin}${window.location.pathname}`)
    .trim()
    .replace(/\/+$/, '');
  const params = new URLSearchParams({
    view: 'customer',
    r: restaurantId,
    t: table.id,
  });
  if (table.branchId) {
    params.set('b', table.branchId);
  }
  if (table.qrToken) {
    params.set('token', table.qrToken);
  }
  return `${cleanOrigin}/?${params.toString()}`;
}

export async function downloadSingleQrPng(
  restaurant: Restaurant,
  table: RestaurantTable,
  publicOrigin?: string,
) {
  const qrUrl = buildTableQrUrl(restaurant.restaurantId, table, publicOrigin);
  const dataUrl = await generateQrDataUrl(qrUrl);
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `${restaurant.slug}-${table.tableNumber.toLowerCase()}-qr.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function downloadAllQrsPdf(
  restaurant: Restaurant,
  tables: RestaurantTable[],
  publicOrigin?: string,
) {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const cols = 2;
  const rows = 3;
  const cardW = 86;
  const cardH = 82;
  const marginX = 14;
  const marginY = 16;
  const gapX = 10;
  const gapY = 8;

  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    const slot = i % (cols * rows);
    if (i > 0 && slot === 0) {
      pdf.addPage();
    }
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const x = marginX + col * (cardW + gapX);
    const y = marginY + row * (cardH + gapY);

    pdf.setDrawColor(226, 232, 240);
    pdf.setFillColor(255, 255, 255);
    pdf.roundedRect(x, y, cardW, cardH, 3, 3, 'FD');

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(15, 23, 42);
    pdf.text(restaurant.name, x + cardW / 2, y + 9, { align: 'center' });

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(`${table.section} · Seats ${table.capacity}`, x + cardW / 2, y + 14.5, { align: 'center' });

    const qrUrl = buildTableQrUrl(restaurant.restaurantId, table, publicOrigin);
    const dataUrl = await generateQrDataUrl(qrUrl);
    pdf.addImage(dataUrl, 'PNG', x + (cardW - 44) / 2, y + 18, 44, 44);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(13);
    pdf.setTextColor(234, 88, 12);
    pdf.text(`TABLE ${table.tableNumber}`, x + cardW / 2, y + 69, { align: 'center' });

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(71, 85, 105);
    pdf.text('Scan with Google Lens or phone camera to order', x + cardW / 2, y + 75, { align: 'center' });
  }

  pdf.save(`${restaurant.slug}-all-table-qrs.pdf`);
}

export function downloadInvoicePdf(
  restaurant: Restaurant,
  invoice: InvoiceRecord,
  order?: OrderRecord,
) {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [80, 190] });
  let y = 10;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.setTextColor(15, 23, 42);
  pdf.text(restaurant.name, 40, y, { align: 'center' });
  y += 4.5;

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  pdf.setTextColor(71, 85, 105);
  if (restaurant.address) {
    pdf.text(restaurant.address.slice(0, 44), 40, y, { align: 'center' });
    y += 3.8;
  }
  if (restaurant.gstin) {
    pdf.text(`Tax ID: ${restaurant.gstin}`, 40, y, { align: 'center' });
    y += 3.8;
  }
  pdf.text('TAX INVOICE', 40, y + 1, { align: 'center' });
  y += 5;

  pdf.setDrawColor(203, 213, 225);
  pdf.line(5, y, 75, y);
  y += 4.5;

  pdf.setFontSize(7.5);
  pdf.setTextColor(15, 23, 42);
  pdf.text(`Invoice: ${invoice.invoiceNumber}`, 5, y);
  pdf.text(`Table: ${invoice.tableNumber}`, 75, y, { align: 'right' });
  y += 3.8;
  pdf.text(`Guest: ${invoice.customerName || 'Walk-in Guest'}`, 5, y);
  pdf.text(new Date(invoice.issuedAtMs || Date.now()).toLocaleDateString(), 75, y, {
    align: 'right',
  });
  y += 4.2;

  pdf.line(5, y, 75, y);
  y += 4.5;

  pdf.setFont('helvetica', 'bold');
  pdf.text('Item', 5, y);
  pdf.text('Qty', 50, y, { align: 'center' });
  pdf.text('Amt', 75, y, { align: 'right' });
  y += 3.8;

  pdf.setFont('helvetica', 'normal');
  const items = order?.items ?? [];
  for (const item of items.slice(0, 18)) {
    const label = item.name.length > 24 ? `${item.name.slice(0, 22)}..` : item.name;
    pdf.text(label, 5, y);
    pdf.text(String(item.quantity), 50, y, { align: 'center' });
    pdf.text(formatMoney(item.unitPrice * item.quantity, restaurant.currency), 75, y, {
      align: 'right',
    });
    y += 4;
  }
  if (items.length === 0) {
    pdf.text('Dine-in order items', 5, y);
    pdf.text(formatMoney(invoice.subtotal, restaurant.currency), 75, y, { align: 'right' });
    y += 4;
  }

  y += 1.5;
  pdf.line(5, y, 75, y);
  y += 4.5;

  pdf.text('Subtotal', 5, y);
  pdf.text(formatMoney(invoice.subtotal, restaurant.currency), 75, y, { align: 'right' });
  y += 3.8;

  if (restaurant.currency === 'INR') {
    pdf.text(`CGST (${invoice.taxRate / 2}%)`, 5, y);
    pdf.text(formatMoney(invoice.cgstAmount, restaurant.currency), 75, y, { align: 'right' });
    y += 3.8;
    pdf.text(`SGST (${invoice.taxRate / 2}%)`, 5, y);
    pdf.text(formatMoney(invoice.sgstAmount, restaurant.currency), 75, y, { align: 'right' });
    y += 4.2;
  } else {
    pdf.text(`VAT (${invoice.taxRate}%)`, 5, y);
    pdf.text(formatMoney(invoice.cgstAmount + invoice.sgstAmount, restaurant.currency), 75, y, {
      align: 'right',
    });
    y += 4.2;
  }

  pdf.line(5, y, 75, y);
  y += 5;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.5);
  pdf.text('Grand Total', 5, y);
  pdf.text(formatMoney(invoice.totalAmount, restaurant.currency), 75, y, { align: 'right' });
  y += 5;

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  pdf.setTextColor(71, 85, 105);
  pdf.text(`Payment Status: ${invoice.paymentStatus.toUpperCase()}`, 40, y, { align: 'center' });
  y += 6;
  pdf.text('Thank you for dining with us!', 40, y, { align: 'center' });

  pdf.save(`${invoice.invoiceNumber}.pdf`);
}
