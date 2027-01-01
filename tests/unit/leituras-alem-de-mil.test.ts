// Leituras que cortavam em 500 ou 1.000 linhas sem aviso. O banco falso corta cada resposta em 1.000,
// como o PGRST_DB_MAX_ROWS: a soma e a escolha têm de enxergar a linha que fica além do corte.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";

import { lerTudoPorId, lerTudoPorIdEmLotes } from "@/lib/comum/leitura-paginada";
import {
  clientesDaCategoria,
  resumoDaAgenda,
  resumoDaFidelidade,
} from "@/lib/sofia/sofia-consultas-da-loja.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({ sb: null as unknown }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: unknown) => o }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: () => Promise.resolve({ allowed: true }),
  getClientIp: () => "ip",
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ conferirSegredoDoPedido: () => "ok" }));

const { Route } = await import("@/routes/api/public/hooks/sofia-auto-insights");

const AGORA = "2026-12-15T12:00:00Z";
const n = (i: number) => String(i).padStart(5, "0");
const lista = <T>(quantos: number, linha: (i: number) => T) =>
  Array.from({ length: quantos }, (_, i) => linha(i));
const banco = (tabelas: Parameters<typeof makeSupabaseMock>[0], erros = {}) =>
  makeSupabaseMock(tabelas, {
    tetoDeLinhas: 1000,
    erros,
  }) as unknown as SupabaseClient<Database>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(AGORA) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("leitura por páginas de id", () => {
  const linhas = lista(2500, (i) => ({ id: n(i), shop_id: "l" }));

  it("traz as 2.500 linhas quando o servidor entrega 1.000 por vez", async () => {
    const db = banco({ clients: linhas });
    const r = await lerTudoPorId(() => db.from("clients").select("id"));
    expect(r.data).toHaveLength(2500);
  });

  it("falha e excesso viram erro, nunca lista cortada", async () => {
    const db = banco({ clients: linhas });
    const excesso = await lerTudoPorId(() => db.from("clients").select("id"), 2000);
    expect(excesso.data).toBeNull();
    const caiu = banco({ clients: linhas }, { "clients.select": { message: "caiu" } });
    const falha = await lerTudoPorId(() => caiu.from("clients").select("id"));
    expect(falha).toMatchObject({ data: null, error: { message: "caiu" } });
  });

  it("um .in() grande vai em lotes", async () => {
    const db = banco({ clients: linhas });
    const lotes: number[] = [];
    const r = await lerTudoPorIdEmLotes(
      linhas.map((l) => l.id),
      (lote) => {
        lotes.push(lote.length);
        return db.from("clients").select("id").in("id", lote);
      },
    );
    expect(r.data).toHaveLength(2500);
    expect(Math.max(...lotes)).toBeLessThanOrEqual(100);
  });
});

describe("Sofia da loja com mais de 1.000 linhas", () => {
  const clientes = [
    ...lista(1200, (i) => ({
      id: n(i),
      shop_id: "l",
      name: `Cliente ${i}`,
      phone: null,
      total_completed: 1,
      total_no_shows: 0,
      reliability_score: 90,
    })),
    {
      id: "zzz",
      shop_id: "l",
      name: "A melhor",
      phone: null,
      total_completed: 50,
      total_no_shows: 9,
      reliability_score: 10,
    },
  ];
  // todos os 1.200 primeiros vieram há pouco; a última visita da lista fica além do corte
  const atendimentos = lista(1200, (i) => ({
    id: n(i),
    shop_id: "l",
    client_id: n(i),
    starts_at: "2026-12-10T12:00:00Z",
    status: i < 1100 ? "completed" : "no_show",
  }));

  it("agenda: conta tudo no banco", async () => {
    const db = banco({ appointments: atendimentos });
    await expect(resumoDaAgenda(db, "l", 30)).resolves.toEqual({
      period_days: 30,
      total: 1200,
      completed: 1100,
      no_shows: 100,
      show_rate_pct: 92,
    });
  });

  it("vip, em risco e inativa são achadas além do corte", async () => {
    const db = banco({ clients: clientes, appointments: atendimentos });
    await expect(clientesDaCategoria(db, "l", "vip")).resolves.toMatchObject({
      0: { id: "zzz", visits: 50 },
    });
    await expect(clientesDaCategoria(db, "l", "at_risk")).resolves.toEqual([
      { id: "zzz", name: "A melhor", reliability_score: 10, total_no_shows: 9 },
    ]);
    // 3661: clientesDaCategoria não devolve mais o telefone (a descrição de query_clients diz que ele não vai ao modelo)
    await expect(clientesDaCategoria(db, "l", "inactive")).resolves.toEqual([
      { id: "zzz", name: "A melhor", visits: 50 },
    ]);
  });

  it("fidelidade soma as 1.500 contas", async () => {
    const db = banco({
      loyalty_accounts: lista(1500, (i) => ({
        id: n(i),
        shop_id: "l",
        points: 2,
        cashback_cents: 100,
      })),
    });
    await expect(resumoDaFidelidade(db, "l")).resolves.toEqual({
      clients_with_loyalty: 1500,
      total_points: 3000,
      total_cashback_brl: 1500,
    });
  });

  it("leitura que falha vira erro, não zero", async () => {
    const db = banco(
      { appointments: atendimentos, loyalty_accounts: [], clients: clientes },
      { "appointments.select": { message: "caiu" } },
    );
    await expect(resumoDaAgenda(db, "l", 30)).resolves.toHaveProperty("error");
    await expect(clientesDaCategoria(db, "l", "inactive")).resolves.toHaveProperty("error");
  });
});

describe("rotina diária de sugestões", () => {
  it("chega à loja 1.001 em diante", async () => {
    m.sb = makeSupabaseMock(
      {
        shops: lista(1100, (i) => ({
          id: n(i),
          owner_id: "d",
          name: "Loja",
          timezone: "America/Sao_Paulo",
          ramos: null,
        })),
        client_intelligence: [],
        appointments: [],
        sofia_actions: [],
      },
      { tetoDeLinhas: 1000 },
    );
    const post = (
      Route as unknown as {
        server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } };
      }
    ).server.handlers.POST;
    const resposta = await post({ request: new Request("http://x", { method: "POST" }) });
    const corpo = (await resposta.json()) as { results: unknown[] };
    expect(corpo.results).toHaveLength(1100);
  });
});
