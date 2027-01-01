import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { avisoDeQuemFicaDeFora, type FicamDeFora } from "@/lib/agenda/expediente/dia-especial";
import { formatQuando } from "@/lib/comum/datetime";

/** Os atendimentos já marcados que a mudança de horário deixa de fora. Nada é cancelado. */
export function QuemFicaDeFora({ lista, fuso }: { lista: FicamDeFora; fuso: string }) {
  const doRamo = useTextoDoRamo();
  return (
    <>
      <p className="text-sm font-medium">{avisoDeQuemFicaDeFora(lista.total)}</p>
      <ul className="space-y-1 text-sm">
        {lista.atendimentos.map((a) => (
          <li key={a.id} className="break-words">
            <span className="tabular-nums">{formatQuando(a.starts_at, fuso)}</span>
            {` ${a.cliente ?? doRamo("Cliente")}, ${a.servico ?? "serviço"} com ${a.profissional ?? "a equipe"}`}
          </li>
        ))}
      </ul>
      {lista.total > lista.atendimentos.length && (
        <p className="text-xs text-muted-foreground">
          Mostrando {lista.atendimentos.length} de {lista.total}.
        </p>
      )}
    </>
  );
}
