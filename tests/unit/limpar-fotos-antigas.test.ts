import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ascii, contem, jpeg, SEGREDOS } from "../fixtures/fotos-com-localizacao";

/** Storage e banco falsos: guardam os arquivos e anotam todo pedido que não é leitura. */
const arquivos = new Map<string, Uint8Array>();
const gravacoes: string[] = [];
let servidor: Server;
let url: string;

beforeAll(async () => {
  servidor = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (p: Buffer) => partes.push(p));
    req.on("end", () => {
      const corpo = Buffer.concat(partes);
      const caminho = decodeURIComponent(new URL(req.url!, "http://falso").pathname);
      const responder = (dados: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(dados));
      };
      const lista = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(caminho);
      if (req.method === "POST" && lista) {
        const { prefix } = JSON.parse(corpo.toString()) as { prefix: string };
        const pasta = `${lista[1]}/${prefix ? `${prefix}/` : ""}`;
        const nomes = [...arquivos.keys()].filter((c) => c.startsWith(pasta));
        return responder(
          [...new Set(nomes.map((c) => c.slice(pasta.length).split("/")[0]!))].map((name) => ({
            name,
            id: arquivos.has(pasta + name) ? name : null,
            created_at: "2026-01-01T00:00:00Z",
            metadata: { mimetype: "image/jpeg", cacheControl: "max-age=3600" },
          })),
        );
      }
      if (req.method === "GET" && caminho.startsWith("/rest/v1/")) return responder([]);
      const objeto = caminho.replace("/storage/v1/object/", "");
      if (req.method === "GET" && arquivos.has(objeto)) return res.end(arquivos.get(objeto));
      gravacoes.push(`${req.method} ${objeto}`);
      if (req.method === "POST") {
        arquivos.set(objeto, new Uint8Array(corpo));
        return responder({ Id: "1", Key: objeto });
      }
      res.statusCode = 500;
      responder({ message: "pedido inesperado" });
    });
  });
  await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((pronto) => servidor.close(pronto)));

const rodar = (...args: string[]) =>
  new Promise<{ codigo: number; saida: string }>((pronto) => {
    execFile(
      process.execPath,
      ["scripts/cutover/limpar-fotos-antigas.mjs", ...args],
      { env: { ...process.env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "chave-falsa" } },
      (erro, stdout, stderr) =>
        pronto({ codigo: erro ? Number(erro.code) : 0, saida: stdout + stderr }),
    );
  });

describe("limpar-fotos-antigas.mjs", () => {
  it("sem --aplicar não grava nem apaga; com --aplicar regrava só a foto suja; de novo, nada", async () => {
    const suja = "shop-assets/loja/logo.jpg";
    const estragada = "blog-covers/capa.jpg";
    arquivos.set(suja, jpeg(6));
    arquivos.set(estragada, ascii("não é foto"));
    const antes = new Map(arquivos);

    const ensaio = await rodar();
    expect(ensaio.saida).toContain(`COM METADADOS ${suja}`);
    expect(ensaio.saida).toContain(`SEM USO ${suja}`);
    expect(ensaio.saida).toContain(`NÃO LIMPA ${estragada}`);
    expect(ensaio.saida).toContain("SÓ LEITURA: 2 fotos vistas, 1 com metadados");
    expect(ensaio.codigo).toBe(1);
    expect(gravacoes).toEqual([]);
    expect(arquivos).toEqual(antes);

    await rodar("--aplicar");
    expect(gravacoes).toEqual([`POST ${suja}`]);
    expect(arquivos.get(estragada)).toBe(antes.get(estragada));
    for (const s of SEGREDOS) expect(contem(arquivos.get(suja)!, s)).toBe(false);

    const repetida = await rodar("--aplicar");
    expect(repetida.saida).toContain("FEITO: 2 fotos vistas, 0 com metadados");
    expect(gravacoes).toHaveLength(1);
  }, 60_000);
});
