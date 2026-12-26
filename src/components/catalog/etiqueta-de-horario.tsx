/**
 * A etiqueta de "próximo horário" no cartão da loja (R57 F3). Só AFIRMA vaga depois da resposta
 * do servidor; enquanto carrega, reserva o tamanho final (esqueleto, sem CLS); falha nunca vira
 * "sem horário". O aviso para leitor de tela é UM resumo da página (no catálogo), não um por cartão.
 */
import { Clock3 } from "lucide-react";
import { textoDaEtiqueta, textoSemHorario, type EstadoDaLoja } from "@/lib/loja/tem-horario-pagina";

export function EtiquetaDeHorario({
  estado,
  dia,
  hoje,
  agendarHref,
  onTentarDeNovo,
  onVerAmanha,
}: {
  estado: EstadoDaLoja | undefined;
  /** /agendar/<loja>: o clique na etiqueta leva ao agendamento (o motor confere de novo) */
  agendarHref: string;
  dia: string;
  /** o dia escolhido é hoje (só então "Ver amanhã" faz sentido) */
  hoje: boolean;
  onTentarDeNovo: () => void;
  onVerAmanha: () => void;
}) {
  // o espaço é o mesmo em qualquer estado (esqueleto = tamanho final)
  return (
    <div className="mt-3 flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {!estado || estado.fase === "carregando" ? (
        <span
          aria-hidden="true"
          className="block h-5 w-48 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none"
        />
      ) : estado.fase === "falha" ? (
        <>
          <span className="text-muted-foreground">Não deu para conferir agora.</span>
          <button
            type="button"
            onClick={onTentarDeNovo}
            className="inline-flex min-h-11 items-center font-semibold text-gold-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Tentar de novo
          </button>
        </>
      ) : estado.tem && !estado.primeiro ? (
        // o servidor disse que há horário mas não qual: nunca vira "sem horário"
        <a
          href={agendarHref}
          className="inline-flex min-h-11 items-center gap-2 font-semibold text-foreground hover:text-gold-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Clock3 className="h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
          Tem horário: confira ao agendar
        </a>
      ) : estado.tem && estado.primeiro ? (
        <a
          href={agendarHref}
          className="inline-flex min-h-11 items-center gap-2 font-semibold text-foreground hover:text-gold-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Clock3 className="h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
          {textoDaEtiqueta(dia, estado.primeiro)}
        </a>
      ) : (
        <>
          <span className="text-muted-foreground">{textoSemHorario(dia)}</span>
          {hoje ? (
            <button
              type="button"
              onClick={onVerAmanha}
              className="inline-flex min-h-11 items-center font-semibold text-gold-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Ver amanhã
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
