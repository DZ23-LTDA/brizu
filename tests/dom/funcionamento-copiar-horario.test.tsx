import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Funcionamento (F13): "Copiar p/ todos os dias" copiava uma linha qualquer, sem
// perguntar, e recarregava a página.
const mocks = vi.hoisted(() => ({
  segurarGravacao: false,
  loja: "loja-a",
  componente: null as null | (() => ReactNode),
  linhas: [] as Array<Record<string, unknown>>,
  gravado: null as null | Array<Record<string, unknown>>,
  toastErro: vi.fn(),
  /** quantas vezes a tela leu business_hours (a cópia faz a tela ler de novo) */
  leituras: 0,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => <a href={`${to}${search ? `?${new URLSearchParams(search)}` : ""}`}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: mocks.loja }, shopId: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastErro, success: vi.fn() } }));
vi.mock("@/components/admin/feriados-da-loja", () => ({ FeriadosDaLoja: () => null }));
// o horário especial tem a prova própria (dias-especiais.test.tsx)
vi.mock("@/components/admin/dias-especiais", () => ({ DiasEspeciais: () => null }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/components/admin/feriados-regionais-da-loja", () => ({
  FeriadosRegionaisDaLoja: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      q.single = () => Promise.resolve({ data: mocks.linhas[0] ?? null, error: null });
      q.upsert = (linhas: Array<Record<string, unknown>>) => {
        mocks.gravado = linhas;
        return mocks.segurarGravacao ? new Promise(() => {}) : Promise.resolve({ error: null });
      };
      q.then = (ok: (v: unknown) => unknown) => {
        mocks.leituras += 1;
        return Promise.resolve({ data: mocks.linhas, error: null }).then(ok);
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/funcionamento");

const linha = (weekday: number, opens_at: string) => ({
  weekday,
  opens_at,
  closes_at: "18:00:00",
  break_start: null,
  break_end: null,
  closed: false,
});
const recarregar = vi.fn();

beforeEach(() => {
  mocks.linhas = [linha(1, "09:00:00"), linha(2, "13:00:00")];
  mocks.loja = "loja-a";
  mocks.gravado = null;
  mocks.segurarGravacao = false;
  mocks.leituras = 0;
  mocks.toastErro.mockReset();
  recarregar.mockReset();
  vi.stubGlobal("location", { ...window.location, reload: recarregar });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function abrirACopia() {
  const Tela = mocks.componente!;
  render(<Tela />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /copiar p\/ todos os dias/i }));
  });
}

describe("copiar o horário para todos os dias", () => {
  it("pergunta de qual dia, avisa o que substitui e não grava antes de confirmar", async () => {
    await abrirACopia();
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("substitui o horário dos outros 6 dias");
    const dia = screen.getByLabelText("Copiar o horário de") as HTMLSelectElement;
    expect([...dia.options].map((o) => o.textContent)).toEqual([
      "Segunda-feira (09:00 às 18:00)",
      "Terça-feira (13:00 às 18:00)",
    ]);
    expect(mocks.gravado).toBeNull();
  });

  it("copia o dia escolhido para os outros 6, sem recarregar a página", async () => {
    await abrirACopia();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Copiar o horário de"), { target: { value: "2" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    });
    expect(mocks.gravado!.map((l) => l.weekday)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(new Set(mocks.gravado!.map((l) => l.opens_at))).toEqual(new Set(["13:00:00"]));
    expect(recarregar).not.toHaveBeenCalled();
    // a tela relê o horário (a leitura da abertura do diálogo e a da tela, depois da cópia)
    expect(mocks.leituras).toBeGreaterThanOrEqual(3);
  });

  it("um dia com abertura igual ao fechamento não é copiado para os outros seis (F20)", async () => {
    mocks.linhas = [linha(1, "09:00:00"), { ...linha(2, "10:00:00"), closes_at: "10:00:00" }];
    await abrirACopia();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Copiar o horário de"), { target: { value: "2" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    });
    expect(mocks.gravado).toBeNull();
    expect(mocks.toastErro).toHaveBeenCalledWith(
      expect.stringContaining("A abertura e o fechamento não podem ser o mesmo horário"),
    );
  });

  it("um dia que fecha depois da meia-noite aparece como tal e é copiado (F20)", async () => {
    mocks.linhas = [{ ...linha(1, "18:00:00"), closes_at: "02:00:00" }];
    await abrirACopia();
    const dia = screen.getByLabelText("Copiar o horário de") as HTMLSelectElement;
    expect([...dia.options].map((o) => o.textContent)).toEqual([
      "Segunda-feira (18:00 às 02:00 do dia seguinte)",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    });
    expect(new Set(mocks.gravado!.map((l) => l.closes_at))).toEqual(new Set(["02:00:00"]));
  });

  it("trocou de loja com a confirmação aberta: ela fecha e nada é gravado", async () => {
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /copiar p\/ todos os dias/i }));
    });
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    mocks.loja = "loja-b";
    await act(async () => rerender(<Tela />));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.gravado).toBeNull();
  });

  it("com a gravação em curso, o Esc não fecha a confirmação", async () => {
    mocks.segurarGravacao = true;
    await abrirACopia();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape", code: "Escape" });
    });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("cancelar não grava nada", async () => {
    await abrirACopia();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    });
    expect(mocks.gravado).toBeNull();
  });

  it("a dica leva para a aba Bloqueios da Agenda, não para Configurações", () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("link", { name: "Bloqueios da Agenda" }).getAttribute("href")).toBe(
      "/admin/agenda?aba=bloqueios",
    );
  });
});
