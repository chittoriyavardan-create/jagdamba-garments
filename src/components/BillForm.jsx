import React from 'react';
import { Mic, Plus, Trash2 } from 'lucide-react';
import { emptyItem, money } from '../lib/format';

export default function BillForm({
  customers,
  inventory,
  bill,
  setBill,
  items,
  setItems,
  updateItem,
  subtotal,
  discount,
  taxRate,
  taxAmount,
  grandTotal,
  paidAmount,
  billDue,
  saveBill,
  billBusy,
  onVoiceItem,
}) {
  function selectInventoryForRow(index, invId) {
    const found = inventory.find((x) => x.id === invId);
    if (!found) {
      setItems((old) =>
        old.map((it, n) => (n === index ? { ...it, inventoryId: null, costPrice: null } : it)),
      );
      return;
    }
    setItems((old) =>
      old.map((it, n) =>
        n === index
          ? {
              ...it,
              name: `${found.name}${found.color ? ' (' + found.color + ')' : ''}`,
              rate: String(found.selling_price || 0),
              inventoryId: found.id,
              costPrice: Number(found.purchase_price || 0),
            }
          : it,
      ),
    );
  }

  return (
    <div className="bill-form">
      <div className="bill-customer-grid">
        <div>
          <label>Existing customer</label>
          <select
            value={bill.customerId}
            onChange={(e) => setBill({ ...bill, customerId: e.target.value, customerName: '', phone: '' })}
          >
            <option value="">-- New customer / walk-in --</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.phone ? ' · ' + c.phone : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label>New customer name</label>
          <input
            value={bill.customerName}
            disabled={!!bill.customerId}
            onChange={(e) => setBill({ ...bill, customerName: e.target.value })}
            placeholder="Customer name"
          />
        </div>
        <div>
          <label>Mobile number</label>
          <input
            value={bill.phone}
            disabled={!!bill.customerId}
            onChange={(e) => setBill({ ...bill, phone: e.target.value })}
            placeholder="10-digit mobile"
            inputMode="tel"
          />
        </div>
      </div>

      <div className="bill-items-head">
        <div>
          <h3>Items purchased</h3>
          <p>Pick from inventory or enter manually. Voice format: Shirt 2 800</p>
        </div>
        <button type="button" className="secondary" onClick={onVoiceItem}>
          <Mic size={16} /> Speak item
        </button>
      </div>

      <div className="bill-items">
        {items.map((it, i) => (
          <div className="bill-item-row" key={i}>
            <div>
              <label>Item / product</label>
              <div className="item-input-stack">
                {inventory.length > 0 && (
                  <select
                    value={it.inventoryId || ''}
                    onChange={(e) => selectInventoryForRow(i, e.target.value)}
                    aria-label="Pick from inventory"
                  >
                    <option value="">-- Custom / Manual Item --</option>
                    {inventory.map((inv) => (
                      <option key={inv.id} value={inv.id}>
                        {inv.name} ({inv.quantity} left · {money(inv.selling_price)})
                      </option>
                    ))}
                  </select>
                )}
                <input
                  value={it.name}
                  onChange={(e) => updateItem(i, 'name', e.target.value)}
                  placeholder="e.g. Shirt"
                />
              </div>
            </div>
            <div>
              <label>Qty</label>
              <input
                type="number"
                min="1"
                value={it.qty}
                onChange={(e) => updateItem(i, 'qty', e.target.value)}
              />
            </div>
            <div>
              <label>Rate (₹)</label>
              <input
                type="number"
                min="0"
                value={it.rate}
                onChange={(e) => updateItem(i, 'rate', e.target.value)}
                placeholder="0"
              />
            </div>
            <div className="line-total">
              <label>Amount</label>
              <b>{money((Number(it.qty) || 0) * (Number(it.rate) || 0))}</b>
            </div>
            <button
              type="button"
              className="remove-item"
              disabled={items.length === 1}
              onClick={() => setItems(items.filter((_, n) => n !== i))}
              aria-label="Remove item"
            >
              <Trash2 size={17} />
            </button>
          </div>
        ))}
      </div>

      <button type="button" className="textbtn add-line" onClick={() => setItems([...items, emptyItem()])}>
        <Plus size={16} /> Add another item
      </button>

      <div className="bill-bottom">
        <div className="bill-notes-stack">
          <div>
            <label>Payment method</label>
            <select
              value={bill.paymentMethod || 'cash'}
              onChange={(e) => setBill({ ...bill, paymentMethod: e.target.value })}
            >
              <option value="cash">Cash</option>
              <option value="upi">UPI / QR</option>
              <option value="card">Card</option>
              <option value="bank_transfer">Bank Transfer</option>
            </select>
          </div>
          <div>
            <label>Bill note (optional)</label>
            <input
              value={bill.note}
              onChange={(e) => setBill({ ...bill, note: e.target.value })}
              placeholder="e.g. delivery / reference"
            />
          </div>
        </div>

        <div className="bill-totals">
          <div>
            <span>Subtotal</span>
            <b>{money(subtotal)}</b>
          </div>
          <div>
            <label>Discount (₹)</label>
            <input
              type="number"
              min="0"
              value={bill.discount}
              onChange={(e) => setBill({ ...bill, discount: e.target.value })}
            />
          </div>
          <div>
            <label>Tax / GST (%)</label>
            <input
              type="number"
              min="0"
              max="100"
              step="0.5"
              value={bill.taxRate}
              onChange={(e) => setBill({ ...bill, taxRate: e.target.value })}
            />
          </div>
          {taxAmount > 0 && (
            <div>
              <span>Tax ({taxRate}%)</span>
              <b>{money(taxAmount)}</b>
            </div>
          )}
          <div className="grand">
            <span>Grand total</span>
            <strong>{money(grandTotal)}</strong>
          </div>
          <div>
            <label>Received now (₹)</label>
            <input
              type="number"
              min="0"
              max={grandTotal}
              value={bill.paid}
              onChange={(e) => setBill({ ...bill, paid: e.target.value })}
            />
          </div>
          <div className="due-line">
            <span>Remaining due</span>
            <strong>{money(billDue)}</strong>
          </div>
        </div>
      </div>

      <button type="button" className="primary full save-bill" onClick={saveBill} disabled={billBusy}>
        {billBusy ? 'Saving bill…' : 'Save bill & update customer ledger'}
      </button>
    </div>
  );
}
