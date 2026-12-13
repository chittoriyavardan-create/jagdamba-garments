import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Calculator,
  Download,
  Edit3,
  History,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  Mic,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { cloudEnabled, supabase } from './supabase';
import {
  emptyItem,
  exportCsvRows,
  formatDate,
  makeIdempotencyKey,
  money,
  today,
} from './lib/format';
import { createVoiceTurnController } from './lib/voice';
import AuthScreen from './components/AuthScreen';
import BillForm from './components/BillForm';
import InventoryView from './components/InventoryView';
import ReportsView from './components/ReportsView';
import SettingsAndStaffView, { VoiceCalculatorView } from './components/SettingsAndStaffView';
import WhatsAppModal from './components/WhatsAppModal';
import InvoiceModal from './components/InvoiceModal';
import JagdambaAI from './components/JagdambaAI';

function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [business, setBusiness] = useState(null);
  const [loading, setLoading] = useState(true);
  const [customers, setCustomers] = useState([]);
  const [sales, setSales] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [staff, setStaff] = useState([]);

  const [tab, setTab] = useState('Dashboard');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState('');
  const [active, setActive] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiStatus, setAiStatus] = useState({ configured: false, provider: 'rule_fallback' });
  const [waConfigured, setWaConfigured] = useState(false);

  const [customerForm, setCustomerForm] = useState({ name: '', phone: '', opening: '', notes: '' });
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [payment, setPayment] = useState({ customerId: '', amount: '', date: today(), method: 'cash', note: '' });
  const [udhaarForm, setUdhaarForm] = useState({ customerId: '', amount: '', date: today(), note: '' });

  const [bill, setBill] = useState({
    customerId: '',
    customerName: '',
    phone: '',
    discount: '0',
    taxRate: '0',
    paid: '0',
    paymentMethod: 'cash',
    note: '',
  });
  const [items, setItems] = useState([emptyItem()]);
  const [billBusy, setBillBusy] = useState(false);
  const billIdemRef = useRef(makeIdempotencyKey('bill'));

  const [invoiceSale, setInvoiceSale] = useState(null);
  const [waDraft, setWaDraft] = useState(null);
  const noticeTimerRef = useRef(null);

  function flash(s) {
    setNotice(s);
    window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 5500);
  }

  useEffect(() => {
    if (!cloudEnabled) {
      setLoading(false);
      return;
    }
    supabase.auth
      .getSession()
      .then(({ data }) => setSession(data.session))
      .finally(() => setLoading(false));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session) {
      loadProfileAndData();
      checkBackendCapabilities();
    } else {
      setProfile(null);
      setBusiness(null);
      setCustomers([]);
      setSales([]);
      setInventory([]);
      setExpenses([]);
    }
  }, [session]);

  async function checkBackendCapabilities() {
    try {
      const { data } = await supabase.functions.invoke('jagdamba-ai', { body: { mode: 'status' } });
      if (data?.aiProvider) setAiStatus(data.aiProvider);
      if (typeof data?.whatsappConfigured === 'boolean') setWaConfigured(data.whatsappConfigured);
    } catch {
      // non-blocking
    }
  }

  async function loadProfileAndData() {
    if (!session) return;
    setBusy(true);
    try {
      const { data: p, error: pe } = await supabase
        .from('profiles')
        .select('id,business_id,full_name,role,email')
        .eq('id', session.user.id)
        .single();
      if (pe) throw pe;
      setProfile(p);

      const [bRes, cRes, sRes, iRes, eRes] = await Promise.all([
        supabase.from('businesses').select('*').eq('id', p.business_id).single(),
        supabase
          .from('customers')
          .select(
            'id,name,phone,opening_balance,notes,created_at,payments(id,amount,paid_on,payment_method,note,created_at),udhaar_adjustments(id,amount,entry_date,note,created_at)',
          )
          .order('created_at', { ascending: false }),
        supabase
          .from('sales')
          .select(
            'id,customer_id,invoice_number,subtotal,discount,tax_rate,tax_amount,total,paid_amount,balance,payment_method,note,sold_at,created_at,sale_items(id,item_name,quantity,rate,line_total,inventory_id,cost_price)',
          )
          .order('created_at', { ascending: false }),
        supabase.from('inventory').select('*').order('name', { ascending: true }),
        supabase.from('expenses').select('*').order('expense_date', { ascending: false }),
      ]);

      if (bRes.error) throw bRes.error;
      if (cRes.error) throw cRes.error;
      if (sRes.error) throw sRes.error;

      setBusiness(bRes.data);
      setBill((prev) => ({
        ...prev,
        taxRate: prev.taxRate === '0' ? String(bRes.data?.default_tax_rate ?? 0) : prev.taxRate,
      }));

      const mappedCustomers = (cRes.data || []).map((c) => ({
        ...c,
        opening: Number(c.opening_balance || 0),
        created: c.created_at?.slice(0, 10) || today(),
        payments: (c.payments || []).map((x) => ({
          ...x,
          amount: Number(x.amount),
          date: x.paid_on,
          method: x.payment_method || 'cash',
        })),
        udhaarAdjustments: (c.udhaar_adjustments || []).map((u) => ({
          ...u,
          amount: Number(u.amount),
          date: u.entry_date,
        })),
      }));
      setCustomers(mappedCustomers);

      if (active) {
        const refreshedActive = mappedCustomers.find((c) => c.id === active.id);
        if (refreshedActive) setActive(refreshedActive);
      }

      setSales(
        (sRes.data || []).map((s) => ({
          ...s,
          subtotal: Number(s.subtotal ?? Number(s.total) + Number(s.discount || 0)),
          total: Number(s.total),
          discount: Number(s.discount || 0),
          tax_rate: Number(s.tax_rate || 0),
          tax_amount: Number(s.tax_amount || 0),
          paid_amount: Number(s.paid_amount || 0),
          balance: Number(s.balance || 0),
          items: s.sale_items || [],
        })),
      );
      setInventory(iRes.data || []);
      setExpenses(eRes.data || []);

      if (p.role === 'owner') {
        await loadStaff();
      }
    } catch (e) {
      flash('Account/data loading error: ' + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadStaff() {
    const { data, error } = await supabase
      .from('profiles')
      .select('id,email,full_name,role,created_at')
      .order('created_at');
    if (error) flash(error.message);
    else setStaff(data || []);
  }

  const salesFor = (c) => sales.filter((s) => s.customer_id === c.id);
  const paidFor = (c) => (c.payments || []).reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const soldFor = (c) => salesFor(c).reduce((sum, s) => sum + Number(s.total || 0), 0);
  const udhaarAdjFor = (c) => (c.udhaarAdjustments || []).reduce((sum, u) => sum + Number(u.amount || 0), 0);
  const balance = (c) => Math.max(0, Number(c.opening || 0) + soldFor(c) + udhaarAdjFor(c) - paidFor(c));

  const totals = useMemo(
    () => ({
      due: customers.reduce((s, c) => s + balance(c), 0),
      received: customers.reduce((s, c) => s + paidFor(c), 0),
      sales: sales.reduce((s, x) => s + Number(x.total || 0), 0),
      lowStock: inventory.filter((i) => Number(i.quantity) <= Number(i.low_stock_threshold)).length,
    }),
    [customers, sales, inventory],
  );

  const allPayments = useMemo(
    () =>
      customers
        .flatMap((c) => (c.payments || []).map((p) => ({ ...p, customer: c.name, customerObj: c })))
        .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [customers],
  );

  const filtered = customers.filter((c) =>
    (c.name + ' ' + (c.phone || '')).toLowerCase().includes(q.toLowerCase()),
  );

  function openAddCustomer() {
    setEditingCustomer(null);
    setCustomerForm({ name: '', phone: '', opening: '', notes: '' });
    setModal('customer');
  }

  function openEditCustomer(c) {
    setEditingCustomer(c);
    setCustomerForm({
      name: c.name || '',
      phone: c.phone || '',
      opening: String(c.opening ?? 0),
      notes: c.notes || '',
    });
    setModal('customer');
  }

  async function saveCustomer(e) {
    e?.preventDefault();
    if (savingCustomer) return;
    if (!customerForm.name.trim()) return flash('Enter customer name');
    setSavingCustomer(true);
    try {
      if (editingCustomer) {
        const { error } = await supabase
          .from('customers')
          .update({
            name: customerForm.name.trim(),
            phone: customerForm.phone.trim(),
            notes: customerForm.notes.trim() || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', editingCustomer.id);
        if (error) throw error;
        flash('Customer updated');
      } else {
        const { error } = await supabase.from('customers').insert({
          business_id: profile.business_id,
          name: customerForm.name.trim(),
          phone: customerForm.phone.trim(),
          opening_balance: Math.max(0, Number(customerForm.opening || 0)),
          notes: customerForm.notes.trim() || null,
        });
        if (error) throw error;
        flash('Customer saved');
      }
      setModal('');
      setEditingCustomer(null);
      setCustomerForm({ name: '', phone: '', opening: '', notes: '' });
      await loadProfileAndData();
    } catch (err) {
      flash('Customer save error: ' + err.message);
    } finally {
      setSavingCustomer(false);
    }
  }

  async function addPayment(e) {
    e?.preventDefault();
    const targetId = active?.id || payment.customerId;
    const amount = Number(payment.amount);
    if (!targetId || !amount || amount <= 0) return flash('Select customer and enter a valid payment amount');
    try {
      const { data, error } = await supabase.rpc('record_payment_v2', {
        p_customer_id: targetId,
        p_amount: amount,
        p_paid_on: payment.date || today(),
        p_payment_method: payment.method || 'cash',
        p_note: payment.note || '',
        p_idempotency_key: makeIdempotencyKey('pay'),
        p_source: 'ui',
      });
      if (error) throw error;
      setModal(active ? 'detail' : '');
      setPayment({ customerId: '', amount: '', date: today(), method: 'cash', note: '' });
      await loadProfileAndData();
      flash(data?.duplicate ? 'Duplicate payment prevented' : 'Payment recorded');
    } catch (err) {
      flash('Payment error: ' + err.message);
    }
  }

  async function addUdhaar(e) {
    e?.preventDefault();
    const targetId = active?.id || udhaarForm.customerId;
    const amount = Number(udhaarForm.amount);
    if (!targetId || !amount || amount <= 0) return flash('Enter a valid udhaar amount');
    try {
      const { data, error } = await supabase.rpc('add_udhaar_v2', {
        p_customer_id: targetId,
        p_amount: amount,
        p_entry_date: udhaarForm.date || today(),
        p_note: udhaarForm.note || 'Manual udhaar entry',
        p_idempotency_key: makeIdempotencyKey('udhaar'),
        p_source: 'ui',
      });
      if (error) throw error;
      setModal(active ? 'detail' : '');
      setUdhaarForm({ customerId: '', amount: '', date: today(), note: '' });
      await loadProfileAndData();
      flash(data?.duplicate ? 'Duplicate udhaar entry prevented' : 'Udhaar entry recorded');
    } catch (err) {
      flash('Udhaar error: ' + err.message);
    }
  }

  function updateItem(i, key, value) {
    setItems((old) => old.map((it, n) => (n === i ? { ...it, [key]: value } : it)));
  }

  const subtotal = items
    .filter((it) => it.name.trim() && it.qty !== '' && it.rate !== '')
    .reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.rate) || 0), 0);
  const discount = Math.min(subtotal, Math.max(0, Number(bill.discount) || 0));
  const taxable = Math.max(0, subtotal - discount);
  const taxRate = Math.max(0, Number(bill.taxRate) || 0);
  const taxAmount = Number(((taxable * taxRate) / 100).toFixed(2));
  const grandTotal = Number((taxable + taxAmount).toFixed(2));
  const paidAmount = Math.min(grandTotal, Math.max(0, Number(bill.paid) || 0));
  const billDue = Number((grandTotal - paidAmount).toFixed(2));

  async function saveBill() {
    if (billBusy) return;
    let customerId = bill.customerId;
    if (!customerId) {
      if (!bill.customerName.trim()) return flash('Select an existing customer or enter a customer name');
      const { data, error } = await supabase
        .from('customers')
        .insert({
          business_id: profile.business_id,
          name: bill.customerName.trim(),
          phone: bill.phone.trim(),
          opening_balance: 0,
        })
        .select('id,name,phone,opening_balance,created_at')
        .single();
      if (error) return flash('Customer could not be created: ' + error.message);
      customerId = data.id;
    }

    const validItems = items
      .filter((it) => it.name.trim() && it.qty !== '' && it.rate !== '' && Number(it.qty) > 0 && Number(it.rate) >= 0)
      .map((it) => ({
        item_name: it.name.trim(),
        quantity: Number(it.qty),
        rate: Number(it.rate),
        inventory_id: it.inventoryId || null,
        cost_price: it.costPrice ?? null,
      }));
    if (!validItems.length) return flash('Add at least one item with quantity and rate');
    if (grandTotal <= 0) return flash('Bill total must be greater than zero');

    setBillBusy(true);
    try {
      const { data, error } = await supabase.rpc('create_sale_v2', {
        p_customer_id: customerId,
        p_items: validItems,
        p_discount: discount,
        p_tax_rate: taxRate,
        p_paid: paidAmount,
        p_payment_method: bill.paymentMethod || 'cash',
        p_note: bill.note.trim(),
        p_idempotency_key: billIdemRef.current,
        p_source: 'ui',
      });
      if (error) throw error;

      flash(`Bill ${data?.invoice_number || ''} saved successfully.`);
      billIdemRef.current = makeIdempotencyKey('bill');
      setBill({
        customerId: '',
        customerName: '',
        phone: '',
        discount: '0',
        taxRate: String(business?.default_tax_rate ?? 0),
        paid: '0',
        paymentMethod: 'cash',
        note: '',
      });
      setItems([emptyItem()]);
      setTab('Sales');
      await loadProfileAndData();
    } catch (e) {
      flash('Bill save failed: ' + e.message);
    } finally {
      setBillBusy(false);
    }
  }

  function startQuickVoice(kind = 'search') {
    const ctrl = createVoiceTurnController({
      lang: 'hi-IN',
      silenceMs: 1400,
      onTurnComplete: (spoken) => {
        if (kind === 'search') {
          setQ(spoken);
          flash('Voice search: ' + spoken);
        } else if (kind === 'item') {
          const m = spoken.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
          if (m) {
            setItems((old) => {
              const next = [...old];
              const last = next[next.length - 1];
              const itemObj = { name: m[1], qty: m[2], rate: m[3], inventoryId: null, costPrice: null };
              if (last && !last.name.trim() && !last.rate) next[next.length - 1] = itemObj;
              else next.push(itemObj);
              return next;
            });
            flash('Voice item added: ' + m[1]);
          } else {
            flash('Bolo: item name, quantity, rate. Example: Shirt 2 800');
          }
        }
      },
      onError: (msg) => flash(msg),
    });
    ctrl.start('hi-IN');
  }

  function exportCustomersCsv() {
    exportCsvRows(
      'jagdamba-garments-customers.csv',
      ['Customer', 'Phone', 'Opening Due', 'Sales', 'Udhaar Added', 'Paid', 'Balance'],
      customers.map((c) => [c.name, c.phone, c.opening, soldFor(c), udhaarAdjFor(c), paidFor(c), balance(c)]),
    );
  }

  function openWhatsAppReminder(c) {
    const due = balance(c);
    setWaDraft({
      customerId: c.id,
      customerName: c.name,
      phone: c.phone || '',
      dueAmount: due,
      messageType: 'reminder',
      message: `Namaste ${c.name},\n\n${business?.name || 'Jagdamba Garments'} ki taraf se reminder:\nYour pending balance is ${money(due)}.\nIf already paid, please ignore this message.\nThank you!`,
    });
  }

  function openWhatsAppInvoice(sale, c) {
    const cust = c || customers.find((x) => x.id === sale.customer_id);
    const invNo = sale.invoice_number || sale.id.slice(0, 8).toUpperCase();
    const itemsStr = (sale.items || []).map((i) => `${i.item_name} x${i.quantity}`).join(', ');
    setWaDraft({
      customerId: cust?.id || sale.customer_id,
      customerName: cust?.name || 'Customer',
      phone: cust?.phone || '',
      dueAmount: sale.balance,
      messageType: 'invoice',
      message: `Namaste ${cust?.name || 'Customer'},\n\n${business?.name || 'Jagdamba Garments'} Invoice #${invNo}:\nItems: ${itemsStr}\nTotal: ${money(sale.total)}\nPaid: ${money(sale.paid_amount)}\nBalance Due: ${money(sale.balance)}\n\nThank you for shopping with us!`,
    });
  }

  function openNewBill() {
    billIdemRef.current = makeIdempotencyKey('bill');
    setBill({
      customerId: '',
      customerName: '',
      phone: '',
      discount: '0',
      taxRate: String(business?.default_tax_rate ?? 0),
      paid: '0',
      paymentMethod: 'cash',
      note: '',
    });
    setItems([emptyItem()]);
    setTab('Billing');
  }

  function openCustomerById(customerId) {
    const found = customers.find((c) => c.id === customerId);
    if (found) {
      setActive(found);
      setModal('detail');
    }
  }

  if (!cloudEnabled) {
    return (
      <div className="mono-authpage">
        <div className="authcard">
          <h1>Service configuration needed</h1>
          <p className="muted">Application configuration is incomplete. Please contact your administrator.</p>
        </div>
      </div>
    );
  }
  if (loading) return <div className="mono-authpage">Loading your shop…</div>;
  if (!session) return <AuthScreen />;
  if (!profile) {
    return (
      <div className="mono-authpage">
        <div className="authcard">
          <h2>Preparing your shop account…</h2>
          <p className="muted">Please wait a moment or tap Retry.</p>
          <button className="secondary" onClick={loadProfileAndData}>
            <RefreshCw size={16} /> Retry
          </button>
          <button className="linkbtn" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const navItems = [
    ['Dashboard', LayoutDashboard],
    ['Jagdamba AI', Sparkles],
    ['Billing', Receipt],
    ['Sales', History],
    ['Customers', Users],
    ['Inventory', Package],
    ['Payments', IndianRupee],
    ['Reports', BarChart3],
    ['Voice Calculator', Calculator],
    ['Settings', Settings],
  ];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="logo">JG</div>
          <div>
            <b>Jagdamba</b>
            <small>GARMENTS</small>
          </div>
        </div>
        <nav>
          {navItems.map(([n, Icon]) => (
            <button
              className={tab === n ? 'active' : ''}
              onClick={() => setTab(n)}
              key={n}
            >
              <Icon size={18} />
              <span>{n}</span>
            </button>
          ))}
        </nav>
        <div className="sidebottom">
          <small>
            {profile.role.toUpperCase()} · {profile.email || session.user.email}
          </small>
          <button className="signout" onClick={() => supabase.auth.signOut()}>
            <LogOut size={15} /> Sign out
          </button>
        </div>
      </aside>

      <main>
        <header className="top-header">
          <div className="top-title-group">
            <div className="mobile-logo">JG</div>
            <div>
              <span className="eyebrow">
                {(business?.name || 'JAGDAMBA GARMENTS').toUpperCase()} · {profile.role.toUpperCase()}
              </span>
              <h1>{tab}</h1>
            </div>
          </div>
          <div className="head-actions">
            <button
              className="iconbtn"
              title="Open Jagdamba AI Voice"
              onClick={() => (tab === 'Jagdamba AI' ? null : setAiDrawerOpen(true))}
            >
              <Mic size={18} />
            </button>
            <button className="secondary" onClick={loadProfileAndData} disabled={busy} title="Refresh data">
              <RefreshCw size={15} className={busy ? 'spin' : ''} />
              <span className="hide-xs">{busy ? 'Refreshing' : 'Refresh'}</span>
            </button>
            <button className="primary" onClick={openNewBill}>
              <Plus size={16} /> <span>New bill</span>
            </button>
          </div>
        </header>

        {notice && <div className="toast">{notice}</div>}

        {tab === 'Dashboard' && (
          <>
            <section className="welcome">
              <div>
                <span>SMART GARMENTS MANAGEMENT</span>
                <h2>Bolkar apni poori dukaan manage karein.</h2>
                <p>Voice billing, customer udhaar ledger, inventory alerts &amp; PDF invoices.</p>
                <div className="welcome-cta-row">
                  <button type="button" className="hero-btn" onClick={() => setAiDrawerOpen(true)}>
                    <Mic size={16} /> Speak to Jagdamba AI
                  </button>
                  <button type="button" className="hero-btn ghost" onClick={openAddCustomer}>
                    <UserPlus size={16} /> Add Customer
                  </button>
                </div>
              </div>
              <div className="welcome-icon">₹</div>
            </section>

            <section className="stats stats-4">
              <article>
                <span>Total outstanding</span>
                <strong className="due">{money(totals.due)}</strong>
                <small>Pending from all customers</small>
              </article>
              <article>
                <span>Total collected</span>
                <strong className="paid">{money(totals.received)}</strong>
                <small>Recorded payments</small>
              </article>
              <article>
                <span>Total sales</span>
                <strong>{money(totals.sales)}</strong>
                <small>Item-wise bills</small>
              </article>
              <article onClick={() => setTab('Inventory')} style={{ cursor: 'pointer' }}>
                <span>Low stock alerts</span>
                <strong className={totals.lowStock > 0 ? 'due' : 'paid'}>{totals.lowStock}</strong>
                <small>{inventory.length} inventory products</small>
              </article>
            </section>

            <section className="panel">
              <div className="panelhead">
                <div>
                  <h3>Recent customers</h3>
                  <p>Latest accounts and balances</p>
                </div>
                <div className="head-actions-inline">
                  <button className="secondary" onClick={openAddCustomer}>
                    <Plus size={15} /> Add Customer
                  </button>
                  <button className="textbtn" onClick={() => setTab('Customers')}>
                    View all →
                  </button>
                </div>
              </div>
              <CustomerTable
                list={customers.slice(0, 6)}
                balance={balance}
                open={(c) => {
                  setActive(c);
                  setModal('detail');
                }}
                whatsapp={openWhatsAppReminder}
              />
            </section>
          </>
        )}

        {tab === 'Jagdamba AI' && (
          <section className="ai-full-wrap">
            <JagdambaAI
              open={true}
              fullPage={true}
              business={business}
              customers={customers}
              onDataChanged={loadProfileAndData}
              onOpenCustomer={openCustomerById}
              onNotice={flash}
              aiStatus={aiStatus}
            />
          </section>
        )}

        {tab === 'Billing' && (
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Create customer bill</h3>
                <p>Enter each product, quantity and price to generate and save a bill.</p>
              </div>
            </div>
            <BillForm
              customers={customers}
              inventory={inventory}
              bill={bill}
              setBill={setBill}
              items={items}
              setItems={setItems}
              updateItem={updateItem}
              subtotal={subtotal}
              discount={discount}
              taxRate={taxRate}
              taxAmount={taxAmount}
              grandTotal={grandTotal}
              paidAmount={paidAmount}
              billDue={billDue}
              saveBill={saveBill}
              billBusy={billBusy}
              onVoiceItem={() => startQuickVoice('item')}
            />
          </section>
        )}

        {tab === 'Sales' && (
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Sales &amp; purchase history</h3>
                <p>Every saved bill with PDF download &amp; WhatsApp invoice share</p>
              </div>
              <button className="secondary" onClick={exportCustomersCsv}>
                <Download size={15} /> Customer CSV
              </button>
            </div>
            <SalesTable
              sales={sales}
              customers={customers}
              onOpenInvoice={(s) => setInvoiceSale(s)}
              onWhatsApp={openWhatsAppInvoice}
            />
          </section>
        )}

        {tab === 'Customers' && (
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Customer ledger</h3>
                <p>Search accounts, add customers, view purchases and send due reminders</p>
              </div>
              <div className="head-actions-inline">
                <button className="primary" onClick={openAddCustomer}>
                  <UserPlus size={15} /> Add Customer
                </button>
                <button className="secondary" onClick={exportCustomersCsv}>
                  <Download size={15} /> CSV
                </button>
              </div>
            </div>
            <div className="search">
              <Search size={17} />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search customer or phone"
              />
              <button type="button" onClick={() => startQuickVoice('search')} title="Voice search">
                <Mic size={17} />
              </button>
            </div>
            <CustomerTable
              list={filtered}
              balance={balance}
              open={(c) => {
                setActive(c);
                setModal('detail');
              }}
              whatsapp={openWhatsAppReminder}
            />
          </section>
        )}

        {tab === 'Inventory' && (
          <InventoryView
            inventory={inventory}
            businessId={profile.business_id}
            userId={session.user.id}
            defaultThreshold={business?.low_stock_threshold ?? 5}
            onRefresh={loadProfileAndData}
            onNotice={flash}
          />
        )}

        {tab === 'Payments' && (
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Payment history</h3>
                <p>All customer payments received</p>
              </div>
              <div className="head-actions-inline">
                <button
                  className="primary"
                  onClick={() => {
                    setActive(null);
                    setPayment({
                      customerId: customers[0]?.id || '',
                      amount: '',
                      date: today(),
                      method: 'cash',
                      note: '',
                    });
                    setModal('payment');
                  }}
                >
                  <Plus size={15} /> Record Payment
                </button>
                <button className="secondary" onClick={exportCustomersCsv}>
                  <Download size={15} /> CSV
                </button>
              </div>
            </div>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Date</th>
                    <th>Method</th>
                    <th>Note</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {allPayments.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <b>{p.customer}</b>
                      </td>
                      <td>{p.date}</td>
                      <td>
                        <span className="rolepill">{(p.method || 'cash').toUpperCase()}</span>
                      </td>
                      <td>{p.note || '—'}</td>
                      <td className="paid">{money(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!allPayments.length && <p className="empty">No payments recorded yet.</p>}
            </div>
          </section>
        )}

        {tab === 'Reports' && (
          <ReportsView
            customers={customers}
            sales={sales}
            payments={allPayments}
            expenses={expenses}
            balance={balance}
            businessId={profile.business_id}
            userId={session.user.id}
            onExportCsv={exportCustomersCsv}
            onRefresh={loadProfileAndData}
            onNotice={flash}
          />
        )}

        {tab === 'Voice Calculator' && <VoiceCalculatorView onNotice={flash} />}

        {tab === 'Settings' && (
          <SettingsAndStaffView
            business={business}
            profile={profile}
            staff={staff}
            onReloadStaff={loadStaff}
            onReloadAll={loadProfileAndData}
            onNotice={flash}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {[
          ['Dashboard', LayoutDashboard, 'Home'],
          ['Billing', Receipt, 'Bill'],
          ['Jagdamba AI', Sparkles, 'AI'],
          ['Customers', Users, 'Ledger'],
        ].map(([key, Icon, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'active' : ''}
            onClick={() => {
              setTab(key);
              setMobileMenuOpen(false);
            }}
          >
            <Icon size={19} />
            <span>{label}</span>
          </button>
        ))}
        <button
          type="button"
          className={mobileMenuOpen ? 'active' : ''}
          onClick={() => setMobileMenuOpen((v) => !v)}
        >
          <Menu size={19} />
          <span>More</span>
        </button>
      </nav>

      {mobileMenuOpen && (
        <div className="mobile-more-sheet" onClick={() => setMobileMenuOpen(false)}>
          <div className="mobile-more-card" onClick={(e) => e.stopPropagation()}>
            <div className="modalhead">
              <h3>Menu</h3>
              <button type="button" onClick={() => setMobileMenuOpen(false)}>
                <X size={20} />
              </button>
            </div>
            <div className="mobile-more-grid">
              {[
                ['Sales', History],
                ['Inventory', Package],
                ['Payments', IndianRupee],
                ['Reports', BarChart3],
                ['Voice Calculator', Calculator],
                ['Settings', Settings],
              ].map(([name, Icon]) => (
                <button
                  key={name}
                  type="button"
                  className={tab === name ? 'active' : ''}
                  onClick={() => {
                    setTab(name);
                    setMobileMenuOpen(false);
                  }}
                >
                  <Icon size={18} />
                  <span>{name}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary full"
              onClick={() => supabase.auth.signOut()}
            >
              <LogOut size={16} /> Sign out ({profile.email || session.user.email})
            </button>
          </div>
        </div>
      )}

      {/* Floating Jagdamba AI Voice Button & Drawer (accessible from every page) */}
      {tab !== 'Jagdamba AI' && (
        <JagdambaAI
          open={aiDrawerOpen}
          fullPage={false}
          onClose={() => setAiDrawerOpen(false)}
          onOpenDrawer={() => setAiDrawerOpen(true)}
          business={business}
          customers={customers}
          onDataChanged={loadProfileAndData}
          onOpenCustomer={openCustomerById}
          onNotice={flash}
          aiStatus={aiStatus}
        />
      )}

      {/* Add / Edit Customer Modal */}
      {modal === 'customer' && (
        <div className="overlay">
          <form className="modal" onSubmit={saveCustomer}>
            <div className="modalhead">
              <h3>{editingCustomer ? `Edit ${editingCustomer.name}` : 'Add customer'}</h3>
              <button type="button" onClick={() => setModal('')}>
                <X size={20} />
              </button>
            </div>
            <label>Customer name *</label>
            <input
              required
              value={customerForm.name}
              onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })}
              placeholder="Ramesh Kumar"
            />
            <label>Mobile number</label>
            <input
              value={customerForm.phone}
              onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })}
              placeholder="10-digit mobile number"
              inputMode="tel"
            />
            {!editingCustomer && (
              <>
                <label>Opening pending amount (₹)</label>
                <input
                  type="number"
                  min="0"
                  value={customerForm.opening}
                  onChange={(e) => setCustomerForm({ ...customerForm, opening: e.target.value })}
                  placeholder="0"
                />
              </>
            )}
            <label>Notes (optional)</label>
            <input
              value={customerForm.notes}
              onChange={(e) => setCustomerForm({ ...customerForm, notes: e.target.value })}
              placeholder="Address or preference"
            />
            <button className="primary full" disabled={savingCustomer}>
              {savingCustomer ? 'Saving…' : editingCustomer ? 'Save changes' : 'Save customer'}
            </button>
          </form>
        </div>
      )}

      {/* Customer Detail Modal */}
      {modal === 'detail' && active && (
        <div className="overlay">
          <div className="modal wide">
            <div className="modalhead">
              <div>
                <h3>{active.name}</h3>
                <p>{active.phone || 'No phone number'}</p>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" onClick={() => openEditCustomer(active)} title="Edit customer">
                  <Edit3 size={18} />
                </button>
                <button type="button" onClick={() => setModal('')} title="Close">
                  <X size={20} />
                </button>
              </div>
            </div>
            <div className="balancebox">
              <span>Current outstanding</span>
              <strong>{money(balance(active))}</strong>
            </div>
            <div className="detail-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setPayment({ customerId: active.id, amount: '', date: today(), method: 'cash', note: '' });
                  setModal('payment');
                }}
              >
                <Plus size={16} /> Record payment
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setUdhaarForm({ customerId: active.id, amount: '', date: today(), note: '' });
                  setModal('udhaar');
                }}
              >
                <Plus size={16} /> Add udhaar
              </button>
              <button type="button" className="secondary" onClick={() => openWhatsAppReminder(active)}>
                <MessageCircle size={16} /> WhatsApp
              </button>
            </div>

            <h4>Purchase history</h4>
            {salesFor(active).length ? (
              salesFor(active).map((s) => (
                <div className="sale-card" key={s.id}>
                  <div className="sale-card-head">
                    <b>
                      #{s.invoice_number || s.id.slice(0, 8)} · {formatDate(s.created_at)}
                    </b>
                    <strong>{money(s.total)}</strong>
                  </div>
                  {s.items.map((it) => (
                    <div className="item-history" key={it.id}>
                      <span>
                        {it.item_name} × {it.quantity}
                      </span>
                      <span>{money(it.line_total)}</span>
                    </div>
                  ))}
                  <div className="sale-card-foot">
                    <small>
                      Paid {money(s.paid_amount)} · Due {money(s.balance)}
                    </small>
                    <button type="button" className="textbtn" onClick={() => setInvoiceSale(s)}>
                      Invoice / PDF
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <p className="empty">No purchase history yet.</p>
            )}

            {active.udhaarAdjustments?.length > 0 && (
              <>
                <h4>Manual udhaar entries</h4>
                {active.udhaarAdjustments.map((u) => (
                  <div className="paymentrow" key={u.id}>
                    <div>
                      <b className="due">{money(u.amount)}</b>
                      <small>
                        {u.date} · {u.note || 'Udhaar'}
                      </small>
                    </div>
                    <span className="due">Udhaar</span>
                  </div>
                ))}
              </>
            )}

            <h4>Payment history</h4>
            {active.payments.length ? (
              active.payments.map((p) => (
                <div className="paymentrow" key={p.id}>
                  <div>
                    <b>{money(p.amount)}</b>
                    <small>
                      {p.date} · {(p.method || 'cash').toUpperCase()} · {p.note || 'Payment'}
                    </small>
                  </div>
                  <span className="paid">Received</span>
                </div>
              ))
            ) : (
              <p className="empty">No payments yet.</p>
            )}
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {modal === 'payment' && (
        <div className="overlay">
          <form className="modal" onSubmit={addPayment}>
            <div className="modalhead">
              <h3>Record payment</h3>
              <button type="button" onClick={() => setModal(active ? 'detail' : '')}>
                <X size={20} />
              </button>
            </div>
            {active ? (
              <p className="muted">
                Customer: <b>{active.name}</b> · Due: <b>{money(balance(active))}</b>
              </p>
            ) : (
              <>
                <label>Customer *</label>
                <select
                  required
                  value={payment.customerId}
                  onChange={(e) => setPayment({ ...payment, customerId: e.target.value })}
                >
                  <option value="">Select customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (Due: {money(balance(c))})
                    </option>
                  ))}
                </select>
              </>
            )}
            <label>Amount received (₹) *</label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={payment.amount}
              onChange={(e) => setPayment({ ...payment, amount: e.target.value })}
            />
            <label>Payment method *</label>
            <select
              value={payment.method}
              onChange={(e) => setPayment({ ...payment, method: e.target.value })}
            >
              <option value="cash">Cash</option>
              <option value="upi">UPI / PhonePe / GPay</option>
              <option value="card">Card</option>
              <option value="bank_transfer">Bank Transfer</option>
            </select>
            <label>Payment date</label>
            <input
              type="date"
              value={payment.date}
              onChange={(e) => setPayment({ ...payment, date: e.target.value })}
            />
            <label>Note</label>
            <input
              value={payment.note}
              onChange={(e) => setPayment({ ...payment, note: e.target.value })}
              placeholder="Optional reference"
            />
            <button className="primary full">Save payment</button>
          </form>
        </div>
      )}

      {/* Add Udhaar Modal */}
      {modal === 'udhaar' && active && (
        <div className="overlay">
          <form className="modal" onSubmit={addUdhaar}>
            <div className="modalhead">
              <h3>Add udhaar entry</h3>
              <button type="button" onClick={() => setModal('detail')}>
                <X size={20} />
              </button>
            </div>
            <p className="muted">
              Customer: <b>{active.name}</b> · Current Due: <b>{money(balance(active))}</b>
            </p>
            <label>Udhaar amount (₹) *</label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={udhaarForm.amount}
              onChange={(e) => setUdhaarForm({ ...udhaarForm, amount: e.target.value })}
            />
            <label>Date</label>
            <input
              type="date"
              value={udhaarForm.date}
              onChange={(e) => setUdhaarForm({ ...udhaarForm, date: e.target.value })}
            />
            <label>Note</label>
            <input
              value={udhaarForm.note}
              onChange={(e) => setUdhaarForm({ ...udhaarForm, note: e.target.value })}
              placeholder="Reason for udhaar entry"
            />
            <button className="primary full">Save udhaar entry</button>
          </form>
        </div>
      )}

      {/* Invoice Preview / PDF Download Modal */}
      {invoiceSale && (
        <InvoiceModal
          sale={invoiceSale}
          customer={customers.find((c) => c.id === invoiceSale.customer_id)}
          business={business}
          onClose={() => setInvoiceSale(null)}
          onWhatsApp={(s, c) => {
            setInvoiceSale(null);
            openWhatsAppInvoice(s, c);
          }}
          onNotice={flash}
        />
      )}

      {/* WhatsApp Preview & Confirmation Modal */}
      {waDraft && (
        <WhatsAppModal
          draft={waDraft}
          onClose={() => setWaDraft(null)}
          onNotice={flash}
          cloudApiConfigured={waConfigured}
        />
      )}
    </div>
  );
}

