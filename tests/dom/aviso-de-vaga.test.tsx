import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Lista de espera pelo cliente (20261124003590): o convite no dia sem horário. */
const m = vi.hoisted(() => ({ logada: true, rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: () =>
        Promise.resolve({
          data: { session: m.logada ? { user: { id: "u1", email: null } } : null },
          error: null,
        }),
    },
  },
}));
vi.mock("@/components/conta/trocar-telefone", () => ({
  TrocarTelefone: ({ modo, onTrocado }: { modo: string; onTrocado: () => void }) => (
    <button type="button" onClick={onTrocado}>{`telefone: ${modo}`}</button>
  ),
}));

const { AvisoDeVaga } = await import("@/components/booking-wizard/aviso-de-vaga");

const pedido = { shopId: "loja-1", dia: "2026-12-29", servicoId: "s1", profissionalId: null };
let respostas: unknown[] = [];
const montar = () => render(<AvisoDeVaga slug="estudio" pedido={pedido} />);
const pedidosFeitos = () => m.rpc.mock.calls.filter(([nome]) => nome === "brizu_entrar_na_fila");

beforeEach(() => {
  m.logada = true;
  respostas = [{ ok: true }];
  m.rpc.mockReset().mockImplementation((nome: string) => {
    if (nome === "brizu_fila_disponivel") return Promise.resolve({ data: true, error: null });
    const r = respostas.shift();
    return Promise.resolve(r === "erro" ? { data: null, error: {} } : { data: r, error: null });
  });
});
afterEach(cleanup);

describe("me avise se abrir vaga", () => {
  it("quem entrou na conta pede e lê que está na lista", async () => {
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Me avise se abrir vaga" }));
    expect((await screen.findByRole("status")).textContent).toContain("você está na lista");
    expect(pedidosFeitos()).toEqual([
      [
        "brizu_entrar_na_fila",
        {
          _shop_id: "loja-1",
          _dia: "2026-12-29",
          _service_id: "s1",
          _professional_id: undefined,
        },
      ],
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("quem não entrou vai ao login e volta para esta página", async () => {
    m.logada = false;
    montar();
    const link = await screen.findByRole("link", { name: "Entrar para receber o aviso" });
    expect(link.getAttribute("href")).toBe("/login?redirect=%2Fagendar%2Festudio");
    expect(pedidosFeitos()).toHaveLength(0);
  });

  it("sem telefone confirmado, confirma ali mesmo e entra em seguida", async () => {
    respostas = [{ ok: false, code: "telefone_sem_confirmar" }, { ok: true }];
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Me avise se abrir vaga" }));
    expect((await screen.findByRole("status")).textContent).toContain("Falta confirmar");
    fireEvent.click(await screen.findByRole("button", { name: "telefone: confirmar" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("você está na lista"),
    );
  });

  it("recusa e falha viram frase, e dá para tentar de novo", async () => {
    respostas = [{ ok: false, code: "limite" }, "erro", { ok: true }];
    montar();
    const botao = () => screen.findByRole("button", { name: "Me avise se abrir vaga" });
    fireEvent.click(await botao());
    expect((await screen.findByRole("alert")).textContent).toContain("máximo de pedidos");
    fireEvent.click(await botao());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Não foi possível entrar na lista"),
    );
    fireEvent.click(await botao());
    expect((await screen.findByRole("status")).textContent).toContain("você está na lista");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("estabelecimento sem WhatsApp: não promete aviso", async () => {
    m.rpc.mockResolvedValue({ data: false, error: null });
    montar();
    expect(await screen.findByText(/não avisa por aqui/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("outro dia recomeça o convite", async () => {
    const tela = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Me avise se abrir vaga" }));
    await screen.findByText(/você está na lista/);
    tela.rerender(<AvisoDeVaga slug="estudio" pedido={{ ...pedido, dia: "2026-12-30" }} />);
    expect(await screen.findByRole("button", { name: "Me avise se abrir vaga" })).toBeTruthy();
  });
});
