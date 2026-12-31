/**
 * O emissor de nota fiscal do estabelecimento: o que a tela e o servidor dividem (R66). Sem segredo e sem rede.
 *
 * Três emissores com nomes parecidos e donos diferentes: "Emissor do Brizu" é o motor de notas da própria plataforma;
 * Contora e OpenNota (empresa WTL) são serviços de terceiros, que entram nas fatias deles. Emissor só aparece na tela
 * quando existe código que fala com ele.
 */
export const EMISSOR_DO_BRIZU = "motor_brizu";
export const NOME_DO_EMISSOR = "Emissor do Brizu";

/** Tamanho máximo de "Como aparece na nota" (o mesmo do banco). */
export const TEXTO_NA_NOTA_MAX = 200;

/** O que o emissor respondeu quando a chave não serve. Fica gravado até a próxima conferência. */
export const MOTIVOS_DA_CHAVE = {
  chave_recusada: "O emissor não aceitou esta chave. Confira se copiou inteira, ou gere outra lá.",
  conta_parada: "O emissor aceitou a chave, mas a conta ou a permissão dela não deixa usar.",
  falta_cadastro: "Falta preencher os dados fiscais do estabelecimento no emissor.",
  varios_cadastros:
    "Esta chave serve a mais de um estabelecimento ou município. Use uma chave só para este.",
  chave_de_producao:
    "Esta chave é a de emissão de verdade, que ainda não está aberta. Use a do ambiente de testes.",
  chave_de_homologacao:
    "Esta chave é a do ambiente de testes. Use a chave de emissão de verdade deste estabelecimento.",
  falta_cnpj_no_emissor: "Falta informar no emissor o CNPJ de quem presta o serviço.",
  cnpj_diferente:
    "O CNPJ no emissor não é o deste estabelecimento. Confira os dois cadastros antes de continuar.",
  falta_codigo: "Falta informar no emissor o código do serviço. Quem sabe qual é o seu contador.",
} as const;
export type MotivoDaChave = keyof typeof MOTIVOS_DA_CHAVE;

/** Falhas do próprio teste: não dizem nada sobre a chave, então não ficam gravadas. */
export const FALHAS_DO_TESTE = {
  emissor_fora: "O emissor não respondeu agora. Tente de novo em alguns minutos.",
  chave_ilegivel:
    "Não conseguimos abrir a chave guardada. Tente de novo. Se continuar, cadastre a chave outra vez.",
  falta_cnpj: "Cadastre o CNPJ do estabelecimento em Configurações antes de testar.",
} as const;
export type FalhaDoTeste = keyof typeof FALHAS_DO_TESTE;

/** Por que o pedido não foi feito. */
export const RECUSAS = {
  indisponivel: "O emissor ainda não está disponível.",
  entrar_de_novo: "Para sua segurança, entre de novo na sua conta e repita.",
  suporte: "O suporte do Brizu não vê nem muda a nota fiscal. Isso é só do estabelecimento.",
  sem_permissao: "Você não tem permissão para fazer isso neste estabelecimento.",
  mudou: "Outra pessoa mudou esta configuração agora há pouco. Confira como ficou e repita.",
  muitas_tentativas: "Muitas tentativas em sequência. Aguarde um pouco e repita.",
  nao_encontrado: "Este serviço não existe mais. Atualize a tela.",
} as const;
export type Recusa = keyof typeof RECUSAS;

export type EmissorNaTela = {
  /** falso = ainda não dá para cadastrar chave (sem endereço do motor ou sem a confirmação extra) */
  aberto: boolean;
  podeRemover: boolean;
  temCnpj: boolean;
  chave: null | {
    final: string;
    versao: string;
    situacao: "sem_teste" | "certa" | "com_problema" | "cnpj_mudou";
    motivo: MotivoDaChave | null;
    testadaEm: string | null;
    codigo: string | null;
  };
  historico: Array<{
    quando: string;
    quem: string | null;
    acao: "cadastrou" | "trocou" | "removeu";
    final: string;
  }>;
  servicos: Array<{ id: string; nome: string; texto: string | null; codigo: string | null }>;
};

/** "06.01.01" ou "060101" → "060101"; fora do formato, null. */
export function codigoDeServico(digitado: string): string | null {
  const so = digitado.replace(/[.\s-]/g, "");
  return /^[0-9]{6}$/.test(so) ? so : null;
}

/** "060101" → "06.01.01", como o contador escreve. */
export function mostrarCodigo(codigo: string): string {
  return codigo.replace(/^(\d{2})(\d{2})(\d{2})$/, "$1.$2.$3");
}