function CustomerTable({ list, balance, open, whatsapp }) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>Customer</th>
            <th>Phone</th>
            <th>Opening due</th>
            <th>Balance</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.id} className="clickrow">
              <td onClick={() => open(c)}>
                <b>{c.name}</b>
                <small>Added {c.created}</small>
              </td>
              <td onClick={() => open(c)}>{c.phone || '—'}</td>
              <td onClick={() => open(c)}>{money(c.opening)}</td>
              <td onClick={() => open(c)}>
                <span className={balance(c) > 0 ? 'due' : 'settled'}>{money(balance(c))}</span>
              </td>
              <td>
                <button
                  type="button"
                  className="mini-action"
                  title="WhatsApp reminder"
                  onClick={() => whatsapp(c)}
                >
                  <MessageCircle size={16} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length && <p className="empty">No customers found.</p>}
    </div>
  );
}

function SalesTable({ sales, customers, onOpenInvoice, onWhatsApp }) {
  const [nameFilter, setNameFilter] = useState('');
  const filtered = sales.filter((s) =>
    (customers.find((c) => c.id === s.customer_id)?.name || '')
      .toLowerCase()
      .includes(nameFilter.toLowerCase()),
  );
  return (
    <>
      <div className="search">
        <Search size={17} />
        <input
          value={nameFilter}
          onChange={(e) => setNameFilter(e.target.value)}
          placeholder="Search sales by customer"
        />
      </div>
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Date / Bill</th>
              <th>Customer</th>
              <th>Items</th>
              <th>Total</th>
              <th>Received</th>
              <th>Due</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((s) => {
              const cust = customers.find((c) => c.id === s.customer_id);
              return (
                <tr key={s.id}>
                  <td>
                    <b>{s.invoice_number || s.id.slice(0, 8).toUpperCase()}</b>
                    <small>{formatDate(s.created_at)}</small>
                  </td>
                  <td>
                    <b>{cust?.name || 'Customer'}</b>
                  </td>
                  <td className="items-col">{s.items.map((x) => `${x.item_name} × ${x.quantity}`).join(', ')}</td>
                  <td>{money(s.total)}</td>
                  <td className="paid">{money(s.paid_amount)}</td>
                  <td className={s.balance > 0 ? 'due' : 'paid'}>{money(s.balance)}</td>
                  <td>
                    <div className="row-btns">
                      <button type="button" className="secondary small-btn" onClick={() => onOpenInvoice(s)}>
                        PDF / View
                      </button>
                      <button
                        type="button"
                        className="mini-action"
                        title="Share on WhatsApp"
                        onClick={() => onWhatsApp(s, cust)}
                      >
                        <MessageCircle size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && <p className="empty">No bills yet.</p>}
      </div>
    </>
  );
}

export default App;
