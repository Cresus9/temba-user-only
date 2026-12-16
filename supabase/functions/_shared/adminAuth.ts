// deno-lint-ignore-file no-explicit-any
/**
 * Admin-only edge functions: the caller is the service role, or a signed-in user whose
 * profiles.role is 'ADMIN' (same check as Temba-admin delete-user / ticket-scan).
 */
import {
  probeProjectServiceRole,
  readUnverifiedJwt,
  serviceRoleClaimsOk,
  serviceRoleJwtSignatureOk,
  timingSafeEqual,
} from "./finalizeAuth.ts";

export type AdminCaller = { kind: "service_role" } | { kind: "admin"; userId: string };

export function bearerOf(req: Request): string {
  const h = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
}

export async function isServiceRoleBearer(bearer: string, env: {
  serviceRoleKey: string;
  supabaseUrl: string;
  jwtSecret: string;
  probe?: (token: string) => Promise<boolean>;
}): Promise<boolean> {
  if (!bearer) return false;
  if (env.serviceRoleKey && timingSafeEqual(bearer, env.serviceRoleKey)) return true;
  if (bearer.startsWith("sb_publishable_") || bearer.startsWith("sb_anon_")) return false;
  const jwt = readUnverifiedJwt(bearer);
  if (jwt) {
    if (!serviceRoleClaimsOk(jwt, env.supabaseUrl, Math.floor(Date.now() / 1000))) return false;
    if (env.jwtSecret && await serviceRoleJwtSignatureOk(jwt, env.jwtSecret)) return true;
    return env.probe ? env.probe(bearer) : false;
  }
  if (bearer.startsWith("sb_secret_") && env.probe) return env.probe(bearer);
  return false;
}

/** null = not allowed. `admin` is a service-role client. */
export async function authorizeAdmin(req: Request, admin: any): Promise<AdminCaller | null> {
  const bearer = bearerOf(req);
  if (!bearer) return null;
  const supabaseUrl = (globalThis as any).Deno?.env?.get("SUPABASE_URL") || "";
  const env = (globalThis as any).Deno?.env;
  if (await isServiceRoleBearer(bearer, {
    serviceRoleKey: env?.get("SUPABASE_SERVICE_ROLE_KEY") || "",
    supabaseUrl,
    jwtSecret: env?.get("SUPABASE_JWT_SECRET") || env?.get("JWT_SECRET") || "",
    probe: (token) => probeProjectServiceRole(supabaseUrl, token),
  })) return { kind: "service_role" };

  const { data, error } = await admin.auth.getUser(bearer);
  const userId = data?.user?.id;
  if (error || !userId) return null;
  const { data: profile } = await admin.from("profiles").select("role").eq("user_id", userId).maybeSingle();
  return profile?.role === "ADMIN" ? { kind: "admin", userId } : null;
}
