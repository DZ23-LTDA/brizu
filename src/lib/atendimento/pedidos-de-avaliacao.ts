/**
 * Regras puras do pedido de avaliação pós-atendimento (rotina agendada, R63 lote 2, item D).
 *
 * A rotina roda de hora em hora (migração 20261124002850). Antes ela lia 50 atendimentos por execução, do mais antigo
 * ao mais novo, e parava: uma loja com muitos atendimentos na fila segurava todas as outras, e
 * o que passava de 14 dias sumia da consulta sem registro. Agora cada execução tem um orçamento
 * de tempo e um teto POR LOJA, e só envia dentro do horário de atendimento da loja.
 */

/** Tempo para COMEÇAR trabalho numa execução: o que não coube volta na execução seguinte. */
export const ORCAMENTO_DA_EXECUCAO_MS = 45_000;
/** Pedidos por loja em uma execução: nenhuma loja segura as outras. */
export const PEDIDOS_POR_LOJA = 20;
/** Pausa entre dois envios da MESMA loja (lojas diferentes não esperam umas pelas outras). */
export const PAUSA_ENTRE_ENVIOS_DA_LOJA_MS = 1_500;
/** Quantas lojas são atendidas ao mesmo tempo. */
export const LOJAS_AO_MESMO_TEMPO = 8;
/** Linhas por leitura e leituras por execução (o teto do servidor é de 1.000 linhas). */
export const LINHAS_POR_LEITURA = 200;
export const LEITURAS_POR_EXECUCAO = 10;
/** Lojas já cheias ou fora do horário saem da leitura seguinte (só poupa linhas; o cursor é que avança). */
export const MAX_LOJAS_EXCLUIDAS_NA_LEITURA = 100;
/** Pedido só vale por 14 dias depois do atendimento; depois disso é descartado com registro. */
export const VALIDADE_DO_PEDIDO_DIAS = 14;
/** Descartados por execução (o que sobrar sai nas próximas) e ids por atualização. */
export const DESCARTES_POR_EXECUCAO = 200;
export const DESCARTES_POR_ATUALIZACAO = 50;
/** Horário de atendimento da loja para o envio: das 9h às 20h, no fuso da loja. */
export const HORA_DE_ABRIR_O_ENVIO = 9;
export const HORA_DE_FECHAR_O_ENVIO = 20;

const FUSO_PADRAO = "America/Sao_Paulo";
const formatadores = new Map<string, Intl.DateTimeFormat | null>();

/**
 * Hora (0 a 23) de um instante no fuso da loja. Fuso AUSENTE usa o de São Paulo (o banco só aceita
 * esse fuso para a loja); fuso INVÁLIDO devolve NaN: o envio não acontece (fecha em erro, em vez de
 * mandar mensagem na hora errada de uma loja que o sistema não sabe onde fica).
 */
export function horaNoFusoDaLoja(epoch: number, fuso: string | null | undefined): number {
  const nome = fuso?.trim() || FUSO_PADRAO;
  let formatador = formatadores.get(nome);
  if (formatador === undefined) {
    try {
      formatador = new Intl.DateTimeFormat("en-GB", {
        timeZone: nome,
        hour: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      formatador = null;
    }
    formatadores.set(nome, formatador);
  }
  return formatador ? Number(formatador.format(new Date(epoch))) : Number.NaN;
}

/**
 * O pedido só sai no horário de atendimento da loja. Fora dele o atendimento NÃO é marcado nem
 * descartado: continua na fila e sai na primeira execução depois das 9h (o pedido da noite não
 * se perde, só espera, dentro da validade de 14 dias).
 */
export function dentroDoHorarioDeEnvio(epoch: number, fuso: string | null | undefined): boolean {
  const hora = horaNoFusoDaLoja(epoch, fuso);
  return hora >= HORA_DE_ABRIR_O_ENVIO && hora < HORA_DE_FECHAR_O_ENVIO;
}
