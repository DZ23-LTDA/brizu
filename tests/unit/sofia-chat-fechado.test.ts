import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertAdminAccess } from "@/lib/plataforma/rbac-matrix";

/**
 * I1/F2b: com a chave das telas internas da Sofia desligada (até o I1 fechar), o chat
 * (/api/sofia/chat) também fecha, para TODOS os papéis, com a mesma resposta de recurso
 * indisponível e sem consultar nada (não diz quem teria acesso). Com a chave ligada, a
 * recepção continua barrada pela trava de papel do painel.
 */
const estado = vi.hoisted(() => ({ liberada: false, clientes: 0 }));

vi.mock("@/lib/sofia/sofia-telas-internas", () => ({
  get TELAS_INTERNAS_DA_SOFIA_LIBERADAS() {
    return estado.liberada;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    estado.clientes += 1;
    throw new Error("nenhum cliente do banco pode ser criado com o chat fechado");
  },
}));

type Rota = {
  options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
};
async function chamar(init: RequestInit): Promise<Response> {
  const { Route } = (await import("@/routes/api/sofia/chat")) as unknown as { Route: Rota };
  const request = new Request("http://localhost/api/sofia/chat", { method: "POST", ...init });
  return Route.options.server.handlers.POST({ request });
}
const corpo = (context: string) =>
  JSON.stringify({ messages: [{ role: "user", content: "oi" }], context });

// Aquece a importação da rota (transform + carga do módulo e do que ela puxa: de 2 a 5 s com o cache
// frio) fora do prazo de um caso: ela custava o primeiro caso do arquivo, que passava de 5 s numa máquina
// fria ou ocupada. Prazo do hook próprio, só para isto.
beforeAll(async () => {
  await import("@/routes/api/sofia/chat");
}, 60_000);

beforeEach(() => {
  estado.liberada = false;
  estado.clientes = 0;
});

describe("chat da Sofia com a chave desligada", () => {
  it.each(["owner", "reception", "professional", "customer", "platform_admin"])(
    "contexto %s: 404 igual, sem consultar o banco",
    async (contexto) => {
      const r = await chamar({
        headers: { authorization: "Bearer qualquer", "content-type": "application/json" },
        body: corpo(contexto),
      });
      expect(r.status).toBe(404);
      expect(await r.text()).toBe("Recurso indisponível");
      expect(estado.clientes).toBe(0);
    },
  );

  it("sem login a resposta é a mesma (não diferencia quem está autenticado)", async () => {
    const r = await chamar({
      headers: { "content-type": "application/json" },
      body: corpo("owner"),
    });
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("Recurso indisponível");
  });
});

describe("chave ligada: a porta abre e a recepção segue barrada pela trava de papel", () => {
  it("sem login o chat responde 401 (a porta está aberta; a conferência de quem é vem depois)", async () => {
    estado.liberada = true;
    const r = await chamar({
      headers: { "content-type": "application/json" },
      body: corpo("owner"),
    });
    expect(r.status).toBe(401);
  });

  it("a recepção continua sem abrir a tela da conversa, ligada ou não", () => {
    for (const liberada of [true, false]) {
      estado.liberada = liberada;
      expect(assertAdminAccess(["reception"], "/admin/sofia/qualquer"), String(liberada)).toEqual({
        ok: false,
        redirect: "/admin",
      });
    }
  });
});
