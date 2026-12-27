import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Foto de perfil: ordem das operações, falhas parciais entre Storage e banco,
// reserva por usuário (marca só com a reserva válida) e nome opaco (migração
// 20261124002010). A regra de acesso e a reserva são provadas no banco
// (tests/sql/foto-de-perfil.sql) e na API do Storage.

const PASTA_PUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ANTIGA_CLI = "u1/00000000000000000000000000000000.webp";
const SOBRA_CLI = "u1/99999999999999999999999999999999.webp";

const m = vi.hoisted(() => ({
  ordem: [] as string[],
  reservas: [] as string[],
  erroUpload: null as null | { message: string },
  erroRemove: null as null | { message: string },
  /** falha só num bucket (o outro funciona) */
  erroRemoveNoBucket: null as null | string,
  /** a listagem falha só neste bucket */
  erroListNoBucket: null as null | string,
  erroMarcar: null as null | { message: string },
  reservaLivre: true,
  /** a reserva ainda é desta operação (marcar e prorrogar dão certo)? */
  reservaValida: true,
  ehProfissional: true,
  /** linha de profiles do usuário */
  perfil: {} as Record<string, string | null>,
  /** arquivos por "bucket:pasta" (nomes) */
  pastas: {} as Record<string, string[]>,
  /** limpezas pendentes de contas já excluídas */
  erroBaixa: null as null | { message: string },
  limiteOk: true,
  /** _somente que a limpeza pediu ao banco */
  somentePedido: undefined as undefined | string | null,
  pendentes: [] as {
    user_id: string;
    pasta_publica: string | null;
    caminhos: string[];
    registrada_em?: string;
  }[],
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
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: m.limiteOk, retryAfter: 60 }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      m.reservas.push(`${nome} ${String(args._user_id)}`);
      if (nome === "reservar_foto_de_perfil")
        return { data: m.reservaLivre ? "reserva-1" : null, error: null };
      if (nome === "prorrogar_foto_de_perfil") return { data: m.reservaValida, error: null };
      if (nome === "limpezas_de_fotos_pendentes") {
        m.somentePedido = (args._somente as string | null) ?? null;
        return { data: m.pendentes, error: null };
      }
      if (nome === "baixar_limpeza_de_fotos" && m.erroBaixa) {
        m.ordem.push(`baixar_limpeza_de_fotos ${String(args._user_id)} falhou`);
        return { data: null, error: m.erroBaixa };
      }
      if (nome === "baixar_limpeza_de_fotos" || nome === "falhou_limpeza_de_fotos") {
        m.ordem.push(`${nome} ${String(args._user_id)} ${String(args._feita ?? "")}`.trim());
        return { data: true, error: null };
      }
      if (nome === "marcar_foto_de_perfil") {
        m.ordem.push(
          `marcar ${String(args._tipo)} em=${args._em ? "sim" : "null"} caminho=${String(args._caminho)}`,
        );
        if (m.erroMarcar) return { data: null, error: m.erroMarcar };
        return { data: m.reservaValida, error: null };
      }
      return { data: null, error: null };
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (caminho: string, _b: unknown, o: { upsert: boolean }) => {
          m.ordem.push(`upload ${bucket} ${caminho} upsert=${o.upsert}`);
          return { error: m.erroUpload };
        },
        remove: async (caminhos: string[]) => {
          m.ordem.push(`remove ${bucket} ${[...caminhos].sort().join(",")}`);
          if (m.erroRemoveNoBucket === bucket) return { error: { message: "caiu" } };
          return { error: m.erroRemove };
        },
        list: async (pasta: string, o: { limit: number; offset: number }) =>
          m.erroListNoBucket === bucket
            ? { data: null, error: { message: "caiu" } }
            : {
                data: (m.pastas[`${bucket}:${pasta}`] ?? [])
                  .slice(o.offset, o.offset + o.limit)
                  .map((n) => ({ name: n })),
                error: null,
              },
      }),
    },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      q.select = (_c: string, opts?: { head?: boolean }) => {
        if (opts?.head) {
          const r = { count: m.ehProfissional ? 1 : 0, error: null };
          return { eq: () => ({ eq: async () => r }) };
        }
        return q;
      };
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: tabela === "profiles" ? m.perfil : null, error: null });
      return q;
    },
  },
}));

const { enviarFotoDePerfil, removerFotoDePerfil } =
  await import("@/lib/conta/foto-de-perfil.functions");
