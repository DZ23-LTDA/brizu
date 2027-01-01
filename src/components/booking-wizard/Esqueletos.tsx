import { Skeleton } from "@/components/ui/skeleton";
import { GRADE_DE_HORARIOS } from "./passos";

// Formas cinzas do tamanho do que vai chegar: a tela não pula ao carregar.
// O leitor de tela recebe só o nome do que está carregando.
const PARADO = "motion-reduce:animate-none";

export function EsqueletoDeCartoes({
  rotulo,
  comFoto = false,
}: {
  rotulo: string;
  comFoto?: boolean;
}) {
  return (
    <div role="status" className="grid w-full gap-2">
      <span className="sr-only">{rotulo}</span>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          aria-hidden="true"
          data-testid="esqueleto-de-cartao"
          className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"
        >
          {comFoto && <Skeleton className={`h-14 w-14 shrink-0 rounded-full ${PARADO}`} />}
          <div className="space-y-2">
            <Skeleton className={`h-4 w-36 ${PARADO}`} />
            <Skeleton className={`h-3 w-24 ${PARADO}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EsqueletoDeHorarios() {
  return (
    <div role="status">
      <span className="sr-only">Carregando os horários</span>
      <div aria-hidden="true" className={GRADE_DE_HORARIOS}>
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton
            key={i}
            data-testid="esqueleto-de-horario"
            // a altura do botão de horário
            className={`h-11 ${PARADO}`}
          />
        ))}
      </div>
    </div>
  );
}
