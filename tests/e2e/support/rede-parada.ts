import type { Page } from "@playwright/test";

export type Vigia = { pedidos: string[]; redeParada: () => Promise<void> };

/**
 * Vigia a rede da página: guarda os pedidos de folha de estilo (pelo tipo do
 * recurso ou pelo nome do arquivo) e sabe esperar a rede PARAR de verdade. O
 * waitForLoadState("networkidle") só vale para a carga do documento: depois dela
 * volta na hora, sem esperar os pedaços que um clique ou a rolagem disparam.
 * Chame antes do page.goto, para contar desde o primeiro pedido.
 */
export function vigiar(page: Page): Vigia {
  const pedidos: string[] = [];
  let emCurso = 0;
  let ultimaAtividade = Date.now();
  page.on("request", (r) => {
    emCurso += 1;
    ultimaAtividade = Date.now();
    if (r.resourceType() === "stylesheet" || /\.css$/.test(new URL(r.url()).pathname))
      pedidos.push(r.url());
  });
  const fim = () => {
    emCurso = Math.max(0, emCurso - 1);
    ultimaAtividade = Date.now();
  };
  page.on("requestfinished", fim);
  page.on("requestfailed", fim);
  return {
    pedidos,
    // 1 s sem pedido novo nem pedido em curso. Teto de 15 s: um pedido que nunca
    // termina (conexão mantida aberta) não segura o teste além disso.
    redeParada: async () => {
      const limite = Date.now() + 15_000;
      while (Date.now() < limite && (emCurso > 0 || Date.now() - ultimaAtividade < 1_000))
        await page.waitForTimeout(200);
    },
  };
}
