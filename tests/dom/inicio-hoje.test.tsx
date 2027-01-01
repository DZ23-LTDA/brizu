// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Resposta = { data: unknown[] | null; error: unknown };
const banco = vi.hoisted(() => ({
  responder: (_loja: string): Promise<Resposta> => Promise.resolve({ data: [], error: null }),
  filtros: [] as Array<[string, string, unknown]>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const consulta = () => {
    let loja = "";
    let depoisDoCursor = false;
    const q: Record<string, unknown> = {};
    for (const metodo of ["select", "gte", "lt", "order", "limit"])
      q[metodo] = (a: string, b?: unknown) => {
        banco.filtros.push([metodo, a, b]);
        return q;
      };
    q.eq = (coluna: string, valor: string) => {
      if (coluna === "shop_id") loja = valor;
      return q;
    };
    q.or = () => {
      depoisDoCursor = true;
      return q;
    };
    q.then = (ok: (r: Resposta) => unknown, falha: (e: unknown) => unknown) =>
      // a leitura só para na página vazia: depois do cursor não há mais nada
      (depoisDoCursor ? Promise.resolve({ data: [], error: null }) : banco.responder(loja)).then(
        ok,
        falha,
      );
    return q;
  };
  return { supabase: { from: () => consulta() } };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

import { HojeNoInicio } from "@/components/admin/hoje-no-inicio";
import { useAtendimentosDeHoje } from "@/hooks/use-atendimentos-de-hoje";

// 14/12/2026, 12:00 em São Paulo
const AGORA = new Date("2026-12-14T15:00:00Z");

let n = 0;
const atendimento = (hora: string, extra: Record<string, unknown> = {}) => ({
  id: `a${++n}`,
  starts_at: `2026-12-14T${hora}:00-03:00`,
  status: "confirmed",
  checked_in_at: null,
  price: 50,
  professional_id: "p-ana",
  client: { name: `Cliente ${hora}` },
  professional: { name: "Ana" },
  service: { name: "Corte" },
  ...extra,
});

function Bloco({ loja, pessoa, fuso }: { loja: string; pessoa: string; fuso: string }) {
  return <HojeNoInicio {...useAtendimentosDeHoje(loja, pessoa, fuso)} />;
}

function montar(loja = "loja-a", fuso = "America/Sao_Paulo") {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = (l: string, pessoa = "dona") => (
    <QueryClientProvider client={cliente}>
      <Bloco loja={l} pessoa={pessoa} fuso={fuso} />
    </QueryClientProvider>
  );
  const r = render(tela(loja));
  return {
    ...r,
    trocarLoja: (l: string) => r.rerender(tela(l)),
    trocarPessoa: (p: string) => r.rerender(tela(loja, p)),
  };
}

const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** Os itens da lista de um profissional, na ordem da tela. */
const itens = (profissional: string) =>
  within(screen.getByRole("region", { name: profissional }))
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AGORA);
  banco.filtros = [];
  banco.responder = () => Promise.resolve({ data: [], error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Início: bloco Hoje", () => {
  it("agrupa por profissional, em ordem de horário, com os seis selos e o resumo", async () => {
    const linhas = [
      atendimento("14:00", { status: "pending" }),
      atendimento("09:00", { status: "completed" }),
      atendimento("11:00", { checked_in_at: "2026-12-14T13:55:00Z" }),
      atendimento("10:00", { status: "no_show" }),
      atendimento("10:30", { status: "canceled" }),
      atendimento("08:00"),
      atendimento("15:00", { professional_id: "p-bia", professional: { name: "Bia" } }),
    ];
    banco.responder = () => Promise.resolve({ data: linhas, error: null });
    montar();
    await passar(0);

    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Ana",
      "Bia",
    ]);
    const ana = itens("Ana");
    expect(ana).toEqual([
      expect.stringMatching(/^08:00Cliente 08:00.*Confirmado$/),
      expect.stringMatching(/^09:00.*Finalizado$/),
      expect.stringMatching(/^10:00.*Faltou$/),
      expect.stringMatching(/^10:30.*Cancelado$/),
      expect.stringMatching(/^11:00.*Chegou$/),
      "Agora, 12:00",
      expect.stringMatching(/^14:00.*Aguardando$/),
    ]);
    expect(
      screen.getByText(
        "6 hoje: 2 a vir, 1 sem registro, 1 chegou, 1 concluído, 1 falta (1 cancelado)",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Hoje, segunda-feira, 14 de dezembro/)).toBeTruthy();
  });

  it("a marca Agora anda sozinha, a cada minuto", async () => {
    const linhas = [atendimento("11:59"), atendimento("12:01")];
    banco.responder = () => Promise.resolve({ data: linhas, error: null });
    montar();
    await passar(0);
    expect(itens("Ana")[1]).toBe("Agora, 12:00");

    await passar(60_000);
    // o das 12:01 começou: a marca passa para depois dele
    expect(itens("Ana")[2]).toBe("Agora, 12:01");
    await passar(60_000);
    expect(itens("Ana")[2]).toBe("Agora, 12:02");
  });

  it("o dia é o da loja: 23:30 de 13/12 em São Paulo ainda não é dia 14", async () => {
    vi.setSystemTime(new Date("2026-12-14T02:30:00Z"));
    montar();
    await passar(0);

    expect(banco.filtros).toContainEqual(["gte", "starts_at", "2026-12-13T03:00:00.000Z"]);
    expect(banco.filtros).toContainEqual(["lt", "starts_at", "2026-12-14T03:00:00.000Z"]);
  });

  it("loja de Manaus: o dia, as horas e a marca do agora são os de lá", async () => {
    // 23:30 de 13/12 em Manaus; em Brasília já é 00:30 de 14/12
    vi.setSystemTime(new Date("2026-12-14T03:30:00Z"));
    banco.responder = () =>
      Promise.resolve({
        data: [{ ...atendimento("00:00"), starts_at: "2026-12-14T00:00:00.000Z" }],
        error: null,
      });
    montar("loja-a", "America/Manaus");
    await passar(0);

    expect(banco.filtros).toContainEqual(["gte", "starts_at", "2026-12-13T04:00:00.000Z"]);
    expect(banco.filtros).toContainEqual(["lt", "starts_at", "2026-12-14T04:00:00.000Z"]);
    expect(itens("Ana")).toEqual([expect.stringMatching(/^20:00/), "Agora, 23:30"]);
  });

  it("dia vazio: diz que não há atendimento e leva à Agenda", async () => {
    montar();
    await passar(0);

    expect(screen.getByText("Nenhum atendimento hoje.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir a Agenda" }).getAttribute("href")).toBe(
      "/admin/agenda",
    );
  });

  it("erro na leitura avisa e Tentar de novo relê", async () => {
    banco.responder = () => Promise.resolve({ data: null, error: { message: "falhou" } });
    montar();
    await passar(0);
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível carregar os atendimentos de hoje.",
    );
    expect(screen.queryByText("Nenhum atendimento hoje.")).toBeNull();

    banco.responder = () => Promise.resolve({ data: [atendimento("13:00")], error: null });
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    await passar(0);
    expect(screen.getByText("Cliente 13:00")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("releitura que falha mantém a lista e avisa que não atualizou", async () => {
    banco.responder = () => Promise.resolve({ data: [atendimento("13:00")], error: null });
    montar();
    await passar(0);
    banco.responder = () => Promise.resolve({ data: null, error: { message: "caiu" } });
    await passar(60_000);

    expect(screen.getByText("Cliente 13:00")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível atualizar");
  });

  it("outra pessoa na mesma loja não vê o que a anterior leu", async () => {
    banco.responder = () => Promise.resolve({ data: [atendimento("13:00")], error: null });
    const tela = montar();
    await passar(0);
    expect(screen.getByText("Cliente 13:00")).toBeTruthy();

    banco.responder = () => new Promise<Resposta>(() => {});
    tela.trocarPessoa("outra");
    await passar(0);

    expect(screen.queryByText("Cliente 13:00")).toBeNull();
  });

  it("troca de loja: a resposta atrasada da anterior não aparece", async () => {
    let soltarA: (r: Resposta) => void = () => {};
    banco.responder = (loja) =>
      loja === "loja-a"
        ? new Promise<Resposta>((ok) => (soltarA = ok))
        : Promise.resolve({ data: [atendimento("16:00")], error: null });
    const tela = montar("loja-a");
    await passar(0);
    tela.trocarLoja("loja-b");
    await passar(0);
    soltarA({ data: [atendimento("17:00")], error: null });
    await passar(0);

    expect(screen.getByText("Cliente 16:00")).toBeTruthy();
    expect(screen.queryByText("Cliente 17:00")).toBeNull();
  });
});
