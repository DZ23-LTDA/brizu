import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O aviso CRÍTICO (sem fim) cobria o título dos diálogos no celular. A regra: com um
// diálogo modal aberto (body[data-scroll-locked]) e tela de celular, ele fica recortado.
const css = readFileSync("src/styles.css", "utf8");
const alerta = readFileSync("src/components/human-alert-center.tsx", "utf8");

describe("aviso crítico sob diálogo no celular", () => {
  it("o CSS oculta o aviso crítico com um diálogo aberto, só no celular", () => {
    const i = css.indexOf("body[data-scroll-locked] [data-sonner-toast].aviso-critico");
    expect(i).toBeGreaterThan(0);
    // a regra está dentro de uma consulta de celular, não vale para o desktop
    const antes = css.slice(Math.max(0, i - 200), i);
    expect(antes).toContain("@media (max-width: 767px)");
    const regra = css.slice(i, css.indexOf("}", i) + 1);
    // recortado e sem toque, mas NÃO visibility:hidden: o aviso segue na árvore de acessibilidade
    expect(regra).toContain("clip-path: inset(100%)");
    expect(regra).toContain("pointer-events: none");
    expect(regra).not.toContain("visibility");
  });

  it("o aviso crítico leva a classe que o CSS procura", () => {
    expect(alerta).toContain('AVISO_CRITICO_CLASSE = "aviso-critico"');
    const toast = alerta.slice(alerta.indexOf("toast.error(`🚨 CRÍTICO"));
    expect(toast.slice(0, toast.indexOf("});"))).toContain("className: AVISO_CRITICO_CLASSE");
  });

  it("os outros avisos continuam visíveis sobre o diálogo (erros do próprio diálogo)", () => {
    const regra = css.slice(css.indexOf("body[data-scroll-locked]"));
    expect(regra.slice(0, regra.indexOf("}"))).not.toMatch(/\[data-sonner-toaster\]/);
  });
});
