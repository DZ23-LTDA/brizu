/**
 * A aba Semana da Agenda abre na semana do dia escolhido no Dia. Antes, ela
 * ficava sempre na semana de hoje: a recepção escolhia o domingo seguinte, ia
 * para a Semana e não via o dia (e o e2e axe-logado, com o dia-alvo = hoje + 2,
 * falhava na sexta e no sábado). A semana vai de domingo a sábado, no relógio
 * da loja; as bordas (domingo e sábado) são os casos que quebravam.
 */
import { readFileSync } from "node:fs";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useWeekStart } from "@/components/agenda/use-week-start";

describe("semana da Agenda segue o dia escolhido", () => {
  it("um domingo leva à semana que começa nele", () => {
    const { result } = renderHook(() => useWeekStart("America/Sao_Paulo"));
    act(() => result.current.irPara("2026-12-20"));
    expect(result.current.weekStartISO).toBe("2026-12-20");
  });

  it("um sábado leva à semana que começa no domingo anterior", () => {
    const { result } = renderHook(() => useWeekStart("America/Sao_Paulo"));
    act(() => result.current.irPara("2026-12-26"));
    expect(result.current.weekStartISO).toBe("2026-12-20");
  });

  it("as setas continuam andando a partir da semana escolhida", () => {
    const { result } = renderHook(() => useWeekStart("America/Sao_Paulo"));
    act(() => result.current.irPara("2026-12-23"));
    act(() => result.current.next());
    expect(result.current.weekStartISO).toBe("2026-12-27");
    act(() => result.current.prev());
    act(() => result.current.prev());
    expect(result.current.weekStartISO).toBe("2026-12-13");
  });

  it("ao trocar para a aba Semana, a Agenda leva a semana para o dia exibido, só se ele mudou", () => {
    const fonte = readFileSync("src/routes/_authenticated/admin/agenda.tsx", "utf8");
    const inicio = fonte.indexOf("<Tabs\n");
    expect(inicio, "a troca de aba da Agenda").toBeGreaterThan(-1);
    const troca = fonte.slice(inicio, fonte.indexOf("<TabsList", inicio));
    // o dia já acompanhado guarda as setas e o "Hoje" da Semana na volta de outra aba
    expect(troca).toMatch(
      /v === "week" && diaDaSemanaSincronizada !== diaExibido\)\s*\{\s*setDiaDaSemanaSincronizada\(diaExibido\);\s*week\.irPara\(diaExibido\);/,
    );
  });
});
