import { expect, type BrowserContext, type Page } from "@playwright/test";

type Bloqueio = { pagina: string; diretiva: string; origem: string; trecho: string };
const bloqueios = new WeakMap<BrowserContext, Bloqueio[]>();

/**
 * Anota todo script que a política de segurança (CSP) barrou nas páginas do contexto.
 * Chame antes do goto. Só diretivas de script: um bloqueio delas é um pedaço do app
 * que não roda (ou um ataque que falhou).
 */
export async function vigiarScriptsBloqueados(ctx: BrowserContext): Promise<Bloqueio[]> {
  const lista: Bloqueio[] = [];
  bloqueios.set(ctx, lista);
  await ctx.exposeBinding("__scriptBloqueado", (_origem, b: Bloqueio) => {
    lista.push(b);
  });
  await ctx.addInitScript(() => {
    // quadro de terceiro (captcha, conta Google) tem a política dele
    if (window !== window.top) return;
    addEventListener("securitypolicyviolation", (e) => {
      if (!e.effectiveDirective.startsWith("script-src")) return;
      (window as unknown as { __scriptBloqueado: (b: unknown) => void }).__scriptBloqueado({
        pagina: location.pathname,
        diretiva: e.effectiveDirective,
        origem: e.blockedURI,
        trecho: e.sample,
      });
    });
  });
  return lista;
}

/** Nenhum script barrado até aqui neste contexto, que tem de estar vigiado desde o começo. */
export async function semScriptBloqueado(page: Page, onde: string): Promise<void> {
  const lista = bloqueios.get(page.context());
  // sem falso verde: contexto sem vigia não prova nada
  if (!lista) throw new Error(`${onde}: chame vigiarScriptsBloqueados antes do goto`);
  // uma ida e volta à página: o aviso de um bloqueio recente já chegou aqui
  await page.evaluate(() => 0);
  expect(lista, `${onde}: script barrado pela CSP`).toEqual([]);
}
