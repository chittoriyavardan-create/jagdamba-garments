import { jsPDF } from 'jspdf';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { formatDate, money, pdfMoney } from './format';

/**
 * Generates and downloads/shares a clean, mobile-friendly PDF invoice using jsPDF.
 * On Android APK (Capacitor), writes the PDF to cache and opens the native Android Share/Save sheet.
 */
export async function downloadInvoicePdf(sale, customer, business) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 42;
  let y = 46;

  doc.setFillColor(31, 78, 61);
  doc.rect(0, 0, pageWidth, 88, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.text((business?.name || 'JAGDAMBA GARMENTS').toUpperCase(), margin, 38);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  const subParts = [business?.address, business?.phone ? `Ph: ${business.phone}` : null, business?.gstin ? `GSTIN: ${business.gstin}` : null].filter(Boolean);
  doc.text(subParts.length ? subParts.join('  |  ') : 'Tax / Retail Customer Invoice', margin, 58);

  const invNo = sale.invoice_number || sale.id.slice(0, 8).toUpperCase();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('INVOICE', pageWidth - margin, 36, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`#${invNo}`, pageWidth - margin, 52, { align: 'right' });
  doc.text(`Date: ${formatDate(sale.created_at)}`, pageWidth - margin, 67, { align: 'right' });

  y = 114;
  doc.setTextColor(23, 32, 51);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('BILL TO:', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.text(customer?.name || sale.customer_name || 'Customer', margin, y + 17);
  doc.setFontSize(10);
  doc.setTextColor(90, 101, 122);
  doc.text(`Mobile: ${customer?.phone || '—'}`, margin, y + 33);
  doc.text(`Payment Mode: ${(sale.payment_method || 'cash').toUpperCase()}`, pageWidth - margin, y + 17, { align: 'right' });
  if (sale.note) {
    doc.text(`Note: ${String(sale.note).slice(0, 55)}`, pageWidth - margin, y + 33, { align: 'right' });
  }

  y += 58;

  doc.setFillColor(242, 245, 251);
  doc.rect(margin, y, pageWidth - margin * 2, 26, 'F');
  doc.setTextColor(31, 78, 61);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('#', margin + 10, y + 17);
  doc.text('ITEM DESCRIPTION', margin + 32, y + 17);
  doc.text('QTY', pageWidth - 220, y + 17, { align: 'right' });
  doc.text('RATE', pageWidth - 135, y + 17, { align: 'right' });
  doc.text('AMOUNT', pageWidth - margin - 10, y + 17, { align: 'right' });

  y += 34;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(30, 41, 59);

  const items = sale.items || sale.sale_items || [];
  items.forEach((it, idx) => {
    if (y > 720) {
      doc.addPage();
      y = 50;
    }
    const nameLines = doc.splitTextToSize(String(it.item_name || 'Item'), 230);
    doc.text(String(idx + 1), margin + 10, y + 10);
    doc.text(nameLines, margin + 32, y + 10);
    doc.text(String(it.quantity), pageWidth - 220, y + 10, { align: 'right' });
    doc.text(pdfMoney(it.rate), pageWidth - 135, y + 10, { align: 'right' });
    doc.text(pdfMoney(it.line_total ?? Number(it.quantity) * Number(it.rate)), pageWidth - margin - 10, y + 10, {
      align: 'right',
    });

    const rowH = Math.max(24, nameLines.length * 14 + 8);
    doc.setDrawColor(232, 236, 243);
    doc.line(margin, y + rowH - 4, pageWidth - margin, y + rowH - 4);
    y += rowH;
  });

  y += 16;
  const boxX = pageWidth - margin - 220;
  const addSummaryRow = (label, value, bold = false, color = [30, 41, 59]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 12 : 10.5);
    doc.setTextColor(color[0], color[1], color[2]);
    doc.text(label, boxX, y);
    doc.text(value, pageWidth - margin - 8, y, { align: 'right' });
    y += bold ? 22 : 18;
  };

  const subtotal = Number(sale.subtotal ?? Number(sale.total) + Number(sale.discount || 0));
  addSummaryRow('Subtotal', pdfMoney(subtotal));
  if (Number(sale.discount || 0) > 0) {
    addSummaryRow('Discount', '- ' + pdfMoney(sale.discount), false, [22, 131, 93]);
  }
  if (Number(sale.tax_amount || 0) > 0) {
    addSummaryRow(`Tax (${sale.tax_rate || 0}%)`, pdfMoney(sale.tax_amount));
  }
  doc.setDrawColor(31, 78, 61);
  doc.line(boxX, y - 8, pageWidth - margin, y - 8);
  addSummaryRow('Grand Total', pdfMoney(sale.total), true, [31, 78, 61]);
  addSummaryRow('Paid Amount', pdfMoney(sale.paid_amount), false, [22, 131, 93]);
  addSummaryRow('Balance Due', pdfMoney(sale.balance), true, Number(sale.balance) > 0 ? [180, 83, 9] : [22, 131, 93]);

  y += 30;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(120, 133, 155);
  doc.text(`Thank you for shopping with ${business?.name || 'Jagdamba Garments'}!`, pageWidth / 2, Math.min(y, 790), {
    align: 'center',
  });

  const safeName = (customer?.name || 'Customer').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const fileName = `${invNo}_${safeName}.pdf`;

  if (Capacitor.isNativePlatform()) {
    const dataUri = doc.output('datauristring');
    const base64 = dataUri.split(',')[1];
    const saved = await Filesystem.writeFile({
      path: fileName,
      data: base64,
      directory: Directory.Cache,
    });
    await Share.share({
      title: `Invoice #${invNo}`,
      text: `Jagdamba Garments Invoice #${invNo} for ${customer?.name || 'Customer'}`,
      url: saved.uri,
      dialogTitle: 'Save or Share Invoice PDF',
    });
    return;
  }

  doc.save(fileName);
}

