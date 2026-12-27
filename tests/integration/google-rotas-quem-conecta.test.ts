import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Achado ALTO A da pré-homologação, com a regra decidida pelo orquestrador
 * (23/12): conectar, desconectar, sincronizar ou ler o Google Agenda de um
 * profissional é só do PRÓPRIO profissional ou do dono/admin da loja
 * (is_shop_owner). Gerente, recepção e colega levam 403, porque conectar leva
 * nome e telefone dos clientes para a conta Google pessoal de quem conecta.
 *
 * Uma tabela de casos que passa pelas 8 rotas irmãs DE VERDADE (cada handler,
 * com a autorização real de auth-api.server e a regra única de
 * quem-conecta-google.server). Só o Supabase e o Google são simulados.
 */
const m = vi.hoisted(() => ({ banco: null as unknown, usuario: "", acesso: "FULL" }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
vi.mock("@/lib/conta/auth-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/conta/auth-api.server")>()),
  requireApiAuth: async () => ({
    userId: m.usuario,
    claims: {},
    supabase: m.banco,
    admin: m.banco,
  }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.banco;
  },
}));
// tudo que fala com o Google: nenhuma persona negada pode chegar aqui
const google = vi.hoisted(() => new Map<string, ReturnType<typeof vi.fn>>()) as Map<
  string,
  ReturnType<typeof vi.fn>
>;
vi.mock(
  "@/lib/quest/google-calendar-api.server",
  () =>
    new Proxy(
      {},
      {
        get(_alvo, nome: string) {
          if (nome === "then") return undefined;
          if (!google.has(nome))
            google.set(
              nome,
              vi.fn(async () => ({})),
            );
          return google.get(nome);
        },
        has: () => true,
      },
    ),
);

const PRO = "11111111-1111-4111-8111-111111111111";
const CONVITE = "33333333-3333-4333-8333-333333333333";
const LOJA = "loja-a";
const OUTRA_LOJA = "loja-b";
const PERSONAS = {
  proprio: "u-proprio",
  dona: "u-dona",
  admin: "u-admin",
  gerente: "u-gerente",
  recepcao: "u-recepcao",
  colega: "u-colega",
  donaDeOutra: "u-dona-b",
} as const;
type Persona = keyof typeof PERSONAS;

function montarBanco() {
  return makeSupabaseMock(
    {
      professionals: [
        { id: PRO, shop_id: LOJA, user_id: PERSONAS.proprio },
        { id: "22222222-2222-4222-8222-222222222222", shop_id: LOJA, user_id: PERSONAS.colega },
      ],
      google_connect_invites: [{ id: CONVITE, shop_id: LOJA, professional_id: PRO }],
      idempotency_keys: [],
    },
    {
      rpc: {
        // is_shop_owner: dono principal ou papel owner/admin; o gerente não
        is_shop_owner: (args) => {
          const a = args as { _shop_id: string; _user_id: string };
          return (
            (a._shop_id === LOJA &&
              [PERSONAS.dona, PERSONAS.admin].includes(a._user_id as never)) ||
            // dona de verdade, mas de outro estabelecimento
            (a._shop_id === OUTRA_LOJA && a._user_id === PERSONAS.donaDeOutra)
          );
        },
        // a gerência inteira (dono, admin, gerente) e qualquer membro: não podem decidir
        is_shop_manager: () => true,
        is_shop_member: () => true,
        dz23_plan_state: () => [{ access: m.acesso }],
      },
    },
  );
}

const ROTAS: Array<[string, string, () => Promise<{ Route: unknown }>]> = [
  [
    "connect",
    "POST",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/connect"),
  ],
  [
    "index",
    "GET",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/index"),
  ],
  [
    "index",
    "DELETE",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/index"),
  ],
  ["sync", "POST", () => import("@/routes/api/professionals/$professionalId/google-calendar/sync")],
  [
    "calendar",
    "PATCH",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/calendar"),
  ],
  [
    "calendars",
    "GET",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/calendars"),
  ],
  ["busy", "GET", () => import("@/routes/api/professionals/$professionalId/google-calendar/busy")],
  [
    "mode",
    "PATCH",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/mode"),
  ],
  [
    "invite",
    "POST",
    () => import("@/routes/api/professionals/$professionalId/google-calendar/invite"),
  ],
];

