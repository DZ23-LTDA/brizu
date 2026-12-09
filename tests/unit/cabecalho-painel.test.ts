import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const fonte = readFileSync(
  resolve(__dirname, "../../src/routes/_authenticated/admin/route.tsx"),
  "utf8",
);
const inicio = fonte.indexOf("<header");
const fim = fonte.indexOf("</header>");
const cabecalho = fonte.slice(inicio, fim);

describe("F3: cabeçalho do painel", () => {
  it("o cabeçalho ainda está em route.tsx (se mudar de arquivo, mude este teste junto)", () => {
    expect(inicio).toBeGreaterThanOrEqual(0);
    expect(fim).toBeGreaterThan(inicio);
  });

  it("tem um só atalho para /admin/atendimento (Inbox e Bot iam para o mesmo lugar)", () => {
    expect(cabecalho.match(/to="\/admin\/atendimento"/g)?.length).toBe(1);
    expect(cabecalho).not.toMatch(/<Bot\b/);
  });

  it("no celular a busca continua acessível por um botão com nome", () => {
    // o botão que tem o nome "Buscar no painel" (props em qualquer ordem)
    const botao = cabecalho
      .split("<Button")
      .find((trecho) => trecho.includes('aria-label="Buscar no painel"'));
    expect(botao).toBeDefined();
    expect(botao).toContain('className="md:hidden"');
    expect(botao).toContain("onClick={abrirBuscaDoPainel}");
  });

  it("o botão de busca não simula mais um Ctrl+K", () => {
    expect(fonte).not.toMatch(/new KeyboardEvent\(/);
  });
});
