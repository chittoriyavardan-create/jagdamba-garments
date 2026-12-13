import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export interface BusinessContext {
  business: {
    id: string;
    name: string;
    phone?: string | null;
    address?: string | null;
    gstin?: string | null;
    invoice_prefix: string;
    default_tax_rate: number;
    default_discount_pct: number;
    low_stock_threshold: number;
  };
  customers: Array<{
    id: string;
    name: string;
    phone: string;
    opening_balance: number;
    total_sales: number;
    total_udhaar_adj: number;
    total_paid: number;
    balance: number;
  }>;
  inventory: Array<{
    id: string;
    name: string;
    category: string;
    size: string;
    color: string;
    purchase_price: number;
    selling_price: number;
    quantity: number;
    low_stock_threshold: number;
  }>;
  sales: Array<{
    id: string;
    invoice_number: string | null;
    customer_id: string;
    customer_name: string;
    subtotal: number;
    discount: number;
    tax_rate: number;
    tax_amount: number;
    total: number;
    paid_amount: number;
    balance: number;
    payment_method: string;
    note: string | null;
    created_at: string;
    items: Array<{
      item_name: string;
      quantity: number;
      rate: number;
      line_total: number;
      inventory_id: string | null;
      cost_price: number | null;
    }>;
  }>;
  payments: Array<{
    id: string;
    customer_id: string;
    customer_name: string;
    amount: number;
    paid_on: string;
    payment_method: string;
    note: string | null;
  }>;
  udhaarAdjustments: Array<{
    id: string;
    customer_id: string;
    customer_name: string;
    amount: number;
    entry_date: string;
    note: string | null;
  }>;
  expenses: Array<{
    id: string;
    title: string;
    category: string;
    amount: number;
    expense_date: string;
  }>;
}

