import React from 'react';
import { Download, MessageCircle, Printer, X } from 'lucide-react';
import { formatDate, money } from '../lib/format';
import { downloadInvoicePdf, openPrintableInvoice } from '../lib/pdf';

export default function InvoiceModal({ sale, customer, business, onClose, onWhatsApp, onNotice }) {
  if (!sale) return null;
  const invNo = sale.invoice_number || sale.id.slice(0, 8).toUpperCase();
  const items = sale.items || sale.sale_items || [];
  const subtotal = Number(sale.subtotal ?? Number(sale.total) + Number(sale.discount || 0));

  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="modal wide invoice-modal">
        <div className="modalhead">
          <div>
            <h3>Invoice #{invNo}</h3>
            <p>
              {formatDate(sale.created_at)} · {(sale.payment_method || 'cash').toUpperCase()}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="invoice-preview-box">
          <div className="invoice-shop-head">
            <div>
              <strong>{(business?.name || 'JAGDAMBA GARMENTS').toUpperCase()}</strong>
              {business?.address && <small>{business.address}</small>}
              {business?.phone && <small>Ph: {business.phone}</small>}
              {business?.gstin && <small>GSTIN: {business.gstin}</small>}
            </div>
            <div className="invoice-cust-meta">
              <span>Bill To:</span>
              <b>{customer?.name || sale.customer_name || 'Customer'}</b>
              <small>{customer?.phone || 'No phone'}</small>
            </div>
          </div>

          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Qty</th>
                  <th>Rate</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => (
                  <tr key={it.id || idx}>
                    <td>{it.item_name}</td>
                    <td>{it.quantity}</td>
                    <td>{money(it.rate)}</td>
                    <td>{money(it.line_total ?? Number(it.quantity) * Number(it.rate))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="invoice-totals-box">
            <div>
              <span>Subtotal</span>
              <b>{money(subtotal)}</b>
            </div>
            {Number(sale.discount || 0) > 0 && (
              <div>
                <span>Discount</span>
                <b className="paid">- {money(sale.discount)}</b>
              </div>
            )}
            {Number(sale.tax_amount || 0) > 0 && (
              <div>
                <span>Tax ({sale.tax_rate || 0}%)</span>
                <b>{money(sale.tax_amount)}</b>
              </div>
            )}
            <div className="grand">
              <span>Grand Total</span>
              <strong>{money(sale.total)}</strong>
            </div>
            <div>
              <span>Paid</span>
              <b className="paid">{money(sale.paid_amount)}</b>
            </div>
            <div>
              <span>Balance Due</span>
              <b className={Number(sale.balance) > 0 ? 'due' : 'paid'}>{money(sale.balance)}</b>
            </div>
          </div>
        </div>

        <div className="detail-actions" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="primary"
            onClick={async () => {
              try {
                await downloadInvoicePdf(sale, customer, business);
                onNotice?.(`PDF ready: ${invNo}`);
              } catch (err) {
                onNotice?.('PDF error: ' + (err?.message || 'Could not generate PDF'));
              }
            }}
          >
            <Download size={16} /> Download PDF
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const ok = openPrintableInvoice(sale, customer, business);
              if (!ok) onNotice?.('Pop-up blocked — use Download PDF instead.');
            }}
          >
            <Printer size={16} /> Print
          </button>
          {onWhatsApp && (
            <button type="button" className="secondary" onClick={() => onWhatsApp(sale, customer)}>
              <MessageCircle size={16} /> Share on WhatsApp
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
