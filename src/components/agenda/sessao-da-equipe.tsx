/** "Comprovante da sessão" no atendimento pago por pacote; o banco decide quem vê (balcão). */
import { useQuery } from "@tanstack/react-query";

import { BotaoDaSessao } from "@/components/comandas/comprovante-de-sessao";
import { haSessaoPelaEquipe, lerSessaoPelaEquipe } from "@/lib/financeiro/sessao-de-pacote";

type Props = { agendamentoId: string; situacao: string; preco: number | string | null };

/** sessão de pacote é atendimento concluído sem nada a pagar; nos outros nem se pergunta ao banco */
export function SessaoDaEquipe({ agendamentoId, situacao, preco }: Props) {
  return situacao === "completed" && Number(preco) === 0 ? (
    <SessaoSeHouver agendamentoId={agendamentoId} />
  ) : null;
}

function SessaoSeHouver({ agendamentoId }: { agendamentoId: string }) {
  const ha = useQuery({
    queryKey: ["ha-comprovante-de-sessao", agendamentoId],
    queryFn: () => haSessaoPelaEquipe(agendamentoId),
  });
  if (ha.isError) {
    return (
      <p className="mt-1 text-sm text-muted-foreground" role="alert">
        Não foi possível conferir o comprovante da sessão.
      </p>
    );
  }
  return ha.data ? (
    <BotaoDaSessao agendamentoId={agendamentoId} ler={() => lerSessaoPelaEquipe(agendamentoId)} />
  ) : null;
}
