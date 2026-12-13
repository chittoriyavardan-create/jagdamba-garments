import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function normalizeIndianPhone(raw: string): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  const stripped = digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  if (stripped.length === 10) return "91" + stripped;
  return stripped;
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
  if (!url || !anon) return json({ error: "Server configuration missing" }, 500);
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
    .select("business_id, role")
    .eq("id", user.id)
    .single();
  if (profErr || !profile) return json({ error: "Business profile not found" }, 403);

  const waToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  const waPhoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const cloudApiConfigured = Boolean(waToken && waPhoneId);

  if (req.method === "GET") {
    return json({ cloudApiConfigured });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: {
    customerId?: string | null;
    phone?: string;
    message?: string;
    messageType?: "reminder" | "invoice" | "payment_confirmation" | "custom";
    action?: "send" | "log_click_to_chat" | "status";
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  if (body.action === "status") {
    return json({ cloudApiConfigured });
  }

  const normalizedPhone = normalizeIndianPhone(body.phone || "");
  const messageText = String(body.message || "").trim();
  const messageType = body.messageType || "custom";

  if (!normalizedPhone || normalizedPhone.length < 10) {
    return json({ error: "Valid customer mobile number is required" }, 400);
  }
  if (!messageText) {
    return json({ error: "Message text cannot be empty" }, 400);
  }

  const waUrl = `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(messageText)}`;

  // If Cloud API is not configured or user explicitly logs click-to-chat, never pretend message was sent via API
  if (!cloudApiConfigured || body.action === "log_click_to_chat") {
    if (body.action === "log_click_to_chat") {
      await userClient.from("whatsapp_logs").insert({
        business_id: profile.business_id,
        customer_id: body.customerId || null,
        phone: normalizedPhone,
        message_type: messageType,
        message_text: messageText,
        channel: "click_to_chat",
        status: "opened_link",
        created_by: user.id,
      });
    }
    return json({
      sent: false,
      cloudApiConfigured,
      channel: "click_to_chat",
      phone: normalizedPhone,
      waUrl,
      message: cloudApiConfigured
        ? "Prepared click-to-chat link."
        : "Prepared WhatsApp message link — tap Send in WhatsApp to deliver.",
    });
  }

  // Send via Meta WhatsApp Business Cloud API
  try {
    const graphRes = await fetch(`https://graph.facebook.com/v21.0/${waPhoneId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${waToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: normalizedPhone,
        type: "text",
        text: { preview_url: false, body: messageText },
      }),
    });
    const graphData = await graphRes.json();

    if (!graphRes.ok) {
      const errMsg = graphData?.error?.message || `WhatsApp API error (${graphRes.status})`;
      await userClient.from("whatsapp_logs").insert({
        business_id: profile.business_id,
        customer_id: body.customerId || null,
        phone: normalizedPhone,
        message_type: messageType,
        message_text: messageText,
        channel: "cloud_api",
        status: "failed",
        error_message: errMsg,
        created_by: user.id,
      });
      return json(
        {
          sent: false,
          cloudApiConfigured: true,
          channel: "cloud_api",
          error: errMsg,
          waUrl,
        },
        502,
      );
    }

    const msgId = graphData?.messages?.[0]?.id || null;
    await userClient.from("whatsapp_logs").insert({
      business_id: profile.business_id,
      customer_id: body.customerId || null,
      phone: normalizedPhone,
      message_type: messageType,
      message_text: messageText,
      channel: "cloud_api",
      status: "sent",
      provider_message_id: msgId,
      created_by: user.id,
    });

    await userClient.from("audit_logs").insert({
      business_id: profile.business_id,
      actor_id: user.id,
      actor_role: profile.role,
      source: "edge_function",
      action: "send_whatsapp",
      entity_type: "whatsapp_message",
      entity_id: msgId || undefined,
      details: { customer_id: body.customerId, phone: normalizedPhone, message_type: messageType },
    });

    return json({
      sent: true,
      cloudApiConfigured: true,
      channel: "cloud_api",
      providerMessageId: msgId,
      phone: normalizedPhone,
    });
  } catch (err) {
    return json(
      {
        sent: false,
        cloudApiConfigured: true,
        error: err instanceof Error ? err.message : "Network error calling WhatsApp Cloud API",
        waUrl,
      },
      502,
    );
  }
});
