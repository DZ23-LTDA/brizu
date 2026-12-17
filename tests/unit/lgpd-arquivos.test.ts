/**
 * Arquivos de fichas anonimizadas (LGPD F3): a fila do banco sai do Storage e
 * só o que saiu dá baixa (a pasta de uma conversa só depois de uma leitura
 * vazia). Falha fica na fila, nunca derruba quem chamou, e o log nunca leva o
 * caminho.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    warn: (...a: unknown[]) => logs.push(a),
    error: (...a: unknown[]) => logs.push(a),
    info: (...a: unknown[]) => logs.push(a),
  },
}));

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  apagarArquivosDaFila,
  drenarFila,
  type StorageDosArquivos,
} from "@/lib/lgpd/arquivos-lgpd.server";

/** Storage com estado: "bucket:caminho/arquivo"; list devolve os filhos diretos, com páginas. */
function storageFalso(arquivos: string[], falhaRemover = new Set<string>()) {
  const existentes = new Set(arquivos);
  let chamadas = 0;
  const storage: StorageDosArquivos = {
    from: (bucket: string) => ({
      list: async (caminho: string, { limit, offset }: { limit: number; offset: number }) => {
        chamadas += 1;
        const prefixo = `${bucket}:${caminho}/`;
        const filhos = new Map<string, boolean>();
        for (const a of existentes) {
          if (!a.startsWith(prefixo)) continue;
          const resto = a.slice(prefixo.length);
          const [nome, ...mais] = resto.split("/");
          filhos.set(nome!, filhos.get(nome!) === false ? false : mais.length === 0);
        }
        const lista = [...filhos.entries()]
          .sort()
          .map(([name, ehArquivo]) => ({ name, id: ehArquivo ? `id-${name}` : null }));
        return { data: lista.slice(offset, offset + limit), error: null };
      },
      remove: async (caminhos: string[]) => {
        chamadas += 1;
        if (caminhos.some((c) => falhaRemover.has(c))) return { error: { message: "falhou" } };
        for (const c of caminhos) existentes.delete(`${bucket}:${c}`);
        return { error: null };
      },
    }),
  };
  return { storage, existentes, chamadas: () => chamadas };
}

function rpcFalso(fila: unknown) {
  const chamadas: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    chamadas.push({ fn, args });
    if (fn === "lgpd_arquivos_a_apagar") return { data: fila, error: null };
    return { data: 1, error: null };
  };
  return { rpc, chamadas };
}

const conversa = (n: number, pasta = "L/C") =>
  Array.from({ length: n }, (_, i) => `whatsapp-media:${pasta}/m${String(i).padStart(5, "0")}.ogg`);

beforeEach(() => {
  logs.length = 0;
});