export function openPrintableInvoice(sale, customer, business) {
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const items = sale.items || sale.sale_items || [];
  const rows = items
    .map(
      (it) =>
        `<tr><td>${esc(it.item_name)}</td><td>${it.quantity}</td><td>${money(it.rate)}</td><td>${money(it.line_total ?? it.quantity * it.rate)}</td></tr>`,
    )
    .join('');
  const invNo = sale.invoice_number || sale.id.slice(0, 8).toUpperCase();
  const html = `<!doctype html><html><head><title>${esc(invNo)} - ${esc(business?.name || 'Jagdamba Garments')}</title>
  <style>body{font:14px Arial,sans-serif;padding:28px;color:#161614;max-width:800px;margin:auto}header{display:flex;justify-content:space-between;border-bottom:2px solid #1f4e3d;padding-bottom:14px}h1{margin:0;color:#1f4e3d}small{color:#6f6d67}.meta{margin:18px 0;line-height:1.6}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{padding:10px;border-bottom:1px solid #ddd;text-align:left}th{background:#f5f4f0}.totals{margin:20px 0 0 auto;width:290px}.totals div{display:flex;justify-content:space-between;padding:6px 0}.grand{font-size:17px;font-weight:bold;border-top:2px solid #1f4e3d;padding-top:8px}.thanks{text-align:center;margin-top:36px;color:#6f6d67}</style>
  </head><body><header><div><h1>${esc((business?.name || 'JAGDAMBA GARMENTS').toUpperCase())}</h1><small>${esc(business?.address || 'Customer Invoice')}${business?.phone ? ' · ' + esc(business.phone) : ''}</small></div><div><b>Invoice #${esc(invNo)}</b><br>${esc(formatDate(sale.created_at))}</div></header>
  <div class="meta"><b>Customer:</b> ${esc(customer?.name || 'Customer')}<br><b>Mobile:</b> ${esc(customer?.phone || '—')}<br><b>Payment Mode:</b> ${esc((sale.payment_method || 'cash').toUpperCase())}</div>
  <table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="totals"><div><span>Subtotal</span><b>${money(sale.subtotal ?? Number(sale.total) + Number(sale.discount || 0))}</b></div>
  ${Number(sale.discount || 0) > 0 ? `<div><span>Discount</span><b>- ${money(sale.discount)}</b></div>` : ''}
  ${Number(sale.tax_amount || 0) > 0 ? `<div><span>Tax (${sale.tax_rate || 0}%)</span><b>${money(sale.tax_amount)}</b></div>` : ''}
  <div class="grand"><span>Total</span><b>${money(sale.total)}</b></div>
  <div><span>Received</span><b>${money(sale.paid_amount)}</b></div>
  <div><span>Balance due</span><b>${money(sale.balance)}</b></div></div>
  <p class="thanks">Thank you for shopping with ${esc(business?.name || 'Jagdamba Garments')}!</p>
  <script>window.onload=()=>window.print()</script></body></html>`;
  const w = window.open('', '_blank', 'width=850,height=700');
  if (!w) return false;
  w.document.write(html);
  w.document.close();
  return true;
}
