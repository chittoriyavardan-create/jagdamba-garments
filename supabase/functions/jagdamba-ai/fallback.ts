import {
  BusinessContext,
  buildBillPreview,
  computeBusinessReport,
  findCustomersByName,
  findInventoryMatches,
  istDateStr,
  money,
} from "./db_tools.ts";

export interface FallbackResult {
  reply: string;
  spokenReply: string;
  pendingAction?: Record<string, unknown> | null;
  cards?: Array<Record<string, unknown>>;
  uiAction?: Record<string, unknown> | null;
}

const HINDI_NUM_WORDS: Record<string, number> = {
  ek: 1, one: 1, "एक": 1,
  do: 2, two: 2, "दो": 2,
  teen: 3, three: 3, "तीन": 3,
  char: 4, chaar: 4, four: 4, "चार": 4,
  paanch: 5, panch: 5, five: 5, "पांच": 5, "पाँच": 5,
  chhe: 6, cheh: 6, six: 6, "छह": 6, "छे": 6,
  saat: 7, seven: 7, "सात": 7,
  aath: 8, eight: 8, "आठ": 8,
  nau: 9, nine: 9, "नौ": 9,
  das: 10, ten: 10, "दस": 10,
  bees: 20, twenty: 20, "बीस": 20,
  pachas: 50, fifty: 50, "पचास": 50,
  sau: 100, hundred: 100, "सौ": 100,
};

function normalizeNumberWords(input: string): string {
  return input
    .split(/\s+/)
    .map((tok) => {
      const clean = tok.toLowerCase().replace(/[.,!?]/g, "");
      return HINDI_NUM_WORDS[clean] !== undefined ? String(HINDI_NUM_WORDS[clean]) : tok;
    })
    .join(" ");
}

function extractPhone(text: string): string {
  const m = text.match(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/);
  return m ? m[1] : "";
}

function detectPaymentMethod(text: string): string {
  const t = text.toLowerCase();
  if (/(upi|gpay|google pay|phonepe|paytm|online|qr)/.test(t)) return "upi";
  if (/(card|debit|credit)/.test(t)) return "card";
  if (/(bank|neft|imps|rtgs|transfer)/.test(t)) return "bank_transfer";
  return "cash";
}