describe("apagarArquivosDaFila", () => {
  it("apaga a foto e a pasta da conversa (com subpasta) e só então dá baixa", async () => {
    const { storage, existentes } = storageFalso([
      "before-after:L/F/antes.jpg",
      "whatsapp-media:L/C/a.ogg",
      "whatsapp-media:L/C/sub/b.jpg",
      "whatsapp-media:L/OUTRA/fica.ogg",
    ]);
    const { rpc, chamadas } = rpcFalso([
      { id: 1, bucket: "before-after", caminho: "L/F/antes.jpg", prefixo: false },
      { id: 2, bucket: "whatsapp-media", caminho: "L/C/", prefixo: true },
    ]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 2,
      pendentes: 0,
      falhou: false,
    });
    expect([...existentes]).toEqual(["whatsapp-media:L/OUTRA/fica.ogg"]);
    expect(chamadas.at(-1)).toEqual({ fn: "lgpd_arquivos_apagados", args: { _ids: [1, 2] } });
  });

  it("conversa com centenas de arquivos sai em várias páginas, sem teto fixo de arquivos", async () => {
    const { storage, existentes } = storageFalso(conversa(250));
    const { rpc } = rpcFalso([{ id: 3, bucket: "whatsapp-media", caminho: "L/C/", prefixo: true }]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 1,
      pendentes: 0,
      falhou: false,
    });
    expect(existentes.size).toBe(0);
  });

  it("pasta maior que o orçamento de uma rodada: avança, fica na fila e termina na seguinte", async () => {
    const { storage, existentes } = storageFalso(conversa(4500));
    const { rpc, chamadas } = rpcFalso([
      { id: 4, bucket: "whatsapp-media", caminho: "L/C/", prefixo: true },
    ]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 0,
      pendentes: 1,
      falhou: false,
    });
    expect(chamadas.map((c) => c.fn)).toEqual(["lgpd_arquivos_a_apagar"]);
    const depoisDaPrimeira = existentes.size;
    expect(depoisDaPrimeira).toBeLessThan(4500);
    expect(depoisDaPrimeira).toBeGreaterThan(0);
    // as rodadas seguintes continuam de onde parou até a pasta voltar vazia
    let r = { apagados: 0, pendentes: 1, falhou: false };
    for (let i = 0; i < 5 && r.apagados === 0; i++) r = await apagarArquivosDaFila(rpc, storage);
    expect(r).toEqual({ apagados: 1, pendentes: 0, falhou: false });
    expect(existentes.size).toBe(0);
  });

  it("arquivo que aparece depois da primeira leitura também sai antes da baixa", async () => {
    const base = storageFalso(["whatsapp-media:L/C/a.ogg"]);
    let entrouUmNovo = false;
    const storage: StorageDosArquivos = {
      from: (b: string) => {
        const real = base.storage.from(b);
        return {
          list: real.list,
          remove: async (c: string[]) => {
            const r = await real.remove(c);
            if (!entrouUmNovo) {
              entrouUmNovo = true;
              base.existentes.add("whatsapp-media:L/C/atrasado.jpg");
            }
            return r;
          },
        };
      },
    };
    const { rpc } = rpcFalso([{ id: 5, bucket: "whatsapp-media", caminho: "L/C/", prefixo: true }]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 1,
      pendentes: 0,
      falhou: false,
    });
    expect(base.existentes.size).toBe(0);
  });

  it("o que falhou fica na fila; o log não leva o caminho", async () => {
    const { storage } = storageFalso(
      ["before-after:L/F/segredo.jpg", "before-after:L/F/ok.jpg"],
      new Set(["L/F/segredo.jpg"]),
    );
    const { rpc, chamadas } = rpcFalso([
      { id: 1, bucket: "before-after", caminho: "L/F/segredo.jpg", prefixo: false },
      { id: 2, bucket: "before-after", caminho: "L/F/ok.jpg", prefixo: false },
    ]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 1,
      pendentes: 1,
      falhou: false,
    });
    expect(chamadas.at(-1)).toEqual({ fn: "lgpd_arquivos_apagados", args: { _ids: [2] } });
    expect(JSON.stringify(logs)).not.toContain("segredo");
  });

  it("caminho fora da regra (bucket estranho, '..', absoluto) nunca chega ao Storage", async () => {
    const { storage, chamadas: noStorage } = storageFalso([]);
    const { rpc, chamadas } = rpcFalso([
      { id: 1, bucket: "shop-assets", caminho: "L/logo.png", prefixo: false },
      { id: 2, bucket: "before-after", caminho: "L/../outra/x.jpg", prefixo: false },
      { id: 3, bucket: "before-after", caminho: "/L/x.jpg", prefixo: false },
      { id: "abc", bucket: "before-after", caminho: "L/x.jpg", prefixo: false },
    ]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 0,
      pendentes: 4,
      falhou: false,
    });
    expect(noStorage()).toBe(0);
    expect(chamadas.map((c) => c.fn)).toEqual(["lgpd_arquivos_a_apagar"]);
  });

  it("fila ilegível ou exceção: não lança e diz que falhou (não é fila vazia)", async () => {
    const { storage } = storageFalso([]);
    const ruim = async () => ({ data: null, error: { code: "57014" } });
    expect(await apagarArquivosDaFila(ruim, storage)).toEqual({
      apagados: 0,
      pendentes: 0,
      falhou: true,
    });
    const explode = async () => {
      throw new Error("rede");
    };
    expect(await apagarArquivosDaFila(explode, storage)).toEqual({
      apagados: 0,
      pendentes: 0,
      falhou: true,
    });
  });
});

