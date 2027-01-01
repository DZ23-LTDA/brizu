import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("ciclo de vida da sessão", () => {
  it("não atualiza estado depois que o consumidor de autenticação desmonta", () => {
    const source = readFileSync(resolve(process.cwd(), "src/hooks/use-auth.ts"), "utf8");

    expect(source).toContain("let active = true");
    expect(source.match(/if \(!active\) return;/g)).toHaveLength(2);
    expect(source).toContain("active = false");
    expect(source).toContain("sub.subscription.unsubscribe()");
  });

  it("ignora a disponibilidade tardia da passkey depois da desmontagem", () => {
    const source = readFileSync(resolve(process.cwd(), "src/hooks/use-passkey.ts"), "utf8");

    expect(source).toContain("let active = true");
    expect(source.match(/if \(active\) setPlatform/g)).toHaveLength(2);
    expect(source).toContain("active = false");
  });

  it("não redefine busy state depois que um login navega para outra rota", () => {
    const source = readFileSync(resolve(process.cwd(), "src/routes/login.tsx"), "utf8");

    expect(source.match(/let leaving = false;/g)).toHaveLength(3);
    expect(source).toContain("if (!leaving) setSubmitting(false);");
    expect(source).toContain("if (!leaving) setPasskeyBusy(false);");
    expect(source).toContain("if (!leaving) setWaBusy(false);");
  });
});
