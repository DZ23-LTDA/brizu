import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import type { AdminRole, UserContext } from "@/lib/loja/active-context";
import { getContextualAdminRoles } from "@/lib/plataforma/rbac-matrix";
import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";

/*
 * Papéis do CONTEXTO ATIVO para o `beforeLoad` de /admin (decisão do orquestrador,
 * 02/12/2026). Antes o beforeLoad autorizava com `getMyRoles` (papéis de todas as lojas):
 * quem é admin na loja A e recepção na loja ativa B passava em /admin/servicos e só o
 * gate do layout redirecionava depois.
 *
 * A chave do contexto ativo fica no localStorage, então NÃO é confiável sozinha: daqui
 * sai só a LOJA. O papel vem do banco (`shop_members` da pessoa nessa loja), pela mesma
 * regra do `useUserContexts` (papel de membro de admin, loja do motor de agenda, chave
 * igual à que o hook montaria). Assim o beforeLoad decide com os mesmos papéis do gate do
 * layout (`getContextualAdminRoles`).
 *
 * Resultado:
 * - `papeis`: contexto de admin conferido; o beforeLoad decide com estes papéis.
 * - `sem_contexto_admin`: não há chave, ou ela é de outro tipo (profissional, cliente).
 * - `contexto_invalido`: chave de admin que não confere com o banco (loja de outro motor,
 *   não é membro, papel trocado ou forjado).
 * - `falha`: erro ao ler o banco.
 * Nos três últimos o beforeLoad decide como o gate do layout com contexto nulo (só o
 * super_admin da conta passa); os papéis da conta nunca liberam. Nunca devolve papéis de
 * outra loja.
 */
export type ContextoDoBeforeLoad =
  | { tipo: "papeis"; papeis: AppRoleStr[] }
  | { tipo: "sem_contexto_admin" }
  | { tipo: "contexto_invalido" }
  | { tipo: "falha" };

const PAPEIS_DE_ADMIN: AdminRole[] = ["owner", "admin", "manager", "reception"];

export type ChaveDeContexto = { kind: string; role: string; shopId: string };

/** "admin:reception:<loja>" → partes; qualquer outro formato → null. */
export function lerChaveDeContexto(chave: string | null): ChaveDeContexto | null {
  if (!chave) return null;
  const partes = chave.split(":");
  if (partes.length !== 3) return null;
  const [kind, role, shopId] = partes;
  if (!kind || !role || !shopId || shopId === "-") return null;
  return { kind, role, shopId };
}

type Resposta<T> = { data: T | null; error: unknown };

/** O mínimo do cliente do Supabase que esta conferência usa (para testar sem rede). */
export type ConsultaDeContexto = {
  membroDaLoja(userId: string, shopId: string): Promise<Resposta<{ role: string | null }>>;
  lojaDoMotor(shopId: string): Promise<Resposta<{ id: string }>>;
};

export async function papeisDoContextoAtivoAdmin(params: {
  userId: string;
  papeisDaConta: AppRoleStr[];
  chaveAtiva: string | null;
  consulta: ConsultaDeContexto;
}): Promise<ContextoDoBeforeLoad> {
  const chave = lerChaveDeContexto(params.chaveAtiva);
  if (!chave || chave.kind !== "admin") return { tipo: "sem_contexto_admin" };

  let membro: Resposta<{ role: string | null }>;
  let loja: Resposta<{ id: string }>;
  try {
    [membro, loja] = await Promise.all([
      params.consulta.membroDaLoja(params.userId, chave.shopId),
      params.consulta.lojaDoMotor(chave.shopId),
    ]);
  } catch {
    return { tipo: "falha" };
  }
  if (membro.error || loja.error) return { tipo: "falha" };
  if (!membro.data || !loja.data) return { tipo: "contexto_invalido" };

  const papelDeMembro = membro.data.role;
  if (!papelDeMembro || !PAPEIS_DE_ADMIN.includes(papelDeMembro as AdminRole)) {
    return { tipo: "contexto_invalido" };
  }
  // a chave guardada tem de ser a que o useUserContexts montaria (papel = o do banco):
  // chave velha (papel trocado) ou forjada não vale aqui nem no layout
  if (chave.role !== papelDeMembro) return { tipo: "contexto_invalido" };

  const contexto: UserContext = {
    key: `admin:${papelDeMembro}:${chave.shopId}`,
    kind: "admin",
    role: papelDeMembro as AdminRole,
    shopId: chave.shopId,
    label: "",
    path: "/admin",
  };
  return { tipo: "papeis", papeis: getContextualAdminRoles(params.papeisDaConta, contexto) };
}

/** Consulta real (Supabase), com o mesmo filtro de loja do `useUserContexts`. */
export function consultaDeContextoSupabase(supabase: {
  from: (tabela: string) => unknown;
}): ConsultaDeContexto {
  type Consulta<T> = {
    select: (c: string) => Consulta<T>;
    eq: (c: string, v: string) => Consulta<T>;
    limit: (n: number) => Promise<Resposta<T[]>>;
  };
  const de = <T>(tabela: string) => supabase.from(tabela) as Consulta<T>;
  // `limit(1)` e não `maybeSingle`: linha repetida não pode virar erro e travar o acesso;
  // vale a primeira, como no useUserContexts (que também não filtra status)
  const primeira = async <T>(q: Promise<Resposta<T[]>>): Promise<Resposta<T>> => {
    const r = await q;
    return { data: r.data?.[0] ?? null, error: r.error };
  };
  return {
    membroDaLoja: (userId, shopId) =>
      primeira(
        de<{ role: string | null }>("shop_members")
          .select("role")
          .eq("user_id", userId)
          .eq("shop_id", shopId)
          .limit(1),
      ),
    lojaDoMotor: (shopId) =>
      primeira(
        de<{ id: string }>("shops")
          .select("id")
          .eq("id", shopId)
          .eq("business_type", MOTOR_DE_AGENDA)
          .limit(1),
      ),
  };
}