describe("drenarFila e a rotina agendada", () => {
  it("id da fila em texto de dígitos (bigint) também dá baixa, como número", async () => {
    const { storage } = storageFalso(["before-after:L/F/a.jpg"]);
    const { rpc, chamadas } = rpcFalso([
      { id: "12", bucket: "before-after", caminho: "L/F/a.jpg", prefixo: false },
    ]);
    expect(await apagarArquivosDaFila(rpc, storage)).toEqual({
      apagados: 1,
      pendentes: 0,
      falhou: false,
    });
    expect(chamadas.at(-1)).toEqual({ fn: "lgpd_arquivos_apagados", args: { _ids: [12] } });
  });

  it("várias rodadas até a fila esvaziar (pasta grande avança a cada rodada); falha persistente para no limite", async () => {
    const { storage } = storageFalso(conversa(4500));
    const fila = [{ id: 7, bucket: "whatsapp-media", caminho: "L/C/", prefixo: true }];
    let vazia = false;
    const rpc = async (fn: string) => {
      if (fn === "lgpd_arquivos_a_apagar") return { data: vazia ? [] : fila, error: null };
      vazia = true;
      return { data: 1, error: null };
    };
    expect(await drenarFila(rpc, storage, 10)).toEqual({ apagados: 1, ficaram: 0, falhou: false });
    const parado = storageFalso([], new Set());
    const travada = async (fn: string) =>
      fn === "lgpd_arquivos_a_apagar"
        ? {
            data: [{ id: 8, bucket: "before-after", caminho: "L/x.jpg", prefixo: false }],
            error: null,
          }
        : { data: 1, error: null };
    const sempreFalha: StorageDosArquivos = {
      from: (b) => ({
        list: parado.storage.from(b).list,
        remove: async () => ({ error: { message: "fora" } }),
      }),
    };
    expect(await drenarFila(travada, sempreFalha, 10)).toEqual({
      apagados: 0,
      ficaram: 1,
      falhou: false,
    });
  });

  it("fila que deixa de ser lida no meio: para na hora e diz que falhou", async () => {
    const { storage } = storageFalso(["before-after:L/F/a.jpg"]);
    let leituras = 0;
    const rpc = async (fn: string) => {
      if (fn !== "lgpd_arquivos_a_apagar") return { data: 1, error: null };
      leituras += 1;
      return leituras === 1
        ? {
            data: [{ id: 3, bucket: "before-after", caminho: "L/F/a.jpg", prefixo: false }],
            error: null,
          }
        : { data: null, error: { code: "42501" } };
    };
    expect(await drenarFila(rpc, storage, 10)).toEqual({ apagados: 1, ficaram: 0, falhou: true });
    expect(leituras).toBe(2);
  });

  it("a rotina agendada é a mesma na migração e na trava do deploy (MD5 do comando)", () => {
    const mig = readFileSync(
      "supabase/migrations/20261124002620_brizu_lgpd_anonimizar_ficha.sql",
      "utf8",
    );
    const i = mig.indexOf("'brizu-lgpd-arquivos',\n    '*/10 * * * *',\n    $job$");
    expect(i).toBeGreaterThan(0);
    const a = mig.indexOf("$job$", i) + 5;
    const comando = mig.slice(a, mig.indexOf("$job$", a)).replace(/\r\n/g, "\n");
    expect(comando).toContain("/api/public/hooks/lgpd-arquivos");
    const md5 = createHash("md5").update(comando).digest("hex");
    const trava = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(trava).toContain(`('brizu-lgpd-arquivos', '*/10 * * * *', '${md5}')`);
    expect(trava).toContain("select public.brizu_agendar_lgpd_arquivos();");
    expect(readFileSync("docs/deploy/roteiro-de-deploy.md", "utf8")).toContain(
      "select public.brizu_agendar_lgpd_arquivos();",
    );
  });
});