export function istDateStr(d = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

export function money(n: number): string {
  return "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export async function loadBusinessContext(
  userClient: SupabaseClient,
  businessId: string,
): Promise<BusinessContext> {
  const [bizRes, custRes, payRes, udhRes, salesRes, invRes, expRes] = await Promise.all([
    userClient.from("businesses").select("*").eq("id", businessId).single(),
    userClient.from("customers").select("id,name,phone,opening_balance,created_at").order("created_at", { ascending: false }),
    userClient.from("payments").select("id,customer_id,amount,paid_on,payment_method,note,created_at").order("created_at", { ascending: false }),
    userClient.from("udhaar_adjustments").select("id,customer_id,amount,entry_date,note,created_at").order("created_at", { ascending: false }),
    userClient
      .from("sales")
      .select("id,invoice_number,customer_id,subtotal,discount,tax_rate,tax_amount,total,paid_amount,balance,payment_method,note,created_at,sale_items(item_name,quantity,rate,line_total,inventory_id,cost_price)")
      .order("created_at", { ascending: false })
      .limit(500),
    userClient.from("inventory").select("*").order("name", { ascending: true }),
    userClient.from("expenses").select("id,title,category,amount,expense_date").order("expense_date", { ascending: false }).limit(300),
  ]);

  if (bizRes.error) throw new Error(bizRes.error.message);
  if (custRes.error) throw new Error(custRes.error.message);

  const biz = bizRes.data;
  const rawCustomers = custRes.data || [];
  const rawPayments = payRes.data || [];
  const rawUdhaar = udhRes.data || [];
  const rawSales = salesRes.data || [];
  const rawInv = invRes.data || [];
  const rawExp = expRes.data || [];

  const custNameById = new Map<string, string>();
  for (const c of rawCustomers) custNameById.set(c.id, c.name);

  const salesByCust = new Map<string, number>();
  for (const s of rawSales) {
    salesByCust.set(s.customer_id, (salesByCust.get(s.customer_id) || 0) + Number(s.total || 0));
  }
  const paidByCust = new Map<string, number>();
  for (const p of rawPayments) {
    paidByCust.set(p.customer_id, (paidByCust.get(p.customer_id) || 0) + Number(p.amount || 0));
  }
  const udhaarByCust = new Map<string, number>();
  for (const u of rawUdhaar) {
    udhaarByCust.set(u.customer_id, (udhaarByCust.get(u.customer_id) || 0) + Number(u.amount || 0));
  }

  const customers = rawCustomers.map((c) => {
    const opening = Number(c.opening_balance || 0);
    const totalSales = salesByCust.get(c.id) || 0;
    const totalUdhaar = udhaarByCust.get(c.id) || 0;
    const totalPaid = paidByCust.get(c.id) || 0;
    const balance = Math.max(0, Number((opening + totalSales + totalUdhaar - totalPaid).toFixed(2)));
    return {
      id: c.id,
      name: c.name,
      phone: c.phone || "",
      opening_balance: opening,
      total_sales: totalSales,
      total_udhaar_adj: totalUdhaar,
      total_paid: totalPaid,
      balance,
    };
  });

  return {
    business: {
      id: biz.id,
      name: biz.name || "Jagdamba Garments",
      phone: biz.phone,
      address: biz.address,
      gstin: biz.gstin,
      invoice_prefix: biz.invoice_prefix || "JG",
      default_tax_rate: Number(biz.default_tax_rate || 0),
      default_discount_pct: Number(biz.default_discount_pct || 0),
      low_stock_threshold: Number(biz.low_stock_threshold ?? 5),
    },
    customers,
    inventory: rawInv.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category || "General",
      size: i.size || "",
      color: i.color || "",
      purchase_price: Number(i.purchase_price || 0),
      selling_price: Number(i.selling_price || 0),
      quantity: Number(i.quantity || 0),
      low_stock_threshold: Number(i.low_stock_threshold ?? 5),
    })),
    sales: rawSales.map((s) => ({
      id: s.id,
      invoice_number: s.invoice_number,
      customer_id: s.customer_id,
      customer_name: custNameById.get(s.customer_id) || "Customer",
      subtotal: Number(s.subtotal ?? Number(s.total) + Number(s.discount || 0)),
      discount: Number(s.discount || 0),
      tax_rate: Number(s.tax_rate || 0),
      tax_amount: Number(s.tax_amount || 0),
      total: Number(s.total || 0),
      paid_amount: Number(s.paid_amount || 0),
      balance: Number(s.balance || 0),
      payment_method: s.payment_method || "cash",
      note: s.note,
      created_at: s.created_at,
      items: (s.sale_items || []).map((it: Record<string, unknown>) => ({
        item_name: String(it.item_name || ""),
        quantity: Number(it.quantity || 0),
        rate: Number(it.rate || 0),
        line_total: Number(it.line_total || 0),
        inventory_id: (it.inventory_id as string | null) || null,
        cost_price: it.cost_price !== null && it.cost_price !== undefined ? Number(it.cost_price) : null,
      })),
    })),
    payments: rawPayments.map((p) => ({
      id: p.id,
      customer_id: p.customer_id,
      customer_name: custNameById.get(p.customer_id) || "Customer",
      amount: Number(p.amount || 0),
      paid_on: p.paid_on,
      payment_method: p.payment_method || "cash",
      note: p.note,
    })),
    udhaarAdjustments: rawUdhaar.map((u) => ({
      id: u.id,
      customer_id: u.customer_id,
      customer_name: custNameById.get(u.customer_id) || "Customer",
      amount: Number(u.amount || 0),
      entry_date: u.entry_date,
      note: u.note,
    })),
    expenses: rawExp.map((e) => ({
      id: e.id,
      title: e.title,
      category: e.category || "Shop Expense",
      amount: Number(e.amount || 0),
      expense_date: e.expense_date,
    })),
  };
}

export function findCustomersByName(ctx: BusinessContext, query: string) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const exact = ctx.customers.filter((c) => c.name.toLowerCase() === q);
  if (exact.length) return exact;
  const starts = ctx.customers.filter((c) => c.name.toLowerCase().startsWith(q));
  if (starts.length) return starts;
  return ctx.customers.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q));
}

