/**
 * Domínio próprio da vitrine (PLANO-BRIZU 1.232): leitura, cadastro e remoção. As rotinas do banco
 * só respondem à dona; a conferência do TXT é do servidor (dominio-proprio.functions.ts).
 */
import { supabase } from "@/integrations/supabase/client";

export type DominioDaLoja = {
  id: string;
  dominio: string;
  codigo: string;
  /** Pendente com o código vencido: adicionar de novo gera outro. */
  vencido: boolean;
  estado: "aguardando" | "ativo" | "problema";
};

export type DominiosDaLoja = {
  no_plano: boolean;
  /** Só a dona principal cadastra, confere e remove. */
  pode_mudar: boolean;
  dominios: DominioDaLoja[];
};

const MOTIVOS: Record<string, string> = {
  "23514": "Esse endereço não serve. Use um domínio seu, como suaempresa.com.br.",
  "54000": "Você já tem 3 domínios. Remova um antes de adicionar outro.",
  P0001: "O domínio próprio não faz parte do seu plano.",
  "42501": "Só a dona principal do estabelecimento mexe no domínio.",
};

const motivo = (codigo: string | undefined) =>
  MOTIVOS[codigo ?? ""] ?? "Não foi possível salvar agora. Tente de novo.";

export async function lerDominios(shopId: string): Promise<DominiosDaLoja> {
  const { data, error } = await supabase.rpc("brizu_dominios_da_loja", { _shop_id: shopId });
  if (error) throw new Error("Não foi possível ler os seus domínios.");
  return data as unknown as DominiosDaLoja;
}

export async function cadastrarDominio(shopId: string, dominio: string): Promise<void> {
  const { error } = await supabase.rpc("brizu_dominio_cadastrar", {
    _shop_id: shopId,
    _dominio: dominio.trim(),
  });
  if (error) throw new Error(motivo(error.code));
}

export async function removerDominio(shopId: string, id: string): Promise<void> {
  const { error } = await supabase.rpc("brizu_dominio_remover", { _shop_id: shopId, _id: id });
  if (error) throw new Error(motivo(error.code));
}
