/**
 * Conta com segundo fator só troca senha, telefone, login ligado ou o próprio fator com uma liberação do banco, desta sessão e para
 * este valor (20261124003572). Quem recusa é o banco, dentro do Auth, que responde com um erro genérico: por isso a tela pede ANTES.
 * O segredo vale uma mudança e 2 minutos: vai só na chamada ao Auth, nunca a log, endereço ou armazenamento.
 */
import { supabase } from "@/integrations/supabase/client";

export const NAO_CONFERIU = "Não foi possível conferir a sua entrada agora. Tente de novo.";

type Mudanca = "senha" | "telefone" | "identidade" | "aplicativo" | "desligar_aplicativo";
/** `confirmar`: falta o segundo fator. `aparelho`: este aparelho ainda não foi confirmado (só no telefone). */
export type Liberacao =
  | { situacao: "pode"; segredo?: string }
  | { situacao: "confirmar" | "aparelho" | "sem-resposta" };

export async function liberarCredencial(mudanca: Mudanca, valor?: string): Promise<Liberacao> {
  try {
    const { data, error } = await supabase.rpc("brizu_liberar_credencial", {
      _tipo: mudanca,
      _valor: valor,
    });
    // a sessão que ainda deve o segundo fator é recusada pela API antes de a função rodar
    if (error) {
      return { situacao: error.message === "falta_segundo_fator" ? "confirmar" : "sem-resposta" };
    }
    const { situacao, segredo } = (data ?? {}) as { situacao?: string; segredo?: string };
    if (situacao === "livre" || situacao === "liberada") return { situacao: "pode", segredo };
    if (situacao === "confirmar" || situacao === "aparelho") return { situacao };
    return { situacao: "sem-resposta" };
  } catch {
    return { situacao: "sem-resposta" };
  }
}
