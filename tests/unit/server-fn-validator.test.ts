/**
 * Prova com o createServerFn REAL (sem mock) que `.validator()` roda no
 * executor do servidor (`__executeServer`, o mesmo que atende /_serverFn):
 * entrada inválida é recusada antes do handler, e a entrada válida chega ao
 * handler já transformada pelo validador. Cobre as duas formas usadas no
 * código (função e schema Zod direto, como em whatsapp-hub) e uma função
 * pública real do app. Também impede a volta do nome obsoleto `inputValidator`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createServerFn } from "@tanstack/react-start";
import { runWithStartContext } from "@tanstack/start-storage-context";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buscarCatalogoPerto } from "@/lib/catalogo-perto.functions";

type Execucao = { result: unknown; error: unknown };
type FuncaoDoServidor = { __executeServer: (o: object) => Promise<Execucao> };

/** Executa como o servidor faz ao receber a chamada: dentro do contexto da requisição. */
function noServidor(fn: unknown, data: unknown): Promise<Execucao> {
  const contexto = {
    request: new Request("http://localhost/_serverFn/teste", { method: "POST" }),
    startOptions: {},
    contextAfterGlobalMiddlewares: {},
    executedRequestMiddlewares: new Set(),
  };
  return runWithStartContext(contexto as never, () =>
    (fn as FuncaoDoServidor).__executeServer({ data, method: "POST", context: {} }),
  );
}

/**
 * Sem o plugin do Vite o handler recebe só um argumento; aqui ele recebe os
 * dois (stub do cliente e implementação do servidor), como no código gerado.
 */
function comHandler<T>(builder: T, impl: (ctx: { data: unknown }) => unknown) {
  const handler = (builder as { handler: (a: unknown, b: unknown) => unknown }).handler;
  return handler(() => undefined, impl);
}

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(ts|tsx)$/.test(nome) ? [caminho] : [];
  });
}

describe("createServerFn().validator() no executor do servidor", () => {
  it("validador em função: recusa entrada inválida sem chamar o handler", async () => {
    const impl = vi.fn(({ data }: { data: unknown }) => data);
    const fn = comHandler(
      createServerFn({ method: "POST" }).validator((d: unknown) =>
        z.object({ id: z.string().uuid() }).parse(d),
      ),
      impl,
    );
    const r = await noServidor(fn, { id: "nao-e-uuid" });
    expect(r.error).toBeInstanceOf(z.ZodError);
    expect(impl).not.toHaveBeenCalled();
  });

  it("validador em função: entrada válida chega transformada ao handler", async () => {
    const impl = vi.fn(({ data }: { data: unknown }) => data);
    const fn = comHandler(
      createServerFn({ method: "POST" }).validator((d: unknown) =>
        z.object({ nome: z.string().trim().min(1) }).parse(d),
      ),
      impl,
    );
    const r = await noServidor(fn, { nome: "  Ana  ", extra: "descartado" });
    expect(r.error).toBeUndefined();
    expect(r.result).toEqual({ nome: "Ana" });
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it("schema Zod direto (Standard Schema): recusa inválido e aceita válido", async () => {
    const impl = vi.fn(({ data }: { data: unknown }) => data);
    const fn = comHandler(
      createServerFn({ method: "POST" }).validator(z.object({ phoneNumberId: z.string().min(5) })),
      impl,
    );
    const ruim = await noServidor(fn, { phoneNumberId: "1" });
    expect(ruim.error).toBeInstanceOf(Error);
    expect(impl).not.toHaveBeenCalled();
    const bom = await noServidor(fn, { phoneNumberId: "1234567" });
    expect(bom.error).toBeUndefined();
    expect(bom.result).toEqual({ phoneNumberId: "1234567" });
  });

  it("função pública real (buscarCatalogoPerto) recusa coordenadas inválidas", async () => {
    const r = await noServidor(buscarCatalogoPerto, { latitude: "abc", longitude: 999 });
    expect(r.error).toBeInstanceOf(z.ZodError);
  });

  it("nenhum arquivo de src, tests ou scripts usa o nome obsoleto inputValidator", () => {
    const esteArquivo = join("tests", "unit", "server-fn-validator.test.ts");
    const comNomeAntigo = ["src", "tests", "scripts"]
      .flatMap((d) => (existsSync(d) ? arquivos(d) : []))
      .filter((f) => f !== esteArquivo && readFileSync(f, "utf8").includes("inputValidator"));
    expect(comNomeAntigo).toEqual([]);
  });
});
