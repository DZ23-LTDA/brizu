/**
 * Uma linha em ai_usage_logs por chamada paga de transcrição ou de voz, dê certo ou não, só com o que o provedor informou
 * (nunca o conteúdo). A gravação é esperada, como a do texto (registrarUsoDeIa tem prazo curto e não falha para fora).
 */
import {
  registrarUsoDeIa,
  tipoDoErro,
  type QuemUsa,
  type UsoDeIa,
} from "@/lib/sofia/registro-de-uso-de-ia.server";

type Chamada = {
  /** a medida que o provedor informou, depois de lida a resposta */
  medir: (medida: Partial<UsoDeIa>) => void;
  /** resposta com código de erro: a linha sai como "error" */
  recusada: (status: number) => void;
};

export async function anotandoAChamada<T>(
  quem: QuemUsa,
  alvo: { feature: "transcricao" | "voz"; provider: string; model: string },
  chamar: (chamada: Chamada) => Promise<T>,
): Promise<T> {
  let medida: Partial<UsoDeIa> = {};
  let erro: string | undefined;
  try {
    return await chamar({
      medir: (m) => {
        medida = m;
      },
      recusada: (status) => {
        erro = `HTTP ${status}`;
      },
    });
  } catch (e) {
    // prazo, conexão caída ou corpo ilegível: o provedor pode ter cobrado
    erro ??= tipoDoErro(e);
    throw e;
  } finally {
    await registrarUsoDeIa({
      ...quem,
      ...alvo,
      ...medida,
      status: erro ? "error" : "ok",
      errorMessage: erro,
    });
  }
}
