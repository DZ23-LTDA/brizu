import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

type Resposta<T> = { data: T; error: { message: string } | null };

/**
 * Leitura das telas da plataforma: a que falhou para com erro, nunca vira lista vazia nem zero
 * (R64 V18: "nenhum banido" com o banco fora do ar é informação falsa).
 */
export function lido<T>(resposta: Resposta<T>, oQue: string): NonNullable<T> {
  if (resposta.error || resposta.data == null) {
    logger.error("[plataforma] leitura falhou", { oQue, erro: resposta.error?.message });
    throw new Error(`Não foi possível ler ${oQue}. Tente de novo.`);
  }
  return resposta.data;
}

const POR_PAGINA = 1000;

/** Todas as contas do Auth, página a página (a API devolve no máximo 1.000 por vez). */
export async function todasAsContas(admin: SupabaseClient<Database>): Promise<User[]> {
  // por id: conta criada durante a leitura empurra a última de uma página para a seguinte
  const contas = new Map<string, User>();
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: POR_PAGINA });
    const { users } = lido({ data: error ? null : data, error }, "as contas");
    const antes = contas.size;
    for (const conta of users) contas.set(conta.id, conta);
    if (users.length < POR_PAGINA) return [...contas.values()];
    // página cheia sem ninguém novo: a lista está se repetindo e nunca chegaria ao fim
    if (contas.size === antes) {
      logger.error("[plataforma] a lista de contas veio repetida", { page });
      throw new Error("A lista de contas veio repetida do serviço de login. Tente de novo.");
    }
  }
}

/**
 * O último acesso da própria pessoa: a entrada do suporte também conta como acesso no Auth, e a lista diria que a
 * pessoa entrou quando ela não entrou.
 */
export async function ultimoAcesso(admin: SupabaseClient<Database>) {
  const trocados = lido(await admin.rpc("brizu_acessos_sem_o_suporte"), "os últimos acessos");
  const daPessoa = new Map(trocados.map((t) => [t.user_id, t.ultimo_acesso]));
  return (conta: Pick<User, "id" | "last_sign_in_at">) =>
    daPessoa.has(conta.id) ? (daPessoa.get(conta.id) ?? null) : (conta.last_sign_in_at ?? null);
}

/** Totais da plataforma para a Sofia. Só depois de conferido o super_admin com o segundo fator. */
export async function totaisDaPlataforma(admin: SupabaseClient<Database>) {
  const [lojas, profissionais, contas] = await Promise.all([
    admin.from("shops").select("id", { count: "exact", head: true }),
    admin.from("professionals").select("id", { count: "exact", head: true }).eq("active", true),
    admin.from("profiles").select("id", { count: "exact", head: true }),
  ]);
  const total = (r: { count: number | null; error: { message: string } | null }, oQue: string) =>
    lido({ data: r.count, error: r.error }, oQue);
  return {
    shops_total: total(lojas, "os estabelecimentos"),
    professionals_active: total(profissionais, "os profissionais"),
    users_total: total(contas, "as contas"),
  };
}
