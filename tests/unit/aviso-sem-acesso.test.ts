import { describe, expect, it } from "vitest";

import { avisoDeTelaSoDaDona } from "@/lib/plataforma/aviso-sem-acesso";

// R59 item 15: quem cai numa tela só da dona volta ao Início sabendo por quê e a quem pedir
describe("aviso de tela só da dona", () => {
  it.each([
    ["/admin/comissoes"],
    ["/admin/metas"],
    ["/admin/relatorios"],
    ["/admin/financeiro/recebimentos"],
  ])("%s: diz que é da dona e a quem pedir", (rota) => {
    expect(avisoDeTelaSoDaDona(rota)).toBe(
      "Esta tela é só da dona do estabelecimento. Se você precisa do que está nela, peça a ela.",
    );
  });

  it.each([["/admin/servicos"], ["/admin/caixa"], ["/admin"], ["/admin/comissoes-extra"]])(
    "%s: sem aviso (não é tela só da dona)",
    (rota) => {
      expect(avisoDeTelaSoDaDona(rota)).toBeNull();
    },
  );
});
