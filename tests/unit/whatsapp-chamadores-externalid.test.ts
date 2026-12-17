/**
 * Todo envio pelo hub do WhatsApp (`sendText` de `whatsapp-hub.server`) leva
 * `externalId`: é a chave da trava durável (migração 20261124001900) que impede
 * a mesma mensagem de sair duas vezes. O hub ainda aceita a chamada sem chave
 * (compatibilidade), então esta varredura falha se algum chamador ficar sem.
 *
 * Lê o código-fonte: acha os arquivos que importam o hub, cada chamada a
 * `sendText(` neles, isola o argumento (parênteses balanceados) e exige um
 * objeto literal com a propriedade `externalId`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const SRC = join(RAIZ, "src");
const HUB = "src/lib/atendimento/whatsapp-hub.server.ts";

function arquivos(dir: string): string[] {
  const saida: string[] = [];
  for (const nome of readdirSync(dir)) {
    const p = join(dir, nome);
    if (statSync(p).isDirectory()) saida.push(...arquivos(p));
    else if (/\.(ts|tsx)$/.test(nome)) saida.push(p);
  }
  return saida;
}

/** Tira comentários (de linha e de bloco) para não contar menções em texto. */
function semComentarios(fonte: string): string {
  return fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Argumentos de cada `sendText(` (com parênteses balanceados). */
function chamadas(fonte: string): string[] {
  const saida: string[] = [];
  const re = /\bsendText\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fonte))) {
    // ignora a própria declaração (function sendText(...))
    const antes = fonte.slice(Math.max(0, m.index - 10), m.index);
    if (/function\s*$/.test(antes)) continue;
    let i = m.index + m[0].length;
    let nivel = 1;
    const ini = i;
    for (; i < fonte.length && nivel > 0; i++) {
      if (fonte[i] === "(") nivel++;
      else if (fonte[i] === ")") nivel--;
    }
    saida.push(fonte.slice(ini, i - 1));
  }
  return saida;
}

/** Problemas de um arquivo que usa o hub; vazio = ok. */
function conferirFonte(fonte: string): string[] {
  const limpa = semComentarios(fonte);
  const problemas: string[] = [];
  if (/\bsendText\s*:\s*[A-Za-z_$]/.test(limpa)) {
    problemas.push("sendText do hub renomeado na importação (a varredura não acompanha)");
  }
  for (const arg of chamadas(limpa)) {
    const a = arg.trim();
    if (!a.startsWith("{")) {
      problemas.push(`argumento não é objeto literal: sendText(${a.slice(0, 60)})`);
    } else if (!/\bexternalId\b/.test(a)) {
      problemas.push(`sem externalId: sendText(${a.replace(/\s+/g, " ").slice(0, 80)})`);
    }
  }
  return problemas;
}

const usuarios = arquivos(SRC)
  .map((p) => ({ rel: relative(RAIZ, p).replace(/\\/g, "/"), fonte: readFileSync(p, "utf8") }))
  .filter((f) => f.rel !== HUB && /whatsapp-hub\.server/.test(f.fonte));

describe("todo chamador do sendText do hub passa externalId", () => {
  it("acha os chamadores conhecidos (a varredura não ficou vazia)", () => {
    const nomes = usuarios.map((f) => f.rel);
    for (const esperado of [
      "src/lib/sofia/sofia-envio-whatsapp.server.ts",
      "src/lib/realtime/channel-handlers.server.ts",
      "src/lib/realtime/campanha-whatsapp.server.ts",
      "src/lib/clientes/review-notifications.functions.ts",
    ]) {
      expect(nomes).toContain(esperado);
    }
    const total = usuarios.reduce((n, f) => n + chamadas(semComentarios(f.fonte)).length, 0);
    expect(total).toBeGreaterThanOrEqual(7);
  });

  it.each(usuarios.map((f) => [f.rel, f.fonte] as const))("%s", (_rel, fonte) => {
    expect(conferirFonte(fonte)).toEqual([]);
  });

  it("o chat da Sofia (caminho do modelo) não envia: nem importa o hub", () => {
    const chat = readFileSync(join(RAIZ, "src/routes/api/sofia/chat.ts"), "utf8");
    expect(chat).not.toMatch(/whatsapp-hub\.server/);
    expect(chat).not.toMatch(/confirmarEnvioSofia/);
  });

  it("uma chamada sem externalId é pega (a varredura funciona)", () => {
    const quebrada = `const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
      const r = await sendText({ to, text, shopId });`;
    expect(conferirFonte(quebrada)).toHaveLength(1);
    expect(conferirFonte(`await hub.sendText(params);`)[0]).toMatch(/objeto literal/);
    expect(conferirFonte(`const { sendText: enviar } = hub;`)[0]).toMatch(/renomeado/);
    // menção em comentário não conta
    expect(conferirFonte(`// sendText({ to })\nawait sendText({ to, externalId: "x" });`)).toEqual(
      [],
    );
  });
});
