import { useRef } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";

import { checkInPelaEquipe } from "@/lib/agenda-v2.functions";
import { MENSAGEM_LOJA_SOMENTE_LEITURA } from "@/lib/loja/loja-somente-leitura";

/**
 * "Chegou" pela equipe: UM caminho para o Hoje e para o detalhe da Agenda (antes só o Hoje tinha). Fala
 * com o servidor, avisa o resultado e chama `depois` para a tela reler a lista.
 */
export function useRegistrarChegada(
  shopId: string | undefined,
  depois: () => void | Promise<void>,
): (appointmentId: string) => Promise<void> {
  const checkInFn = useServerFn(checkInPelaEquipe);
  // toques repetidos no mesmo atendimento enquanto a chamada não volta valem um só
  const emCurso = useRef(new Set<string>());
  return async (appointmentId: string) => {
    if (!shopId || emCurso.current.has(appointmentId)) return;
    emCurso.current.add(appointmentId);
    try {
      const r = await checkInFn({ data: { shopId, appointmentId } });
      if (r.ok) {
        toast.success(r.ja_feito ? "A chegada já estava registrada." : "Chegada registrada");
      } else {
        toast.error(
          r.code === "EM_FALTA"
            ? "Este atendimento está marcado como falta. A gerência pode desfazer a falta antes de registrar a chegada."
            : r.code === "ENCERRADO"
              ? "Este atendimento já foi encerrado (cancelado ou concluído)."
              : r.code === "LOJA_SOMENTE_LEITURA"
                ? MENSAGEM_LOJA_SOMENTE_LEITURA
                : r.code === "SEM_SESSAO"
                  ? "Sua sessão expirou. Entre de novo para registrar a chegada."
                  : "Esse agendamento não é mais deste estabelecimento. A lista foi atualizada.",
        );
      }
    } catch {
      toast.error("Não foi possível registrar a chegada. Confira a conexão e tente de novo.");
    } finally {
      emCurso.current.delete(appointmentId);
    }
    await depois();
  };
}
