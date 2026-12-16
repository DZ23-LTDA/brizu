import { supabase } from "@/integrations/supabase/client";
import { soDigitos, telefoneNacional } from "@/lib/comum/phone";

export type ClienteAchado = { id: string; name: string; phone: string | null };

/** Texto colado maior que isto é cortado: o filtro vai na URL. */
export const TAMANHO_DA_BUSCA = 80;

/** Quantos a lista mostra; com mais que isso, pede-se para continuar digitando. */
export const CLIENTES_NA_LISTA = 20;

export type FiltroDaBusca =
  | { coluna: "phone"; operador: "like"; valor: string }
  | { coluna: "name"; operador: "imatch"; valor: string };

// nome digitado sem acento acha o nome com acento (e vice-versa)
const COM_ACENTO: Record<string, string> = {
  a: "[aáàâãäAÁÀÂÃÄ]",
  c: "[cçCÇ]",
  e: "[eéèêëEÉÈÊË]",
  i: "[iíìîïIÍÌÎÏ]",
  n: "[nñNÑ]",
  o: "[oóòôõöOÓÒÔÕÖ]",
  u: "[uúùûüUÚÙÛÜ]",
};

/**
 * O que procurar. Texto só de número e sinais de telefone é telefone, na forma
 * da ficha (DDD + número, sem 55: src/lib/comum/phone.ts), inteiro ou um pedaço. O
 * resto é nome. Nada digitado: null (os primeiros por nome).
 */
export function filtroDaBusca(termo: string): FiltroDaBusca | null {
  const texto = termo.trim().slice(0, TAMANHO_DA_BUSCA);
  if (!texto) return null;
  if (/^[\d\s()+.-]+$/.test(texto)) {
    let digitos = telefoneNacional(texto);
    if (!digitos) {
      digitos = soDigitos(texto);
      // pedaço digitado com o 55 na frente: a ficha não o guarda
      if (texto.startsWith("+55") || (digitos.startsWith("55") && digitos.length >= 12))
        digitos = digitos.slice(2);
    }
    if (!digitos) return null;
    return { coluna: "phone", operador: "like", valor: `%${digitos}%` };
  }
  const padrao = Array.from(texto.normalize("NFD").replace(/\p{M}/gu, ""), (letra) => {
    const acentos = COM_ACENTO[letra.toLowerCase()];
    return acentos ?? letra.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");
  }).join("");
  return { coluna: "name", operador: "imatch", valor: padrao };
}

export type ContaDeFidelidade = ClienteAchado & {
  contaId: string;
  points: number;
  cashback_cents: number;
  tier: string;
};

/**
 * Contas de fidelidade da loja por pontos, com a mesma busca (nome ou telefone do
 * cliente). `id` é o do CLIENTE, que é quem se escolhe no resgate.
 */
export async function consultarContasDeFidelidade(shopId: string, termo: string, quantas: number) {
  let consulta = supabase
    .from("loyalty_accounts")
    .select("id, points, cashback_cents, tier, client_id, clients!inner(name, phone)")
    .eq("shop_id", shopId);
  const filtro = filtroDaBusca(termo);
  if (filtro) consulta = consulta.filter(`clients.${filtro.coluna}`, filtro.operador, filtro.valor);
  const { data, error } = await consulta
    .order("points", { ascending: false })
    .order("id")
    .limit(quantas + 1);
  if (error) throw error;
  const contas: ContaDeFidelidade[] = (data ?? []).map((a) => ({
    id: a.client_id,
    contaId: a.id,
    name: a.clients?.name ?? "—",
    phone: a.clients?.phone ?? null,
    points: a.points,
    cashback_cents: a.cashback_cents,
    tier: a.tier,
  }));
  return { contas: contas.slice(0, quantas), mais: contas.length > quantas };
}

/** Uma página de clientes da loja (a RLS decide o que se lê), um além do que a lista mostra. */
export function consultarClientes(shopId: string, termo: string) {
  let consulta = supabase.from("clients").select("id, name, phone").eq("shop_id", shopId);
  const filtro = filtroDaBusca(termo);
  if (filtro) consulta = consulta.filter(filtro.coluna, filtro.operador, filtro.valor);
  return consulta
    .order("name")
    .order("id")
    .limit(CLIENTES_NA_LISTA + 1);
}
