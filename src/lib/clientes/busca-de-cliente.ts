import { supabase } from "@/integrations/supabase/client";
import { soDigitos, telefoneNacional } from "@/lib/comum/phone";

export type ClienteAchado = { id: string; name: string; phone: string | null };

/** Texto colado maior que isto é cortado: o filtro vai na URL. */
export const TAMANHO_DA_BUSCA = 80;

/** Quantos a lista mostra; com mais que isso, pede-se para continuar digitando. */
export const CLIENTES_NA_LISTA = 20;

type FiltroDaBusca =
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

type ContaDeFidelidade = ClienteAchado & {
  contaId: string;
  points: number;
  cashback_cents: number;
  tier: string;
};

type LinhaDeFidelidade = {
  client_id: string;
  conta_id: string;
  name: string | null;
  phone: string | null;
  points: number;
  cashback_cents: number;
  tier: string;
};

/**
 * Contas de fidelidade da loja por pontos, com a mesma busca (nome ou telefone do
 * cliente). `id` é o do CLIENTE, que é quem se escolhe no resgate. O contato não
 * sai mais pela leitura direta (3661): vem pela função brizu_contas_de_fidelidade,
 * da própria loja, com teto e registro.
 */
export async function consultarContasDeFidelidade(shopId: string, termo: string, quantas: number) {
  const { data, error } = (await supabase.rpc("brizu_contas_de_fidelidade", {
    _shop_id: shopId,
    _busca: termo,
    _quantas: quantas,
  })) as unknown as { data: LinhaDeFidelidade[] | null; error: { message: string } | null };
  if (error) throw new Error(error.message);
  const contas: ContaDeFidelidade[] = (data ?? []).map((a) => ({
    id: a.client_id,
    contaId: a.conta_id,
    name: a.name ?? "—",
    phone: a.phone ?? null,
    points: a.points,
    cashback_cents: a.cashback_cents,
    tier: a.tier,
  }));
  return { contas: contas.slice(0, quantas), mais: contas.length > quantas };
}

/**
 * Uma página de clientes da loja para a busca de cliente, um além do que a lista
 * mostra. O contato (telefone) não sai mais pela leitura direta (3661): vem pela
 * função brizu_lista_de_clientes, da própria loja, com teto e registro.
 */
export async function consultarClientes(
  shopId: string,
  termo: string,
): Promise<{ data: ClienteAchado[] | null; error: { message: string } | null }> {
  const r = (await supabase.rpc("brizu_lista_de_clientes", {
    _shop_id: shopId,
    _segmento: null,
    _busca: termo,
    _cursor: null,
    _tamanho: CLIENTES_NA_LISTA + 1,
  })) as unknown as {
    data: { fichas: Array<{ id: string; name: string; phone: string | null }> } | null;
    error: { message: string } | null;
  };
  if (r.error || !r.data) {
    return { data: null, error: r.error ?? { message: "Não foi possível buscar os clientes." } };
  }
  const data: ClienteAchado[] = (r.data.fichas ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    phone: f.phone ?? null,
  }));
  return { data, error: null };
}
