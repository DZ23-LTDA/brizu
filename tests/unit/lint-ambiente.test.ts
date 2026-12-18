import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

/*
 * A regra do eslint.config.js que proíbe ler `process.env` em src é uma trava
 * de verdade: se o seletor deixar de casar, o lint segue verde em silêncio.
 * NODE_ENV não tem mais isenção: passa por ehProducao()/ehDesenvolvimento().
 */
const eslint = new ESLint();

async function bloqueios(codigo: string, arquivo = "src/lib/exemplo.ts"): Promise<number> {
  const [resultado] = await eslint.lintText(codigo, { filePath: arquivo });
  return resultado.messages.filter((m) => m.ruleId === "no-restricted-syntax").length;
}

describe("lint: o ambiente do servidor só entra por src/lib/config", () => {
  // a primeira passada carrega a configuração e os plugins: fora do limite do teste
  beforeAll(async () => {
    await bloqueios("export {};");
  }, 60_000);

  it.each([
    "export const x = process.env.CRON_SECRET;",
    'export const x = process.env["CRON_SECRET"];',
    'export const x = process["env"].CRON_SECRET;',
    "export const { CRON_SECRET } = process.env;",
    "export const x = process.env;",
    "export const x = globalThis.process.env.CRON_SECRET;",
    // NODE_ENV também: o modo de execução entra por ehProducao()/ehDesenvolvimento()
    "export const x = process.env.NODE_ENV;",
    'export const x = process.env["NODE_ENV"];',
    'export const x = process["env"].NODE_ENV;',
  ])("bloqueia %s", async (codigo) => {
    expect(await bloqueios(codigo)).toBe(1);
  });

  it.each(["src/lib/config/ambiente.server.ts", "src/lib/mobile/store-links.ts"])(
    "exceção nomeada: %s",
    async (arquivo) => {
      expect(await bloqueios("export const x = process.env.X;", arquivo)).toBe(0);
    },
  );

  // o módulo de configuração é quem lê o processo, NODE_ENV inclusive (ehProducao e companhia)
  it("o módulo de configuração continua liberado para NODE_ENV", async () => {
    expect(
      await bloqueios(
        'export const x = process.env["NODE_ENV"] === "production";',
        "src/lib/config/ambiente.server.ts",
      ),
    ).toBe(0);
  });
});
