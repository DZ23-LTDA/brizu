/**
 * R50: a resposta da Sofia só sai até 15 min depois do recebimento da mensagem.
 * O claim da fila já não pega item mais velho, mas o envio pode sair minutos
 * depois (modelo, agenda); por isso o item da fila confere o prazo no banco
 * (brizu_sofia_resposta_no_prazo) logo antes de reservar ou enviar.
 */

/**
 * O que o worker vai fazer (p_modo de brizu_sofia_resposta_no_prazo):
 * - "agir": agir ou enviar sem ação feita antes: prazo e vez; fora do prazo a
 *   linha morre por idade;
 * - "agir_apos_acao": outra ação depois de uma já feita no prazo: prazo e vez,
 *   sem matar a linha (a confirmação da primeira ainda pode sair);
 * - "confirmar": enviar a confirmação de uma ação feita no prazo, ou o resto
 *   de uma resposta que já começou a sair: só a vez.
 */
export type ModoDoPrazo = "agir" | "agir_apos_acao" | "confirmar";

/** Confere no banco o prazo e a vez desta tentativa; false = não age. */
export type ConferirPrazo = (modo?: ModoDoPrazo) => Promise<boolean>;

/**
 * R50: registra no item da fila que a ação na agenda foi feita no prazo e, com
 * o texto, guarda a confirmação logo antes de enviá-la
 * (brizu_sofia_registrar_acao). Com isso a idade não mata a linha: se o envio
 * falhar, a nova tentativa só reenvia o texto guardado. false = a vez desta
 * tentativa já não vale (outro worker assumiu).
 */
export type RegistrarAcao = (confirmacao?: string) => Promise<boolean>;

/** Pulo terminal: fora do prazo, a linha da fila já morreu por idade e nada sai. */
export const PULO_FORA_DO_PRAZO = "fora_do_prazo";

/**
 * R50: a reserva do envio no item da fila (brizu_sofia_reservar_envio), logo
 * antes do primeiro envio ao WhatsApp da resposta:
 * - "reservado": pode enviar (livre, ou já reservado por esta tentativa);
 * - "ja_enviado": a mensagem do id fixo do item já está gravada: não envia;
 * - "em_andamento": outra tentativa reservou há menos de
 *   JANELA_DO_ENVIO_EM_ANDAMENTO_S e o envio dela pode estar no ar: não envia,
 *   a fila tenta depois;
 * - "revisao": outra tentativa reservou e não registrou: não se sabe se saiu;
 *   não reenvia, a linha já morreu e a conversa foi para a equipe conferir;
 * - "sem_vez": a vez desta tentativa não vale mais (outro worker responde).
 */
/**
 * A vez de um item da fila da Sofia, em segundos: o claim grava locked_at e
 * nunca o renova, e a reserva (e a reconferência antes de cada POST) só vale
 * com a vez viva. Espelho do "interval '5 minutes'" do claim (20261124002960)
 * e da reserva (20261124002970); tests/unit/sofia-janela-do-envio.test.ts
 * confere os dois.
 */
export const VEZ_DA_FILA_S = 300;

/**
 * Por quanto tempo a reserva de outra tentativa conta como envio no ar
 * ("em_andamento") antes de virar revisão. Valor único: o servidor o passa à
 * função do banco (brizu_sofia_reservar_envio, p_em_andamento_s).
 * Todo POST da resposta começa com a vez viva (a reconferência antesDoPost
 * exige a vez), ou seja, até VEZ_DA_FILA_S depois da reserva; e cada POST dura
 * no máximo o pior caso do seu pedido (texto, ou áudio, com as novas
 * tentativas). Por isso a janela precisa ser maior que a vez mais o pior POST,
 * mais folga, e também que o pior caso de uma resposta inteira (texto, voz e
 * áudio). tests/unit/sofia-janela-do-envio.test.ts falha se um prazo de envio
 * ou a vez crescerem além disso. As conferências antes do POST (portão,
 * instância) não têm prazo próprio: é a reconferência que as cobre.
 */
export const JANELA_DO_ENVIO_EM_ANDAMENTO_S = 480;

export type ResultadoDaReserva =
  | "reservado"
  | "ja_enviado"
  | "em_andamento"
  | "revisao"
  | "sem_vez";

export type ReservarEnvio = () => Promise<ResultadoDaReserva>;

/** Pulo terminal: a resposta deste item já está gravada como enviada. */
export const PULO_ENVIO_JA_REGISTRADO = "envio_ja_registrado";
/** Outra tentativa reservou o envio há pouco: a fila tenta de novo depois. */
export const PULO_ENVIO_EM_ANDAMENTO = "envio_em_andamento";
/** Envio incerto: a linha já morreu para revisão da equipe (nada sai). */
export const PULO_ENVIO_A_REVISAR = "envio_a_revisar";

/** Os pulos que vêm da reserva do envio (na reserva ou na reconferência antes do POST). */
export const PULOS_DA_RESERVA: ReadonlySet<string> = new Set([
  PULO_ENVIO_JA_REGISTRADO,
  PULO_ENVIO_EM_ANDAMENTO,
  PULO_ENVIO_A_REVISAR,
  PULO_FORA_DO_PRAZO,
]);

/** O pulo da resposta para uma reserva que não deixa enviar. */
export function puloDaReserva(resultado: Exclude<ResultadoDaReserva, "reservado">): string {
  if (resultado === "ja_enviado") return PULO_ENVIO_JA_REGISTRADO;
  if (resultado === "em_andamento") return PULO_ENVIO_EM_ANDAMENTO;
  if (resultado === "revisao") return PULO_ENVIO_A_REVISAR;
  return PULO_FORA_DO_PRAZO;
}
