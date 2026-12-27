/** "Comprovante da sessão" no atendimento pago por pacote; o banco decide quem vê (balcão). */
import { useQuery } from "@tanstack/react-query";

import { BotaoDaSessao } from "@/components/comandas/comprovante-de-sessao";
import { lerSessaoPelaEquipe } from "@/lib/financeiro/sessao-de-pacote";

export function SessaoDaEquipe({ agendamentoId }: { agendamentoId: string }) {
  const ha = useQuery({
    queryKey: ["ha-comprovante-de-sessao", agendamentoId],
    queryFn: async () => (await lerSessaoPelaEquipe(agendamentoId)) !== null,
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
