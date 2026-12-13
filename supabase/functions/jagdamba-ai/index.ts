import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  BusinessContext,
  buildBillPreview,
  computeBusinessReport,
  findCustomersByName,
  findInventoryMatches,
  istDateStr,
  loadBusinessContext,
  money,
} from "./db_tools.ts";
import { runFallbackAssistant } from "./fallback.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const TOOL_DECLARATIONS = [
  {
    name: "search_customers",
    description: "Search shop customers by name or phone number and get their balances.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Customer name or phone substring." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_customer_ledger",
    description: "Get full ledger, recent purchases, udhaar entries, and payment history for a specific customer.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        customer_id: { type: "STRING" },
      },
    },
  },
  {
    name: "prepare_bill_preview",
    description:
      "Prepare a bill preview card (NEVER saves to database directly). Use for creating a new bill or modifying the current draftBill (e.g. adding items or changing discount/tax/paid amount).",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING", description: "Customer name" },
        customer_id: { type: "STRING", description: "Existing customer UUID if known" },
        phone: { type: "STRING", description: "10-digit mobile if new customer" },
        items: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              item_name: { type: "STRING" },
              quantity: { type: "NUMBER" },
              rate: { type: "NUMBER" },
            },
            required: ["item_name", "quantity", "rate"],
          },
        },
        discount: { type: "NUMBER", description: "Discount amount in INR" },
        tax_rate: { type: "NUMBER", description: "GST/tax percentage if overriding business default" },
        paid_amount: { type: "NUMBER", description: "Amount received immediately with bill" },
        payment_method: { type: "STRING", description: "cash, upi, card, or bank_transfer" },
        note: { type: "STRING" },
      },
      required: ["customer_name", "items"],
    },
  },
  {
    name: "prepare_payment_preview",
    description: "Prepare a payment receipt confirmation card (NEVER saves directly without user confirmation).",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        amount: { type: "NUMBER" },
        payment_method: { type: "STRING", description: "cash, upi, card, or bank_transfer" },
        paid_on: { type: "STRING", description: "YYYY-MM-DD date" },
        note: { type: "STRING" },
      },
      required: ["customer_name", "amount"],
    },
  },
  {
    name: "prepare_udhaar_preview",
    description: "Prepare a manual udhaar/debit entry confirmation card for a customer.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        amount: { type: "NUMBER" },
        note: { type: "STRING" },
      },
      required: ["customer_name", "amount"],
    },
  },
  {
    name: "prepare_customer_create",
    description: "Prepare a confirmation card to create a new customer.",
    parameters: {
      type: "OBJECT",
      properties: {
        name: { type: "STRING" },
        phone: { type: "STRING" },
        opening_balance: { type: "NUMBER" },
      },
      required: ["name"],
    },
  },
  {
    name: "prepare_customer_update",
    description: "Prepare a confirmation card to update an existing customer's phone or name.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        new_phone: { type: "STRING" },
        new_name: { type: "STRING" },
      },
      required: ["customer_name"],
    },
  },
  {
    name: "query_inventory",
    description: "Check garment stock levels, prices, or low-stock items.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Product name, color, or category; leave empty for all or low stock." },
        only_low_stock: { type: "BOOLEAN" },
      },
    },
  },
  {
    name: "prepare_stock_update",
    description: "Prepare an inventory stock addition/adjustment or selling price update card for confirmation.",
    parameters: {
      type: "OBJECT",
      properties: {
        item_name: { type: "STRING" },
        add_qty: { type: "NUMBER", description: "Quantity to add (positive) or subtract" },
        new_selling_price: { type: "NUMBER", description: "New selling price if updating price" },
        purchase_price: { type: "NUMBER" },
        category: { type: "STRING" },
        color: { type: "STRING" },
        size: { type: "STRING" },
      },
      required: ["item_name"],
    },
  },
  {
    name: "get_business_report",
    description:
      "Get real sales, collections, pending udhaar, profit (from costed items and expenses), top customers, top products, today vs yesterday comparison, and last month payment reports.",
    parameters: {
      type: "OBJECT",
      properties: {
        report_type: {
          type: "STRING",
          description: "today | yesterday_compare | this_month | last_month_payments | pending_udhaar | highest_udhaar | profit | top_customers | top_products | summary",
        },
      },
      required: ["report_type"],
    },
  },
  {
    name: "get_last_bill",
    description: "Fetch the most recent saved bill/invoice (or latest bill for a specific customer).",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
      },
    },
  },
  {
    name: "prepare_whatsapp_message",
    description: "Prepare a WhatsApp message preview (payment reminder, invoice share, payment confirmation, or custom message) for user confirmation.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        message_type: { type: "STRING", description: "reminder | invoice | payment_confirmation | custom" },
        custom_text: { type: "STRING" },
      },
      required: ["customer_name", "message_type"],
    },
  },
  {
    name: "open_customer_account",
    description: "Instruct the UI to open a customer's account ledger modal.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
      },
      required: ["customer_name"],
    },
  },
];

