import { AndamentoDaMeta } from "@/components/metas/andamento-da-meta";
import { Card } from "@/components/ui/card";
import type { MinhaMeta } from "@/lib/financeiro/metas";
import { rotuloDia } from "@/lib/shop-clock";

/**
 * A meta de quem está olhando, no painel do profissional. Quem não tem meta não vê nada: nem cartão vazio, nem
 * cobrança. A frase da comissão está aqui porque "Comissão do mês" aparece na mesma tela.
 */
export function CartaoDaMinhaMeta({ minha }: { minha: MinhaMeta | null }) {
  if (!minha || (minha.meta.valor_centavos === null && minha.meta.atendimentos === null))
    return null;
  return (
    <Card className="space-y-4 p-5">
      <h2 className="font-semibold">
        Sua meta de {rotuloDia(minha.mes, { month: "long", year: "numeric" })}
      </h2>
      <AndamentoDaMeta meta={minha.meta} realizado={minha.realizado} />
      <p className="max-w-prose text-sm text-muted-foreground">
        A meta é só acompanhamento: não muda a comissão nem gera pagamento. Ela conta o dia do
        atendimento; a comissão, o dia em que ele foi concluído. O serviço incluído na comanda, fora
        do agendamento, não conta aqui.
      </p>
    </Card>
  );
}
