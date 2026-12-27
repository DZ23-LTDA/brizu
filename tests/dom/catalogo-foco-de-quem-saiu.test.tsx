/** "Mostrar mais resultados": a resposta que demora não tira o foco de quem já foi para outro lugar da tela. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useElementScrollRestoration: vi.fn(),
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: vi.fn(),
}));
vi.mock("@/lib/loja/tem-horario.functions", () => ({ consultarTemHorario: vi.fn() }));

import { BarberCatalog } from "@/components/catalog/barber-catalog";

const ID = (n: number) => `${String(n).padStart(8, "0")}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
const loja = (n: number) => ({
  profile_id: `p${n}`,
  shop_id: ID(n),
  slug: `loja-${n}`,
  name: `Loja ${n}`,
  claim_state: "CLAIMED",
  booking_enabled: true,
  published: true,
  image_url: null,
  services: [],
  ramos: [],
});
const lote = (lojas: number[], cursor: string | null, extra: object = {}) =>
  ({
    items: lojas.map(loja),
    tem_mais: cursor !== null,
    proximo_cursor: cursor,
    ...extra,
  }) as never;
const busca = {
  q: "",
  uf: "SP",
  cidade: "Campinas",
  bairro: "",
  servico: "",
  disponibilidade: "" as const,
};
const focado = () => (document.activeElement as HTMLElement).dataset.perfil;

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({ __TSR_key: "entrada-1" }, "");
});
afterEach(cleanup);

function pedir() {
  let soltar!: (v: never) => void;
  const pedirMais = vi.fn().mockReturnValue(new Promise((ok) => (soltar = ok)));
  render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
  const botao = screen.getByRole("button", { name: "Mostrar mais resultados" });
  botao.focus();
  fireEvent.click(botao);
  return (v: never) => act(async () => soltar(v));
}

// com cursor o botão continua na tela; sem cursor ele sai, e o foco cai no corpo da página
it.each(["c3", null])(
  "quem ficou no botão vai para a primeira nova (cursor %s)",
  async (cursor) => {
    await pedir()(lote([2], cursor));
    await waitFor(() => expect(focado()).toBe("p2"));
  },
);

it.each([
  ["lote novo", {}],
  ["lista que recomeçou", { recomecou: true }],
])("quem já foi para a pesquisa continua nela: %s", async (_caso, extra) => {
  const soltar = pedir();
  const pesquisa = screen.getByLabelText("Pesquisar estabelecimentos");
  pesquisa.focus();
  await soltar(lote([2, 3], "c3", extra));
  // a loja entra na tela na mesma atualização que moveria o foco
  expect(await screen.findByRole("heading", { name: "Loja 3" })).toBeTruthy();
  await act(async () => {});
  expect(document.activeElement).toBe(pesquisa);
});