function parseBillItems(segment: string) {
  const normalized = normalizeNumberWords(segment);
  const parts = normalized.split(/\b(?:aur|and|tatha|plus|with)\b|[,&]+/i).map((s) => s.trim()).filter(Boolean);
  const items: Array<{ item_name: string; quantity: number; rate: number }> = [];

  for (const part of parts) {
    // Pattern A: "2 jeans 1200 rupaye ki" or "2 jeans @ 1200" or "1 shirt 800"
    const mA = part.match(
      /^(\d+(?:\.\d+)?)\s+([a-zA-Z\u0900-\u097F][a-zA-Z0-9\u0900-\u097F\s-]{1,35}?)\s+(?:@\s*|rs\.?\s*|₹\s*)?(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹|ki|ka|ke|each|per|wala|wali)?/i,
    );
    if (mA) {
      const qty = Number(mA[1]);
      const name = mA[2].replace(/\b(ki|ka|ke|rupaye|rupees|rs|piece|pcs)\b/gi, "").trim();
      const rate = Number(mA[3]);
      if (name && qty > 0 && rate >= 0) {
        items.push({ item_name: titleCase(name), quantity: qty, rate });
        continue;
      }
    }
    // Pattern B: "jeans 2 1200"
    const mB = part.match(/^([a-zA-Z\u0900-\u097F][a-zA-Z0-9\u0900-\u097F\s-]{1,30}?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    if (mB) {
      items.push({ item_name: titleCase(mB[1].trim()), quantity: Number(mB[2]), rate: Number(mB[3]) });
      continue;
    }
    // Pattern C: "jeans 1200 rupaye"
    const mC = part.match(/^([a-zA-Z\u0900-\u097F][a-zA-Z0-9\u0900-\u097F\s-]{1,30}?)\s+(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹|ki|ka|ke)?$/i);
    if (mC) {
      const name = mC[1].replace(/\b(ki|ka|ke|ek|a)\b/gi, "").trim();
      if (name) {
        items.push({ item_name: titleCase(name), quantity: 1, rate: Number(mC[2]) });
      }
    }
  }
  return items;
}

function titleCase(s: string): string {
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function runFallbackAssistant(
  rawText: string,
  ctx: BusinessContext,
  draftBill?: Record<string, unknown> | null,
): FallbackResult {
  const text = rawText.trim();
  const lower = normalizeNumberWords(text).toLowerCase();

  // 1. Greetings & Small Talk
  if (/^(hi|hello|hey|namaste|namaskar|good morning|good afternoon|good evening|kya haal|kaise ho|thanks|thank you|dhanyavad|shukriya)\b/i.test(lower)) {
    if (/(thank|dhanyavad|shukriya)/i.test(lower)) {
      return {
        reply: "Aapka swagat hai! Jab bhi bill banana ho, payment note karni ho ya hisab dekhna ho, bas bol dijiye.",
        spokenReply: "Aapka swagat hai! Jab bhi madad chahiye, bas boliye.",
      };
    }
    const r = computeBusinessReport(ctx, "today");
    return {
      reply: `Namaste! Main Jagdamba AI hoon. Aaj ab tak ${r.today.billsCount} bill (${money(r.today.salesTotal)}) bane hain aur ${money(r.today.collections)} collect hue hain. Boliye aaj kya kaam karein?`,
      spokenReply: `Namaste! Aaj ab tak ${r.today.billsCount} bill aur ${Math.round(r.today.salesTotal)} rupaye ki sale hui hai. Boliye kya kaam karna hai?`,
    };
  }

  // 2. Draft bill modifications ("Is bill mein 200 rupaye discount kar do", "Ek jeans aur add karo 700 rupaye ki")
  if (draftBill && /(is bill|discount|aur add|add karo)/i.test(lower)) {
    const existingItems = Array.isArray(draftBill.items)
      ? (draftBill.items as Array<{ item_name: string; quantity: number; rate: number; inventory_id?: string | null; cost_price?: number | null }>)
      : [];
    let discount = Number(draftBill.discount || 0);
    let updatedItems = [...existingItems];

    const discMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹)?\s*(?:ka\s*)?discount|discount\s*(?:of\s*)?(\d+(?:\.\d+)?)/i);
    if (discMatch) {
      discount = Number(discMatch[1] || discMatch[2] || 0);
      const preview = buildBillPreview(ctx, {
        customerId: (draftBill.customerId as string) || undefined,
        customerName: (draftBill.customerName as string) || undefined,
        phone: (draftBill.phone as string) || undefined,
        items: updatedItems,
        discount,
        taxRate: Number(draftBill.taxRate ?? ctx.business.default_tax_rate),
        paidAmount: Number(draftBill.paidAmount || 0),
        paymentMethod: String(draftBill.paymentMethod || "cash"),
      });
      return {
        reply: `Bill update kar diya hai: ${money(discount)} discount lagane ke baad Grand Total ${money(preview.total)} ho gaya hai. Confirm karein?`,
        spokenReply: `Discount add kar diya hai. Ab total ${Math.round(preview.total)} rupaye hai. Confirm karein?`,
        pendingAction: preview,
      };
    }

    if (/add karo|aur add|jod/i.test(lower)) {
      const cleaned = text.replace(/^(aur|is bill mein|bill mein)\s+/i, "").replace(/\b(aur add karo|add karo|jod do|add kar do)\b/gi, "").trim();
      const extra = parseBillItems(cleaned);
      if (extra.length) {
        updatedItems = [...updatedItems, ...extra];
        const preview = buildBillPreview(ctx, {
          customerId: (draftBill.customerId as string) || undefined,
          customerName: (draftBill.customerName as string) || undefined,
          phone: (draftBill.phone as string) || undefined,
          items: updatedItems,
          discount,
          taxRate: Number(draftBill.taxRate ?? ctx.business.default_tax_rate),
          paidAmount: Number(draftBill.paidAmount || 0),
          paymentMethod: String(draftBill.paymentMethod || "cash"),
        });
        return {
          reply: `${extra.map((e) => `${e.quantity} × ${e.item_name}`).join(", ")} bill mein add kar diya hai. Naya Total ${money(preview.total)} hai. Confirm karein?`,
          spokenReply: `Item add ho gaya. Naya total ${Math.round(preview.total)} rupaye hai.`,
          pendingAction: preview,
        };
      }
    }
  }

  // 3. Last bill
  if (/(last bill|aakhri bill|latest bill|pichhla bill)/i.test(lower)) {
    const last = ctx.sales[0];
    if (!last) {
      return { reply: "Abhi tak koi bill save nahi hua hai.", spokenReply: "Abhi tak koi bill save nahi hua hai." };
    }
    return {
      reply: `Last bill ${last.invoice_number || last.id.slice(0, 8)} — Customer: ${last.customer_name}, Total: ${money(last.total)}, Paid: ${money(last.paid_amount)}, Balance: ${money(last.balance)}.`,
      spokenReply: `Last bill ${last.customer_name} ka ${Math.round(last.total)} rupaye ka hai.`,
      cards: [{ type: "sale_detail", sale: last }],
    };
  }

  // 4. WhatsApp commands
  if (/whatsapp|reminder/i.test(lower)) {
    const isInvoice = /(bill|invoice)/i.test(lower);
    const matchedCust = ctx.customers.find((c) => lower.includes(c.name.toLowerCase()));
    const target = matchedCust || (draftBill?.customerId ? ctx.customers.find((c) => c.id === draftBill.customerId) : null) || ctx.customers[0];
    if (!target) {
      return { reply: "Kripya customer ka naam batayein jisko WhatsApp bhejna hai.", spokenReply: "Kis customer ko WhatsApp bhejna hai?" };
    }
    const lastSale = ctx.sales.find((s) => s.customer_id === target.id);
    const msgText = isInvoice && lastSale
      ? `Namaste ${target.name},\n\nJagdamba Garments Invoice (${lastSale.invoice_number || lastSale.id.slice(0, 8)}):\nItems: ${lastSale.items.map((i) => `${i.item_name} x${i.quantity}`).join(", ")}\nTotal: ${money(lastSale.total)}\nPaid: ${money(lastSale.paid_amount)}\nBalance Due: ${money(lastSale.balance)}\n\nThank you for shopping with ${ctx.business.name}!`
      : `Namaste ${target.name},\n\n${ctx.business.name} ki taraf se reminder:\nAapka pending balance ${money(target.balance)} hai.\nAgar payment ho chuki hai toh is message ko ignore karein.\nDhanyavad!`;
    return {
      reply: `${target.name} ke liye WhatsApp ${isInvoice ? "invoice" : "reminder"} message taiyar hai. Bhejne se pehle preview check karke confirm karein.`,
      spokenReply: `${target.name} ka WhatsApp message preview taiyar hai. Confirm karein.`,
      pendingAction: {
        type: "whatsapp_preview",
        idempotencyKey: crypto.randomUUID(),
        customerId: target.id,
        customerName: target.name,
        phone: target.phone,
        messageType: isInvoice ? "invoice" : "reminder",
        message: msgText,
      },
    };
  }

  // 5. Business Reports & Analytics
  if (/(aaj ki.*sale|today.*sale|kitni sale|kitna business|summary|shop kaisi|profit|kal ki sale|compare|top 10|top customers|zyada bike|best selling|pichhle mahine|last month|kitne paise receive|today.*collection|pending udhaar|udhaar pending|sabse zyada udhaar|kal kya kaam)/i.test(lower)) {
    const r = computeBusinessReport(ctx, "summary");
    if (/sabse zyada udhaar|highest.*udhaar/i.test(lower)) {
      if (!r.highestUdhaarCustomer) {
        return { reply: "Abhi kisi bhi customer ka udhaar pending nahi hai.", spokenReply: "Abhi kisi customer ka udhaar pending nahi hai." };
      }
      return {
        reply: `Sabse zyada udhaar ${r.highestUdhaarCustomer.name} ka hai: ${money(r.highestUdhaarCustomer.balance)}.`,
        spokenReply: `Sabse zyada udhaar ${r.highestUdhaarCustomer.name} ka ${Math.round(r.highestUdhaarCustomer.balance)} rupaye hai.`,
        cards: [{ type: "pending_udhaar_list", customers: r.pendingCustomers.slice(0, 5), totalPending: r.totalPendingUdhaar }],
      };
    }
    if (/(udhaar pending|pending udhaar.*list|jitne customers)/i.test(lower)) {
      return {
        reply: r.pendingCustomers.length
          ? `${r.pendingCustomersCount} customers ka kul ${money(r.totalPendingUdhaar)} udhaar pending hai.`
          : "Sabhi customers ka hisab clear hai — koi pending udhaar nahi hai.",
        spokenReply: r.pendingCustomers.length
          ? `${r.pendingCustomersCount} customers ka kul ${Math.round(r.totalPendingUdhaar)} rupaye udhaar pending hai.`
          : "Koi pending udhaar nahi hai.",
        cards: [{ type: "pending_udhaar_list", customers: r.pendingCustomers, totalPending: r.totalPendingUdhaar }],
      };
    }
    if (/total pending udhaar/i.test(lower)) {
      return {
        reply: `Kul pending udhaar ${money(r.totalPendingUdhaar)} hai (${r.pendingCustomersCount} customers par).`,
        spokenReply: `Kul pending udhaar ${Math.round(r.totalPendingUdhaar)} rupaye hai.`,
      };
    }
    if (/top 10|top customer/i.test(lower)) {
      return {
        reply: `Ye rahe aapke top ${r.topCustomers.length} customers (total sales ke hisab se):`,
        spokenReply: r.topCustomers.length ? `Top customer ${r.topCustomers[0].name} hain.` : "Abhi customer data kam hai.",
        cards: [{ type: "top_customers", customers: r.topCustomers }],
      };
    }
    if (/zyada bike|best selling|top product/i.test(lower)) {
      return {
        reply: r.topProducts.length ? "Sabse zyada bikne wale products:" : "Abhi sales items ka data available nahi hai.",
        spokenReply: r.topProducts.length ? `Sabse zyada ${r.topProducts[0].name} bika hai.` : "Abhi sales data nahi hai.",
        cards: [{ type: "top_products", products: r.topProducts }],
      };
    }
    if (/pichhle mahine|last month/i.test(lower)) {
      return {
        reply: `Pichhle mahine (${r.lastMonth}) mein ${r.lastMonthSummary.paymentsCount} payments se kul ${money(r.lastMonthSummary.collections)} receive hue aur ${money(r.lastMonthSummary.salesTotal)} ki sales hui.`,
        spokenReply: `Pichhle mahine kul ${Math.round(r.lastMonthSummary.collections)} rupaye receive hue.`,
        cards: [{ type: "payment_report", title: `Payments (${r.lastMonth})`, total: r.lastMonthSummary.collections, payments: r.lastMonthSummary.payments }],
      };
    }
    if (/kal ki sale|compare/i.test(lower)) {
      const diff = r.today.salesTotal - r.yesterday.salesTotal;
      const dir = diff >= 0 ? "zyada" : "kam";
      return {
        reply: `Aaj ki sale ${money(r.today.salesTotal)} (${r.today.billsCount} bills) hai, jabki kal ki sale ${money(r.yesterday.salesTotal)} (${r.yesterday.billsCount} bills) thi. Aaj kal se ${money(Math.abs(diff))} ${dir} hai.`,
        spokenReply: `Aaj ${Math.round(r.today.salesTotal)} aur kal ${Math.round(r.yesterday.salesTotal)} rupaye ki sale hui.`,
      };
    }
    if (/profit/i.test(lower)) {
      if (r.today.billsCount === 0) {
        return { reply: "Aaj abhi tak koi sale nahi hui hai, isliye profit ₹0 hai.", spokenReply: "Aaj abhi tak koi sale nahi hui hai." };
      }
      const note = r.today.missingCostItemsCount > 0
        ? ` Note: ${r.today.missingCostItemsCount} billed items ka purchase price (cost) recorded nahi tha, isliye profit sirf costed items (${money(r.today.costedItemsRevenue)}) par nikala gaya hai.`
        : "";
      return {
        reply: `Aaj ki sale: ${money(r.today.salesTotal)} | Gross Profit (costed items): ${money(r.today.grossProfitOnCostedItems)} | Aaj ke expenses: ${money(r.today.expenses)} | Net Profit: ${money(r.today.netProfitOnCostedItems)}.${note}`,
        spokenReply: `Aaj ki sale ${Math.round(r.today.salesTotal)} rupaye aur recorded profit ${Math.round(r.today.netProfitOnCostedItems)} rupaye hai.`,
      };
    }
    if (/kitne paise receive|aaj.*collection|today.*payment/i.test(lower)) {
      return {
        reply: `Aaj (${r.todayDate}) kul ${money(r.today.collections)} (${r.today.paymentsCount} payments) receive hue hain.`,
        spokenReply: `Aaj kul ${Math.round(r.today.collections)} rupaye receive hue hain.`,
      };
    }
    if (/is mahine|this month/i.test(lower)) {
      return {
        reply: `Is mahine (${r.thisMonth}): Total Sales ${money(r.thisMonthSummary.salesTotal)} (${r.thisMonthSummary.billsCount} bills) · Collections ${money(r.thisMonthSummary.collections)} · Total Pending Udhaar ${money(r.totalPendingUdhaar)}.`,
        spokenReply: `Is mahine kul ${Math.round(r.thisMonthSummary.salesTotal)} rupaye ki sale aur ${Math.round(r.thisMonthSummary.collections)} rupaye ki vasooli hui hai.`,
        cards: [{ type: "business_summary", report: r }],
      };
    }
    // Default Today Summary / Shop kaisi chal rahi hai / Kal kya kaam pending hai
    return {
      reply: `Aaj ka Business Summary (${r.todayDate}):\n• Sales: ${money(r.today.salesTotal)} (${r.today.billsCount} bills)\n• Collections: ${money(r.today.collections)}\n• Kul Pending Udhaar: ${money(r.totalPendingUdhaar)} (${r.pendingCustomersCount} customers)\n• Low Stock Items: ${r.lowStockItems.length}`,
      spokenReply: `Aaj ${Math.round(r.today.salesTotal)} rupaye ki sale aur ${Math.round(r.today.collections)} rupaye ki vasooli hui hai. ${r.lowStockItems.length} items low stock mein hain.`,
      cards: [{ type: "business_summary", report: r }],
    };
  }

  // 6. Inventory queries & updates
  if (/(low stock|kam stock|stock.*bacha|kitna stock|stock mein add|selling price|price.*kar do)/i.test(lower)) {
    if (/low stock|kam stock/i.test(lower)) {
      const low = ctx.inventory.filter((i) => i.quantity <= i.low_stock_threshold);
      return {
        reply: low.length ? `${low.length} items low stock mein hain:` : "Sabhi inventory items sufficient stock mein hain.",
        spokenReply: low.length ? `${low.length} items low stock mein hain.` : "Sabhi items stock mein hain.",
        cards: [{ type: "inventory_list", title: "Low Stock Items", items: low }],
      };
    }
    const priceMatch = lower.match(/(.+?)\s+ka\s+(?:selling\s+)?price\s+(\d+(?:\.\d+)?)/i);
    if (priceMatch) {
      const itemQuery = priceMatch[1].trim();
      const newPrice = Number(priceMatch[2]);
      const matches = findInventoryMatches(ctx, itemQuery);
      if (!matches.length) {
        return {
          reply: `"${itemQuery}" inventory mein nahi mila. Pehle Inventory tab mein item add karein ya exact naam batayein.`,
          spokenReply: `${itemQuery} inventory mein nahi mila.`,
        };
      }
      const target = matches[0];
      return {
        reply: `${target.name} ka selling price ${money(target.selling_price)} se ${money(newPrice)} karne ke liye confirm karein.`,
        spokenReply: `${target.name} ka price ${newPrice} rupaye karne ke liye confirm karein.`,
        pendingAction: {
          type: "inventory_price_update",
          idempotencyKey: crypto.randomUUID(),
          inventoryId: target.id,
          name: target.name,
          oldPrice: target.selling_price,
          newPrice,
        },
      };
    }
    const addStockMatch = lower.match(/^(\d+)\s+(.+?)\s+stock\s+mein\s+add/i);
    if (addStockMatch) {
      const qty = Number(addStockMatch[1]);
      const itemDesc = titleCase(addStockMatch[2].trim());
      const matches = findInventoryMatches(ctx, itemDesc);
      const existing = matches[0] || null;
      return {
        reply: existing
          ? `${existing.name} mein +${qty} stock add karne ke liye confirm karein (Current: ${existing.quantity} → New: ${existing.quantity + qty}).`
          : `Naya inventory item "${itemDesc}" (${qty} qty) add karne ke liye purchase/selling price fill karke confirm karein.`,
        spokenReply: existing
          ? `${existing.name} mein ${qty} piece add karne ke liye confirm karein.`
          : `Naya item ${itemDesc} add karne ke liye price check karke confirm karein.`,
        pendingAction: {
          type: "stock_update_preview",
          idempotencyKey: crypto.randomUUID(),
          inventoryId: existing?.id || null,
          name: existing?.name || itemDesc,
          addQty: qty,
          currentQty: existing?.quantity ?? 0,
          purchasePrice: existing?.purchase_price ?? 0,
          sellingPrice: existing?.selling_price ?? 0,
          isNewItem: !existing,
        },
      };
    }
    // Check stock query: "Shirts ka kitna stock bacha hai?"
    const queryTerm = lower.replace(/ka|ki|ke|kitna|kitni|stock|bacha|hai|\?/gi, "").trim();
    const matches = queryTerm ? findInventoryMatches(ctx, queryTerm) : ctx.inventory;
    return {
      reply: matches.length
        ? matches.map((m) => `• ${m.name} (${m.color || m.size || m.category}): ${m.quantity} pcs @ ${money(m.selling_price)}`).join("\n")
        : `"${queryTerm}" inventory mein nahi mila.`,
      spokenReply: matches.length
        ? `${matches[0].name} ke ${matches[0].quantity} piece stock mein hain.`
        : "Yeh item inventory mein nahi mila.",
      cards: matches.length ? [{ type: "inventory_list", title: "Stock Details", items: matches }] : [],
    };
  }

  // 7. Customer creation / update / lookup
  if (/(naya customer|new customer|customer.*add|mobile number update|account kholo|payment history|balance batao|total udhaar batao)/i.test(lower)) {
    const newCustMatch = text.match(/(?:naya|new)\s+customer\s+([a-zA-Z\u0900-\u097F\s]{2,40}?)(?:\s+add\s+karo|\s+jodo|\s*$)/i);
    if (newCustMatch) {
      const name = titleCase(newCustMatch[1].trim());
      const phone = extractPhone(text);
      return {
        reply: `Naya customer "${name}" add karne ke liye details check karke confirm karein.`,
        spokenReply: `Naya customer ${name} add karne ke liye confirm karein.`,
        pendingAction: {
          type: "customer_create_preview",
          idempotencyKey: crypto.randomUUID(),
          name,
          phone,
          openingBalance: 0,
        },
      };
    }

    const updPhoneMatch = text.match(/([a-zA-Z\u0900-\u097F\s]{2,35}?)\s+ka\s+mobile\s+number\s+(?:update\s+karo|([6-9]\d{9}))/i);
    if (updPhoneMatch) {
      const custName = updPhoneMatch[1].trim();
      const phone = extractPhone(text);
      const matches = findCustomersByName(ctx, custName);
      if (!matches.length) {
        return { reply: `Customer "${custName}" nahi mila.`, spokenReply: `Customer ${custName} nahi mila.` };
      }
      const c = matches[0];
      return {
        reply: phone
          ? `${c.name} ka mobile number ${c.phone || "empty"} se ${phone} update karne ke liye confirm karein.`
          : `${c.name} ka naya 10-digit mobile number neeche enter karke confirm karein.`,
        spokenReply: phone ? `${c.name} ka mobile number update karne ke liye confirm karein.` : `${c.name} ka naya mobile number batayein.`,
        pendingAction: {
          type: "customer_update_preview",
          idempotencyKey: crypto.randomUUID(),
          customerId: c.id,
          name: c.name,
          oldPhone: c.phone,
          newPhone: phone,
        },
      };
    }

    // Lookup customer
    const matched = ctx.customers.find((c) => lower.includes(c.name.toLowerCase()));
    if (!matched) {
      return { reply: "Kis customer ka account dekhna hai? Naam batayein.", spokenReply: "Customer ka naam batayein." };
    }
    const custSales = ctx.sales.filter((s) => s.customer_id === matched.id).slice(0, 5);
    const custPayments = ctx.payments.filter((p) => p.customer_id === matched.id).slice(0, 8);
    if (/account kholo/i.test(lower)) {
      return {
        reply: `${matched.name} ka account khol diya hai. Pending balance: ${money(matched.balance)}.`,
        spokenReply: `${matched.name} ka balance ${Math.round(matched.balance)} rupaye hai.`,
        cards: [{ type: "customer_ledger", customer: matched, sales: custSales, payments: custPayments }],
        uiAction: { type: "open_customer", customerId: matched.id },
      };
    }
    return {
      reply: `${matched.name} (${matched.phone || "No phone"}): Kul Sales ${money(matched.total_sales)} | Kul Paid ${money(matched.total_paid)} | Pending Balance ${money(matched.balance)}.`,
      spokenReply: `${matched.name} ka kul pending balance ${Math.round(matched.balance)} rupaye hai.`,
      cards: [{ type: "customer_ledger", customer: matched, sales: custSales, payments: custPayments }],
    };
  }

  // 8. Udhaar add ("Amit ka 500 rupaye udhaar add karo")
  const udhaarMatch = text.match(/([a-zA-Z\u0900-\u097F\s]{2,35}?)\s+ka\s+(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹)?\s*udhaar\s+(?:add|jod|likh)/i);
  if (udhaarMatch) {
    const custName = udhaarMatch[1].trim();
    const amount = Number(udhaarMatch[2]);
    const matches = findCustomersByName(ctx, custName);
    if (!matches.length) {
      return { reply: `Customer "${custName}" nahi mila. Pehle customer add karein.`, spokenReply: `Customer ${custName} nahi mila.` };
    }
    const c = matches[0];
    return {
      reply: `${c.name} ke khate mein ${money(amount)} udhaar add karne ke liye confirm karein. (Abhi balance: ${money(c.balance)} → Naya balance: ${money(c.balance + amount)})`,
      spokenReply: `${c.name} ka ${amount} rupaye udhaar add karne ke liye confirm karein.`,
      pendingAction: {
        type: "udhaar_preview",
        idempotencyKey: crypto.randomUUID(),
        customerId: c.id,
        customerName: c.name,
        amount,
        entryDate: istDateStr(),
        note: "Voice udhaar entry",
        currentBalance: c.balance,
        newBalance: Number((c.balance + amount).toFixed(2)),
      },
    };
  }

  // 9. Payment received ("Rahul ne 1000 rupaye jama karaye" / "Rahul ne 500 rupaye cash diye")
  const payMatch = text.match(/([a-zA-Z\u0900-\u097F\s]{2,35}?)\s+ne\s+(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹)?\s*(?:cash|upi|card|bank|online)?\s*(?:jama|diye|diya|pay|paid|bheje)/i);
  if (payMatch) {
    const custName = payMatch[1].trim();
    const amount = Number(payMatch[2]);
    const method = detectPaymentMethod(text);
    const matches = findCustomersByName(ctx, custName);
    if (!matches.length) {
      return { reply: `Customer "${custName}" nahi mila.`, spokenReply: `Customer ${custName} nahi mila.` };
    }
    const c = matches[0];
    return {
      reply: `${c.name} se ${money(amount)} (${method.toUpperCase()}) payment record karne ke liye confirm karein. (Balance: ${money(c.balance)} → ${money(Math.max(0, c.balance - amount))})`,
      spokenReply: `${c.name} ke ${amount} rupaye jama karne ke liye confirm karein.`,
      pendingAction: {
        type: "payment_preview",
        idempotencyKey: crypto.randomUUID(),
        customerId: c.id,
        customerName: c.name,
        amount,
        paymentMethod: method,
        paidOn: istDateStr(),
        note: `Received via ${method}`,
        currentBalance: c.balance,
        newBalance: Math.max(0, Number((c.balance - amount).toFixed(2))),
      },
    };
  }

  // 10. Voice Billing ("Rahul ko 2 jeans 1200 rupaye ki aur ek shirt 800 rupaye ki de do", "Amit ka 1500 ka bill banao")
  const flatBillMatch = text.match(/([a-zA-Z\u0900-\u097F\s]{2,35}?)\s+ka\s+(\d+(?:\.\d+)?)\s*(?:rupaye|rupees|rs|₹)?\s*ka\s*bill\s*(?:banao|bana\s*do|create)/i);
  if (flatBillMatch) {
    const custName = titleCase(flatBillMatch[1].trim());
    const amount = Number(flatBillMatch[2]);
    const preview = buildBillPreview(ctx, {
      customerName: custName,
      items: [{ item_name: "Garment Purchase", quantity: 1, rate: amount }],
    });
    return {
      reply: `${preview.customerName} ke liye ${money(preview.total)} ka bill preview taiyar hai. Save karne ke liye Confirm dabayein.`,
      spokenReply: `${preview.customerName} ka ${Math.round(preview.total)} rupaye ka bill taiyar hai. Confirm karein.`,
      pendingAction: preview,
    };
  }

  const itemBillMatch = text.match(/([a-zA-Z\u0900-\u097F\s]{2,35}?)\s+(?:ko|ke\s+naam)\s+(.+?)(?:\s+(?:de\s*do|diya|banao|bana\s*do|bill\s*banao|bill\s*karo))?$/i);
  if (itemBillMatch) {
    const custName = titleCase(itemBillMatch[1].trim());
    const itemsSegment = itemBillMatch[2].trim();
    const parsedItems = parseBillItems(itemsSegment);
    if (parsedItems.length) {
      const preview = buildBillPreview(ctx, {
        customerName: custName,
        items: parsedItems,
      });
      return {
        reply: `${preview.customerName}${preview.isNewCustomer ? " (Naya customer)" : ""} ke liye bill preview taiyar hai — Total: ${money(preview.total)}. Save karne ke liye Confirm karein.`,
        spokenReply: `${preview.customerName} ka ${Math.round(preview.total)} rupaye ka bill taiyar hai. Confirm karein.`,
        pendingAction: preview,
      };
    }
  }

  return {
    reply: `Samajh gaya: "${text}". Aap aise bol sakte hain:\n• "Rahul ko 2 jeans 1200 rupaye ki aur ek shirt 800 rupaye ki de do"\n• "Rahul ne 1000 rupaye jama karaye"\n• "Aaj ki total sale batao"\n• "Low stock items batao"`,
    spokenReply: "Kripya customer ka naam, item ya report clear bolein.",
  };
}
