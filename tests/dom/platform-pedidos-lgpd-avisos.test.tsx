import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";

// Pedidos LGPD da plataforma: no pedido vencido, quando a gestão foi avisada pela última vez (20261124003507).
const listar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: unknown) => o }));
vi.mock("@/lib/lgpd/pedidos.functions", () => ({ listarPedidosLgpdPlataforma: listar }));
vi.mock("@/components/platform/responder-pedido-lgpd", () => ({ ResponderPedidoLgpd: () => null }));
vi.mock("@/components/platform/avisos-sem-entrega", () => ({ AvisosSemEntrega: () => null }));
vi.mock("@/components/platform/corrigir-pela-plataforma", () => ({
  CorrigirPelaPlataforma: () => null,
}));
vi.mock("@/components/platform/prazos-de-retencao", () => ({ PrazosDeRetencao: () => null }));
vi.mock("@/components/platform/falta-apagar-fora", () => ({ FaltaApagarFora: () => null }));
vi.mock("@/components/platform/apagar-da-newsletter", () => ({ ApagarDaNewsletter: () => null }));

import { Route } from "@/routes/_authenticated/platform.pedidos-lgpd";

const Pagina = (Route as unknown as { component: ComponentType }).component;
afterEach(cleanup);

it("mostra o último aviso, ou que nenhum chegou, só no pedido vencido", async () => {
  const p = (loja: string, vencido: boolean, ultimo_aviso_em: string | null) => ({
    id: loja,
    loja,
    situacao: "aberto",
    pedido_em: "2026-12-01T12:00:00Z",
    prazo_em: "2026-12-16T12:00:00Z",
    idade_dias: 16,
    atrasado: false,
    vencido,
    origem: "titular",
    tipo: "exclusao_na_loja",
    ultimo_aviso_em,
    sem_gestao: false,
  });
  listar.mockResolvedValue({
    abertos: 3,
    atrasados: 0,
    vencidos: 2,
    pedidos: [
      p("Avisada", true, "2026-12-17T12:00:00Z"),
      p("Muda", true, null),
      p("No prazo A", false, null),
    ],
  });
  render(<Pagina />);
  const item = async (loja: string) => (await screen.findByText(loja)).closest("li")?.textContent;
  expect(await item("Avisada")).toContain("Último aviso em 17/12");
  expect(await item("Muda")).toContain("Nenhum aviso foi entregue");
  expect(await item("No prazo A")).not.toMatch(/aviso/i);
});

it("sem gestão, a plataforma só recusa a correção: não vê nem edita a ficha", async () => {
  listar.mockResolvedValue({
    abertos: 1,
    atrasados: 0,
    vencidos: 0,
    pedidos: [
      {
        id: "p1",
        loja: "Salão",
        situacao: "aberto",
        pedido_em: "2026-12-01T12:00:00Z",
        prazo_em: "2026-12-16T12:00:00Z",
        idade_dias: 1,
        atrasado: false,
        vencido: false,
        origem: "balcao",
        tipo: "correcao",
        ultimo_aviso_em: null,
        sem_gestao: true,
      },
    ],
  });
  render(<Pagina />);
  expect(await screen.findByText("Correção")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Recusar o pedido" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apagar os dados" })).toBeNull();
});
