/**
 * Vender produto do estoque na comanda (3485): o que dá para vender, a conta do que falta e a lista que a gestão confere.
 * A baixa é do banco, ao fechar a comanda; aqui é só o que a tela mostra antes.
 */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

export type ProdutoAVenda = {
  id: string;
  name: string;
  price_cents: number;
  stock_qty: number;
  unit: string;
};

export const chaveDosProdutosAVenda = (shopId: string) => ["produtos-a-venda", shopId];
export const chaveDasVendasSemEstoque = (shopId: string) => ["vendas-sem-estoque", shopId];

/** Preço zero é produto de uso, não de venda (é o que o cadastro diz): não aparece na comanda. */
export async function produtosAVenda(shopId: string): Promise<ProdutoAVenda[]> {
  const { data, error } = await supabase
    .from("products")
    .select("id, name, price_cents, stock_qty, unit")
    .eq("shop_id", shopId)
    .eq("active", true)
    .order("name", { ascending: true });
  if (error) throw error;
  return data.filter((p) => p.price_cents > 0);
}

export const quantidade = (n: number, unidade: string) =>
  `${n.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} ${unidade}`;

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Busca vazia não traz nada: a lista só aparece quando a pessoa digita. */
export function acharProdutos(produtos: ReadonlyArray<ProdutoAVenda>, busca: string) {
  const termo = semAcento(busca);
  return termo ? produtos.filter((p) => semAcento(p.name).includes(termo)) : [];
}

/** Produtos desta comanda que o estoque não cobre, com o que há de cada um. O mesmo produto em dois itens soma. */
export function faltaNoEstoque(
  itens: ReadonlyArray<{ product_id: string | null; quantity: number }>,
  produtos: ReadonlyArray<ProdutoAVenda>,
): Map<string, ProdutoAVenda> {
  const vendido = new Map<string, number>();
  for (const i of itens) {
    if (i.product_id) vendido.set(i.product_id, (vendido.get(i.product_id) ?? 0) + i.quantity);
  }
  return new Map(
    produtos.filter((p) => (vendido.get(p.id) ?? 0) > p.stock_qty).map((p) => [p.id, p]),
  );
}

const vendas = z.object({
  total: z.number(),
  vendas: z.array(
    z.object({
      id: z.number(),
      comanda_id: z.string(),
      produto: z.string(),
      unidade: z.string(),
      vendido: z.number(),
      baixado: z.number(),
      em: z.string(),
    }),
  ),
});

export async function vendasSemEstoque(shopId: string) {
  const { data, error } = await supabase.rpc("brizu_vendas_sem_estoque", { _shop_id: shopId });
  if (error) throw error;
  return vendas.parse(data);
}

export async function conferirVendaSemEstoque(id: number): Promise<void> {
  const { error } = await supabase.rpc("brizu_conferir_venda_sem_estoque", { _id: id });
  if (error) throw error;
}
