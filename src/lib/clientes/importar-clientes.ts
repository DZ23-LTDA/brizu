import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";
import type { LinhaDaPlanilha } from "@/lib/clientes/planilha-de-clientes";
import { gerarCsv } from "@/lib/comum/csv";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { MENSAGEM_TELEFONE_INVALIDO } from "@/lib/comum/phone";

/**
 * Importar clientes (migração 20261124003597). A prévia e a gravação usam a mesma regra, no banco: a tela só mostra.
 */

/** Mudou o texto, muda a data: ela fica gravada com cada importação. */
const VERSAO_DA_DECLARACAO = "2026-12-27";
export const DECLARACAO =
  "Declaro que estes clientes são da minha empresa, que posso usar os dados deles para atendê-los e que retirei da planilha quem pediu para ser apagado. Sei que importar não autoriza enviar ofertas: cada cliente precisa aceitar.";

const Conferencia = z.array(
  z.object({
    linha: z.number().int(),
    situacao: z.enum(["nova", "repetida", "ja_cadastrada", "arquivada", "em_conciliacao", "erro"]),
    motivo: z.string().nullable(),
    repete: z.number().int().nullable(),
  }),
);
export type LinhaConferida = z.infer<typeof Conferencia>[number];

const Importada = z.object({ criadas: z.number().int().nonnegative() });
const Desfeita = z.object({
  apagadas: z.number().int().nonnegative(),
  mantidas: z.number().int().nonnegative(),
});

const ERRO_AO_CONFERIR = "Não foi possível conferir a planilha. Tente de novo.";
const ERRO_AO_IMPORTAR =
  "Não foi possível confirmar a importação. Tente de novo: nenhum cliente entra duas vezes.";
const AVISO_JA_DESFEITA =
  "Esta importação já foi desfeita. Para trazer os clientes de novo, escolha a planilha outra vez.";
const ERRO_AO_DESFAZER = "Não foi possível desfazer. Nada foi apagado. Tente de novo.";
export const AVISO_PRAZO_DO_DESFAZER =
  "Já passaram 30 dias: esta importação não pode mais ser desfeita.";

export async function conferirClientes(
  shopId: string,
  linhas: LinhaDaPlanilha[],
): Promise<LinhaConferida[]> {
  const { data, error } = await supabase.rpc("brizu_conferir_importacao_de_clientes", {
    _shop_id: shopId,
    _linhas: linhas,
  });
  if (error) throw new Error(mensagemDeErroParaTela(error, ERRO_AO_CONFERIR));
  const lida = Conferencia.safeParse(data);
  if (!lida.success || lida.data.length !== linhas.length) throw new Error(ERRO_AO_CONFERIR);
  return lida.data;
}

/** Quantos clientes entraram. `chave` é a mesma em cada nova tentativa do mesmo envio. */
export async function importarClientes(
  shopId: string,
  chave: string,
  linhas: LinhaDaPlanilha[],
): Promise<number> {
  const { data, error } = await supabase.rpc("brizu_importar_clientes", {
    _shop_id: shopId,
    _chave: chave,
    _declaracao: VERSAO_DA_DECLARACAO,
    _linhas: linhas,
  });
  if (error?.message.includes("importacao_desfeita")) throw new Error(AVISO_JA_DESFEITA);
  if (error) throw new Error(mensagemDeErroParaTela(error, ERRO_AO_IMPORTAR));
  const lida = Importada.safeParse(data);
  if (!lida.success) throw new Error(ERRO_AO_IMPORTAR);
  return lida.data.criadas;
}

export async function desfazerImportacao(shopId: string, importacaoId: string) {
  const { data, error } = await supabase.rpc("brizu_desfazer_importacao_de_clientes", {
    _shop_id: shopId,
    _importacao_id: importacaoId,
  });
  if (error?.message.includes("prazo_do_desfazer")) throw new Error(AVISO_PRAZO_DO_DESFAZER);
  if (error) throw new Error(mensagemDeErroParaTela(error, ERRO_AO_DESFAZER));
  const lida = Desfeita.safeParse(data);
  if (!lida.success) throw new Error(ERRO_AO_DESFAZER);
  return lida.data;
}

export async function lerImportacoes(shopId: string) {
  const { data, error } = await supabase.rpc("brizu_importacoes_de_clientes", { _shop_id: shopId });
  if (error) throw new Error(mensagemDeErroParaTela(error));
  return data;
}

const MOTIVOS: Record<string, string> = {
  sem_nome: "Sem nome.",
  nome_longo: "O nome passa de 120 letras.",
  sem_telefone: "Sem telefone.",
  telefone_invalido: MENSAGEM_TELEFONE_INVALIDO,
  email_invalido: "O e-mail está errado.",
  aniversario_invalido: "O aniversário não é uma data. Use dia/mês/ano, como 25/12/1990.",
};

/** Por que a linha não entra, na língua de quem lê. */
export function explicarLinha(l: LinhaConferida): string {
  switch (l.situacao) {
    case "nova":
      return "Cliente novo.";
    case "repetida":
      return `Mesmo telefone da linha ${l.repete}. Vale a primeira.`;
    case "ja_cadastrada":
      return "Já é cliente. A ficha não muda.";
    case "arquivada":
      return "Este cliente está arquivado e continua arquivado.";
    case "em_conciliacao":
      return "O telefone está em Possíveis duplicadas. Resolva por lá.";
    case "erro":
      return MOTIVOS[l.motivo ?? ""] ?? "Confira os dados desta linha.";
  }
}

/** As linhas que ficaram de fora, com o motivo, para corrigir na planilha. */
export function csvDoQueFicouDeFora(
  linhas: readonly LinhaDaPlanilha[],
  conferidas: readonly LinhaConferida[],
): string {
  const porLinha = new Map(linhas.map((l) => [l.linha, l]));
  return gerarCsv([
    ["Linha", "Motivo", "Nome", "Telefone"],
    ...conferidas
      .filter((c) => c.situacao !== "nova")
      .map((c) => [
        c.linha,
        explicarLinha(c),
        porLinha.get(c.linha)?.nome,
        porLinha.get(c.linha)?.telefone,
      ]),
  ]);
}
