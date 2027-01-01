import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R40: o cadastro rápido que bate no único do telefone (23505) contra uma ficha
 * que a pessoa não vê pela RLS dá uma mensagem própria (com o code 23505), e
 * não o erro cru do Postgres. Quando a ficha aparece (a
 * outra tela criou agora), reaproveita como antes.
 */
const estado = vi.hoisted(() => ({
  buscas: [] as Array<{ id: string; name: string; phone: string } | null>,
  insercao: { data: null as unknown, error: null as unknown },
}));

vi.mock("@/integrations/supabase/client", () => {
  const consulta = () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.insert = () => ({
      select: () => ({ single: async () => estado.insercao }),
    });
    return q;
  };
  return {
    supabase: {
      from: () => consulta(),
      // 3661: a busca da ficha pelo telefone é no servidor (brizu_ficha_por_telefone), que
      // devolve só [{id,name}] (o telefone é o procurado). Cada busca vem de estado.buscas.
      rpc: async (nome: string) => {
        if (nome !== "brizu_ficha_por_telefone") return { data: null, error: null };
        const ficha = estado.buscas.shift() ?? null;
        return { data: ficha ? [{ id: ficha.id, name: ficha.name }] : [], error: null };
      },
    },
  };
});

import {
  MENSAGEM_TELEFONE_DE_OUTRA_FICHA,
  findOrCreateClientByPhone,
} from "@/lib/clientes/clients-quick-create";

const entrada = { shopId: "loja-1", name: "Ana", phone: "(11) 92222-0001" };

beforeEach(() => {
  estado.buscas = [];
  estado.insercao = { data: null, error: null };
});

describe("cadastro rápido: telefone que já é de outra ficha", () => {
  it("23505 contra ficha que a pessoa não vê: mensagem própria, sem o erro cru", async () => {
    estado.buscas = [null, null];
    estado.insercao = {
      data: null,
      error: {
        code: "23505",
        message: 'duplicate key value violates unique constraint "clients_shop_fone_nacional_uniq"',
      },
    };
    await expect(findOrCreateClientByPhone(entrada)).rejects.toMatchObject({
      message: MENSAGEM_TELEFONE_DE_OUTRA_FICHA,
      code: "23505",
    });
  });

  it("23505 e a ficha aparece na segunda busca: reaproveita", async () => {
    estado.buscas = [null, { id: "f1", name: "Ana", phone: "11922220001" }];
    estado.insercao = { data: null, error: { code: "23505", message: "duplicate key" } };
    await expect(findOrCreateClientByPhone(entrada)).resolves.toEqual({
      id: "f1",
      name: "Ana",
      phone: "11922220001",
      reused: true,
    });
  });

  it("23505 de outra restrição: sobe como veio", async () => {
    estado.buscas = [null, null];
    estado.insercao = {
      data: null,
      error: {
        code: "23505",
        message: 'duplicate key value violates unique constraint "clients_pkey"',
      },
    };
    await expect(findOrCreateClientByPhone(entrada)).rejects.toMatchObject({ code: "23505" });
  });

  it("outro erro do banco sobe como veio", async () => {
    estado.buscas = [null];
    estado.insercao = { data: null, error: { code: "42501", message: "sem permissão" } };
    await expect(findOrCreateClientByPhone(entrada)).rejects.toMatchObject({ code: "42501" });
  });
});
