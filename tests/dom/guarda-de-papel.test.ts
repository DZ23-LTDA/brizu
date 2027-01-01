/** Quem abre a área do cliente, do profissional ou da plataforma, e para onde vai quem não pode. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { FALTA_SEGUNDO_FATOR } from "@/lib/conta/erro-de-sessao";

const m = vi.hoisted(() => ({ papeis: vi.fn(), sessao: {} as object | null }));
vi.mock("@/lib/plataforma/rbac.functions", () => ({ getMyRoles: m.papeis }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: m.sessao } }) } },
}));
const { guardaDePapel } = await import("@/lib/conta/route-role-guard");

/** O que a guarda respondeu: "abriu" ou o redirecionamento. */
const resposta = () =>
  guardaDePapel({
    permitidos: ["customer"],
    semPermissao: "/login",
    aqui: "/app/perfil?aba=conta",
  }).then(
    () => "abriu",
    (e: { options: { to: string; search?: object } }) => e.options,
  );

beforeEach(() => {
  m.sessao = {};
  m.papeis.mockReset();
});
afterEach(() => vi.useRealTimers());

it.each([
  ["cliente abre", ["customer"], "abriu"],
  ["cliente com outros papéis abre", ["reception", "customer"], "abriu"],
  ["quem só tem outro papel vai para o destino da área", ["professional"], { to: "/login" }],
  ["conta sem papel nenhum também", [], { to: "/login" }],
])("%s", async (_nome, roles, quer) => {
  m.papeis.mockResolvedValue({ roles });
  expect(await resposta()).toEqual(typeof quer === "string" ? quer : expect.objectContaining(quer));
});

it("sem sessão, quem cuida é o login da área", async () => {
  m.sessao = null;
  expect(await resposta()).toBe("abriu");
  expect(m.papeis).not.toHaveBeenCalled();
});

it.each(["Failed to fetch", "Unauthorized: Invalid token"])(
  "sem saber o papel (%s), não abre",
  async (mensagem) => {
    m.papeis.mockRejectedValue(new Error(mensagem));
    expect(await resposta()).toMatchObject({ to: "/sem-acesso" });
  },
);

it("falta o segundo fator: espera a saída para a tela do código; se ela não vier, leva, com a volta certa", async () => {
  vi.useFakeTimers();
  m.papeis.mockRejectedValue(new Error(FALTA_SEGUNDO_FATOR));
  const chegou = vi.fn();
  void resposta().then(chegou);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(chegou).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(chegou).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "/auth/segundo-fator",
      search: { redirect: "/app/perfil?aba=conta" },
    }),
  );
});
