/**
 * O link de reivindicação gerado na importação (claim_url) tem de abrir a tela do CONVITE, e o slug
 * público (/reivindicar/<slug>, usado pelo catálogo e pela página de remoção) tem de continuar
 * abrindo a do slug. Antes as duas rotas tinham a mesma forma de URL e o convite caía na rota do
 * slug (notFound). Teste de arquivos: sem navegador e sem banco.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { donaDoCaminho, rotasDoApp } from "../support/rotas-do-app";

const importacao = readFileSync("src/lib/loja/marketplace-import.functions.ts", "utf8");
const telaDoConvite = readFileSync("src/routes/reivindicar.convite.$token.tsx", "utf8");
const telaDoSlug = readFileSync("src/routes/reivindicar.$slug.tsx", "utf8");

describe("reivindicação: convite por token e perfil por slug", () => {
  const rotas = rotasDoApp();

  it("o claim_url gerado abre a tela do convite, e o slug abre a do slug", () => {
    const modelo = /claim_url: `([^`]+)`/.exec(importacao)?.[1];
    expect(modelo, "claim_url não achado na importação").toBeDefined();
    const caminho = modelo!.replace("${token}", "tok-de-teste-123");
    expect(caminho).toBe("/reivindicar/convite/tok-de-teste-123");
    expect(donaDoCaminho(rotas, caminho)).toBe("/reivindicar/convite/$token");
    expect(donaDoCaminho(rotas, "/reivindicar/barbearia-do-ze")).toBe("/reivindicar/$slug");
    // um slug chamado "convite" continua sendo só o slug (a rota do convite tem dois segmentos)
    expect(donaDoCaminho(rotas, "/reivindicar/convite")).toBe("/reivindicar/$slug");
  });

  it("cada arquivo declara a URL do próprio nome", () => {
    expect(telaDoConvite).toContain('createFileRoute("/reivindicar/convite/$token")');
    expect(telaDoSlug).toContain('createFileRoute("/reivindicar/$slug")');
  });

  it("convite inválido, expirado ou já usado: estado claro, sem dizer de qual loja é", () => {
    // um código conhecido tem a sua mensagem; qualquer outro cai na genérica
    expect(telaDoConvite).toContain('case "invite_expired"');
    expect(telaDoConvite).toContain('case "invite_inactive"');
    expect(telaDoConvite).toContain('case "invite_not_found"');
    expect(telaDoConvite).toContain('return "Convite inválido ou indisponível."');
    // a tela de recusa tem título e só a mensagem: nada da loja (nome, cidade, slug)
    const recusa = /if \(!state\.ok\) \{[\s\S]*?\n {2}\}\n/.exec(telaDoConvite)?.[0] ?? "";
    expect(recusa).toContain("<h1");
    expect(recusa).toContain("Convite inválido");
    expect(recusa).not.toMatch(/shop|slug|city|state\.shop/i);
  });
});
