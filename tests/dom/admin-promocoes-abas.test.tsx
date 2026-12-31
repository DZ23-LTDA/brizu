// @vitest-environment jsdom
// /admin/promocoes tem duas abas: "Promoções" (CRUD de shop_promotions) e
// "Notícias" (o shop_news de antes, intacto). Sem rota nova nem link quebrado.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: [
      { id: "s1", name: "Corte" },
      { id: "s2", name: "Barba" },
    ],
  }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "l1", slug: "loja", name: "Loja" }, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}) } }));
// dublê do SimpleCrud: revela a tabela e os campos recebidos, sem a lógica de banco
vi.mock("@/components/admin/simple-crud", () => ({
  SimpleCrud: ({
    table,
    title,
    fields,
  }: {
    table: string;
    title: string;
    fields?: Array<{ name: string; type: string; options?: Array<{ value: string }> }>;
  }) => (
    <div data-testid={`crud-${table}`}>
      <span>{title}</span>
      <span data-testid={`campos-${table}`}>{(fields ?? []).map((f) => f.name).join(",")}</span>
      <span data-testid={`servicos-${table}`}>
        {(fields ?? []).find((f) => f.name === "service_ids")?.options?.length ?? 0}
      </span>
    </div>
  ),
}));

const { Route } = await import("@/routes/_authenticated/admin/promocoes");
const Tela = Route.options.component as () => ReactNode;

afterEach(cleanup);

describe("/admin/promocoes: duas abas", () => {
  it("abre em Promoções (shop_promotions) com serviços e dias no formulário", () => {
    render(<Tela />);
    expect(screen.getByRole("tab", { name: "Promoções" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Notícias" })).toBeTruthy();
    expect(screen.getByTestId("crud-shop_promotions")).toBeTruthy();
    const campos = screen.getByTestId("campos-shop_promotions").textContent ?? "";
    expect(campos).toContain("service_ids");
    expect(campos).toContain("weekdays");
    expect(campos).toContain("starts_on");
    // os serviços da loja viram opções do multiselect
    expect(screen.getByTestId("servicos-shop_promotions").textContent).toBe("2");
  });

  it("a aba Notícias mostra o CRUD de shop_news, intacto", () => {
    render(<Tela />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Notícias" }), { button: 0 });
    expect(screen.getByTestId("crud-shop_news")).toBeTruthy();
    expect(screen.getByTestId("campos-shop_news").textContent).toContain("title");
  });
});