async function chamar(
  carregar: () => Promise<{ Route: unknown }>,
  metodo: string,
  persona: Persona,
) {
  m.usuario = PERSONAS[persona];
  const { Route } = await carregar();
  const handler = (
    Route as {
      options: {
        server: {
          handlers: Record<string, (a: { request: Request; params: unknown }) => Promise<Response>>;
        };
      };
    }
  ).options.server.handlers[metodo]!;
  return handler({
    request: new Request(`https://brizu.app/api/professionals/${PRO}/google-calendar`, {
      method: metodo,
      headers: { "content-type": "application/json" },
      ...(metodo === "GET" || metodo === "DELETE" ? {} : { body: "{}" }),
    }),
    params: { professionalId: PRO },
  });
}

beforeEach(() => {
  m.banco = montarBanco();
  m.acesso = "FULL";
  for (const fn of google.values()) fn.mockClear();
});

const chamadasAoGoogle = () => [...google.values()].reduce((n, fn) => n + fn.mock.calls.length, 0);

describe("plano vencido (20261124003409): conectar e convidar param, desconectar não", () => {
  it.each(ROTAS.filter(([nome]) => nome === "connect" || nome === "invite"))(
    "%s: 403 e nada chega ao Google",
    async (_nome, metodo, carregar) => {
      m.acesso = "RESTRICTED";
      const r = await chamar(carregar, metodo, "dona");
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ error: { code: "PLANO_VENCIDO" } });
      expect(chamadasAoGoogle()).toBe(0);
    },
    30_000,
  );

  it("desconectar passa", async () => {
    m.acesso = "RESTRICTED";
    const [, metodo, carregar] = ROTAS.find(([, metodo]) => metodo === "DELETE")!;
    expect((await chamar(carregar, metodo, "dona")).status).not.toBe(403);
  }, 30_000);
});

describe("quem conecta o Google Agenda de um profissional (8 rotas)", () => {
  describe.each(ROTAS)("%s %s", (_nome, metodo, carregar) => {
    it.each(["gerente", "recepcao", "colega", "donaDeOutra"] as const)(
      "%s: 403 e nada chega ao Google",
      async (persona) => {
        const r = await chamar(carregar, metodo, persona);
        expect(r.status).toBe(403);
        expect(chamadasAoGoogle()).toBe(0);
      },
      30_000,
    );

    it.each(["proprio", "dona", "admin"] as const)(
      "%s: passa da autorização",
      async (persona) => {
        const r = await chamar(carregar, metodo, persona);
        // passou da autorização: nem 403 nem o erro de permissão no corpo (a
        // rota pode parar adiante, na validação do corpo ou da chave de
        // idempotência, que só roda depois da autorização)
        expect(r.status).not.toBe(403);
        expect(await r.clone().text()).not.toMatch(/forbidden/i);
      },
      30_000,
    );
  });

  // revogar o convite de conexão do profissional: a mesma regra (rota irmã, por convite)
  describe("DELETE invites/:inviteId", () => {
    const revogar = async (persona: Persona) => {
      m.usuario = PERSONAS[persona];
      const { Route } = await import("@/routes/api/google-calendar/invites/$inviteId");
      const handler = (
        Route as unknown as {
          options: {
            server: {
              handlers: {
                DELETE: (a: { request: Request; params: unknown }) => Promise<Response>;
              };
            };
          };
        }
      ).options.server.handlers.DELETE;
      return handler({
        request: new Request(`https://brizu.app/api/google-calendar/invites/${CONVITE}`, {
          method: "DELETE",
          headers: { "idempotency-key": `chave-${persona}-0001` },
        }),
        params: { inviteId: CONVITE },
      });
    };

    it.each(["gerente", "recepcao", "colega", "donaDeOutra"] as const)(
      "%s: 403 e o convite não é revogado",
      async (persona) => {
        const r = await revogar(persona);
        expect(r.status).toBe(403);
        expect(chamadasAoGoogle()).toBe(0);
      },
      30_000,
    );

    it.each(["proprio", "dona", "admin"] as const)(
      "%s: passa da autorização",
      async (persona) => {
        const r = await revogar(persona);
        // passou da autorização: nem 403 nem o erro de permissão no corpo (a
        // rota pode parar adiante, na validação do corpo ou da chave de
        // idempotência, que só roda depois da autorização)
        expect(r.status).not.toBe(403);
        expect(await r.clone().text()).not.toMatch(/forbidden/i);
      },
      30_000,
    );
  });
});