const { limparFotosPendentes } = await import("@/lib/conta/foto-de-perfil.server");
const { webpSoComAImagem, CAMINHO_OPACO } = await import("@/lib/conta/foto-de-perfil");

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
let veDesde = "-infinity";
const contexto = {
  userId: "u1",
  supabase: { rpc: async () => ({ data: veDesde, error: null }) },
};
const WEBP = webpSoComAImagem(
  new Uint8Array(readFileSync(join(__dirname, "../fixtures/foto-de-perfil-512.webp"))),
)!;
const base64 = Buffer.from(WEBP).toString("base64");
const enviar = (tipo: string, extra: Record<string, unknown> = {}) =>
  (enviarFotoDePerfil as unknown as Fn)({
    data: { tipo, webpBase64: base64, ...extra },
    context: contexto,
  });
const remover = (tipo: string) =>
  (removerFotoDePerfil as unknown as Fn)({ data: { tipo }, context: contexto });
/** caminho enviado no upload (o nome é aleatório) */
const enviado = () => m.ordem.find((o) => o.startsWith("upload"))!.split(" ")[2];
const nome = (c: string) => c.split("/")[1];

beforeEach(() => {
  veDesde = "-infinity";
  m.ordem = [];
  m.reservas = [];
  m.erroUpload = null;
  m.erroRemove = null;
  m.erroRemoveNoBucket = null;
  m.erroListNoBucket = null;
  m.erroMarcar = null;
  m.reservaLivre = true;
  m.reservaValida = true;
  m.ehProfissional = true;
  m.perfil = { foto_pasta_publica: PASTA_PUB };
  m.pastas = {};
  m.pendentes = [];
  m.erroBaixa = null;
  m.limiteOk = true;
});

describe("enviar", () => {
  it("cliente: nome aleatório na pasta da conta, marca com a reserva, e a pasta fica só com a nova", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    await enviar("cliente");
    const novo = enviado();
    expect(novo).toMatch(/^u1\/[0-9a-f]{32}\.webp$/);
    m.pastas = {}; // (a listagem abaixo usa o que o teste montou antes)
    expect(m.ordem[0]).toBe(`upload fotos-clientes ${novo} upsert=false`);
    expect(m.ordem[1]).toBe(`marcar cliente em=sim caminho=${novo}`);
  });

  it("a varredura apaga a anterior e as sobras, nunca a nova", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    // a listagem devolve a anterior, uma sobra e (depois do upload) a nova
    const pasta: string[] = [nome(ANTIGA_CLI), nome(SOBRA_CLI)];
    m.pastas["fotos-clientes:u1"] = pasta;
    const promessa = enviar("cliente");
    await promessa;
    const novo = enviado();
    expect(m.ordem).toContain(`remove fotos-clientes ${[ANTIGA_CLI, SOBRA_CLI].sort().join(",")}`);
    expect(m.ordem.some((o) => o.startsWith("remove") && o.includes(novo))).toBe(false);
  });

  it("profissional: pasta pública ALEATÓRIA da conta, nunca o id da conta", async () => {
    await enviar("profissional");
    const novo = enviado();
    expect(novo.startsWith(`${PASTA_PUB}/`)).toBe(true);
    expect(CAMINHO_OPACO.test(novo)).toBe(true);
    expect(novo).not.toContain("u1");
  });

  it("dois envios seguidos geram nomes diferentes", async () => {
    await enviar("profissional");
    const a = enviado();
    m.ordem = [];
    await enviar("profissional");
    expect(enviado()).not.toBe(a);
  });

  it("o corpo não escolhe a conta, a pasta nem outras colunas", async () => {
    await enviar("cliente", { id: "u2", userId: "u2", full_name: "Outro", phone: "61999999999" });
    expect(enviado().startsWith("u1/")).toBe(true);
    expect(m.reservas[0]).toBe("reservar_foto_de_perfil u1");
  });

  it("reserva vencida (outra operação tomou): não marca e apaga SÓ o próprio arquivo novo", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    m.pastas["fotos-clientes:u1"] = [nome(ANTIGA_CLI)];
    m.reservaValida = false;
    await expect(enviar("cliente")).rejects.toThrow(/demorou/);
    const novo = enviado();
    expect(m.ordem.slice(2)).toEqual([`remove fotos-clientes ${novo}`]);
    expect(m.ordem.some((o) => o.includes(ANTIGA_CLI))).toBe(false);
  });

  it("erro do banco ao marcar: o arquivo novo sai e o erro chega à pessoa", async () => {
    m.erroMarcar = { message: "caiu" };
    await expect(enviar("cliente")).rejects.toThrow(/salvar a foto/);
    expect(m.ordem.slice(2)).toEqual([`remove fotos-clientes ${enviado()}`]);
  });

  it("outra troca em andamento (reserva ocupada): nada chega ao Storage nem ao banco", async () => {
    m.reservaLivre = false;
    await expect(enviar("cliente")).rejects.toThrow(/em andamento/);
    await expect(remover("cliente")).rejects.toThrow(/em andamento/);
    expect(m.ordem).toEqual([]);
  });

  it("a reserva é sempre solta, também quando o envio falha", async () => {
    m.erroUpload = { message: "caiu" };
    await expect(enviar("cliente")).rejects.toThrow(/salvar a foto/);
    expect(m.reservas).toEqual(["reservar_foto_de_perfil u1", "liberar_foto_de_perfil u1"]);
  });

  it("muitas trocas em pouco tempo: recusa antes de reservar ou gravar", async () => {
    m.limiteOk = false;
    await expect(enviar("cliente")).rejects.toThrow(/Muitas trocas/);
    await expect(remover("cliente")).rejects.toThrow(/Muitas trocas/);
    expect(m.ordem).toEqual([]);
    expect(m.reservas).toEqual([]);
  });

  it("aparelho a confirmar não troca nem tira a foto da conta", async () => {
    veDesde = "2026-12-27T10:00:00+00:00";
    await expect(enviar("cliente")).rejects.toThrow(/ainda não foi confirmado/);
    await expect(remover("cliente")).rejects.toThrow(/ainda não foi confirmado/);
    expect(m.ordem).toEqual([]);
  });

  it("bytes inválidos não chegam ao Storage", async () => {
    await expect(
      (enviarFotoDePerfil as unknown as Fn)({
        data: { tipo: "cliente", webpBase64: Buffer.from("não é webp").toString("base64") },
        context: contexto,
      }),
    ).rejects.toThrow();
    expect(m.ordem).toEqual([]);
  });

  it("sem ficha ATIVA não há foto de profissional (bucket público)", async () => {
    m.ehProfissional = false;
    await expect(enviar("profissional")).rejects.toThrow(/cadastro de profissional/);
    expect(m.ordem).toEqual([]);
  });
});

