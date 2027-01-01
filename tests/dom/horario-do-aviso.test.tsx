// O horário do aviso tocado, como está agora: cancelado, remarcado, fora da lista ou fora do acesso de quem abriu.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ resposta: {} as object, filtros: [] as string[] }));
vi.mock("@/integrations/supabase/client", () => {
  const q = {
    select: () => q,
    eq: (c: string, v: string) => (m.filtros.push(`${c}=${v}`), q),
    maybeSingle: () => Promise.resolve(m.resposta),
  };
  return { supabase: { from: () => q } };
});
const { HorarioDoAviso } = await import("@/components/agenda/horario-do-aviso");

const ID = "11111111-1111-4111-8111-111111111111";
const INICIO = "2026-12-25T14:00:00Z";
const AVISO = `${ID}_${Date.parse(INICIO) / 1000}`;
const achar = vi.fn();
const fechar = vi.fn();
const tela = (p: Partial<React.ComponentProps<typeof HorarioDoAviso>> = {}) => (
  <HorarioDoAviso
    aviso={AVISO}
    shopId="loja-1"
    fuso="America/Sao_Paulo"
    aoAchar={achar}
    aoFechar={fechar}
    {...p}
  />
);
const le = (horario: object | null) => (m.resposta = { data: horario, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  m.filtros = [];
  le({ id: ID, starts_at: INICIO, status: "confirmed" });
});
afterEach(cleanup);

it("como estava no aviso: abre sem dizer nada, e só com o estabelecimento da tela", async () => {
  render(tela());
  await waitFor(() => expect(achar).toHaveBeenCalledTimes(1));
  expect(m.filtros).toEqual([`id=${ID}`, "shop_id=loja-1"]);
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([
  [{ status: "canceled" }, "O horário de 25/12/2026 às 11:00 foi cancelado."],
  [
    { starts_at: "2026-12-28T17:30:00Z" },
    "O horário deste aviso foi remarcado para 28/12/2026 às 14:30.",
  ],
])("mudou depois do aviso (%j): a tela diz", async (mudou, texto) => {
  le({ id: ID, starts_at: INICIO, status: "confirmed", ...mudou });
  render(tela());
  expect((await screen.findByRole("status")).textContent).toBe(texto);
  fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
  expect(fechar).toHaveBeenCalledTimes(1);
});

it("sem acesso ou inexistente: uma frase só, sem dado nenhum", async () => {
  le(null);
  render(tela());
  expect((await screen.findByRole("status")).textContent).toBe(
    "O horário deste aviso não está nesta agenda.",
  );
  expect(achar).not.toHaveBeenCalled();
});

it.each([
  [
    "2026-12-01",
    "2026-12-15",
    "O horário deste aviso é em 25/12/2026 às 11:00, depois dos dias desta lista.",
  ],
  [
    "2026-12-26",
    "2027-01-09",
    "O horário deste aviso foi em 25/12/2026 às 11:00 e já saiu desta lista.",
  ],
])("fora da lista do profissional (%s a %s): diz quando é", async (de, ate, texto) => {
  render(tela({ lista: { de: new Date(de), ate: new Date(ate) } }));
  expect((await screen.findByRole("status")).textContent).toBe(texto);
});

it("dentro da lista do profissional: não diz nada", async () => {
  render(tela({ lista: { de: new Date("2026-12-20"), ate: new Date("2027-01-03") } }));
  await waitFor(() => expect(achar).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("status")).toBeNull();
});

it("falha de leitura não vira 'não está aqui': tenta de novo", async () => {
  m.resposta = { data: null, error: { message: "rede" } };
  render(tela());
  expect(await screen.findByText(/Não foi possível conferir o horário/)).toBeTruthy();
  le({ id: ID, starts_at: INICIO, status: "canceled" });
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect((await screen.findByRole("status")).textContent).toMatch(/foi cancelado/);
});

it("trocar de estabelecimento tira o aviso, sem procurar o horário no outro", async () => {
  le(null);
  const { rerender } = render(tela());
  await screen.findByRole("status");
  rerender(tela({ shopId: "loja-2" }));
  expect(screen.queryByRole("status")).toBeNull();
  expect(m.filtros).not.toContain("shop_id=loja-2");
});

it.each([undefined, "", "abc", `${ID}`, `${ID}_x`, `${ID}_1798207200&x=1`])(
  "endereço fora do formato (%j) não lê nada",
  (aviso) => {
    render(tela({ aviso }));
    expect(m.filtros).toEqual([]);
  },
);
