/**
 * syncProfessionalServices (servidor): o modo de DIFERENÇA (`removeServiceIds`) e o de inclusão (`onlyAdd`) nunca
 * trocam o conjunto do profissional, então o que outra sessão vinculou no meio do caminho fica; a inclusão vem
 * ANTES da remoção, então uma inclusão que falha não deixa nada tirado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  atuais: [] as string[],
  operacoes: [] as string[],
  falhaNoInsert: false,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const PRO = "33333333-3333-4333-8333-333333333333";
const LOJA = "11111111-1111-4111-8111-111111111111";
const S1 = "a1111111-1111-4111-8111-111111111111";
const S2 = "a2222222-2222-4222-8222-222222222222";
const S3 = "a3333333-3333-4333-8333-333333333333";

function from(tabela: string) {
  const b: Record<string, unknown> = {};
  let ids: string[] = [];
  b.select = () => b;
  b.eq = () => b;
  b.in = (_c: string, v: string[]) => ((ids = v), b);
  b.insert = (linhas: Array<{ service_id: string }>) => {
    estado.operacoes.push(`insert:${linhas.map((l) => l.service_id).join(",")}`);
    return Promise.resolve({ error: estado.falhaNoInsert ? { message: "x" } : null });
  };
  b.delete = () => {
    estado.operacoes.push("delete");
    return b;
  };
  b.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => {
    if (tabela === "services") {
      return Promise.resolve({ data: ids.map((id) => ({ id })), error: null }).then(ok, ko);
    }
    if (estado.operacoes.at(-1) === "delete") {
      estado.operacoes[estado.operacoes.length - 1] = `delete:${ids.join(",")}`;
      return Promise.resolve({ error: null }).then(ok, ko);
    }
    return Promise.resolve({
      data: estado.atuais.map((service_id) => ({ service_id })),
      error: null,
    }).then(ok, ko);
  };
  return b;
}

import { syncProfessionalServices } from "@/lib/loja/professionals-core.functions";

const chamar = (data: Record<string, unknown>) =>
  (syncProfessionalServices as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data: { professionalId: PRO, shopId: LOJA, ...data },
    context: { supabase: { from } },
  });

beforeEach(() => {
  estado.atuais = [S1, S2];
  estado.operacoes = [];
  estado.falhaNoInsert = false;
});

describe("syncProfessionalServices", () => {
  it("diferença: inclui o novo, remove só o listado, e NÃO mexe no que a pessoa não tocou", async () => {
    estado.atuais = [S1, S2]; // S2 foi vinculado por outra sessão depois que o formulário abriu
    await chamar({ serviceIds: [S3], removeServiceIds: [S1] });
    expect(estado.operacoes).toEqual([`insert:${S3}`, `delete:${S1}`]);
  });

  it("inclusão: só inclui, nunca remove", async () => {
    await chamar({ serviceIds: [S3], onlyAdd: true });
    expect(estado.operacoes).toEqual([`insert:${S3}`]);
  });

  it("modo antigo (sem diferença nem onlyAdd) continua trocando o conjunto", async () => {
    await chamar({ serviceIds: [S1, S3] });
    expect(estado.operacoes).toEqual([`insert:${S3}`, `delete:${S2}`]);
  });

  it("a inclusão que falha não deixa nada removido", async () => {
    estado.falhaNoInsert = true;
    await expect(chamar({ serviceIds: [S3], removeServiceIds: [S1] })).rejects.toBeTruthy();
    expect(estado.operacoes).toEqual([`insert:${S3}`]);
  });

  it("remover o que já não está vinculado não faz nada", async () => {
    await chamar({ serviceIds: [], removeServiceIds: [S3] });
    expect(estado.operacoes).toEqual([]);
  });
});