describe("remover", () => {
  it("apaga o arquivo marcado ANTES de desmarcar (com a reserva)", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    await remover("cliente");
    expect(m.ordem.slice(0, 2)).toEqual([
      `remove fotos-clientes ${ANTIGA_CLI}`,
      "marcar cliente em=null caminho=null",
    ]);
  });

  it("Storage falhou: a marca fica (dá para tentar de novo)", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    m.erroRemove = { message: "caiu" };
    await expect(remover("cliente")).rejects.toThrow(/remover a foto/);
    expect(m.ordem).toEqual([`remove fotos-clientes ${ANTIGA_CLI}`]);
  });

  it("reserva vencida: não desmarca (a operação que tomou a vez manda)", async () => {
    m.perfil.foto_cliente_caminho = ANTIGA_CLI;
    m.reservaValida = false;
    await expect(remover("cliente")).rejects.toThrow(/demorou/);
  });
});

describe("limparFotosPendentes (depois da conta excluída)", () => {
  it("esvazia as duas pastas da conta excluída, PAGINADAS (mais de 100), e dá baixa", async () => {
    const muitos = Array.from({ length: 250 }, (_, i) => `${String(i).padStart(32, "0")}.webp`);
    m.pendentes = [
      {
        user_id: "u9",
        pasta_publica: PASTA_PUB,
        // a marcada de cliente fica na pasta da conta (u9); a pública, na pasta pública
        caminhos: [`${PASTA_PUB}/${muitos[0]}`, `u9/${nome(ANTIGA_CLI)}`],
      },
    ];
    m.pastas = {
      "fotos-clientes:u9": [nome(SOBRA_CLI)],
      [`fotos-profissionais:${PASTA_PUB}`]: muitos,
    };
    await expect(limparFotosPendentes()).resolves.toMatchObject({ limpas: 1, ficaram: 0 });
    const removidosPub = m.ordem
      .filter((o) => o.startsWith("remove fotos-profissionais"))
      .flatMap((o) => o.split(" ")[2].split(","));
    expect(new Set(removidosPub).size).toBe(250);
    const removidosCli = m.ordem
      .filter((o) => o.startsWith("remove fotos-clientes"))
      .flatMap((o) => o.split(" ")[2].split(","));
    expect(removidosCli.sort()).toEqual([`u9/${nome(ANTIGA_CLI)}`, `u9/${nome(SOBRA_CLI)}`].sort());
    expect(m.ordem.at(-1)).toBe("baixar_limpeza_de_fotos u9 true");
  });

  it("falha do Storage: não dá baixa (fica para a próxima) e conta a tentativa", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: PASTA_PUB, caminhos: [] }];
    m.pastas = { "fotos-clientes:u9": [nome(SOBRA_CLI)] };
    m.erroRemove = { message: "caiu" };
    await expect(limparFotosPendentes()).resolves.toMatchObject({
      limpas: 0,
      ficaram: 1,
      atrasadas: 0,
    });
    expect(m.ordem.some((o) => o.startsWith("baixar"))).toBe(false);
    expect(m.ordem.at(-1)).toBe("falhou_limpeza_de_fotos u9");
  });

  it("falha só na pasta pública: a privada sai mesmo assim e a pendência fica", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: PASTA_PUB, caminhos: [] }];
    m.pastas = {
      "fotos-clientes:u9": [nome(SOBRA_CLI)],
      [`fotos-profissionais:${PASTA_PUB}`]: [nome(ANTIGA_CLI)],
    };
    m.erroRemoveNoBucket = "fotos-profissionais";
    await expect(limparFotosPendentes()).resolves.toMatchObject({ limpas: 0, ficaram: 1 });
    expect(m.ordem).toContain(`remove fotos-clientes u9/${nome(SOBRA_CLI)}`);
    expect(m.ordem.some((o) => o.startsWith("baixar"))).toBe(false);
    expect(m.ordem.at(-1)).toBe("falhou_limpeza_de_fotos u9");
  });

  it("listagem da pasta pública falha: a privada sai mesmo assim e a pendência fica", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: PASTA_PUB, caminhos: [] }];
    m.pastas = { "fotos-clientes:u9": [nome(SOBRA_CLI)] };
    m.erroListNoBucket = "fotos-profissionais";
    await expect(limparFotosPendentes()).resolves.toMatchObject({ limpas: 0, ficaram: 1 });
    expect(m.ordem).toContain(`remove fotos-clientes u9/${nome(SOBRA_CLI)}`);
    expect(m.ordem.some((o) => o.startsWith("baixar"))).toBe(false);
  });

  it("pendência com mais de 1 h que ainda falha vira alerta (atrasada)", async () => {
    m.pendentes = [
      {
        user_id: "u9",
        pasta_publica: null,
        caminhos: [],
        registrada_em: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      },
    ];
    m.pastas = { "fotos-clientes:u9": [nome(SOBRA_CLI)] };
    m.erroRemove = { message: "caiu" };
    await expect(limparFotosPendentes()).resolves.toMatchObject({ ficaram: 1, atrasadas: 1 });
  });

  it("fotos apagadas mas a baixa falhou: a rodada NÃO é sucesso (fica pendente)", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: null, caminhos: [] }];
    m.pastas = { "fotos-clientes:u9": [nome(SOBRA_CLI)] };
    m.erroBaixa = { message: "banco caiu" };
    await expect(limparFotosPendentes()).resolves.toMatchObject({ limpas: 0, ficaram: 1 });
    // conta como tentativa (a fila anda: menos tentativas primeiro)
    expect(m.ordem.at(-1)).toBe("falhou_limpeza_de_fotos u9");
  });

  it("pendência que já falhou muitas vezes entra no alerta, mesmo nova", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: null, caminhos: [], tentativas: 5 } as never];
    m.pastas = { "fotos-clientes:u9": [nome(SOBRA_CLI)] };
    m.erroRemove = { message: "caiu" };
    await expect(limparFotosPendentes()).resolves.toMatchObject({ ficaram: 1, atrasadas: 1 });
  });

  it("logo depois da exclusão, pede ao BANCO só a conta excluída (filtro antes do limite)", async () => {
    m.pendentes = [{ user_id: "u9", pasta_publica: null, caminhos: [] }];
    await limparFotosPendentes("u9");
    expect(m.somentePedido).toBe("u9");
    await limparFotosPendentes();
    expect(m.somentePedido).toBeNull();
  });
});
