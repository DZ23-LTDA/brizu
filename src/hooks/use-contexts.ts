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
} from "@/lib/loja/active-context";

const ADMIN_ROLES: AdminRole[] = ["owner", "admin", "manager", "reception"];

/** Rótulo em português de cada papel (a única lista do projeto: telas de equipe e contextos usam esta). */
export const ROLE_LABEL: Record<string, string> = {
  super_admin: "Super Admin",
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  reception: "Recepção",
  professional: "Profissional",
  customer: "Cliente",
  user: "Usuário",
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

const SEM_CONTEXTOS: UserContext[] = [];

/** evento que faz TODAS as instâncias do hook lerem os contextos de novo */
const EVENTO_RELER = "dz23:contexts-reload";

export function useUserContexts() {
  const { user, loading: authLoading } = useAuth();
  // contextos AMARRADOS ao usuário que os leu: trocou de conta, a lista da
  // anterior some já no render (nem uma releitura que falha a mantém) — Codex,
  // rodada 1 do 2.3g
  const [lidos, setLidos] = useState<{ dono: string | null; lista: UserContext[] }>({
    dono: null,
    lista: [],
  });
  const [loading, setLoading] = useState(true);
  // leitura que falhou (PLANO-BRIZU 2.3g): antes o erro era engolido e a lista
  // saía só com o que veio, como se a pessoa não tivesse as outras lojas. Os
  // contextos continuam sendo os que carregaram (quem usa o hook não quebra);
  // `erro` diz que podem estar incompletos e `recarregar` lê de novo
  // a falha também é do usuário que leu (o aviso de uma conta não passa para outra)
  const [erroDe, setErroDe] = useState<string | null>(null);
  const [releitura, setReleitura] = useState(0);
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
    const reler = () => setReleitura((n) => n + 1);
    window.addEventListener(EVENTO_RELER, reler);
    return () => window.removeEventListener(EVENTO_RELER, reler);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLidos({ dono: null, lista: [] });
      setErroDe(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const uid = user.id;

        // Fetch in parallel — all real data, no mocks.
        const [rolesRes, membersRes, profsRes, clientsRes] = await Promise.all([
          supabase.from("user_roles").select("role").eq("user_id", uid),
          supabase.from("shop_members").select("shop_id, role").eq("user_id", uid),
          supabase.rpc("my_professional_records"),
          // inclusive a ficha que espera confirmação: o contexto de cliente continua (3336)
          supabase.rpc("brizu_minhas_fichas"),
        ]);
        if (cancelled) return;

        const roles = (rolesRes.data ?? []).map((r) => r.role as string);

        // Collect distinct shop ids we need names for
        const shopIds = new Set<string>();
        (membersRes.data ?? []).forEach((m) => m.shop_id && shopIds.add(m.shop_id));
        (profsRes.data ?? []).forEach((p) => p.shop_id && shopIds.add(p.shop_id));
        (clientsRes.data ?? []).forEach((c) => c.shop_id && shopIds.add(c.shop_id));

        const shopsMap = new Map<string, string>();
        let falhou = Boolean(
          rolesRes.error || membersRes.error || profsRes.error || clientsRes.error,
        );
        if (shopIds.size > 0) {
          const { data: shopsData, error: shopsError } = await supabase
            .from("shops")
            .select("id, name")
            .in("id", Array.from(shopIds))
            .eq("business_type", MOTOR_DE_AGENDA);
          if (shopsError) falhou = true;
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
          const shopName = shopsMap.get(shopId) ?? "Estabelecimento";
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
          const shopName = shopsMap.get(shopId) ?? "Estabelecimento";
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
          const shopName = shopsMap.get(shopId) ?? "Estabelecimento";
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
        setLidos({ dono: uid, lista: out });
        setErroDe(falhou ? uid : null);
        setLoading(false);
      } catch {
        // falha de rede (promessa rejeitada): antes o carregamento ficava girando
        // para sempre; agora avisa e mantém só os contextos já lidos DESTE usuário
        if (cancelled) return;
        setErroDe(user.id);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading, releitura]);

  const contexts = user && lidos.dono === user.id ? lidos.lista : SEM_CONTEXTOS;
  const erro = Boolean(user) && erroDe === user?.id;
  const active = contexts.find((c) => c.key === activeKey) ?? null;

  const setActive = useCallback((key: string | null) => {
    setActiveContextKey(key);
    setActiveKeyState(key);
  }, []);

  const recarregar = useCallback(() => {
    window.dispatchEvent(new Event(EVENTO_RELER));
  }, []);

  return {
    contexts,
    active,
    activeKey,
    setActive,
    // conta nova ainda sem leitura própria conta como carregando (o render da
    // troca, antes do efeito, não pode parecer "sem lojas")
    loading: authLoading || loading || Boolean(user && lidos.dono !== user.id && !erro),
    erro,
    recarregar,
  };
}
