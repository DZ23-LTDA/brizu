import { beforeEach, describe, expect, it, vi } from "vitest";
import { contem, jpeg, juntar, ascii, SEGREDOS } from "../fixtures/fotos-com-localizacao";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const FOTO = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";

const m = vi.hoisted(() => ({
  plano: true,
  gestao: true as boolean | null,
  enviados: [] as Array<{ balde: string; caminho: string; bytes: Uint8Array; opcoes: unknown }>,
  apagados: [] as string[],
  erroAoGravar: null as null | { message: string },
  erroAoApagar: null as null | { message: string },
  erroDaLinha: null as null | { code: string },
  linhas: [] as unknown[],
  removida: [] as Array<{ storage_path: string | null }>,
  /** onde o arquivo ainda é usado, em qualquer estabelecimento */
  emUso: null as string | null,
  erroDoUso: null as { message: string } | null,
  limite: true,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar = (d: unknown) => d;
    const b = {
      middleware: () => b,
      validator: (v: typeof validar) => ((validar = v), b),
      handler: (h: (a: unknown) => unknown) => (a: { data: unknown }) =>
        Promise.resolve().then(() =>
          h({ data: validar(a.data), context: { supabase: sessao, userId: "u" } }),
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
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: {
      from: (balde: string) => ({
        upload: async (caminho: string, bytes: Uint8Array, opcoes: unknown) => {
          m.enviados.push({ balde, caminho, bytes, opcoes });
          return { error: m.erroAoGravar };
        },
        remove: async (caminhos: string[]) => {
          m.apagados.push(...caminhos);
          return { error: m.erroAoApagar };
        },
      }),
    },
    from: (tabela: string) => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { slug: "loja-a" }, error: null }) }),
        like: (coluna: string) => ({
          limit: async () => ({
            data: `${tabela}.${coluna}` === m.emUso ? [{}] : [],
            error: m.erroDoUso,
          }),
        }),
      }),
    }),
  },
}));

const sessao = {
  rpc: async () => ({ data: m.gestao, error: null }),
  from: () => ({
    insert: async (linha: unknown) => (m.linhas.push(linha), { error: m.erroDaLinha }),
    delete: () => ({
      eq: () => ({ eq: () => ({ select: async () => ({ data: m.removida, error: null }) }) }),
    }),
  }),
};

const { enviarFotoDaLoja, removerFotoDaGaleria } =
  await import("@/lib/loja/foto-da-loja.functions");

const base64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const enviar = (destino: "logo" | "cover" | "galeria", foto = jpeg(6)) =>
  enviarFotoDaLoja({
    data: { shopId: LOJA, destino, fotoBase64: base64(foto), legenda: " Sala ", ordem: 2 },
  });
const remover = () => removerFotoDaGaleria({ data: { shopId: LOJA, fotoId: FOTO } });

beforeEach(() => {
  Object.assign(m, {
    plano: true,
    gestao: true,
    enviados: [],
    apagados: [],
    erroAoGravar: null,
    erroAoApagar: null,
    erroDaLinha: null,
    linhas: [],
    removida: [],
    emUso: null,
    erroDoUso: null,
    limite: true,
  });
});

describe("enviar foto do estabelecimento", () => {
  it("quem fala direto com o servidor também tem a localização cortada", async () => {
    for (const destino of ["logo", "cover", "galeria"] as const) {
      const { caminho } = await enviar(destino);
      expect(caminho).toMatch(new RegExp(`^${LOJA}/assistente/${destino}-[0-9a-f-]{36}\\.jpg$`));
    }
    expect(m.enviados).toHaveLength(3);
    for (const { balde, bytes, opcoes } of m.enviados) {
      expect(balde).toBe("shop-assets");
      expect(opcoes).toMatchObject({ contentType: "image/jpeg", upsert: false });
      for (const s of SEGREDOS) expect(contem(bytes, s)).toBe(false);
    }
    // só a galeria cria linha
    expect(m.linhas).toEqual([
      { shop_id: LOJA, storage_path: m.enviados[2]!.caminho, caption: "Sala", sort_order: 2 },
    ]);
  });

  it("quem não é da gestão, e quem passou do limite, não grava nada", async () => {
    m.gestao = false;
    await expect(enviar("logo")).rejects.toThrow("Só a gestão");
    m.gestao = true;
    m.limite = false;
    await expect(enviar("logo")).rejects.toThrow("Muitas fotos");
    expect(m.enviados).toEqual([]);
  });

  it("o que não dá para limpar é recusado com frase simples", async () => {
    const avif = juntar(
      [0, 0, 0, 20],
      ascii("ftypavif"),
      new Uint8Array(8),
      [0, 0, 0, 20],
      ascii("ispe"),
      [0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2],
    );
    for (const foto of [avif, jpeg().slice(0, -60), ascii("<svg/>")])
      await expect(enviar("logo", foto)).rejects.toThrow("Escolha outra, em JPEG, PNG ou WebP.");
    expect(m.enviados).toEqual([]);
  });

  it("se a foto não entra na galeria, o arquivo não fica para trás", async () => {
    m.erroDaLinha = { code: "42501" };
    await expect(enviar("galeria")).rejects.toThrow("Não conseguimos salvar a foto");
    expect(m.apagados).toEqual([m.enviados[0]!.caminho]);
  });
});

describe("enviar foto com o plano vencido", () => {
  it.each(["logo", "cover", "galeria"] as const)("%s: nada é guardado", async (destino) => {
    m.plano = false;
    await expect(enviar(destino)).rejects.toThrow("somente leitura");
    expect(m.enviados).toEqual([]);
  });
});

describe("remover foto da galeria", () => {
  it("apaga a linha e o arquivo, nas três pastas do estabelecimento", async () => {
    for (const pasta of [`${LOJA}/assistente`, `gallery/${LOJA}`, "imports/appbarber/loja-a"]) {
      m.removida = [{ storage_path: `${pasta}/1.webp` }];
      expect(await remover()).toEqual({ arquivoApagado: true });
    }
    expect(m.apagados).toHaveLength(3);
  });

  it("não apaga o arquivo que ainda é logotipo, capa ou outra foto", async () => {
    const caminho = `${LOJA}/assistente/galeria-1.webp`;
    m.removida = [{ storage_path: caminho }];
    for (m.emUso of ["shops.logo_url", "shops.cover_url", "shop_photos.storage_path"])
      expect(await remover()).toEqual({ arquivoApagado: true });
    m.emUso = "shop_portfolio.before_path";
    expect(await remover()).toEqual({ arquivoApagado: true });
    // sem conseguir conferir, também não apaga, e a tela avisa
    m.emUso = null;
    m.erroDoUso = { message: "caiu" };
    expect(await remover()).toEqual({ arquivoApagado: false });
    expect(m.apagados).toEqual([]);
  });

  it("não apaga arquivo de outro estabelecimento apontado pela linha", async () => {
    for (const caminho of [
      `${FOTO}/logo.webp`,
      `${LOJA}/../${FOTO}/logo.webp`,
      "imports/appbarber/loja-b/0.jpg",
    ]) {
      m.removida = [{ storage_path: caminho }];
      expect(await remover()).toEqual({ arquivoApagado: false });
    }
    expect(m.apagados).toEqual([]);
  });

  it("linha que não é desta loja: nada sai", async () => {
    await expect(remover()).rejects.toThrow("não está mais na galeria");
    expect(m.apagados).toEqual([]);
  });
});
