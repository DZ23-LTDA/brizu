/**
 * Indicação de um estabelecimento para outro (20261124003760). Quem decide é o banco: a recusa vem sem o motivo, porque dizê-lo
 * confirmaria o e-mail ou o telefone de outra pessoa.
 */
import { buildPublicUrl } from "@/lib/infra/public-url";

export type IndicacoesDoEstabelecimento = {
  codigo: string | null;
  total: number;
  indicados: { nome: string; criada_em: string }[];
  indicado_por: string | null;
  pode_informar: boolean;
};

const RESPOSTAS: Record<string, string> = {
  registrada: "Indicação registrada.",
  ja_tem: "Este estabelecimento já tem uma indicação registrada.",
  fora_do_prazo: "O prazo de 7 dias para informar quem indicou já passou.",
  nao_aceito: "Este código não vale para o seu estabelecimento. Confira com quem indicou.",
  limite: "Foram muitas tentativas. Espere uma hora e tente de novo.",
};

export const FALHA_AO_INFORMAR = "Não foi possível registrar a indicação agora. Tente de novo.";

export const AVISO_DE_QUEM_VE =
  "Quem indicou vai ver o nome do seu estabelecimento e a data. Não vê o seu plano. Você pode tirar a indicação quando quiser.";

export function textoDaResposta(resposta: string): string {
  return RESPOSTAS[resposta] ?? FALHA_AO_INFORMAR;
}

/** Passa pelo cadastro: quem recebe o link ainda não tem conta. Quem já entrou segue direto. */
export function linkDaIndicacao(codigo: string): string {
  const volta = encodeURIComponent(`/comecar?indicacao=${codigo}`);
  return buildPublicUrl(`/login?cadastro=1&redirect=${volta}`);
}
