import { beforeEach, expect, it, vi } from "vitest";
import { avisarGastosDeIa } from "@/lib/plataforma/aviso-do-gasto.server";

import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  custos: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/plataforma/custos-de-ia.server", () => ({ custosDeIa: estado.custos }));

const item = (id: string, nivel: string, centavos: number, parcial = false) => ({
  id,
  nome: `Estúdio ${id}`,
  nivel,
  pagaCentavos: 10000,
  gasto: { centavos, parcial },
  whatsapp: { mensagens: 0, centavos: null },
});
const avisos = () => estado.sb!.tabelas.platform_notifications!;
const meses = () => estado.custos.mock.calls.map((c) => c[0]);
const DIA_15 = new Date("2026-12-15T03:00:00Z");

beforeEach(() => {
  estado.sb = makeSupabaseMock({ platform_notifications: [] }, { gravar: true });
  estado.custos.mockReset().mockResolvedValue({
    itens: [
      item("a", "normal", 100),
      item("b", "atencao", 3000),
      item("c", "prejuizo", 12000, true),
    ],
  });
});

it("avisa só quem passou, com o nome e os dois valores, e o estabelecimento não vê", async () => {
  await avisarGastosDeIa(DIA_15);
  expect(avisos()).toMatchObject([
    { severity: "warning", message: expect.stringMatching(/^Estúdio b: R\$\s30,00 em dezembro/) },
    {
      severity: "critical",
      message: expect.stringMatching(/^Estúdio c: pelo menos R\$\s120,00 .*paga R\$\s100,00/),
    },
  ]);
  for (const a of avisos()) expect(a.source_shop_id ?? null).toBeNull();
});

it("um por estabelecimento, mês e nível: repetir a rotina não repete o aviso, subir de nível avisa de novo", async () => {
  await avisarGastosDeIa(DIA_15);
  await avisarGastosDeIa(new Date("2026-12-16T03:00:00Z"));
  expect(avisos()).toHaveLength(2);
  estado.custos.mockResolvedValue({ itens: [item("b", "prejuizo", 11000)] });
  await avisarGastosDeIa(new Date("2026-12-17T03:00:00Z"));
  expect(avisos()).toHaveLength(3);
  // mês novo, aviso novo
  await avisarGastosDeIa(new Date("2027-01-15T03:00:00Z"));
  expect(avisos()).toHaveLength(4);
});

it("do dia 1º ao 3, em Brasília, confere também o mês que fechou: uma rotina que falha não perde o aviso", async () => {
  await avisarGastosDeIa(DIA_15);
  expect(meses()).toEqual(["2026-12"]);
  estado.custos.mockClear();
  await avisarGastosDeIa(new Date("2027-01-01T03:00:00Z"));
  await avisarGastosDeIa(new Date("2027-01-03T03:00:00Z"));
  expect(meses()).toEqual(["2027-01", "2026-12", "2027-01", "2026-12"]);
  estado.custos.mockClear();
  await avisarGastosDeIa(new Date("2027-01-04T03:00:00Z"));
  expect(meses()).toEqual(["2027-01"]);
});

it("leitura ou gravação que falha vira erro para a rotina", async () => {
  estado.sb = makeSupabaseMock(
    { platform_notifications: [] },
    { gravar: true, erros: { "platform_notifications.upsert": { message: "caiu" } } },
  );
  await expect(avisarGastosDeIa(DIA_15)).rejects.toThrow("caiu");
  estado.custos.mockRejectedValue(new Error("sem leitura"));
  await expect(avisarGastosDeIa(DIA_15)).rejects.toThrow("sem leitura");
});
