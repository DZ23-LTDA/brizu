// @vitest-environment jsdom
// Foto no agendamento: a que o profissional pôs vale antes da informada pela
// gerência; sem foto ou com foto quebrada, as iniciais.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PROPRIA = "5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp";
const pedidos: unknown[] = [];
let resposta: Promise<{ data: unknown; error: unknown }>;
let clienteFalha = false;

// o cliente vem pelo carregador sob demanda (fora da carga inicial do /agendar)
vi.mock("@/integrations/supabase/client-sob-demanda", () => ({
  carregarSupabase: () =>
    clienteFalha
      ? Promise.reject(new Error("pedaço do cliente não baixou"))
      : Promise.resolve({
          from: (tabela: string) => ({
            select: (colunas: string) => ({
              eq: (coluna: string, valor: string) => {
                pedidos.push([tabela, colunas, coluna, valor]);
                return resposta;
              },
            }),
          }),
        }),
}));

const { StepProfessional } = await import("@/components/booking-wizard/BookingWizardSteps");

const equipe = [
  { id: "p1", name: "Ana Souza", photo_url: "https://brizu.test/gerencia-ana.jpg" },
  { id: "p2", name: "Bruno Lima", photo_url: "https://brizu.test/gerencia-bruno.jpg" },
  { id: "p3", name: "Caio Reis", photo_url: null },
] as never[];

const montar = () =>
  render(<StepProfessional shopId="loja-1" professionals={equipe} onPick={() => {}} />);
const foto = (nome: string) => screen.queryByRole("img", { name: nome }) as HTMLImageElement | null;

beforeEach(() => {
  // a URL da foto própria sai do endereço do Supabase (src/lib/conta/foto-de-perfil-url.ts)
  vi.stubEnv("VITE_SUPABASE_URL", "https://brizu.test");
  pedidos.length = 0;
  clienteFalha = false;
  resposta = Promise.resolve({ data: [{ id: "p1", foto_propria: PROPRIA }], error: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("foto no cartão do profissional", () => {
  it("lê só o caminho da foto na visão pública da loja", async () => {
    montar();
    await waitFor(() => expect(foto("Ana Souza")).toBeTruthy());
    expect(pedidos).toEqual([["public_professionals", "id,foto_propria", "shop_id", "loja-1"]]);
  });

  it("a própria vale antes da gerência; sem nenhuma, iniciais; 56 px com anel", async () => {
    montar();
    await waitFor(() => expect(foto("Ana Souza")?.getAttribute("src")).toContain(PROPRIA));
    expect(foto("Bruno Lima")!.getAttribute("src")).toContain("gerencia-bruno");
    const iniciais = screen.getByTestId("monograma");
    expect(iniciais.textContent).toBe("CR");
    expect(iniciais.className).toContain("h-14 w-14");
    expect(iniciais.className).toContain("ring-accent");
    expect(foto("Ana Souza")!.getAttribute("width")).toBe("56");
    expect(foto("Ana Souza")!.getAttribute("loading")).toBe("lazy");
  });

  it("enquanto a foto própria não chega, não baixa a da gerência", () => {
    resposta = new Promise(() => {});
    montar();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getAllByTestId("monograma")).toHaveLength(3);
  });

  it("foto que falha ao carregar vira iniciais", async () => {
    montar();
    await waitFor(() => expect(foto("Ana Souza")).toBeTruthy());
    fireEvent.error(foto("Ana Souza")!);
    expect(foto("Ana Souza")).toBeNull();
    expect(screen.getAllByTestId("monograma").map((m) => m.textContent)).toEqual(["AS", "CR"]);
  });

  it("caminho fora do formato não vira endereço", async () => {
    resposta = Promise.resolve({
      data: [{ id: "p1", foto_propria: "https://outro.exemplo/x.jpg" }],
      error: null,
    });
    montar();
    await waitFor(() => expect(foto("Ana Souza")?.getAttribute("src")).toContain("gerencia-ana"));
  });

  it.each([
    ["recusada", () => Promise.resolve({ data: null, error: { message: "negado" } })],
    ["sem rede", () => Promise.reject(new Error("offline"))],
  ])("leitura %s: segue com a foto da gerência", async (_nome, falha) => {
    resposta = falha();
    montar();
    await waitFor(() => expect(foto("Ana Souza")?.getAttribute("src")).toContain("gerencia-ana"));
  });

  it("o cliente do Supabase não baixou: segue com a foto da gerência, sem consultar", async () => {
    clienteFalha = true;
    montar();
    await waitFor(() => expect(foto("Ana Souza")?.getAttribute("src")).toContain("gerencia-ana"));
    expect(pedidos).toEqual([]);
  });
});
