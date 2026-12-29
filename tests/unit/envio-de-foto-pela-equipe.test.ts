import { beforeEach, describe, expect, it, vi } from "vitest";
import { contem, jpeg, SEGREDOS } from "../fixtures/fotos-com-localizacao";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const FICHA = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const ANTIGA = `${FICHA}/${"a".repeat(32)}.webp`;

const m = vi.hoisted(() => ({
  papel: "owner" as string | null,
  plano: true,
  plataforma: true,
  limite: true,
  assina: true,
  ficha: null as null | { photo_url: string | null },
  gravadas: [{ id: "x" }] as unknown[],
  enviados: [] as Array<{ balde: string; caminho: string; bytes: Uint8Array }>,
  apagados: [] as string[],
  atualizacoes: [] as unknown[],
  filtros: [] as unknown[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar = (d: unknown) => d;
    const b = {
      middleware: () => b,
      validator: (v: typeof validar) => ((validar = v), b),
      handler: (h: (a: unknown) => unknown) => (a: { data: unknown }) =>
        Promise.resolve().then(() =>
          h({ data: validar(a.data), context: { supabase: sessao, userId: "u", claims: {} } }),
        ),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/loja/plano-em-dia.server", () => ({
  exigirPlanoEmDia: async () => {
    if (!m.plano) throw new Error("somente leitura");
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: m.limite }),
}));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.plataforma) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: {
      from: (balde: string) => ({
        upload: async (caminho: string, bytes: Uint8Array) => {
          m.enviados.push({ balde, caminho, bytes });
          return { error: null };
        },
        remove: async (caminhos: string[]) => (m.apagados.push(...caminhos), { error: null }),
        createSignedUrl: async (caminho: string) => ({
          data: m.assina ? { signedUrl: `https://banco.test/${balde}/${caminho}` } : null,
          error: m.assina ? null : { message: "fora do ar" },
        }),
      }),
    },
  },
}));

const consulta = (resposta: () => unknown) => {
  const q = {
    eq: (coluna: string, valor: string) => (m.filtros.push([coluna, valor]), q),
    maybeSingle: async () => resposta(),
    select: async () => resposta(),
  };
  return q;
};
const sessao = {
  // a régua do banco: só dona e sócia (admin) passam em is_shop_owner
  rpc: async (nome: string) => ({
    data: nome === "is_shop_owner" && (m.papel === "owner" || m.papel === "admin"),
    error: null,
  }),
  from: () => ({
    select: () => consulta(() => ({ data: m.ficha, error: null })),
    update: (v: unknown) => (
      m.atualizacoes.push(v),
      consulta(() => ({ data: m.gravadas, error: null }))
    ),
  }),
};

const { salvarFotoDoProfissional } = await import("@/lib/loja/foto-do-profissional.functions");
const { enviarImagemDoBlog } = await import("@/lib/conteudo/imagem-do-blog.functions");

/** WebP de 512 px, só com o cabeçalho que a conferência lê. */
function webp(aMais = ""): string {
  const vp8 = Buffer.alloc(18);
  vp8.write("VP8 ", 0);
  vp8.writeUInt32LE(10, 4);
  vp8.set([0x9d, 0x01, 0x2a], 11);
  vp8.writeUInt16LE(512, 14);
  vp8.writeUInt16LE(512, 16);
  const extra = Buffer.alloc(aMais ? 8 + aMais.length : 0);
  if (aMais) {
    extra.write("EXIF", 0);
    extra.writeUInt32LE(aMais.length, 4);
    extra.write(aMais, 8);
  }
  const topo = Buffer.alloc(12);
  topo.write("RIFF", 0);
  topo.writeUInt32LE(4 + vp8.length + extra.length, 4);
  topo.write("WEBP", 8);
  return Buffer.concat([topo, vp8, extra]).toString("base64");
}
const salvar = (webpBase64: string | null = webp()) =>
  salvarFotoDoProfissional({ data: { shopId: LOJA, professionalId: FICHA, webpBase64 } });

beforeEach(() => {
  Object.assign(m, {
    plano: true,
    papel: "owner",
    plataforma: true,
    limite: true,
    assina: true,
    ficha: { photo_url: ANTIGA },
    gravadas: [{ id: FICHA }],
    enviados: [],
    apagados: [],
    atualizacoes: [],
    filtros: [],
  });
});

