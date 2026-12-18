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
