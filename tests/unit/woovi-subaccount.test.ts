import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("WOOVI — o endpoint real e a chave que a API exige", () => {
  /**
   * O código chamava `POST https://api.woovi.com/api/graphql` com
   * `Authorization: Bearer <appId>`. Esse endpoint NÃO EXISTE — 404 em
   * api.woovi.com e em api.openpix.com.br, com e sem prefixo. A subconta nunca
   * teria sido criada, mesmo com tudo o mais correto e com autorização dada.
   *
   * E a API REST recusa sem chave Pix ("A chave de pix é necessária"): a
   * subconta é AMARRADA à chave para onde o dinheiro da barbearia vai. O produto
   * não pedia essa chave em lugar nenhum.
   */
  const src = read("src/lib/quest/payments.server.ts");

  it("não usa mais o endpoint GraphQL inexistente", () => {
    // Só CHAMADAS contam: o comentário que explica o bug cita o caminho antigo
    // de propósito, para ninguém reintroduzi-lo por engano.
    expect(src).not.toMatch(/fetch\([^)]*api\/graphql/);
    expect(src).not.toMatch(/await wooviGraphql\(/);
    expect(src).not.toMatch(/mutation CreateSubAccount/);
  });

  it("usa a REST v1 com o appId cru no header", () => {
    expect(src).toMatch(/https:\/\/api\.woovi\.com\/api\/v1\//);
    expect(src).toMatch(/Authorization: appId/);
    // "Bearer" era o formato do GraphQL e a REST não aceita
    expect(src).not.toMatch(/Authorization: `Bearer \$\{appId\}`/);
  });

  it("recusa criar a subconta sem chave Pix, com mensagem humana", () => {
    expect(src).toMatch(/A chave de pix|chave Pix da barbearia/i);
    expect(src).toMatch(/decryptSecret\(/);
  });

  it("a chave Pix é guardada CIFRADA e só volta como últimos 4", () => {
    expect(src).toMatch(/woovi_pix_key_encrypted = await encryptSecret\(chave\)/);
    expect(src).toMatch(/woovi_pix_key_last4 = chave\.slice\(-4\)/);
    const contrato = read("src/lib/contracts/payments-core.contract.ts");
    expect(contrato).toMatch(/wooviPixKeyLast4/);
    // a chave inteira NUNCA faz parte do que a tela recebe
    expect(contrato).not.toMatch(/\bpixKey\s*[?:]/);
  });

  it("a tela pede a chave antes de ativar o Pix", () => {
    const tela = read("src/routes/_authenticated/admin/configuracoes/recebimentos.tsx");
    expect(tela).toMatch(/Chave Pix da barbearia/);
    expect(tela).toMatch(/pixKey: chave/);
  });
});
