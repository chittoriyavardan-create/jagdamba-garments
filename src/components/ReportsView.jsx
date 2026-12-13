import React, { useMemo, useState } from 'react';
import { Download, Plus, TrendingUp, X } from 'lucide-react';
import { supabase } from '../supabase';
import { money, today } from '../lib/format';

export default function ReportsView({
  customers,
  sales,
  payments,
  expenses,
  balance,
  businessId,
  userId,
  onExportCsv,
  onRefresh,
  onNotice,
}) {
  const [expModal, setExpModal] = useState(false);
  const [expForm, setExpForm] = useState({ title: '', category: 'Shop Expense', amount: '', expense_date: today(), note: '' });
  const [savingExp, setSavingExp] = useState(false);

  const metrics = useMemo(() => {
    const tDate = today();
    const yDate = (() => {
      const d = new Date(Date.now() - 86400000);
      const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
      return ist.toISOString().slice(0, 10);
    })();
    const monthPrefix = tDate.slice(0, 7);

    const istDateOf = (iso) => {
      const d = new Date(iso);
      const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
      return ist.toISOString().slice(0, 10);
    };

    const calcProfit = (list) => {
      let cogs = 0;
      let costedRev = 0;
      let missingCostCount = 0;
      for (const s of list) {
        for (const it of s.items || []) {
          if (it.cost_price !== null && it.cost_price !== undefined) {
            cogs += Number(it.cost_price) * Number(it.quantity);
            costedRev += Number(it.line_total || Number(it.quantity) * Number(it.rate));
          } else {
            missingCostCount += 1;
          }
        }
      }
      return { grossProfit: costedRev - cogs, costedRev, missingCostCount };
    };

    const todaySalesList = sales.filter((s) => istDateOf(s.created_at) === tDate);
    const yestSalesList = sales.filter((s) => istDateOf(s.created_at) === yDate);
    const monthSalesList = sales.filter((s) => istDateOf(s.created_at).startsWith(monthPrefix));

    const todayPay = payments.filter((p) => p.paid_on === tDate).reduce((a, p) => a + Number(p.amount), 0);
    const monthPay = payments.filter((p) => p.paid_on.startsWith(monthPrefix)).reduce((a, p) => a + Number(p.amount), 0);

    const todayExp = expenses.filter((e) => e.expense_date === tDate).reduce((a, e) => a + Number(e.amount), 0);
    const monthExp = expenses.filter((e) => e.expense_date.startsWith(monthPrefix)).reduce((a, e) => a + Number(e.amount), 0);

    const tProfit = calcProfit(todaySalesList);
    const mProfit = calcProfit(monthSalesList);

    const topCustomers = [...customers]
      .map((c) => ({
        ...c,
        totalSales: sales.filter((s) => s.customer_id === c.id).reduce((a, s) => a + Number(s.total), 0),
        due: balance(c),
      }))
      .sort((a, b) => b.totalSales - a.totalSales)
      .slice(0, 10);

    const prodMap = new Map();
    for (const s of sales) {
      for (const it of s.items || []) {
        const key = String(it.item_name || '').trim().toLowerCase();
        const prev = prodMap.get(key) || { name: it.item_name, qty: 0, revenue: 0 };
        prev.qty += Number(it.quantity || 0);
        prev.revenue += Number(it.line_total || 0);
        prodMap.set(key, prev);
      }
    }
    const topProducts = [...prodMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 10);

    return {
      tDate,
      yDate,
      todaySales: todaySalesList.reduce((a, s) => a + Number(s.total), 0),
      todayBills: todaySalesList.length,
      yestSales: yestSalesList.reduce((a, s) => a + Number(s.total), 0),
      monthSales: monthSalesList.reduce((a, s) => a + Number(s.total), 0),
      monthBills: monthSalesList.length,
      todayPay,
      monthPay,
      todayExp,
      monthExp,
      todayGrossProfit: tProfit.grossProfit,
      todayNetProfit: tProfit.grossProfit - todayExp,
      todayMissingCost: tProfit.missingCostCount,
      monthGrossProfit: mProfit.grossProfit,
      monthNetProfit: mProfit.grossProfit - monthExp,
      monthMissingCost: mProfit.missingCostCount,
      totalPendingUdhaar: customers.reduce((a, c) => a + balance(c), 0),
      topCustomers,
      topProducts,
    };
  }, [customers, sales, payments, expenses, balance]);

  async function saveExpense(e) {
    e.preventDefault();
    const amount = Number(expForm.amount);
    if (!expForm.title.trim() || !amount || amount <= 0) return onNotice('Enter expense title and valid amount');
    setSavingExp(true);
    try {
      const { error } = await supabase.from('expenses').insert({
        business_id: businessId,
        title: expForm.title.trim(),
        category: expForm.category.trim() || 'Shop Expense',
        amount,
        expense_date: expForm.expense_date,
        note: expForm.note.trim(),
        created_by: userId,
      });
      if (error) throw error;
      setExpModal(false);
      setExpForm({ title: '', category: 'Shop Expense', amount: '', expense_date: today(), note: '' });
      await onRefresh();
      onNotice('Expense recorded');
    } catch (err) {
      onNotice('Expense save failed: ' + err.message);
    } finally {
      setSavingExp(false);
    }
  }

  return (
    <>
      <section className="stats stats-4">
        <article>
          <span>Today&apos;s Sales</span>
          <strong>{money(metrics.todaySales)}</strong>
          <small>
            {metrics.todayBills} bills · Yesterday: {money(metrics.yestSales)}
          </small>
        </article>
        <article>
          <span>Today&apos;s Collections</span>
          <strong className="paid">{money(metrics.todayPay)}</strong>
          <small>This month: {money(metrics.monthPay)}</small>
        </article>
        <article>
          <span>Total Pending Udhaar</span>
          <strong className="due">{money(metrics.totalPendingUdhaar)}</strong>
          <small>Across {customers.filter((c) => balance(c) > 0).length} customers</small>
        </article>
        <article>
          <span>This Month Net Profit</span>
          <strong className={metrics.monthNetProfit >= 0 ? 'paid' : 'due'}>{money(metrics.monthNetProfit)}</strong>
          <small>
            Gross {money(metrics.monthGrossProfit)} − Exp {money(metrics.monthExp)}
            {metrics.monthMissingCost > 0 ? ` (${metrics.monthMissingCost} items w/o cost)` : ''}
          </small>
        </article>
      </section>

      <div className="reports-grid">
        <section className="panel">
          <div className="panelhead">
            <div>
              <h3>Top Customers</h3>
              <p>Ranked by total billed sales</p>
            </div>
            <button type="button" className="secondary" onClick={onExportCsv}>
              <Download size={15} /> Export CSV
            </button>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Customer</th>
                  <th>Sales</th>
                  <th>Pending</th>
                </tr>
              </thead>
              <tbody>
                {metrics.topCustomers.map((c, idx) => (
                  <tr key={c.id}>
                    <td>{idx + 1}</td>
                    <td>
                      <b>{c.name}</b>
                      <small>{c.phone || '—'}</small>
                    </td>
                    <td>{money(c.totalSales)}</td>
                    <td className={c.due > 0 ? 'due' : 'paid'}>{money(c.due)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel">
          <div className="panelhead">
            <div>
              <h3>Top Selling Products</h3>
              <p>Most sold garments by quantity</p>
            </div>
            <TrendingUp size={18} color="#1f4e3d" />
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Product</th>
                  <th>Qty Sold</th>
                  <th>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {metrics.topProducts.map((p, idx) => (
                  <tr key={idx}>
                    <td>{idx + 1}</td>
                    <td>
                      <b>{p.name}</b>
                    </td>
                    <td>{p.qty}</td>
                    <td>{money(p.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!metrics.topProducts.length && <p className="empty">No product sales yet.</p>}
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Shop Expenses (Used for Net Profit)</h3>
            <p>Track rent, electricity, transport &amp; staff expenses</p>
          </div>
          <button type="button" className="primary" onClick={() => setExpModal(true)}>
            <Plus size={15} /> Add Expense
          </button>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Title</th>
                <th>Category</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((ex) => (
                <tr key={ex.id}>
                  <td>{ex.expense_date}</td>
                  <td>
                    <b>{ex.title}</b>
                  </td>
                  <td>{ex.category}</td>
                  <td className="due">{money(ex.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!expenses.length && <p className="empty">No shop expenses recorded yet.</p>}
        </div>
      </section>

      {expModal && (
        <div className="overlay">
          <form className="modal" onSubmit={saveExpense}>
            <div className="modalhead">
              <h3>Add Shop Expense</h3>
              <button type="button" onClick={() => setExpModal(false)}>
                <X size={20} />
              </button>
            </div>
            <label>Expense Title *</label>
            <input
              required
              value={expForm.title}
              onChange={(e) => setExpForm({ ...expForm, title: e.target.value })}
              placeholder="e.g. Shop Rent, Electricity Bill"
            />
            <label>Category</label>
            <input
              value={expForm.category}
              onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
            />
            <label>Amount (₹) *</label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={expForm.amount}
              onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
            />
            <label>Date</label>
            <input
              type="date"
              value={expForm.expense_date}
              onChange={(e) => setExpForm({ ...expForm, expense_date: e.target.value })}
            />
            <button className="primary full" disabled={savingExp}>
              {savingExp ? 'Saving…' : 'Save Expense'}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
