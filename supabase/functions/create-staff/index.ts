import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function getPublishableOrAnonKey(): string {
  const pubJson = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (pubJson) {
    try {
      const parsed = JSON.parse(pubJson);
      if (parsed?.default) return String(parsed.default);
    } catch {
      // ignore
    }
  }
  return Deno.env.get("SUPABASE_ANON_KEY") ?? "";
}

function getSecretOrServiceKey(): string {
  const secJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secJson) {
    try {
      const parsed = JSON.parse(secJson);
      if (parsed?.default) return String(parsed.default);
    } catch {
      // ignore
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = getPublishableOrAnonKey();
  const service = getSecretOrServiceKey();
  const authHeader = req.headers.get("Authorization");

  if (!url || !anon || !service) {
    return json({ error: "Server configuration error: missing Supabase environment variables" }, 500);
  }
  if (!authHeader) return json({ error: "Missing authorization header" }, 401);

  const callerClient = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const {
    data: { user },
    error: userError,
  } = await callerClient.auth.getUser(token);

  if (userError || !user) return json({ error: "Invalid or expired session" }, 401);

  const { data: callerProfile, error: profileError } = await callerClient
    .from("profiles")
    .select("business_id, role")
    .eq("id", user.id)
    .single();

  if (profileError || callerProfile?.role !== "owner") {
    return json({ error: "Only the shop owner can create staff accounts" }, 403);
  }

  let body: { email?: string; password?: string; full_name?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON payload" }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const fullName = String(body.full_name || "Staff").trim() || "Staff";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Enter a valid staff email address" }, 400);
  }
  if (password.length < 8) {
    return json({ error: "Password must be at least 8 characters" }, 400);
  }

  const admin = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { count, error: countError } = await callerClient
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("business_id", callerProfile.business_id)
    .eq("role", "staff");

  if (countError) return json({ error: countError.message }, 500);
  if ((count ?? 0) >= 2) {
    return json({ error: "This shop already has 2 staff accounts (maximum allowed)" }, 409);
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
    app_metadata: { skip_owner_trigger: "true" },
  });

  if (createError || !created.user) {
    return json({ error: createError?.message || "Could not create staff user" }, 400);
  }

  // GoTrue inserts auth.users before applying custom app_metadata in some versions,
  // so handle_new_owner() may have created a temporary profile + orphan business.
  // Check and cleanly reassign to the owner's business with role='staff'.
  const { data: existingProf } = await admin
    .from("profiles")
    .select("id, business_id")
    .eq("id", created.user.id)
    .maybeSingle();

  let profileWriteError: { message: string } | null = null;
  if (existingProf) {
    const { error: updErr } = await admin
      .from("profiles")
      .update({
        business_id: callerProfile.business_id,
        email,
        full_name: fullName,
        role: "staff",
      })
      .eq("id", created.user.id);
    profileWriteError = updErr;
    if (!updErr && existingProf.business_id && existingProf.business_id !== callerProfile.business_id) {
      await admin.from("businesses").delete().eq("id", existingProf.business_id);
    }
  } else {
    const { error: insErr } = await admin.from("profiles").insert({
      id: created.user.id,
      business_id: callerProfile.business_id,
      email,
      full_name: fullName,
      role: "staff",
    });
    profileWriteError = insErr;
  }

  if (profileWriteError) {
    await admin.auth.admin.deleteUser(created.user.id);
    return json({ error: profileWriteError.message }, 500);
  }

  await admin.from("audit_logs").insert({
    business_id: callerProfile.business_id,
    actor_id: user.id,
    actor_role: callerProfile.role,
    source: "edge_function",
    action: "create_staff",
    entity_type: "profile",
    entity_id: created.user.id,
    details: { email, full_name: fullName },
  });

  return json({
    success: true,
    staff: { id: created.user.id, email, full_name: fullName, role: "staff" },
  });
});
