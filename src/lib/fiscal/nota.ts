/**
 * A nota fiscal da comanda: o que a tela e o servidor dividem (R66, migrações 20261124003601 e 20261124003604). Sem segredo e sem rede.
 */
import { cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";

export type EstadoDaNota =
  | "na_fila"
  | "enviando"
  | "conferindo"
  | "emitida"
  | "recusada"
  | "falta_configurar"
  | "emissor_fora"
  | "cancelada";

export const TEXTO_DO_ESTADO: Record<EstadoDaNota, string> = {
  na_fila: "Nota na fila. Ela sai sozinha, e em dia cheio pode demorar",
  enviando: "Enviando a nota ao emissor",
  conferindo: "Conferindo com o emissor. Não peça outra nota: esta pode já ter saído.",
  emitida: "Nota emitida",
  recusada: "Nota recusada",
  falta_configurar: "Falta configurar o emissor",
  emissor_fora: "O emissor ficou fora do ar por muito tempo",
  cancelada: "Nota cancelada",
};

/** Por que a nota parou, em palavras de quem atende. O texto do emissor vai em "detalhes para o contador". */
export const MOTIVOS_DA_NOTA = {
  chave_recusada:
    "O emissor não aceitou a chave. A dona ou a administração confere em Nota fiscal.",
  conta_parada: "A conta no emissor está parada. A dona ou a administração confere em Nota fiscal.",
  emissor_mudou: "A chave ou o CNPJ mudou. A dona ou a administração testa a chave em Nota fiscal.",
  falta_cadastro: "Falta preencher os dados fiscais do estabelecimento no emissor.",
  certificado: "O certificado digital no emissor falta, venceu ou não serve.",
  comanda_mudou: "A comanda ou a configuração mudou depois do pedido, e a nota não foi enviada.",
  dado_recusado: "O emissor não aceitou algum dado desta nota.",
  orgao_recusou: "A Receita ou a prefeitura não aceitou esta nota.",
  sem_resposta: "O emissor não respondeu.",
  resposta_estranha: "O emissor respondeu algo que não esperávamos. Vamos continuar conferindo.",
} as const;
export type MotivoDaNota = keyof typeof MOTIVOS_DA_NOTA;

/** Por que não dá para pedir a nota desta comanda. */
export const RECUSAS_DA_NOTA = {
  nao_encontrada: "Não encontramos esta comanda. Atualize a tela.",
  comanda_aberta: "Feche a comanda antes de pedir a nota.",
  suspensa: "O estabelecimento está suspenso. Fale com o suporte do Brizu.",
  falta_configurar:
    "Falta terminar a configuração do emissor. A dona ou a administração faz isso em Nota fiscal.",
  sem_servico: "Esta comanda não tem serviço do cadastro. A nota de produto não sai por aqui.",
  valor_zero: "O serviço desta comanda ficou sem valor. Não há o que pôr na nota.",
  outro_codigo:
    "Um serviço desta comanda usa um código diferente do que está no emissor. Por enquanto, essa nota precisa sair direto no emissor.",
  houve_devolucao: "Esta comanda teve devolução. Fale com o contador antes de emitir a nota.",
  parceiro:
    "O estabelecimento trabalha com profissional parceiro, e o Brizu ainda não separa a parte de cada um na nota. Emita direto no emissor.",
  responda_parceiro:
    "Falta responder, em Nota fiscal, se o estabelecimento trabalha com profissional parceiro. Quem responde é a dona ou a administração.",
  resolvida_fora:
    "A nota desta comanda foi resolvida fora do Brizu. A dona, a sócia ou a administração vê e desfaz em Notas do mês.",
  ja_pedida: "A nota desta comanda já foi pedida.",
  muitas_tentativas: "Muitos pedidos em sequência. Aguarde um pouco e repita.",
} as const;
export type RecusaDaNota = keyof typeof RECUSAS_DA_NOTA;

/** Como está a nota no estabelecimento, nas palavras de quem responde (20261124003605). */
export type SituacaoDaNota = "ja_emito" | "quero_emitir" | "nao_sei";
export const SITUACOES_DA_NOTA: Record<SituacaoDaNota, string> = {
  ja_emito: "Já emito",
  quero_emitir: "Quero emitir",
  nao_sei: "Ainda não sei",
};

export type RazaoDoCancelamento = "erro" | "nao_prestado" | "outro";
export const RAZOES_DO_CANCELAMENTO: Record<RazaoDoCancelamento, string> = {
  erro: "A nota saiu com erro",
  nao_prestado: "O serviço não foi feito",
  outro: "Outro motivo",
};
/** O tamanho que o órgão aceita. */
export const EXPLICACAO = { min: 15, max: 255 } as const;

/** O CNPJ novo tem letras. Pode levar uma palavra junto, nunca deixar um documento. */
export const CNPJ_NO_TEXTO =
  /[\dA-Z]{2}\.?[\dA-Z]{3}\.?[\dA-Z]{3}\/?[\dA-Z]{4}-?\d{2}|\d{2}[. ]?\d{3}[. ]?\d{3}[/ ]?\d{4}[- ]?\d{2}/gi;
export const CPF_NO_TEXTO = /\d{3}[. ]?\d{3}[. ]?\d{3}[- ]?\d{2}/g;
const TELEFONE_NO_TEXTO = /\(?\d{2}\)?[ -]?9?\d{4}[- ]?\d{4}|9\d{4}[- ]\d{4}/;

/** A explicação vai para o emissor e a prefeitura, e não se apaga com a ficha: não leva documento nem telefone. */
export const temDocumentoOuTelefone = (texto: string) =>
  [CNPJ_NO_TEXTO, CPF_NO_TEXTO, TELEFONE_NO_TEXTO].some((padrao) => texto.search(padrao) >= 0);

export type EstadoDoCancelamento =
  | "pedido"
  | "conferindo"
  | "cancelada"
  | "recusada"
  | "fora_do_prazo"
  | "sem_definicao";

/** "cancelada" não entra: aí quem fala é o estado da nota. */
export const TEXTO_DO_CANCELAMENTO: Record<Exclude<EstadoDoCancelamento, "cancelada">, string> = {
  pedido: "Cancelamento pedido. A nota ainda vale.",
  conferindo: "Conferindo o cancelamento com o emissor. Até ele confirmar, a nota vale.",
  recusada: "O emissor não cancelou. A nota continua valendo.",
  fora_do_prazo: "O prazo da prefeitura para cancelar já passou. A nota continua valendo.",
  sem_definicao:
    "Não conseguimos saber se a nota foi cancelada. Confira direto no emissor antes de fazer outra coisa.",
};

export const MOTIVOS_DO_CANCELAMENTO = {
  sem_resposta: "O emissor não respondeu.",
  resposta_estranha: "O emissor respondeu algo que não esperávamos.",
  chave_recusada: "O emissor não aceitou a chave. Confira em Nota fiscal.",
  conta_parada: "A conta no emissor não deixa cancelar.",
  certificado: "O certificado digital no emissor falta, venceu ou não serve.",
  dado_recusado: "O emissor não aceitou o motivo ou a explicação.",
  impedida: "O emissor não deixa cancelar esta nota.",
  orgao_recusou: "A Receita ou a prefeitura não aceitou o cancelamento.",
} as const;
export type MotivoDoCancelamento = keyof typeof MOTIVOS_DO_CANCELAMENTO;

/** Por que o cancelamento não foi pedido. */
export const RECUSAS_DO_CANCELAMENTO = {
  nao_encontrada: "Só a dona ou a sócia cancela a nota. Se for você, atualize a tela.",
  nao_emitida: "Esta nota não está emitida. Atualize a tela.",
  ja_cancelada: "Esta nota já foi cancelada.",
  ja_pedido: "O cancelamento desta nota já foi pedido.",
  falta_configurar: "O emissor não está pronto. Confira a chave em Nota fiscal.",
  explicacao_com_dado:
    "Tire da explicação CPF, CNPJ e telefone. Ela vai para o emissor e a prefeitura.",
  motivo_invalido: "Escolha o motivo e explique com pelo menos 15 letras.",
  indisponivel: "O cancelamento pelo app ainda não está disponível. Cancele direto no emissor.",
  entrar_de_novo: "Para sua segurança, entre de novo na sua conta e repita.",
  suporte: "O suporte do Brizu não cancela nota. Isso é só do estabelecimento.",
  muitas_tentativas: "Muitos pedidos em sequência. Aguarde um pouco e repita.",
} as const;
export type RecusaDoCancelamento = keyof typeof RECUSAS_DO_CANCELAMENTO;

export type NotaNaTela = {
  /** falso = o estabelecimento não usa emissor: a comanda não mostra nada */
  usaEmissor: boolean;
  recusa: RecusaDaNota | null;
  /** o que iria na nota: os serviços, já com o desconto */
  valorCentavos: number;
  nota: null | {
    estado: EstadoDaNota;
    motivo: MotivoDaNota | null;
    detalhe: string | null;
    deTeste: boolean;
    valorCentavos: number;
    mudouEm: string;
    id: string;
    /** o que o órgão deu; nulo enquanto o XML não chega, ou quando ele não traz */
    numero: string | null;
    temXml: boolean;
    temPdf: boolean;
    /** o último pedido de cancelamento desta nota */
    cancelamento: null | {
      estado: EstadoDoCancelamento;
      motivo: MotivoDoCancelamento | null;
      /** o texto do emissor; só para quem pode cancelar */
      detalhe: string | null;
    };
  };
  /** houve devolução ou contestação nesta comanda */
  dinheiroVoltou: boolean;
  /** é dona ou sócia */
  podeCancelar: boolean;
  /** o app já consegue cancelar; falso = só direto no emissor */
  cancelamentoAberto: boolean;
  /** as canceladas antes da nota atual: o arquivo delas continua guardado */
  canceladas: Array<{ id: string; numero: string | null; temXml: boolean; temPdf: boolean }>;
};

/** Nestes estados a tela pergunta de novo sozinha. */
export const notaAndando = (estado: EstadoDaNota | undefined): boolean =>
  estado === "na_fila" || estado === "enviando" || estado === "conferindo";

/** O pedido de cancelamento anda sozinho? */
export const cancelamentoAndando = (estado: EstadoDoCancelamento | undefined): boolean =>
  estado === "pedido" || estado === "conferindo";

/** Dá para apertar o botão? Sem nota, ou parada num ponto em que pedir de novo é seguro. */
export const podePedirNota = (n: NotaNaTela): boolean =>
  n.recusa === null &&
  (n.nota === null ||
    ["recusada", "cancelada", "falta_configurar", "emissor_fora"].includes(n.nota.estado));

export function cpfValido(digitos: string): boolean {
  if (!/^\d{11}$/.test(digitos) || /^(\d)\1{10}$/.test(digitos)) return false;
  const digito = (ate: number) => {
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += Number(digitos[i]) * (ate + 1 - i);
    return ((soma * 10) % 11) % 10;
  };
  return digito(9) === Number(digitos[9]) && digito(10) === Number(digitos[10]);
}

/** CPF ou CNPJ digitado de qualquer jeito → só o documento; inválido, null. */
export function documentoDaNota(digitado: string): string | null {
  const limpo = normalizarCnpj(digitado);
  return cpfValido(limpo) || (limpo.length === 14 && cnpjValido(limpo)) ? limpo : null;
}
