import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// QR de chegada (agora aberto à recepção): só agendamento da loja do CONTEXTO ATIVO. Quem
// é da equipe de duas lojas, ativo na B, não vê pelo id um agendamento da loja A.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-b" } as { id: string; timezone?: string } | null,
  // agendamentos que o RLS deixaria ler (a pessoa é membro das duas lojas)
  agendamentos: [
    {
      id: "ag-a",
      shop_id: "loja-a",
      starts_at: "2026-12-02T15:00:00Z",
      clients: { name: "Cliente da A" },
      services: { name: "Corte" },
      shops: { name: "Loja A" },
    },
    {
      id: "ag-b",
      shop_id: "loja-b",
      starts_at: "2026-12-02T16:00:00Z",
      clients: { name: "Cliente da B" },
      services: { name: "Barba" },
      shops: { name: "Loja B" },
    },
  ],
  filtros: [] as Array<Record<string, string>>,
  // o código sai pela função do banco, nunca pela tabela (20261124003580)
  rpc: vi.fn(),
  idDaRota: "ag-a",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useParams: () => ({ appointmentId: mocks.idDaRota }) };
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja?.id ?? null, loading: false }),
}));
vi.mock("qrcode.react", () => ({ QRCodeSVG: ({ value }: { value: string }) => <i>{value}</i> }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: () => {
      const f: Record<string, string> = {};
      mocks.filtros.push(f);
      const q = {
        select: () => q,
        eq: (c: string, v: string) => {
          f[c] = v;
          return q;
        },
        maybeSingle: () =>
          Promise.resolve({
            data:
              mocks.agendamentos.find(
                (a) => a.id === f.id && (f.shop_id === undefined || a.shop_id === f.shop_id),
              ) ?? null,
            error: null,
          }),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/checkin-qr.$appointmentId");

beforeEach(() => {
  mocks.filtros = [];
  mocks.loja = { id: "loja-b" };
  mocks.rpc.mockReset().mockResolvedValue({ data: "tok-b", error: null });
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("QR de chegada restrito à loja ativa", () => {
  it("ativo na loja B, o id de um agendamento da loja A não mostra nada da A", async () => {
    mocks.idDaRota = "ag-a";
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Agendamento não encontrado neste estabelecimento.",
    );
    expect(screen.queryByText("Cliente da A")).toBeNull();
    // nem pede o código do outro estabelecimento
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.filtros.at(-1)).toEqual({ id: "ag-a", shop_id: "loja-b" });
  });

  it("agendamento da própria loja ativa mostra o QR", async () => {
    mocks.idDaRota = "ag-b";
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("Cliente da B")).toBeTruthy();
    expect(screen.getAllByText(/checkin\/tok-b/).length).toBeGreaterThan(0);
    expect(mocks.rpc.mock.calls).toEqual([
      ["brizu_codigo_do_checkin", { _appointment_id: "ag-b" }],
    ]);
  });

  it("o código que não carrega vira erro, e não um QR vazio", async () => {
    mocks.idDaRota = "ag-b";
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar o QR de chegada. Tente de novo.",
    );
  });

  it("ATAQUE: na aba do suporte a tela não pede o horário nem o código", () => {
    window.sessionStorage.setItem("brizu-suporte", "1");
    mocks.idDaRota = "ag-b";
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByText("O código de chegada fica oculto para o suporte.")).toBeTruthy();
    expect(mocks.filtros).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("sem loja ativa não consulta nada", () => {
    mocks.loja = null;
    mocks.idDaRota = "ag-b";
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(mocks.filtros).toEqual([]);
  });

  it("a hora no cartão é a da loja: 12:00 em Manaus", async () => {
    mocks.idDaRota = "ag-b";
    mocks.loja = { id: "loja-b", timezone: "America/Manaus" };
    const Tela = mocks.componente!;
    const { container } = render(<Tela />);
    await screen.findByText("Cliente da B");
    expect(container.textContent).toContain("02/12/2026, 12:00");
  });
});
