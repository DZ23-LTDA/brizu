/**
 * Pagamento que ficou por fazer de um envio que a pessoa já tinha deixado
 * (TEC-23). A reserva existe, mas cai se não for paga no prazo: o aviso não pode
 * depender de um toast. Fica só nesta sessão do navegador, por loja.
 */
import { rascunhoAposHorarioOcupado } from "@/components/booking-wizard/horario-ocupado";
import type { BookingDraft } from "@/components/booking-wizard/types";
import { urlDoCheckoutValida } from "@/lib/financeiro/pagamento-agendamento";

/** Onde o assistente guarda a escolha em andamento. */
export const CHAVE_DO_RASCUNHO = "bookingDraft";
const escolhaDa = (slug: string) => `escolhaDoPagamento:${slug}`;

/** Serviço e profissional do envio, sem dia nem hora: servem se o prazo de pagar vencer. */
export function guardarEscolhaDoEnvio(rascunho: BookingDraft): void {
  const semPreferencia = rascunho.semPreferencia === true;
  const escolha = {
    ...rascunhoAposHorarioOcupado(rascunho, semPreferencia),
    date: null,
    envio: undefined,
  };
  try {
    window.sessionStorage.setItem(escolhaDa(rascunho.shopSlug), JSON.stringify(escolha));
  } catch {
    // armazenamento bloqueado: a pessoa escolhe de novo
  }
}

/** Devolve a escolha ao assistente, que abre direto no dia. Sem ela, começa do início. */
export function retomarEscolha(slug: string): void {
  try {
    const escolha = window.sessionStorage.getItem(escolhaDa(slug));
    if (!escolha) return;
    window.sessionStorage.setItem(CHAVE_DO_RASCUNHO, escolha);
    // vale uma vez: não reaparece num agendamento futuro
    window.sessionStorage.removeItem(escolhaDa(slug));
  } catch {
    // armazenamento bloqueado: a pessoa escolhe de novo
  }
}

export type PagamentoPendente = { texto: string; url: string };

/** Evento da página: o aviso muda mesmo para quem não gravou. */
export const PAGAMENTO_PENDENTE_MUDOU = "brizu:pagamento-pendente";
const avisarMudanca = () => window.dispatchEvent(new Event(PAGAMENTO_PENDENTE_MUDOU));
const chaveDa = (slug: string) => `pagamentoPendente:${slug}`;
const urlAceita = (url: string) =>
  url.startsWith("/agendamento/pagamento?") || urlDoCheckoutValida(url);

export function guardarPagamentoPendente(slug: string, pendente: PagamentoPendente): void {
  try {
    window.sessionStorage.setItem(chaveDa(slug), JSON.stringify(pendente));
    avisarMudanca();
  } catch {
    // armazenamento bloqueado: resta o toast
  }
}

export function lerPagamentoPendente(slug: string): PagamentoPendente | null {
  try {
    const lido = JSON.parse(
      window.sessionStorage.getItem(chaveDa(slug)) ?? "null",
    ) as Partial<PagamentoPendente> | null;
    return typeof lido?.texto === "string" && typeof lido.url === "string" && urlAceita(lido.url)
      ? { texto: lido.texto, url: lido.url }
      : null;
  } catch {
    return null;
  }
}

export function esquecerPagamentoPendente(slug: string): void {
  try {
    window.sessionStorage.removeItem(chaveDa(slug));
    avisarMudanca();
  } catch {
    // armazenamento bloqueado: nada guardado
  }
}