export function findInventoryMatches(ctx: BusinessContext, query: string) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  return ctx.inventory
    .map((item) => {
      const hay = `${item.color} ${item.name} ${item.category} ${item.size}`.toLowerCase();
      let score = 0;
      if (item.name.toLowerCase() === q) score += 100;
      if (`${item.color} ${item.name}`.trim().toLowerCase() === q) score += 120;
      for (const t of tokens) {
        if (hay.includes(t)) score += 20;
        else if (t.endsWith("s") && hay.includes(t.slice(0, -1))) score += 15;
        else if (hay.includes(t + "s")) score += 15;
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);
}

export function computeBusinessReport(ctx: BusinessContext, period: string) {
  const today = istDateStr(new Date());
  const yesterday = istDateStr(new Date(Date.now() - 86400000));
  const thisMonthPrefix = today.slice(0, 7);
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const lastMonthDate = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth() - 1, 15));
  const lastMonthPrefix = lastMonthDate.toISOString().slice(0, 7);

  const saleIstDate = (iso: string) => istDateStr(new Date(iso));

  const filterSales = (fn: (s: BusinessContext["sales"][number]) => boolean) => {
    const list = ctx.sales.filter(fn);
    const totalSales = list.reduce((a, s) => a + s.total, 0);
    const totalBilledDue = list.reduce((a, s) => a + s.balance, 0);
    let cogs = 0;
    let costKnownRevenue = 0;
    let missingCostItems = 0;
    for (const s of list) {
      for (const it of s.items) {
        if (it.cost_price !== null && it.cost_price >= 0) {
          cogs += it.cost_price * it.quantity;
          costKnownRevenue += it.line_total;
        } else {
          missingCostItems += 1;
        }
      }
    }
    return { count: list.length, totalSales, totalBilledDue, cogs, costKnownRevenue, missingCostItems, list };
  };

  const todaySales = filterSales((s) => saleIstDate(s.created_at) === today);
  const yesterdaySales = filterSales((s) => saleIstDate(s.created_at) === yesterday);
  const monthSales = filterSales((s) => saleIstDate(s.created_at).startsWith(thisMonthPrefix));
  const lastMonthSales = filterSales((s) => saleIstDate(s.created_at).startsWith(lastMonthPrefix));

  const sumPayments = (fn: (p: BusinessContext["payments"][number]) => boolean) => {
    const list = ctx.payments.filter(fn);
    return { count: list.length, total: list.reduce((a, p) => a + p.amount, 0), list };
  };
  const todayPayments = sumPayments((p) => p.paid_on === today);
  const yesterdayPayments = sumPayments((p) => p.paid_on === yesterday);
  const monthPayments = sumPayments((p) => p.paid_on.startsWith(thisMonthPrefix));
  const lastMonthPayments = sumPayments((p) => p.paid_on.startsWith(lastMonthPrefix));

  const todayExpenses = ctx.expenses.filter((e) => e.expense_date === today).reduce((a, e) => a + e.amount, 0);
  const monthExpenses = ctx.expenses.filter((e) => e.expense_date.startsWith(thisMonthPrefix)).reduce((a, e) => a + e.amount, 0);

  const pendingCustomers = ctx.customers
    .filter((c) => c.balance > 0)
    .sort((a, b) => b.balance - a.balance);
  const totalPendingUdhaar = pendingCustomers.reduce((a, c) => a + c.balance, 0);

  const topCustomers = [...ctx.customers]
    .map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      total_sales: c.total_sales,
      total_paid: c.total_paid,
      balance: c.balance,
    }))
    .sort((a, b) => b.total_sales - a.total_sales)
    .slice(0, 10);

  const productAgg = new Map<string, { name: string; qty: number; revenue: number }>();
  for (const s of ctx.sales) {
    for (const it of s.items) {
      const key = it.item_name.trim().toLowerCase();
      const prev = productAgg.get(key) || { name: it.item_name.trim(), qty: 0, revenue: 0 };
      prev.qty += it.quantity;
      prev.revenue += it.line_total;
      productAgg.set(key, prev);
    }
  }
  const topProducts = [...productAgg.values()].sort((a, b) => b.qty - a.qty).slice(0, 10);

  const lowStockItems = ctx.inventory.filter((i) => i.quantity <= i.low_stock_threshold);

  return {
    period,
    todayDate: today,
    yesterdayDate: yesterday,
    thisMonth: thisMonthPrefix,
    lastMonth: lastMonthPrefix,
    today: {
      salesTotal: todaySales.totalSales,
      billsCount: todaySales.count,
      collections: todayPayments.total,
      paymentsCount: todayPayments.count,
      expenses: todayExpenses,
      grossProfitOnCostedItems: todaySales.costKnownRevenue - todaySales.cogs,
      netProfitOnCostedItems: todaySales.costKnownRevenue - todaySales.cogs - todayExpenses,
      costedItemsRevenue: todaySales.costKnownRevenue,
      missingCostItemsCount: todaySales.missingCostItems,
    },
    yesterday: {
      salesTotal: yesterdaySales.totalSales,
      billsCount: yesterdaySales.count,
      collections: yesterdayPayments.total,
    },
    thisMonthSummary: {
      salesTotal: monthSales.totalSales,
      billsCount: monthSales.count,
      collections: monthPayments.total,
      paymentsCount: monthPayments.count,
      expenses: monthExpenses,
      grossProfitOnCostedItems: monthSales.costKnownRevenue - monthSales.cogs,
      netProfitOnCostedItems: monthSales.costKnownRevenue - monthSales.cogs - monthExpenses,
      missingCostItemsCount: monthSales.missingCostItems,
    },
    lastMonthSummary: {
      salesTotal: lastMonthSales.totalSales,
      collections: lastMonthPayments.total,
      paymentsCount: lastMonthPayments.count,
      payments: lastMonthPayments.list.slice(0, 20),
    },
    totalPendingUdhaar,
    pendingCustomersCount: pendingCustomers.length,
    pendingCustomers: pendingCustomers.slice(0, 20),
    highestUdhaarCustomer: pendingCustomers[0] || null,
    topCustomers,
    topProducts,
    lowStockItems,
    totalCustomers: ctx.customers.length,
  };
}

