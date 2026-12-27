import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.165: o texto livre sobre o cliente pode trazer saúde. Na aba do suporte, as telas não o mostram.
const m = vi.hoisted(() => ({ crud: vi.fn(), linhas: [] as unknown[], loja: { id: "loja-a" } }));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => async () => ({ slots: [], notes: [] }),
}));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: {} }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => opcoes,
  Link: () => null,
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: m.loja }) }));
vi.mock("@/components/admin/simple-crud", () => ({
  SimpleCrud: (props: object) => {
    m.crud(props);
    return null;
  },
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: m.linhas, error: null }).then(ok),
  };
  for (const passo of ["select", "eq", "order", "range", "limit"]) consulta[passo] = () => consulta;
  return { supabase: { from: () => consulta } };
});

import { AgendaSidePanel } from "@/components/agenda/agenda-side-panel";
import { Route } from "@/routes/_authenticated/admin/fila";

const Fila = (Route as unknown as { component: ComponentType }).component;
const NOTA = "Tem alergia a tinta";
const naAbaDoSuporte = () => window.sessionStorage.setItem("brizu-suporte", "1");

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  m.linhas = [{ id: "e1", window_start: null, notes: NOTA, client: { name: "Ana" } }];
});
afterEach(cleanup);

describe("lista de espera ao lado da agenda", () => {
  const abrir = async () => {
    render(
      <AgendaSidePanel
        shopId="loja-a"
        date="2026-12-27"
        setDate={vi.fn()}
        appointments={[]}
        fuso="America/Sao_Paulo"
      />,
    );
    await screen.findByText("Ana");
  };

  it("a equipe lê a observação", async () => {
    await abrir();
    expect(screen.getByText(NOTA)).toBeTruthy();
  });

  it("ATAQUE: o suporte não lê", async () => {
    naAbaDoSuporte();
    await abrir();
    expect(screen.getByText("Observação oculta para o suporte")).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(NOTA);
  });
});

describe("tela da fila", () => {
  const campos = async () => {
    render(<Fila />);
    await vi.waitFor(() => expect(m.crud).toHaveBeenCalled());
    const props = m.crud.mock.lastCall![0] as { fields: { name: string }[]; description: string };
    return { nomes: props.fields.map((c) => c.name), aviso: props.description };
  };

  it("a equipe tem o campo", async () => {
    const { nomes, aviso } = await campos();
    expect(nomes).toContain("notes");
    expect(aviso).not.toContain("oculta");
  });

  it("ATAQUE: o suporte não tem o campo, e a tela diz por quê", async () => {
    naAbaDoSuporte();
    const { nomes, aviso } = await campos();
    expect(nomes).not.toContain("notes");
    expect(aviso).toContain("Observação oculta para o suporte");
  });
});
