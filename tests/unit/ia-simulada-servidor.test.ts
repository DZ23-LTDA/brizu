import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * I1/F3a: o servidor da IA simulada do e2e (scripts/e2e/ia-simulada.mjs): só inicia com a
 * marca de ambiente de teste, só escuta em 127.0.0.1, responde no formato do
 * /chat/completions e o log guarda só a contagem e o marcador do teste, nunca o texto da
 * conversa nem o telefone.
 */
const RAIZ = join(__dirname, "..", "..");
const SCRIPT = join(RAIZ, "scripts", "e2e", "ia-simulada.mjs");
let pasta = "";
let processo: ChildProcess | null = null;
let base = "";
let portaAberta = 0;

function iniciar(env: Record<string, string>): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [SCRIPT], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let saida = "";
    p.stdout?.on("data", (d: Buffer) => {
      saida += d.toString();
      const porta = /ouvindo em 127\.0\.0\.1:(\d+)/.exec(saida)?.[1];
      if (porta) {
        portaAberta = Number(porta);
        resolve(p);
      }
    });
    p.stderr?.on("data", (d: Buffer) => {
      saida += d.toString();
    });
    p.once("close", (codigo) => reject(new Error(`saiu com ${codigo}: ${saida}`)));
  });
}

beforeAll(async () => {
  pasta = mkdtempSync(join(tmpdir(), "ia-simulada-"));
  processo = await iniciar({
    SOFIA_AMBIENTE_DE_TESTE: "e2e",
    IA_SIMULADA_LOG: join(pasta, "log.jsonl"),
    IA_SIMULADA_PORTA: "0",
    IA_SIMULADA_RESPOSTA: "Resposta combinada do teste.",
  });
  base = `http://127.0.0.1:${portaAberta}`;
});
afterAll(() => {
  processo?.kill();
  rmSync(pasta, { recursive: true, force: true });
});

const pedido = (texto: string) =>
  fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "qualquer",
      messages: [{ role: "user", content: texto }],
    }),
  });

describe("IA simulada do e2e", () => {
  it("recusa iniciar sem a marca de ambiente de teste", async () => {
    await expect(
      iniciar({ IA_SIMULADA_LOG: join(pasta, "x.jsonl"), IA_SIMULADA_PORTA: "49999" }),
    ).rejects.toThrow(/saiu com 2/);
  });

  it("recusa iniciar com a marca de outro valor", async () => {
    await expect(
      iniciar({
        SOFIA_AMBIENTE_DE_TESTE: "producao",
        IA_SIMULADA_LOG: join(pasta, "x.jsonl"),
        IA_SIMULADA_PORTA: "49998",
      }),
    ).rejects.toThrow(/saiu com 2/);
  });

  it("só escuta em 127.0.0.1 (o código fixa o endereço)", () => {
    const fonte = readFileSync(SCRIPT, "utf8");
    expect(fonte).toMatch(/listen\([^)]*"127\.0\.0\.1"/);
    expect(fonte).not.toMatch(/0\.0\.0\.0|::"/);
  });

  it("/health responde e /v1/chat/completions devolve a resposta combinada no formato da OpenAI", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const r = await pedido("Oi [e2e:caso-a]");
    expect(r.status).toBe(200);
    const corpo = (await r.json()) as {
      object: string;
      choices: { message: { role: string; content: string }; finish_reason: string }[];
      usage: { total_tokens: number };
    };
    expect(corpo.object).toBe("chat.completion");
    expect(corpo.choices[0]?.message).toEqual({
      role: "assistant",
      content: "Resposta combinada do teste.",
    });
    expect(corpo.choices[0]?.finish_reason).toBe("stop");
    expect(corpo.usage.total_tokens).toBeGreaterThan(0);
  });

  it("o log guarda só a contagem e o marcador, nunca o texto nem o telefone", async () => {
    await pedido("Meu telefone é 11999990000, quero marcar corte [e2e:caso-log]");
    const linhas = readFileSync(join(pasta, "log.jsonl"), "utf8").split("\n").filter(Boolean);
    const ultimo = JSON.parse(linhas[linhas.length - 1] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(ultimo).sort()).toEqual(["chamada", "em", "marcador"]);
    expect(ultimo["marcador"]).toBe("caso-log");
    expect(ultimo["chamada"]).toBe(linhas.length);
    const todo = linhas.join("\n");
    expect(todo).not.toContain("11999990000");
    expect(todo).not.toContain("quero marcar");
  });

  it("um número no marcador não vira marcador (telefone nunca entra no log)", async () => {
    await pedido("oi [e2e:11999990000]");
    const linhas = readFileSync(join(pasta, "log.jsonl"), "utf8").split("\n").filter(Boolean);
    const ultimo = JSON.parse(linhas[linhas.length - 1] ?? "{}") as { marcador: string | null };
    expect(ultimo.marcador).toBeNull();
    expect(linhas.join("\n")).not.toContain("11999990000");
  });

  it("corpo grande demais: 413, e o servidor segue de pé", async () => {
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      body: "x".repeat(300 * 1024),
    });
    expect(r.status).toBe(413);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("porta ocupada: sai com mensagem clara", async () => {
    await expect(
      iniciar({
        SOFIA_AMBIENTE_DE_TESTE: "e2e",
        IA_SIMULADA_LOG: join(pasta, "y.jsonl"),
        IA_SIMULADA_PORTA: String(new URL(base).port),
      }),
    ).rejects.toThrow(/não conseguiu escutar: EADDRINUSE/);
  });

  it("o modo de falha (para o caso 'IA fora do ar') responde 503 sem gastar a resposta", async () => {
    const trocar = await fetch(`${base}/controle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modo: "erro" }),
    });
    expect(trocar.status).toBe(200);
    expect((await pedido("oi")).status).toBe(503);
    await fetch(`${base}/controle`, { method: "POST", body: JSON.stringify({ modo: "ok" }) });
    expect((await pedido("oi")).status).toBe(200);
  });
});