export function buildBillPreview(
  ctx: BusinessContext,
  args: {
    customerName?: string;
    customerId?: string;
    phone?: string;
    items: Array<{ item_name: string; quantity: number; rate: number; inventory_id?: string | null; cost_price?: number | null }>;
    discount?: number;
    taxRate?: number;
    paidAmount?: number;
    paymentMethod?: string;
    note?: string;
  },
) {
  let customer = args.customerId
    ? ctx.customers.find((c) => c.id === args.customerId) || null
    : null;
  if (!customer && args.customerName) {
    const matches = findCustomersByName(ctx, args.customerName);
    if (matches.length === 1) customer = matches[0];
    else if (matches.length > 1) {
      // prefer exact name match
      const exact = matches.find((m) => m.name.toLowerCase() === args.customerName!.trim().toLowerCase());
      customer = exact || matches[0];
    }
  }

  const resolvedItems = (args.items || []).map((it) => {
    const invMatches = it.inventory_id
      ? ctx.inventory.filter((x) => x.id === it.inventory_id)
      : findInventoryMatches(ctx, it.item_name);
    const inv = invMatches[0] || null;
    const qty = Math.max(0.01, Number(it.quantity || 1));
    const rate = Number(it.rate ?? inv?.selling_price ?? 0);
    const lineTotal = Number((qty * rate).toFixed(2));
    return {
      item_name: it.item_name.trim(),
      quantity: qty,
      rate,
      line_total: lineTotal,
      inventory_id: inv && inv.quantity >= Math.ceil(qty) ? inv.id : null,
      matched_inventory_name: inv?.name || null,
      available_stock: inv ? inv.quantity : null,
      cost_price: it.cost_price ?? (inv ? inv.purchase_price : null),
    };
  });

  const subtotal = Number(resolvedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
  const discount = Math.min(subtotal, Math.max(0, Number(args.discount ?? 0)));
  const taxable = Math.max(0, subtotal - discount);
  const taxRate = Math.max(0, Number(args.taxRate ?? ctx.business.default_tax_rate ?? 0));
  const taxAmount = Number(((taxable * taxRate) / 100).toFixed(2));
  const total = Number((taxable + taxAmount).toFixed(2));
  const paidAmount = Math.min(total, Math.max(0, Number(args.paidAmount ?? 0)));
  const balance = Number((total - paidAmount).toFixed(2));

  return {
    type: "bill_preview" as const,
    idempotencyKey: crypto.randomUUID(),
    customerId: customer?.id || null,
    customerName: customer?.name || (args.customerName || "Walk-in Customer").trim(),
    isNewCustomer: !customer,
    phone: customer?.phone || args.phone || "",
    items: resolvedItems,
    subtotal,
    discount,
    taxRate,
    taxAmount,
    total,
    paidAmount,
    balance,
    paymentMethod: args.paymentMethod || "cash",
    note: args.note || "",
    previousDue: customer?.balance || 0,
    projectedTotalDue: Number(((customer?.balance || 0) + balance).toFixed(2)),
  };
}
