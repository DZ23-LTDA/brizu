import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { useEffect, useState, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./use-auth";
import {
  type UserContext,
  type AdminRole,
  buildContextKey,
  getActiveContextKey,
  setActiveContextKey,
} from "@/lib/active-context";

const ADMIN_ROLES: AdminRole[] = ["owner", "admin", "manager", "reception"];

const ROLE_LABEL: Record<string, string> = {
  super_admin: "Super Admin",
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  reception: "Recepção",
  professional: "Profissional",
  customer: "Cliente",
};

const ROLE_RANK: Record<string, number> = {
  owner: 1,
  admin: 2,
  manager: 3,
  reception: 4,
};

function pickAdminRole(roles: string[], member?: string | null): AdminRole {
  // Prefer shop_members.role; fall back to highest global role intersected with admin set.
  if (member && ADMIN_ROLES.includes(member as AdminRole)) return member as AdminRole;
  const found = ADMIN_ROLES.filter((r) => roles.includes(r)).sort(
    (a, b) => (ROLE_RANK[a] ?? 99) - (ROLE_RANK[b] ?? 99),
  )[0];
  return found ?? "admin";
}

export function useUserContexts() {
  const { user, loading: authLoading } = useAuth();
  const [contexts, setContexts] = useState<UserContext[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeKey, setActiveKeyState] = useState<string | null>(getActiveContextKey());

  useEffect(() => {
    function onChange(e: Event) {
      const detail = (e as CustomEvent<string | null>).detail ?? null;
      setActiveKeyState(detail);
    }
    window.addEventListener("dz23:context-changed", onChange);
    return () => window.removeEventListener("dz23:context-changed", onChange);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setContexts([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      const uid = user.id;

      // Fetch in parallel — all real data, no mocks.
      const [rolesRes, membersRes, profsRes, clientsRes] = await Promise.all([
        supabase.from("user_roles").select("role").eq("user_id", uid),
        supabase.from("shop_members").select("shop_id, role").eq("user_id", uid),
        supabase.rpc("my_professional_records"),
        supabase.from("clients").select("id, shop_id").eq("auth_user_id", uid),
      ]);
      if (cancelled) return;

      const roles = (rolesRes.data ?? []).map((r) => r.role as string);

      // Collect distinct shop ids we need names for
      const shopIds = new Set<string>();
      (membersRes.data ?? []).forEach((m) => m.shop_id && shopIds.add(m.shop_id));
      (profsRes.data ?? []).forEach((p) => p.shop_id && shopIds.add(p.shop_id));
      (clientsRes.data ?? []).forEach((c) => c.shop_id && shopIds.add(c.shop_id));

      const shopsMap = new Map<string, string>();
      if (shopIds.size > 0) {
        const { data: shopsData } = await supabase
          .from("shops")
          .select("id, name")
          .in("id", Array.from(shopIds))
          .eq("business_type", MOTOR_DE_AGENDA);
        (shopsData ?? []).forEach((s) => shopsMap.set(s.id as string, (s.name as string) ?? ""));
      }

      const out: UserContext[] = [];

      // ADM MASTER fora do menu do site (ordem do proprietario, 07/11/2026):
      // o painel da plataforma deixou de aparecer no seletor de contexto do
      // usuario. ele vive em adm.dz23.com.br, com login proprio, para nao se
      // misturar com o menu da loja. super_admin continua existindo como papel
      // (os guards e as APIs usam), so nao e mais um item de menu.
      // Admin-type contexts: one per shop where user is a member
      const seenAdminShops = new Set<string>();
      for (const m of membersRes.data ?? []) {
        const memberRole = m.role as string | null;
        if (!memberRole || !ADMIN_ROLES.includes(memberRole as AdminRole)) continue;
        const shopId = m.shop_id as string;
        if (!shopId || !shopsMap.has(shopId) || seenAdminShops.has(shopId)) continue;
        seenAdminShops.add(shopId);
        const role = pickAdminRole(roles, memberRole);
        const shopName = shopsMap.get(shopId) ?? "Loja";
        out.push({
          key: buildContextKey({ kind: "admin", role, shopId }),
          kind: "admin",
          role,
          shopId,
          shopName,
          label: `${shopName} (${ROLE_LABEL[role]})`,
          path: "/admin",
        });
      }

      // Professional contexts
      for (const p of profsRes.data ?? []) {
        if (!p.active) continue;
        const shopId = p.shop_id as string;
        if (!shopId || !shopsMap.has(shopId)) continue;
        const shopName = shopsMap.get(shopId) ?? "Loja";
        out.push({
          key: buildContextKey({ kind: "professional", role: "professional", shopId }),
          kind: "professional",
          role: "professional",
          shopId,
          shopName,
          label: `${shopName} (Profissional)`,
          path: "/professional",
        });
      }

      // Customer contexts: one per shop where user is a client
      const seenCustomerShops = new Set<string>();
      for (const c of clientsRes.data ?? []) {
        const shopId = c.shop_id as string;
        if (!shopId || !shopsMap.has(shopId) || seenCustomerShops.has(shopId)) continue;
        seenCustomerShops.add(shopId);
        const shopName = shopsMap.get(shopId) ?? "Loja";
        out.push({
          key: buildContextKey({ kind: "customer", role: "customer", shopId }),
          kind: "customer",
          role: "customer",
          shopId,
          shopName,
          label: `${shopName} (Cliente)`,
          path: "/app",
        });
      }

      // Always-on fallback: every authenticated user gets the generic /app surface.
      if (!out.some((c) => c.path === "/app")) {
        out.push({
          key: buildContextKey({ kind: "customer", role: "customer" }),
          kind: "customer",
          role: "customer",
          label: "Minha conta",
          path: "/app",
        });
      }

      if (cancelled) return;
      setContexts(out);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  const active = contexts.find((c) => c.key === activeKey) ?? null;

  const setActive = useCallback((key: string | null) => {
    setActiveContextKey(key);
    setActiveKeyState(key);
  }, []);

  return {
    contexts,
    active,
    activeKey,
    setActive,
    loading: authLoading || loading,
  };
}