async function executeConfirmedAction(
  userClient: SupabaseClient,
  businessId: string,
  userId: string,
  role: string,
  payload: Record<string, unknown>,
) {
  const type = String(payload.type || "");
  const idempotencyKey = String(payload.idempotencyKey || crypto.randomUUID());

  if (type === "bill_preview") {
    let customerId = payload.customerId as string | null;
    if (!customerId) {
      const name = String(payload.customerName || "").trim();
      if (!name) throw new Error("Customer name is required");
      const { data: createdCust, error: custErr } = await userClient
        .from("customers")
        .insert({
          business_id: businessId,
          name,
          phone: String(payload.phone || "").trim(),
          opening_balance: 0,
        })
        .select("id")
        .single();
      if (custErr) throw new Error("Could not create customer: " + custErr.message);
      customerId = createdCust.id;
    }

    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const items = rawItems.map((it: Record<string, unknown>) => ({
      item_name: String(it.item_name || "").trim(),
      quantity: Number(it.quantity || 1),
      rate: Number(it.rate || 0),
      inventory_id: it.inventory_id || null,
      cost_price: it.cost_price !== undefined && it.cost_price !== null ? Number(it.cost_price) : null,
    }));

    const { data, error } = await userClient.rpc("create_sale_v2", {
      p_customer_id: customerId,
      p_items: items,
      p_discount: Number(payload.discount || 0),
      p_tax_rate: Number(payload.taxRate || 0),
      p_paid: Number(payload.paidAmount || 0),
      p_payment_method: String(payload.paymentMethod || "cash"),
      p_note: String(payload.note || ""),
      p_idempotency_key: idempotencyKey,
      p_source: String(payload.source || "ai_voice"),
    });
    if (error) throw new Error(error.message);

    // Load full saved sale so frontend can immediately generate PDF or send WhatsApp
    const { data: fullSale } = await userClient
      .from("sales")
      .select("*, sale_items(*), customers(id, name, phone)")
      .eq("id", data.sale_id)
      .single();

    return {
      success: true,
      actionType: "bill_saved",
      result: data,
      sale: fullSale,
      message: data.duplicate
        ? `Yeh bill pehle hi save ho chuka tha (${data.invoice_number}). Duplicate entry rok di gayi.`
        : `Bill ${data.invoice_number} save ho gaya! Total: ${money(data.total)}, Balance Due: ${money(data.balance)}.`,
    };
  }

  if (type === "payment_preview") {
    const { data, error } = await userClient.rpc("record_payment_v2", {
      p_customer_id: payload.customerId,
      p_amount: Number(payload.amount),
      p_paid_on: payload.paidOn || istDateStr(),
      p_payment_method: String(payload.paymentMethod || "cash"),
      p_note: String(payload.note || "Payment via Jagdamba AI"),
      p_idempotency_key: idempotencyKey,
      p_source: String(payload.source || "ai_voice"),
    });
    if (error) throw new Error(error.message);
    return {
      success: true,
      actionType: "payment_saved",
      result: data,
      message: data.duplicate
        ? `Yeh payment pehle hi record ho chuki thi. Duplicate entry rok di gayi.`
        : `${payload.customerName} ke ${money(Number(payload.amount))} (${String(payload.paymentMethod || "cash").toUpperCase()}) record ho gaye.`,
    };
  }

  if (type === "udhaar_preview") {
    const { data, error } = await userClient.rpc("add_udhaar_v2", {
      p_customer_id: payload.customerId,
      p_amount: Number(payload.amount),
      p_entry_date: payload.entryDate || istDateStr(),
      p_note: String(payload.note || "Udhaar entry via Jagdamba AI"),
      p_idempotency_key: idempotencyKey,
      p_source: String(payload.source || "ai_voice"),
    });
    if (error) throw new Error(error.message);
    return {
      success: true,
      actionType: "udhaar_saved",
      result: data,
      message: data.duplicate
        ? "Yeh udhaar entry pehle hi record ho chuki thi."
        : `${payload.customerName} ke khate mein ${money(Number(payload.amount))} udhaar add ho gaya.`,
    };
  }

  if (type === "customer_create_preview") {
    const name = String(payload.name || "").trim();
    if (!name) throw new Error("Customer name is required");
    const { data, error } = await userClient
      .from("customers")
      .insert({
        business_id: businessId,
        name,
        phone: String(payload.phone || "").trim(),
        opening_balance: Math.max(0, Number(payload.openingBalance || 0)),
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    await userClient.from("audit_logs").insert({
      business_id: businessId,
      actor_id: userId,
      actor_role: role,
      source: "ai_voice",
      action: "create_customer",
      entity_type: "customer",
      entity_id: data.id,
      details: { name, phone: data.phone },
    });
    return {
      success: true,
      actionType: "customer_created",
      customer: data,
      message: `Naya customer "${data.name}" save ho gaya.`,
    };
  }

  if (type === "customer_update_preview") {
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (payload.newPhone !== undefined && String(payload.newPhone).trim() !== "") {
      updates.phone = String(payload.newPhone).trim();
    }
    if (payload.newName !== undefined && String(payload.newName).trim() !== "") {
      updates.name = String(payload.newName).trim();
    }
    const { data, error } = await userClient
      .from("customers")
      .update(updates)
      .eq("id", payload.customerId)
      .select()
      .single();
    if (error) throw new Error(error.message);
    await userClient.from("audit_logs").insert({
      business_id: businessId,
      actor_id: userId,
      actor_role: role,
      source: "ai_voice",
      action: "update_customer",
      entity_type: "customer",
      entity_id: data.id,
      details: updates,
    });
    return {
      success: true,
      actionType: "customer_updated",
      customer: data,
      message: `${data.name} ki details update ho gayi (Mobile: ${data.phone || "—"}).`,
    };
  }

  if (type === "inventory_price_update") {
    const newPrice = Number(payload.newPrice);
    if (Number.isNaN(newPrice) || newPrice < 0) throw new Error("Valid selling price required");
    const { data, error } = await userClient
      .from("inventory")
      .update({ selling_price: newPrice, updated_at: new Date().toISOString() })
      .eq("id", payload.inventoryId)
      .select()
      .single();
    if (error) throw new Error(error.message);
    await userClient.from("audit_logs").insert({
      business_id: businessId,
      actor_id: userId,
      actor_role: role,
      source: "ai_voice",
      action: "update_inventory_price",
      entity_type: "inventory",
      entity_id: data.id,
      details: { name: data.name, old_price: payload.oldPrice, new_price: newPrice },
    });
    return {
      success: true,
      actionType: "inventory_updated",
      item: data,
      message: `${data.name} ka selling price ${money(newPrice)} set kar diya gaya.`,
    };
  }

  if (type === "stock_update_preview") {
    const addQty = Math.trunc(Number(payload.addQty || 0));
    if (payload.inventoryId) {
      const { data: curr, error: currErr } = await userClient
        .from("inventory")
        .select("*")
        .eq("id", payload.inventoryId)
        .single();
      if (currErr || !curr) throw new Error("Inventory item not found");
      const nextQty = curr.quantity + addQty;
      if (nextQty < 0) throw new Error("Stock cannot be negative");
      const { data, error } = await userClient
        .from("inventory")
        .update({ quantity: nextQty, updated_at: new Date().toISOString() })
        .eq("id", curr.id)
        .select()
        .single();
      if (error) throw new Error(error.message);
      await userClient.from("stock_movements").insert({
        business_id: businessId,
        inventory_id: curr.id,
        change_qty: addQty,
        reason: addQty >= 0 ? "restock" : "adjustment",
        note: "Updated via Jagdamba AI",
        created_by: userId,
      });
      return {
        success: true,
        actionType: "inventory_updated",
        item: data,
        message: `${data.name} ka stock update ho gaya: ${curr.quantity} → ${nextQty} pcs.`,
      };
    } else {
      if (addQty < 0) throw new Error("Initial quantity cannot be negative");
      const { data, error } = await userClient
        .from("inventory")
        .insert({
          business_id: businessId,
          name: String(payload.name || "").trim(),
          category: String(payload.category || "Garments"),
          color: String(payload.color || ""),
          size: String(payload.size || ""),
          purchase_price: Math.max(0, Number(payload.purchasePrice || 0)),
          selling_price: Math.max(0, Number(payload.sellingPrice || 0)),
          quantity: addQty,
        })
        .select()
        .single();
      if (error) throw new Error(error.message);
      await userClient.from("stock_movements").insert({
        business_id: businessId,
        inventory_id: data.id,
        change_qty: addQty,
        reason: "initial",
        note: "Added via Jagdamba AI",
        created_by: userId,
      });
      return {
        success: true,
        actionType: "inventory_created",
        item: data,
        message: `Naya stock item "${data.name}" (${addQty} pcs) add ho gaya.`,
      };
    }
  }

  throw new Error(`Unsupported action type: ${type}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const authHeader = req.headers.get("Authorization");
  if (!url || !anon) return json({ error: "Server configuration error" }, 500);
  if (!authHeader) return json({ error: "Missing authorization" }, 401);

  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
  });
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const {
    data: { user },
    error: userError,
  } = await userClient.auth.getUser(token);
  if (userError || !user) return json({ error: "Invalid or expired session" }, 401);

  const { data: profile, error: profErr } = await userClient
    .from("profiles")
    .select("business_id, role, full_name")
    .eq("id", user.id)
    .single();
  if (profErr || !profile) return json({ error: "Business profile not found" }, 403);

  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  const waConfigured = Boolean(Deno.env.get("WHATSAPP_ACCESS_TOKEN") && Deno.env.get("WHATSAPP_PHONE_NUMBER_ID"));

  if (req.method === "GET") {
    return json({
      aiProvider: { configured: Boolean(geminiKey), provider: geminiKey ? "gemini" : "rule_fallback" },
      whatsappConfigured: waConfigured,
    });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  try {
    if (body.mode === "status") {
      return json({
        aiProvider: { configured: Boolean(geminiKey), provider: geminiKey ? "gemini" : "rule_fallback" },
        whatsappConfigured: waConfigured,
      });
    }

    if (body.mode === "execute_action") {
      const actionPayload = (body.actionPayload || {}) as Record<string, unknown>;
      const outcome = await executeConfirmedAction(userClient, profile.business_id, user.id, profile.role, actionPayload);
      return json(outcome);
    }

    const userMessage = String(body.message || "").trim();
    if (!userMessage) return json({ error: "Message is required" }, 400);

    const ctx = await loadBusinessContext(userClient, profile.business_id);
    const draftBill = (body.draftBill as Record<string, unknown> | null) || null;

    // If no LLM API key is configured, run deterministic fallback honestly
    if (!geminiKey) {
      const fb = runFallbackAssistant(userMessage, ctx, draftBill);
      return json({
        ...fb,
        aiProvider: { configured: false, provider: "rule_fallback", missingKey: "GEMINI_API_KEY" },
      });
    }

    // Gemini 2.5 Flash Function Calling Loop
    const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
    const systemInstruction = `You are "JAGDAMBA AI", the smart, friendly, trustworthy voice business assistant for "${ctx.business.name}" (an Indian garments shop).
User role: ${profile.role} (${profile.full_name || "Shopkeeper"}). Today (IST): ${istDateStr()}.
Language: Understand and reply naturally in the user's language (Hindi, Hinglish, or English). Keep spoken responses concise, clear, and polite.
Business Defaults: Default tax rate = ${ctx.business.default_tax_rate}%, Low stock threshold = ${ctx.business.low_stock_threshold}.
Active Draft Bill (if user says "discount kar do" or "aur add karo", modify this): ${draftBill ? JSON.stringify(draftBill) : "None"}.
Known Customers (${ctx.customers.length}): ${ctx.customers.slice(0, 40).map((c) => `${c.name}(due:${c.balance},ph:${c.phone || "none"})`).join(", ")}.
Inventory Items (${ctx.inventory.length}): ${ctx.inventory.slice(0, 40).map((i) => `${i.name}[${i.color}/${i.size}](qty:${i.quantity},sell:${i.selling_price})`).join(", ")}.

CRITICAL RULES:
1. NEVER invent customer balances, sales figures, stock counts, or profits. Always call tools to get real database data.
2. NEVER save a bill, payment, udhaar, stock update, customer change, or WhatsApp message without returning a preview tool (`prepare_*`) so the user can review and confirm in the UI card.
3. If the user modifies an active draft bill (e.g. "Is bill mein 200 discount kar do" or "Ek jeans aur add karo 700 ki"), call `prepare_bill_preview` with the full updated items/discount/customer from Active Draft Bill.
4. For `get_business_report` profit questions, clearly distinguish sales, collections, pending udhaar, and profit (only from items with cost_price and recorded expenses).
5. If stock quantity or price is missing when adding a brand new item, ask the user or pass what is known without fabricating.`;

    const contents: Array<Record<string, unknown>> = [
      ...history.map((m: Record<string, unknown>) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: String(m.text || "") }],
      })),
      { role: "user", parts: [{ text: userMessage }] },
    ];

    let pendingAction: Record<string, unknown> | null = null;
    const cards: Array<Record<string, unknown>> = [];
    let uiAction: Record<string, unknown> | null = null;
    let finalReply = "";

    const runTool = (name: string, args: Record<string, unknown>) => {
      switch (name) {
        case "search_customers": {
          const list = findCustomersByName(ctx, String(args.query || ""));
          return { count: list.length, customers: list.slice(0, 15) };
        }
        case "get_customer_ledger": {
          const matches = args.customer_id
            ? ctx.customers.filter((c) => c.id === args.customer_id)
            : findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { found: false };
          const c = matches[0];
          const cSales = ctx.sales.filter((s) => s.customer_id === c.id).slice(0, 8);
          const cPays = ctx.payments.filter((p) => p.customer_id === c.id).slice(0, 10);
          const cUdh = ctx.udhaarAdjustments.filter((u) => u.customer_id === c.id).slice(0, 8);
          cards.push({ type: "customer_ledger", customer: c, sales: cSales, payments: cPays });
          return { found: true, customer: c, recentSales: cSales, recentPayments: cPays, udhaarAdjustments: cUdh };
        }
        case "prepare_bill_preview": {
          const items = Array.isArray(args.items) ? (args.items as Array<{ item_name: string; quantity: number; rate: number }>) : [];
          pendingAction = buildBillPreview(ctx, {
            customerId: (args.customer_id as string) || undefined,
            customerName: (args.customer_name as string) || undefined,
            phone: (args.phone as string) || undefined,
            items,
            discount: args.discount !== undefined ? Number(args.discount) : Number(draftBill?.discount || 0),
            taxRate: args.tax_rate !== undefined ? Number(args.tax_rate) : undefined,
            paidAmount: args.paid_amount !== undefined ? Number(args.paid_amount) : Number(draftBill?.paidAmount || 0),
            paymentMethod: (args.payment_method as string) || undefined,
            note: (args.note as string) || undefined,
          });
          return { prepared: true, preview: pendingAction };
        }
        case "prepare_payment_preview": {
          const matches = findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { error: `Customer "${args.customer_name}" not found` };
          const c = matches[0];
          const amount = Number(args.amount || 0);
          pendingAction = {
            type: "payment_preview",
            idempotencyKey: crypto.randomUUID(),
            customerId: c.id,
            customerName: c.name,
            amount,
            paymentMethod: String(args.payment_method || "cash").toLowerCase(),
            paidOn: String(args.paid_on || istDateStr()),
            note: String(args.note || "Payment via Jagdamba AI"),
            currentBalance: c.balance,
            newBalance: Math.max(0, Number((c.balance - amount).toFixed(2))),
          };
          return { prepared: true, preview: pendingAction };
        }
        case "prepare_udhaar_preview": {
          const matches = findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { error: `Customer "${args.customer_name}" not found` };
          const c = matches[0];
          const amount = Number(args.amount || 0);
          pendingAction = {
            type: "udhaar_preview",
            idempotencyKey: crypto.randomUUID(),
            customerId: c.id,
            customerName: c.name,
            amount,
            entryDate: istDateStr(),
            note: String(args.note || "Udhaar entry via Jagdamba AI"),
            currentBalance: c.balance,
            newBalance: Number((c.balance + amount).toFixed(2)),
          };
          return { prepared: true, preview: pendingAction };
        }
        case "prepare_customer_create": {
          pendingAction = {
            type: "customer_create_preview",
            idempotencyKey: crypto.randomUUID(),
            name: String(args.name || "").trim(),
            phone: String(args.phone || "").trim(),
            openingBalance: Number(args.opening_balance || 0),
          };
          return { prepared: true, preview: pendingAction };
        }
        case "prepare_customer_update": {
          const matches = findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { error: `Customer "${args.customer_name}" not found` };
          const c = matches[0];
          pendingAction = {
            type: "customer_update_preview",
            idempotencyKey: crypto.randomUUID(),
            customerId: c.id,
            name: c.name,
            oldPhone: c.phone,
            newPhone: String(args.new_phone || ""),
            newName: args.new_name ? String(args.new_name) : undefined,
          };
          return { prepared: true, preview: pendingAction };
        }
        case "query_inventory": {
          const onlyLow = Boolean(args.only_low_stock);
          const q = String(args.query || "").trim();
          const list = onlyLow
            ? ctx.inventory.filter((i) => i.quantity <= i.low_stock_threshold)
            : q
              ? findInventoryMatches(ctx, q)
              : ctx.inventory;
          cards.push({ type: "inventory_list", title: onlyLow ? "Low Stock Items" : "Inventory", items: list });
          return { count: list.length, items: list };
        }
        case "prepare_stock_update": {
          const nameQuery = String(args.item_name || "").trim();
          const matches = findInventoryMatches(ctx, nameQuery);
          const existing = matches[0] || null;
          if (args.new_selling_price !== undefined && existing && args.add_qty === undefined) {
            pendingAction = {
              type: "inventory_price_update",
              idempotencyKey: crypto.randomUUID(),
              inventoryId: existing.id,
              name: existing.name,
              oldPrice: existing.selling_price,
              newPrice: Number(args.new_selling_price),
            };
            return { prepared: true, preview: pendingAction };
          }
          pendingAction = {
            type: "stock_update_preview",
            idempotencyKey: crypto.randomUUID(),
            inventoryId: existing?.id || null,
            name: existing?.name || nameQuery,
            addQty: Number(args.add_qty || 0),
            currentQty: existing?.quantity ?? 0,
            purchasePrice: args.purchase_price !== undefined ? Number(args.purchase_price) : existing?.purchase_price ?? 0,
            sellingPrice: args.new_selling_price !== undefined ? Number(args.new_selling_price) : existing?.selling_price ?? 0,
            category: String(args.category || existing?.category || "Garments"),
            color: String(args.color || existing?.color || ""),
            size: String(args.size || existing?.size || ""),
            isNewItem: !existing,
          };
          return { prepared: true, preview: pendingAction };
        }
        case "get_business_report": {
          const r = computeBusinessReport(ctx, String(args.report_type || "summary"));
          if (args.report_type === "pending_udhaar" || args.report_type === "highest_udhaar") {
            cards.push({ type: "pending_udhaar_list", customers: r.pendingCustomers, totalPending: r.totalPendingUdhaar });
          } else if (args.report_type === "top_customers") {
            cards.push({ type: "top_customers", customers: r.topCustomers });
          } else if (args.report_type === "top_products") {
            cards.push({ type: "top_products", products: r.topProducts });
          } else if (args.report_type === "last_month_payments") {
            cards.push({ type: "payment_report", title: `Payments (${r.lastMonth})`, total: r.lastMonthSummary.collections, payments: r.lastMonthSummary.payments });
          } else {
            cards.push({ type: "business_summary", report: r });
          }
          return r;
        }
        case "get_last_bill": {
          const custName = String(args.customer_name || "").trim();
          const sale = custName
            ? ctx.sales.find((s) => s.customer_name.toLowerCase().includes(custName.toLowerCase()))
            : ctx.sales[0];
          if (!sale) return { found: false };
          cards.push({ type: "sale_detail", sale });
          return { found: true, sale };
        }
        case "prepare_whatsapp_message": {
          const matches = findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { error: `Customer "${args.customer_name}" not found` };
          const c = matches[0];
          const mType = String(args.message_type || "reminder");
          const lastSale = ctx.sales.find((s) => s.customer_id === c.id);
          let text = String(args.custom_text || "").trim();
          if (!text) {
            if (mType === "invoice" && lastSale) {
              text = `Namaste ${c.name},\n\n${ctx.business.name} Invoice (${lastSale.invoice_number || lastSale.id.slice(0, 8)}):\nItems: ${lastSale.items.map((i) => `${i.item_name} x${i.quantity}`).join(", ")}\nTotal: ${money(lastSale.total)}\nPaid: ${money(lastSale.paid_amount)}\nBalance Due: ${money(lastSale.balance)}\n\nThank you!`;
            } else if (mType === "payment_confirmation") {
              text = `Namaste ${c.name},\n\nThank you for your payment to ${ctx.business.name}. Your current pending balance is ${money(c.balance)}.`;
            } else {
              text = `Namaste ${c.name},\n\n${ctx.business.name} ki taraf se reminder:\nAapka pending balance ${money(c.balance)} hai. Dhanyavad!`;
            }
          }
          pendingAction = {
            type: "whatsapp_preview",
            idempotencyKey: crypto.randomUUID(),
            customerId: c.id,
            customerName: c.name,
            phone: c.phone,
            messageType: mType,
            message: text,
          };
          return { prepared: true, preview: pendingAction };
        }
        case "open_customer_account": {
          const matches = findCustomersByName(ctx, String(args.customer_name || ""));
          if (!matches.length) return { error: `Customer "${args.customer_name}" not found` };
          uiAction = { type: "open_customer", customerId: matches[0].id };
          return { opened: true, customer: matches[0] };
        }
        default:
          return { error: `Unknown tool: ${name}` };
      }
    };

    const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"];
    let activeModelIndex = 0;

    for (let step = 0; step < 4; step++) {
      let gRes: Response | null = null;
      let gData: Record<string, unknown> = {};

      while (activeModelIndex < GEMINI_MODELS.length) {
        const modelName = GEMINI_MODELS[activeModelIndex];
        gRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": geminiKey,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemInstruction }] },
              contents,
              tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
              generationConfig: { temperature: 0.25 },
            }),
          },
        );
        gData = await gRes.json();
        if (gRes.ok) break;
        const errMsg = String((gData?.error as Record<string, unknown>)?.message || "");
        if (
          (gRes.status === 404 || /no longer available|not found|deprecated/i.test(errMsg)) &&
          activeModelIndex < GEMINI_MODELS.length - 1
        ) {
          activeModelIndex += 1;
          continue;
        }
        break;
      }

      if (!gRes || !gRes.ok) {
        const msg = String((gData?.error as Record<string, unknown>)?.message || `Gemini API error (${gRes?.status})`);
        // Fall back gracefully if Gemini quota/key fails, while reporting clearly
        const fb = runFallbackAssistant(userMessage, ctx, draftBill);
        return json({
          ...fb,
          aiProvider: { configured: true, provider: "gemini_fallback", warning: msg },
        });
      }

      const candidate = gData?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      contents.push({ role: "model", parts });

      const fnCalls = parts.filter((p: Record<string, unknown>) => p.functionCall);
      if (!fnCalls.length) {
        finalReply = parts.map((p: Record<string, unknown>) => p.text || "").join("").trim();
        break;
      }

      const fnResponses = [];
      for (const part of fnCalls) {
        const fc = part.functionCall as { name: string; args?: Record<string, unknown> };
        const result = runTool(fc.name, fc.args || {});
        fnResponses.push({
          functionResponse: {
            name: fc.name,
            response: { result },
          },
        });
      }
      contents.push({ role: "user", parts: fnResponses });
    }

    if (!finalReply) {
      finalReply = "Kaam taiyar hai, kripya neeche preview check karein.";
    }

    return json({
      reply: finalReply,
      spokenReply: finalReply.replace(/[*_`#]/g, "").slice(0, 320),
      pendingAction,
      cards,
      uiAction,
      aiProvider: { configured: true, provider: "gemini", model: GEMINI_MODELS[activeModelIndex] },
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "AI processing error" }, 500);
  }
});
