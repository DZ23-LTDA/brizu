import { useMemo, useState } from "react";
import {
  FUSO_PLATAFORMA,
  diaDaSemana,
  hojeNaLoja,
  instanteNaLoja,
  rotuloDia,
  somarDias,
} from "@/lib/shop-clock";

/** Domingo da semana do dia (data pura, relógio da loja). */
function domingoDe(dataISO: string): string {
  return somarDias(dataISO, -diaDaSemana(dataISO));
}

/**
 * Semana da Agenda no relógio da loja: `weekStartISO` é o domingo (data pura);
 * `weekStart` é a meia-noite desse domingo NA LOJA (para quem precisa de Date).
 * `fuso` é o da loja (shops.timezone).
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`.
 */
export function useWeekStart(fuso: string = FUSO_PLATAFORMA) {
  const [inicio, setInicio] = useState<string>(() => domingoDe(hojeNaLoja(new Date(), fuso)));
  // o fuso chega depois (a loja carrega) ou muda (troca de loja): quem estava na semana de hoje
  // continua na de hoje, agora pelo relógio novo; a semana escolhida à mão não se mexe
  const [fusoLido, setFusoLido] = useState(fuso);
  if (fuso !== fusoLido) {
    const agora = new Date();
    setFusoLido(fuso);
    if (inicio === domingoDe(hojeNaLoja(agora, fusoLido)))
      setInicio(domingoDe(hojeNaLoja(agora, fuso)));
  }
  const fim = somarDias(inicio, 6);
  // mesma instância enquanto a semana não muda (evita efeitos repetidos em quem depende dela)
  const weekStart = useMemo(() => instanteNaLoja(inicio, "00:00", fuso), [inicio, fuso]);
  // o mesmo domingo como data de calendário LOCAL (meia-noite no navegador), para
  // componentes que fazem a conta com getDate/getMonth (visão de Mês)
  const weekStartLocal = useMemo(() => {
    const [a, m, d] = inicio.split("-").map(Number);
    return new Date(a, m - 1, d);
  }, [inicio]);
  return {
    weekStartISO: inicio,
    weekStart,
    weekStartLocal,
    prev: () => setInicio((d) => somarDias(d, -7)),
    next: () => setInicio((d) => somarDias(d, 7)),
    today: () => setInicio(domingoDe(hojeNaLoja(new Date(), fuso))),
    /** Leva a semana para a que contém o dia (a data escolhida no Dia). */
    irPara: (dataISO: string) => setInicio(domingoDe(dataISO)),
    label: `${rotuloDia(inicio, { day: "2-digit", month: "short" })} – ${rotuloDia(fim, { day: "2-digit", month: "short" })}`,
  };
}
