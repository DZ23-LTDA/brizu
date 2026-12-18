import type { ComponentType } from "react";
import type { StepClientInfo } from "./StepClientInfo";

export type PropsDoPasso = Parameters<typeof StepClientInfo>[0];
export type ModuloDoPasso = { StepClientInfo: ComponentType<PropsDoPasso> };

/**
 * O formulário de dados traz a validação (zod) e o resolver: fica fora do
 * carregamento inicial do /agendar (G6 item 9). A promessa é a mesma para todos
 * (o pré-carregamento ao escolher o serviço e a abertura da etapa dividem o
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

/** Só para teste: esquece o que já foi carregado. */
export function esquecerPassoDeDados() {
  carregando = null;
}
