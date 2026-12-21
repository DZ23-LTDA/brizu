import { useEffect, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Altura da barra fixa, lida pelo `scroll-padding-top` da raiz. */
export const VARIAVEL_ALTURA_BARRA_DO_DIA = "--altura-barra-do-dia";

/**
 * Barra fixa da Agenda no celular (Lista e Dia): fica logo abaixo do cabeçalho do painel
 * enquanto a pessoa rola o dia. Voltar/avançar um dia, o dia escolhido e "Hoje" numa linha só.
 * O filtro de profissional (`children`) vem logo abaixo e rola com a página: fixar as duas
 * linhas tomaria cerca de 230 px de uma tela de 844. Todos os alvos têm 44 px.
 */
export function BarraDoDia({
  dia,
  ehHoje,
  onDia,
  onHoje,
  diaAnterior,
  diaSeguinte,
  children,
}: {
  dia: string;
  ehHoje: boolean;
  onDia: (dia: string) => void;
  onHoje: () => void;
  diaAnterior: string;
  diaSeguinte: string;
  children?: ReactNode;
}) {
  const barra = useRef<HTMLDivElement>(null);
  // a barra cobre o alto da tela: o navegador leva o foco e as âncoras para baixo dela
  // (scroll-padding-top em styles.css soma esta variável; WCAG 2.4.11)
  useEffect(() => {
    const elemento = barra.current;
    if (!elemento) return;
    const raiz = document.documentElement;
    const aplicar = () =>
      raiz.style.setProperty(VARIAVEL_ALTURA_BARRA_DO_DIA, `${elemento.offsetHeight}px`);
    aplicar();
    const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(aplicar);
    observador?.observe(elemento);
    return () => {
      observador?.disconnect();
      raiz.style.removeProperty(VARIAVEL_ALTURA_BARRA_DO_DIA);
    };
  }, []);
  return (
    <>
      <div
        ref={barra}
        data-testid="agenda-barra-do-dia"
        className="sticky top-[var(--altura-cabecalho,0px)] z-10 flex items-center gap-2 border-b border-border bg-background py-2"
      >
        <Button
          variant="outline"
          size="icon"
          className="shrink-0"
          onClick={() => onDia(diaAnterior)}
          aria-label="Dia anterior"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Input
          id="agenda-data"
          type="date"
          aria-label="Data"
          value={dia}
          onChange={(e) => onDia(e.target.value)}
          className="h-11 min-w-0 flex-1 px-2"
        />
        <Button
          variant="outline"
          size="icon"
          className="shrink-0"
          onClick={() => onDia(diaSeguinte)}
          aria-label="Próximo dia"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          className="h-11 min-w-11 shrink-0 px-3"
          onClick={onHoje}
          disabled={ehHoje}
        >
          Hoje
        </Button>
      </div>
      {children ? <div className="pt-2 empty:hidden">{children}</div> : null}
    </>
  );
}
