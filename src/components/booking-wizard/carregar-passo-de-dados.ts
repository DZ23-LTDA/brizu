import type { ComponentType } from "react";
import type { StepClientInfo } from "./StepClientInfo";

export type PropsDoPasso = Parameters<typeof StepClientInfo>[0];
export type ModuloDoPasso = { StepClientInfo: ComponentType<PropsDoPasso> };

/**
 * O formulário de dados traz a validação (zod) e o resolver: fica fora do
 * carregamento inicial do /agendar (G6 item 9). A promessa é a mesma para todos
 * (o pré-carregamento depois dos horários e a abertura da etapa dividem o
 * pedido); se a rede falha, o pedido seguinte tenta de novo.
 */
const modulo = () => import("./StepClientInfo");
let carregando: Promise<ModuloDoPasso> | null = null;

export function carregarPassoDeDados(carregar: () => Promise<ModuloDoPasso> = modulo) {
  carregando ??= carregar().catch((e: unknown) => {
    carregando = null;
    throw e;
  });
  return carregando;
}

/** Quanto esperar, no máximo, por um momento ocioso antes de adiantar o formulário. */
export const PRAZO_DO_OCIOSO_MS = 2000;

/**
 * Dimensão 5, F4: adianta o formulário só depois que os horários chegaram, num
 * momento ocioso. Antes ele descia no clique do serviço, com o CSS que o import
 * dinâmico arrasta, e dividia a banda com a consulta de horários. Quem escolhe
 * um horário antes disso vê o carregando da etapa (PassoDeDadosSobDemanda).
 */
export function adiantarPassoDeDadosQuandoOcioso(carregar: () => Promise<ModuloDoPasso> = modulo) {
  const adiantar = () => {
    // falha aqui não atrapalha: a etapa tenta de novo quando abrir
    void carregarPassoDeDados(carregar).catch(() => {});
  };
  // Safari não tem requestIdleCallback: lá vale um prazo curto
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(adiantar, { timeout: PRAZO_DO_OCIOSO_MS });
  } else {
    window.setTimeout(adiantar, 0);
  }
}

/** Só para teste: esquece o que já foi carregado. */
export function esquecerPassoDeDados() {
  carregando = null;
}
