import React, { useMemo, useState } from 'react';
import { AlertTriangle, Edit3, Package, Plus, Search, X } from 'lucide-react';
import { supabase } from '../supabase';
import { money } from '../lib/format';

export default function InventoryView({ inventory, businessId, userId, defaultThreshold = 5, onRefresh, onNotice }) {
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: '',
    category: 'Jeans',
    size: '',
    color: '',
    sku: '',
    purchase_price: '',
    selling_price: '',
    quantity: '',
    low_stock_threshold: String(defaultThreshold),
  });

  const lowStockCount = useMemo(
    () => inventory.filter((i) => Number(i.quantity) <= Number(i.low_stock_threshold)).length,
    [inventory],
  );

  const filtered = useMemo(() => {
    return inventory.filter((i) => {
      if (onlyLow && Number(i.quantity) > Number(i.low_stock_threshold)) return false;
      const hay = `${i.name} ${i.category} ${i.color} ${i.size} ${i.sku}`.toLowerCase();
      return hay.includes(q.toLowerCase());
    });
  }, [inventory, q, onlyLow]);

  function openAdd() {
    setEditing(null);
    setForm({
      name: '',
      category: 'Jeans',
      size: '',
      color: '',
      sku: '',
      purchase_price: '',
      selling_price: '',
      quantity: '0',
      low_stock_threshold: String(defaultThreshold),
    });
    setModalOpen(true);
  }

  function openEdit(item) {
    setEditing(item);
    setForm({
      name: item.name,
      category: item.category || 'General',
      size: item.size || '',
      color: item.color || '',
      sku: item.sku || '',
      purchase_price: String(item.purchase_price ?? 0),
      selling_price: String(item.selling_price ?? 0),
      quantity: String(item.quantity ?? 0),
      low_stock_threshold: String(item.low_stock_threshold ?? defaultThreshold),
    });
    setModalOpen(true);
  }

  async function saveItem(e) {
    e.preventDefault();
    if (!form.name.trim()) return onNotice('Enter product name');
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        category: form.category.trim() || 'General',
        size: form.size.trim(),
        color: form.color.trim(),
        sku: form.sku.trim(),
        purchase_price: Math.max(0, Number(form.purchase_price || 0)),
        selling_price: Math.max(0, Number(form.selling_price || 0)),
        quantity: Math.max(0, Math.trunc(Number(form.quantity || 0))),
        low_stock_threshold: Math.max(0, Math.trunc(Number(form.low_stock_threshold || 5))),
        updated_at: new Date().toISOString(),
      };

      if (editing) {
        const diff = payload.quantity - Number(editing.quantity || 0);
        const { error } = await supabase.from('inventory').update(payload).eq('id', editing.id);
        if (error) throw error;
        if (diff !== 0) {
          await supabase.from('stock_movements').insert({
            business_id: businessId,
            inventory_id: editing.id,
            change_qty: diff,
            reason: diff > 0 ? 'restock' : 'adjustment',
            note: 'Manual inventory edit',
            created_by: userId,
          });
        }
        onNotice('Inventory item updated');
      } else {
        const { data, error } = await supabase
          .from('inventory')
          .insert({ ...payload, business_id: businessId })
          .select()
          .single();
        if (error) throw error;
        if (payload.quantity > 0) {
          await supabase.from('stock_movements').insert({
            business_id: businessId,
            inventory_id: data.id,
            change_qty: payload.quantity,
            reason: 'initial',
            note: 'Initial stock added',
            created_by: userId,
          });
        }
        onNotice('Inventory item added');
      }

      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onNotice('Inventory save error: ' + err.message);
    } finally {
      setSaving(false);
    }
  }

  async function quickRestock(item, delta) {
    const nextQty = Number(item.quantity) + delta;
    if (nextQty < 0) return onNotice('Stock cannot go below 0');
    try {
      const { error } = await supabase
        .from('inventory')
        .update({ quantity: nextQty, updated_at: new Date().toISOString() })
        .eq('id', item.id);
      if (error) throw error;
      await supabase.from('stock_movements').insert({
        business_id: businessId,
        inventory_id: item.id,
        change_qty: delta,
        reason: delta > 0 ? 'restock' : 'adjustment',
        note: 'Quick stock button',
        created_by: userId,
      });
      await onRefresh();
      onNotice(`${item.name} stock: ${nextQty} pcs`);
    } catch (err) {
      onNotice('Stock update error: ' + err.message);
    }
  }

  return (
    <section className="panel">
      <div className="panelhead">
        <div>
          <h3>Garments Inventory &amp; Stock Alerts</h3>
          <p>
            {inventory.length} products ·{' '}
            <span className={lowStockCount > 0 ? 'due' : 'paid'}>
              {lowStockCount} low stock alert{lowStockCount === 1 ? '' : 's'}
            </span>
          </p>
        </div>
        <div className="head-actions-inline">
          <button
            type="button"
            className={onlyLow ? 'primary' : 'secondary'}
            onClick={() => setOnlyLow((v) => !v)}
          >
            <AlertTriangle size={15} /> Low Stock ({lowStockCount})
          </button>
          <button type="button" className="primary" onClick={openAdd}>
            <Plus size={16} /> Add Item
          </button>
        </div>
      </div>

      <div className="search">
        <Search size={17} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search product, category, color or size"
        />
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Category / Details</th>
              <th>Purchase</th>
              <th>Selling</th>
              <th>Available Stock</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((it) => {
              const isLow = Number(it.quantity) <= Number(it.low_stock_threshold);
              return (
                <tr key={it.id}>
                  <td>
                    <b>{it.name}</b>
                    {it.sku && <small>SKU: {it.sku}</small>}
                  </td>
                  <td>
                    {it.category}
                    {(it.color || it.size) && (
                      <small>{[it.color, it.size].filter(Boolean).join(' · ')}</small>
                    )}
                  </td>
                  <td>{money(it.purchase_price)}</td>
                  <td>
                    <b>{money(it.selling_price)}</b>
                  </td>
                  <td>
                    <span className={isLow ? 'stock-badge low' : 'stock-badge ok'}>
                      {it.quantity} pcs {isLow ? '· Low' : ''}
                    </span>
                  </td>
                  <td>
                    <div className="row-btns">
                      <button type="button" className="secondary small-btn" onClick={() => quickRestock(it, 1)}>
                        +1
                      </button>
                      <button type="button" className="secondary small-btn" onClick={() => quickRestock(it, 5)}>
                        +5
                      </button>
                      <button type="button" className="secondary small-btn" onClick={() => openEdit(it)} title="Edit item">
                        <Edit3 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && (
          <div className="empty">
            <Package size={24} style={{ opacity: 0.45, marginBottom: 6 }} />
            <div>{inventory.length ? 'No matching products.' : 'No inventory items yet. Add your garments stock or use Jagdamba AI!'}</div>
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="overlay">
          <form className="modal wide" onSubmit={saveItem}>
            <div className="modalhead">
              <h3>{editing ? `Edit ${editing.name}` : 'Add Inventory Product'}</h3>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X size={20} />
              </button>
            </div>
            <div className="form-grid-2">
              <div>
                <label>Product Name *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Black Slim Jeans"
                />
              </div>
              <div>
                <label>Category</label>
                <input
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  placeholder="Jeans, Shirts, Kurtis…"
                />
              </div>
              <div>
                <label>Color</label>
                <input
                  value={form.color}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                  placeholder="Black, Blue, White"
                />
              </div>
              <div>
                <label>Size</label>
                <input
                  value={form.size}
                  onChange={(e) => setForm({ ...form, size: e.target.value })}
                  placeholder="M, L, XL, 32"
                />
              </div>
              <div>
                <label>Purchase Price (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.purchase_price}
                  onChange={(e) => setForm({ ...form, purchase_price: e.target.value })}
                  placeholder="0"
                />
              </div>
              <div>
                <label>Selling Price (₹) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.selling_price}
                  onChange={(e) => setForm({ ...form, selling_price: e.target.value })}
                  placeholder="0"
                />
              </div>
              <div>
                <label>Available Quantity *</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={form.quantity}
                  onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                />
              </div>
              <div>
                <label>Low Stock Alert At</label>
                <input
                  type="number"
                  min="0"
                  value={form.low_stock_threshold}
                  onChange={(e) => setForm({ ...form, low_stock_threshold: e.target.value })}
                />
              </div>
            </div>
            <button className="primary full" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Add to Inventory'}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