describe("foto do profissional posta pela dona ou pela sócia", () => {
  it.each(["owner", "admin"])("%s troca a foto", async (papel) => {
    m.papel = papel;
    await salvar();
    expect(m.atualizacoes).toHaveLength(1);
  });

  // null: cliente, estranho, ex-membro e equipe de outro estabelecimento, sem papel neste
  it.each(["manager", "receptionist", "barber", null])(
    "%s é recusado antes de enviar",
    async (papel) => {
      m.papel = papel;
      await expect(salvar()).rejects.toThrow("Só a dona ou a sócia");
      expect([m.enviados, m.atualizacoes, m.apagados]).toEqual([[], [], []]);
    },
  );

  it("guarda no balde público, grava só o caminho na ficha deste estabelecimento e apaga a anterior", async () => {
    await salvar();
    const [{ balde, caminho }] = m.enviados as [(typeof m.enviados)[0]];
    expect(balde).toBe("fotos-profissionais");
    expect(caminho).toMatch(new RegExp(`^${FICHA}/[0-9a-f]{32}\\.webp$`));
    expect(m.atualizacoes).toEqual([{ photo_url: caminho }]);
    expect(m.filtros.filter((f) => (f as string[])[0] === "shop_id")).toEqual([
      ["shop_id", LOJA],
      ["shop_id", LOJA],
    ]);
    expect(m.apagados).toEqual([ANTIGA]);
  });

  it("tirar a foto limpa a ficha e apaga o arquivo", async () => {
    await salvar(null);
    expect(m.enviados).toEqual([]);
    expect(m.atualizacoes).toEqual([{ photo_url: null }]);
    expect(m.apagados).toEqual([ANTIGA]);
  });

  it("nunca apaga arquivo de outra ficha nem link de outro site", async () => {
    for (const photo_url of [`${LOJA}/${"a".repeat(32)}.webp`, "https://outro.exemplo/a.jpg"]) {
      m.ficha = { photo_url };
      await salvar();
    }
    expect(m.apagados).toEqual([]);
  });

  it("ficha de outro estabelecimento e excesso não gravam nada", async () => {
    m.ficha = null;
    await expect(salvar()).rejects.toThrow("Tente de novo");
    m.ficha = { photo_url: null };
    m.limite = false;
    await expect(salvar()).rejects.toThrow("Muitas fotos");
    expect([m.enviados, m.atualizacoes]).toEqual([[], []]);
  });

  it("foto com metadado, ou que não é foto, é recusada antes de gravar", async () => {
    for (const ruim of [webp("GPS"), Buffer.from("oi").toString("base64")])
      await expect(salvar(ruim)).rejects.toThrow("Não aceitamos esta imagem");
    expect(m.enviados).toEqual([]);
  });

  it("se o banco recusa a ficha (plano vencido), o arquivo novo sai e o antigo fica", async () => {
    m.gravadas = [];
    await expect(salvar()).rejects.toThrow("Tente de novo");
    expect(m.apagados).toEqual([m.enviados[0]!.caminho]);
  });
});

describe("foto do profissional com o plano vencido", () => {
  it("não envia foto nova, mas ainda tira a que está", async () => {
    m.plano = false;
    await expect(salvar()).rejects.toThrow("somente leitura");
    expect(m.enviados).toEqual([]);
    await salvar(null);
    expect(m.atualizacoes).toHaveLength(1);
  });
});

describe("imagem do blog", () => {
  const enviar = (foto: Uint8Array) =>
    enviarImagemDoBlog({ data: { fotoBase64: Buffer.from(foto).toString("base64") } });

  it("sai sem localização e devolve endereço do Storage", async () => {
    const { url } = await enviar(jpeg(6));
    const [{ balde, caminho, bytes }] = m.enviados as [(typeof m.enviados)[0]];
    expect(balde).toBe("blog-covers");
    expect(caminho).toMatch(/^painel-[0-9a-f-]{36}\.jpg$/);
    expect(url).toContain(caminho);
    for (const s of SEGREDOS) expect(contem(bytes, s)).toBe(false);
  });

  it("sem endereço para mostrar, o arquivo não fica solto", async () => {
    m.assina = false;
    await expect(enviar(jpeg(6))).rejects.toThrow("Tente de novo");
    expect(m.apagados).toEqual([m.enviados[0]!.caminho]);
  });

  it("só a plataforma envia, e o que não é foto é recusado", async () => {
    await expect(enviar(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "Não conseguimos usar esta foto",
    );
    m.plataforma = false;
    await expect(enviar(jpeg(6))).rejects.toThrow("Forbidden");
    expect(m.enviados).toEqual([]);
  });
});
