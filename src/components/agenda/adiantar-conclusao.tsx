import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { diaPorExtenso } from "@/lib/agenda/antes-do-dia";

/** O atendimento que alguém pediu para concluir antes do dia dele. */
export type AlvoDoAdiantar = { shopId: string; appointmentId: string; inicio: string };

/** Quem opera a agenda pode concluir antes do dia, depois de saber o que isso faz (CONFIRM_EARLY). */
export function AdiantarConclusao({
  alvo,
  fuso,
  onFechar,
  onConfirmar,
}: {
  alvo: AlvoDoAdiantar | null;
  fuso: string;
  onFechar: () => void;
  onConfirmar: (alvo: AlvoDoAdiantar) => void;
}) {
  return (
    <ConfirmarAcao
      aberto={alvo !== null}
      onFechar={onFechar}
      titulo="Concluir antes do dia?"
      descricao={
        alvo &&
        `Este atendimento é de ${diaPorExtenso(alvo.inicio, fuso)}. Concluir agora lança a receita e a comissão antes da hora.`
      }
      rotuloConfirmar="Concluir mesmo assim"
      rotuloCancelar="Voltar"
      destrutiva={false}
      onConfirmar={() => {
        if (alvo) onConfirmar(alvo);
      }}
    />
  );
}
