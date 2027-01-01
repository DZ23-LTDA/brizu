import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agendamento rápido da Agenda (PLANO-BRIZU 2.3b): clientes ou serviços que não
// carregavam (resposta com erro OU promessa rejeitada por falha de rede) abriam o
// diálogo com as listas vazias, como se a loja não tivesse nada.

type Modo = "ok" | "erro" | "rejeita" | "segura";
const mocks = vi.hoisted(() => ({
  clientes: "ok" as Modo,
  servicos: "ok" as Modo,
  leituras: 0,
  soltar: [] as Array<() => void>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/dialog", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Passa,
    DialogFooter: Passa,
    DialogHeader: Passa,
    DialogTitle: Passa,
  };
});
vi.mock("@/integrations/supabase/client", () => {
  const dados: Record<string, unknown[]> = {
    clients: [{ id: "cli-1", name: "Ana" }],
    services: [{ id: "svc-1", name: "Corte", price: 90, duration_minutes: 60 }],
  };
  return {
    supabase: {
      from: (tabela: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "or", "filter", "order", "limit"]) q[m] = () => q;
        q.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => {
          mocks.leituras += 1;
          const modo = tabela === "clients" ? mocks.clientes : mocks.servicos;
          if (modo === "rejeita") return Promise.reject(new Error("rede")).then(ok, falha);
          if (modo === "segura")
            return new Promise<unknown>((resolve) =>
              mocks.soltar.push(() => resolve({ data: dados[tabela] ?? [], error: null })),
            ).then(ok, falha);
          return Promise.resolve(
            modo === "erro"
              ? { data: null, error: { message: "falhou" } }
              : { data: dados[tabela] ?? [], error: null },
          ).then(ok, falha);
        };
        return q;
      },
      // 3661: a lista de clientes é no servidor (brizu_lista_de_clientes); o modo mocks.clientes
      // vale aqui agora. Os serviços seguem por .from (mocks.servicos). Cada leitura conta em leituras.
      rpc: (nome: string) => {
        if (nome === "brizu_lista_de_clientes") {
          mocks.leituras += 1;
          if (mocks.clientes === "rejeita") return Promise.reject(new Error("rede"));
          if (mocks.clientes === "segura")
            return new Promise<unknown>((resolve) =>
              mocks.soltar.push(() =>
                resolve({ data: { fichas: [], proximo: null, total: 0 }, error: null }),
              ),
            );
          if (mocks.clientes === "erro")
            return Promise.resolve({ data: null, error: { message: "falhou" } });
          const fichas = (dados.clients as Array<{ id: string; name: string }>).map((c) => ({
            id: c.id,
            name: c.name,
            phone: "",
          }));
          return Promise.resolve({
            data: { fichas, proximo: null, total: fichas.length },
            error: null,
          });
        }
        if (nome === "brizu_meu_contato") return Promise.resolve({ data: [], error: null });
        return Promise.resolve({ data: null, error: null });
      },
    },
  };
});
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: () => Promise.resolve([]),
}));
vi.mock("@/lib/clientes/clients-quick-create", () => ({ findOrCreateClientByPhone: vi.fn() }));
vi.mock("@/lib/booking-admin.functions", () => ({ bookAppointmentAdmin: vi.fn() }));
vi.mock("@/lib/google/google-calendar.functions", () => ({ syncAppointmentToGoogle: vi.fn() }));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: vi.fn(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

function renderizar() {
  render(
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId="shop-a"
      date="2031-11-10"
      professionalId="prof-1"
      startTime="10:00"
      onCreated={() => {}}
    />,
  );
}

beforeEach(() => {
  mocks.clientes = "ok";
  mocks.servicos = "ok";
  mocks.leituras = 0;
  mocks.soltar = [];
});
beforeEach(() => {
  // o campo de busca de cliente (cmdk) usa o que o jsdom não tem
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("agendamento rápido: listas que não carregam", () => {
  it.each([
    ["erro", "erro", "os clientes e os serviços"],
    ["rejeita", "ok", "os clientes"],
    ["ok", "rejeita", "os serviços"],
    ["ok", "erro", "os serviços"],
  ] as const)(
    "clientes %s, serviços %s: aviso diz o que faltou e Tentar de novo relê",
    async (clientes, servicos, faltou) => {
      mocks.clientes = clientes;
      mocks.servicos = servicos;
      renderizar();
      const aviso = await screen.findByText(
        `Não foi possível carregar ${faltou} do estabelecimento.`,
      );
      expect(aviso.closest("[role=alert]")).toBeTruthy();

      mocks.clientes = "ok";
      mocks.servicos = "ok";
      const antes = mocks.leituras;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
      });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(mocks.leituras).toBeGreaterThan(antes);
    },
  );

  it("tudo bem: sem aviso", async () => {
    renderizar();
    await waitFor(() => expect(mocks.leituras).toBe(3));
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // WCAG 1.3.1 e 4.1.2: cada campo é anunciado pelo seu rótulo (axe label e
  // button-name, críticos)
  it("cada campo tem o nome do seu rótulo", async () => {
    renderizar();
    await act(async () => {});
    expect(screen.getByLabelText("Horário").getAttribute("type")).toBe("time");
    expect(screen.getByRole("combobox", { name: "Cliente" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Serviço" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ Cadastrar novo" }));
    expect(screen.getByLabelText("Nome")).toBeTruthy();
    expect(screen.getByLabelText("Telefone")).toBeTruthy();
  });

  it("Tentar de novo: o aviso fica, com o botão desabilitado, até a releitura responder", async () => {
    mocks.clientes = "erro";
    renderizar();
    await screen.findByText("Não foi possível carregar os clientes do estabelecimento.");

    mocks.clientes = "segura";
    mocks.servicos = "segura";
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    // releitura em voo: aviso continua e o botão não aceita outro clique
    expect(
      screen.getByText("Não foi possível carregar os clientes do estabelecimento."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toHaveProperty("disabled", true);

    await act(async () => {
      for (const soltar of mocks.soltar) soltar();
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
