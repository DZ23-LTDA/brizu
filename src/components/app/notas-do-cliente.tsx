/**
 * As notas fiscais no histórico do cliente (R66). Quem não tem nota, ou não pode ver, não lê nada sobre nota.
 */
import { ArquivosDaNota } from "@/components/fiscal/arquivos-da-nota";
import { Card } from "@/components/ui/card";
import type { MinhaNota } from "@/lib/fiscal/baixar-nota";

function Nota({ nota }: { nota: MinhaNota }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm font-medium">
        Nota fiscal {nota.numero ? `nº ${nota.numero}` : "(número não disponível)"}
        {nota.estado === "cancelada" ? ", cancelada" : ""}
      </p>
      <ArquivosDaNota id={nota.id} pdf={nota.tem_pdf} xml={nota.tem_xml} />
    </div>
  );
}

/** As notas de um horário, dentro do cartão dele. */
export function NotasDoHorario({
  notas,
  agendamentoId,
}: {
  notas: MinhaNota[];
  agendamentoId: string;
}) {
  return notas
    .filter((n) => n.agendamento_id === agendamentoId)
    .map((n) => <Nota key={n.id} nota={n} />);
}

/** As notas que não têm cartão na lista: atendimento sem horário marcado, ou mais antigo que a lista. */
export function OutrasNotas({ notas, mostrados }: { notas: MinhaNota[]; mostrados: string[] }) {
  const outras = notas.filter((n) => !n.agendamento_id || !mostrados.includes(n.agendamento_id));
  if (outras.length === 0) return null;
  return (
    <section aria-labelledby="outras-notas" className="space-y-2">
      <h2 id="outras-notas" className="font-semibold">
        Outras notas fiscais
      </h2>
      {outras.map((n) => (
        <Card key={n.id} className="p-4">
          <p className="break-words font-medium">{n.estabelecimento}</p>
          <p className="text-sm text-muted-foreground">
            Serviço de {n.dia_do_servico.split("-").reverse().join("/")}
          </p>
          <Nota nota={n} />
        </Card>
      ))}
    </section>
  );
}
