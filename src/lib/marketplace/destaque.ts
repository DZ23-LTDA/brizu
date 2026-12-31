/**
 * Destaque patrocinado (migração 20261124003640): formas que os RPCs devolvem e as frases das recusas.
 * As regras (vaga, rodízio, vencimento, venda desligada) moram no banco.
 */

export const DIAS_DOS_PACOTES = [7, 15, 30] as const;

export type Pacote = { dias: number; preco_cents: number | null };

export type ItemDoPainel = {
  id: string;
  nome: string;
  slug: string;
  dias: number;
  fim: string;
  origem: "plataforma" | "compra";
  /** nulo: tem destaque, mas está esperando a vez no rodízio (ou saiu da vitrine) */
  posicao: number | null;
};

export type GrupoDoPainel = {
  uf: string;
  city_slug: string;
  ramo: string;
  participantes: number;
  itens: ItemDoPainel[];
};

export type PainelDoDestaque = {
  venda_ligada: boolean;
  vagas: number;
  max_participantes: number;
  pacotes: Pacote[];
  grupos: GrupoDoPainel[];
};

export type EstabelecimentoParaDestaque = {
  shop_id: string;
  nome: string;
  ramos: string[];
  cidade: string | null;
  uf: string | null;
  assumido: boolean;
  na_vitrine: boolean;
};

export type DestaqueDaLoja = {
  venda_ligada: boolean;
  vagas: number;
  assumido: boolean;
  na_vitrine: boolean;
  /** só vem com a venda ligada */
  pacotes: Pacote[] | null;
  /** quando terminou o destaque anterior (vencido ou encerrado) */
  ultimo_fim: string | null;
  atual: {
    fim: string;
    ramo: string;
    cidade: string | null;
    uf: string;
    participantes: number;
    no_ar: boolean;
    mudou_de_lugar: boolean;
  } | null;
};

const RECUSAS: Record<string, string> = {
  perfil_nao_assumido: "Só um perfil assumido pelo dono pode ser destacado.",
  fora_da_vitrine:
    "O estabelecimento não está aparecendo na vitrine (agenda online, serviços e horários). Resolva isso antes.",
  ramo_invalido: "Esse ramo não é deste estabelecimento.",
  sem_cidade: "Falta a cidade e a sigla do estado no cadastro.",
  ja_tem_destaque: "Este estabelecimento já tem um destaque em andamento.",
  sem_vaga: "Sem vaga nesta cidade e neste ramo. Uma vaga abre quando um destaque vencer.",
  loja_indisponivel: "Estabelecimento não encontrado.",
  pacote_invalido: "Escolha 7, 15 ou 30 dias.",
  motivo_invalido: "Escreva o motivo (de 10 a 500 caracteres).",
  destaque_indisponivel: "Este destaque já terminou.",
  sem_preco: "Para ligar a venda, informe o preço dos três pacotes.",
  preco_invalido: "O preço precisa ser de R$ 0,01 a R$ 100.000,00.",
  vagas_invalidas:
    "As posições vão de 1 a 10, e o máximo de estabelecimentos vai das posições a 100.",
  so_super_admin: "Entre de novo com o segundo fator para continuar.",
};

/** A frase da recusa do banco; erro desconhecido nunca vaza o texto interno. */
export function fraseDaRecusa(erro: { message?: string } | null | undefined): string {
  return RECUSAS[erro?.message ?? ""] ?? "Não foi possível concluir. Tente de novo.";
}
