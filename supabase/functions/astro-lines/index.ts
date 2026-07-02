/**
 * POST /functions/v1/astro-lines
 *
 * Computes astrocartography lines for the authenticated user's birth data and
 * stores the result in public.astro_lines. See docs/astro-lines-api.md.
 *
 * Security model:
 * - Runs with the ANON key + the caller's JWT, so every DB access goes
 *   through RLS as the calling user. No service-role key.
 * - Entitlement is verified server-side (checkEntitlement) before computing.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  computeAstrocartography,
  DEFAULT_ORB_DEG,
  ENGINE_VERSION,
  zonedCivilToUtc,
} from "../_shared/astrocartography.ts";
import { US_CITIES } from "../_shared/cities.ts";

const FEATURE_KEY = "astrocartography";
const MIN_ORB = 0.5;
const MAX_ORB = 10;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface BirthInput {
  /** ISO 8601 UTC instant, e.g. "1994-11-01T13:47:00Z". Takes precedence if set. */
  utc?: string;
  /** Civil date "YYYY-MM-DD" (used with time + timezone or utc_offset_minutes). */
  date?: string;
  /** Civil time "HH:MM" (24h). */
  time?: string;
  /** IANA zone, e.g. "America/Chicago". */
  timezone?: string;
  /** Explicit offset override, e.g. -360 for CST. Used if timezone is absent. */
  utc_offset_minutes?: number;
  lat: number;
  lon: number;
}

interface RequestBody {
  birth: BirthInput;
  /** Optional link to an existing human_design_charts row. */
  chart_id?: string;
  orb_degrees?: number;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function parseBirthUtc(birth: BirthInput): Date {
  if (birth.utc) {
    const d = new Date(birth.utc);
    if (Number.isNaN(d.getTime())) throw new Error("birth.utc is not a valid ISO 8601 instant");
    return d;
  }
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth.date ?? "");
  const tm = /^(\d{2}):(\d{2})$/.exec(birth.time ?? "");
  if (!dm || !tm) throw new Error("birth requires either utc, or date (YYYY-MM-DD) + time (HH:MM)");
  const [y, mo, da] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const [hh, mi] = [Number(tm[1]), Number(tm[2])];
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mi > 59) {
    throw new Error("birth date/time out of range");
  }
  if (birth.timezone) {
    try {
      return zonedCivilToUtc(y, mo, da, hh, mi, birth.timezone);
    } catch {
      throw new Error(`unknown timezone: ${birth.timezone}`);
    }
  }
  if (typeof birth.utc_offset_minutes === "number" && Math.abs(birth.utc_offset_minutes) <= 14 * 60) {
    return new Date(Date.UTC(y, mo - 1, da, hh, mi) - birth.utc_offset_minutes * 60_000);
  }
  throw new Error("birth requires timezone (IANA) or utc_offset_minutes");
}

/**
 * INTEGRATION POINT — wire this to the existing entitlements source (M0 work).
 * The query below assumes a table `entitlements(user_id, feature, active)`
 * readable by the owner under RLS. It must NOT be writable by authenticated
 * users (no INSERT/UPDATE policies), so users cannot self-grant access.
 * The check runs server-side with the caller's JWT; a client-side flag is
 * never consulted.
 */
async function checkEntitlement(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("entitlements")
    .select("user_id")
    .eq("user_id", userId)
    .eq("feature", FEATURE_KEY)
    .eq("active", true)
    .maybeSingle();
  if (error) throw new Error(`entitlement check failed: ${error.message}`);
  return data !== null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return json(500, { error: "server misconfigured" });

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json(401, { error: "missing Authorization header" });

  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) return json(401, { error: "invalid or expired token" });
  const user = userData.user;

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "request body must be JSON" });
  }

  try {
    const entitled = await checkEntitlement(supabase, user.id);
    if (!entitled) return json(403, { error: "astrocartography requires an active entitlement" });
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }

  let birthUtc: Date;
  try {
    if (!body?.birth) throw new Error("missing birth");
    const { lat, lon } = body.birth;
    if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error("birth.lat/lon out of range");
    }
    birthUtc = parseBirthUtc(body.birth);
  } catch (e) {
    return json(400, { error: (e as Error).message });
  }

  const orbDeg = Math.min(MAX_ORB, Math.max(MIN_ORB, body.orb_degrees ?? DEFAULT_ORB_DEG));

  const result = computeAstrocartography(birthUtc, US_CITIES, { orbDeg });
  const results = {
    orb_degrees: orbDeg,
    birth_utc: birthUtc.toISOString(),
    gst_deg: result.gstDeg,
    positions: result.positions,
    cities: result.cities,
  };

  const { data: row, error: insertError } = await supabase
    .from("astro_lines")
    .insert({
      user_id: user.id,
      chart_id: body.chart_id ?? null,
      birth_data: {
        ...body.birth,
        resolved_utc: birthUtc.toISOString(),
      },
      orb_degrees: orbDeg,
      results,
      status: "ready",
      engine_version: ENGINE_VERSION,
    })
    .select("id, created_at")
    .single();
  if (insertError) return json(500, { error: `failed to store result: ${insertError.message}` });

  return json(200, { id: row.id, created_at: row.created_at, ...results });
});
