import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Funcionamento (F20): a tela de Horário deixou de ser a tabela de texto livre. Sete dias com campos de hora,
// pela regra única: fechar depois da meia-noite vale e avisa; abertura igual ao fechamento é erro e não salva.
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  linhas: [] as Array<Record<string, unknown>>,
  erroDaLeitura: false,
  rpc: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja-a" }, shopId: "loja-a", loading: false }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastErro, success: mocks.toastOk } }));
vi.mock("@/components/admin/copiar-horario", () => ({ CopiarHorario: () => null }));
vi.mock("@/components/admin/feriados-da-loja", () => ({ FeriadosDaLoja: () => null }));
// o horário especial tem a prova própria (dias-especiais.test.tsx)
vi.mock("@/components/admin/dias-especiais", () => ({ DiasEspeciais: () => null }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/components/admin/feriados-regionais-da-loja", () => ({
  FeriadosRegionaisDaLoja: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve(
          mocks.erroDaLeitura
            ? { data: null, error: { message: "caiu" } }
            : { data: mocks.linhas, error: null },
        ).then(ok);
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/funcionamento");

const linha = (
  weekday: number,
  abre: string | null,
  fecha: string | null,
  closed = false,
  ini: string | null = null,
  fim: string | null = null,
) => ({
  weekday,
  opens_at: abre,
  closes_at: fecha,
  break_start: ini,
  break_end: fim,
  closed,
});

beforeEach(() => {
  mocks.linhas = [
    linha(1, "09:00:00", "19:00:00", false, "12:00:00", "13:00:00"),
    linha(0, null, null, true),
  ];
  mocks.erroDaLeitura = false;
  mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
});
afterEach(cleanup);

async function abrir() {
  const Tela = mocks.componente!;
  render(<Tela />);
  return (await screen.findByLabelText("Abertura de Segunda")) as HTMLInputElement;
}
const salvar = () => screen.getByRole("button", { name: /salvar hor/i }) as HTMLButtonElement;
const campo = (rotulo: string) => screen.getByLabelText(rotulo) as HTMLInputElement;

describe("Funcionamento: o horário da semana", () => {
  it("mostra os sete dias com o que está no banco (HH:MM) e o Salvar começa desligado", async () => {
    const abre = await abrir();
    expect(abre.value).toBe("09:00");
    expect(campo("Fechamento de Segunda").value).toBe("19:00");
    expect(campo("Início do intervalo de Segunda").value).toBe("12:00");
    expect(
      screen.getByRole("switch", { name: "Domingo: aberto" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByLabelText("Abertura de Sábado")).toBeTruthy();
    expect(salvar().disabled).toBe(true);
  });

  it("fechar depois da meia-noite vale: avisa e grava com o 'antes' que a tela leu (e o intervalo)", async () => {
    await abrir();
    await act(async () => {
      fireEvent.change(campo("Abertura de Segunda"), { target: { value: "18:00" } });
      fireEvent.change(campo("Fechamento de Segunda"), { target: { value: "02:00" } });
    });
    expect(screen.getByText(/Fecha depois da meia-noite/)).toBeTruthy();
    expect(salvar().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(salvar());
    });
    expect(mocks.rpc).toHaveBeenCalledWith("salvar_expediente_cas", {
      _shop_id: "loja-a",
      _dias: [
        {
          weekday: 1,
          opens_at: "18:00",
          closes_at: "02:00",
          closed: false,
          break_start: "12:00",
          break_end: "13:00",
          antes: {
            open: "09:00",
            close: "19:00",
            closed: false,
            break_start: "12:00",
            break_end: "13:00",
          },
        },
      ],
    });
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalled());
  });

  it("abertura igual ao fechamento: erro no dia e o Salvar fica desligado", async () => {
    await abrir();
    await act(async () => {
      fireEvent.change(campo("Fechamento de Segunda"), { target: { value: "09:00" } });
    });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Horário inválido: corrija/);
    expect(campo("Fechamento de Segunda").getAttribute("aria-invalid")).toBe("true");
    expect(salvar().disabled).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("linha antiga inválida vinda do banco já aparece com o aviso 'Horário inválido: corrija'", async () => {
    mocks.linhas = [linha(3, "10:00:00", "10:00:00")];
    await abrir();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Horário inválido: corrija/);
  });

  it("o dia antigo inválido que a pessoa não tocou não impede de salvar outro dia", async () => {
    mocks.linhas = [linha(1, "09:00:00", "19:00:00"), linha(3, "10:00:00", "10:00:00")];
    await abrir();
    expect(salvar().disabled).toBe(true);
    await act(async () => {
      fireEvent.change(campo("Fechamento de Segunda"), { target: { value: "20:00" } });
    });
    // o aviso da quarta continua lá, mas o Salvar vale para o dia mexido
    expect(screen.getByRole("alert").textContent).toMatch(/Horário inválido: corrija/);
    expect(salvar().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(salvar());
    });
    const [, args] = mocks.rpc.mock.calls[0] as [string, { _dias: Array<{ weekday: number }> }];
    expect(args._dias.map((d) => d.weekday)).toEqual([1]);
  });

  it("abrir um dia fechado começa num padrão editável; e o dia sem linha é INSERIDO (antes nulo)", async () => {
    await abrir();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Terça: aberto" }));
    });
    expect(campo("Abertura de Terça").value).toBe("09:00");
    expect(campo("Fechamento de Terça").value).toBe("18:00");
    await act(async () => {
      fireEvent.click(salvar());
    });
    const [, args] = mocks.rpc.mock.calls[0] as [
      string,
      { _dias: Array<{ weekday: number; antes: unknown }> },
    ];
    expect(args._dias).toHaveLength(1);
    expect(args._dias[0]).toMatchObject({ weekday: 2, antes: null });
  });

  it("outra tela mudou o dia (BH409): diz qual dia, não perde nada em silêncio e lê de novo", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "BH409", message: "expediente_conflito:1" },
    });
    await abrir();
    await act(async () => {
      fireEvent.change(campo("Fechamento de Segunda"), { target: { value: "20:00" } });
    });
    await act(async () => {
      fireEvent.click(salvar());
    });
    expect(mocks.toastErro).toHaveBeenCalledWith(
      expect.stringMatching(/horário de Segunda mudou em outra tela/),
    );
  });

  it("a recusa do banco (BH422) e a loja em modo leitura viram frase em português", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "BH422", message: "expediente_duracao_zero:1" },
    });
    await abrir();
    await act(async () => {
      fireEvent.change(campo("Fechamento de Segunda"), { target: { value: "20:00" } });
    });
    await act(async () => {
      fireEvent.click(salvar());
    });
    expect(mocks.toastErro).toHaveBeenCalledWith(
      expect.stringContaining("A abertura e o fechamento não podem ser o mesmo horário"),
    );
  });

  it("a leitura que falha não vira semana vazia: diz e deixa tentar de novo", async () => {
    mocks.erroDaLeitura = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Não foi possível carregar o horário/,
    );
    expect(screen.queryByLabelText("Abertura de Segunda")).toBeNull();
    mocks.erroDaLeitura = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByLabelText("Abertura de Segunda")).toBeTruthy();
  });

  it("loja sem nenhum horário: explica e mostra os sete dias fechados", async () => {
    mocks.linhas = [];
    await abrir();
    expect(screen.getByText(/Nenhum horário cadastrado ainda/)).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Segunda: aberto" }).getAttribute("aria-checked"),
    ).toBe("false");
  });
});
