import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Lista que rola por altura precisa receber foco, senão quem usa só o teclado não chega ao
// fim dela. O axe só acusa quando há dados bastantes para rolar; aqui vale sempre.
const TELAS = ["health", "security", "sofia", "users"];

describe("listas roláveis da plataforma recebem foco", () => {
  it.each(TELAS)("platform.%s", (tela) => {
    const codigo = readFileSync(`src/routes/_authenticated/platform.${tela}.tsx`, "utf8");
    // os diálogos já têm controles focáveis dentro
    const rolaveis = [...codigo.matchAll(/<(div|ul)\b[^<>]*?max-h-[^<>]*?>/g)]
      .map((m) => m[0])
      .filter((tag) => /overflow(-y)?-auto/.test(tag));
    expect(rolaveis.length).toBeGreaterThan(0);
    for (const tag of rolaveis) expect(tag).toContain("tabIndex={0}");
  });
});
