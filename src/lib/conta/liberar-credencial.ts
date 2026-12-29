/**
 * Conta com segundo fator só troca senha, telefone, login ligado ou o próprio fator com uma liberação do banco, desta sessão e para
 * este valor (20261124003572). Quem recusa é o banco, dentro do Auth, que responde com um erro genérico: por isso a tela pede ANTES.
 * O segredo vale uma mudança e 2 minutos: vai só na chamada ao Auth, nunca a log, endereço ou armazenamento.
 */
import { supabase } from "@/integrations/supabase/client";

type Mudanca = "senha" | "telefone" | "identidade" | "aplicativo" | "desligar_aplicativo";
/**
 * `confirmar`: falta o segundo fator. `aparelho`: este aparelho ainda não foi confirmado (só no telefone). `aguarde`: o primeiro
 * e-mail ou o resgate acabou de ser concluído.
 */
export type Liberacao =
  | { situacao: "pode"; segredo?: string }
  | { situacao: "confirmar" | "aparelho" | "aguarde" | "sem-resposta" };

/** O que dizer quando não pode e não há outro passo na tela. */
export const avisoDaLiberacao = (situacao: Liberacao["situacao"]) =>
  situacao === "aguarde"
    ? "Aguarde meio minuto e tente de novo."
    : "Não foi possível conferir a sua entrada agora. Tente de novo.";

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
    if (situacao === "confirmar" || situacao === "aparelho" || situacao === "aguarde") {
      return { situacao };
    }
    return { situacao: "sem-resposta" };
  } catch {
    return { situacao: "sem-resposta" };
  }
}
