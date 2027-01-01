import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { NAV_DADOS, isGroupDados } from "@/components/admin-nav-dados";
import { AJUDA_DAS_TELAS, ajudaDaTela } from "@/lib/loja/ajuda-das-telas";

const rotasDoMenu = NAV_DADOS.flatMap((e) => (isGroupDados(e) ? e.children : [e])).map((l) => l.to);

/** Rotas sem ajuda, cada uma com o motivo. Tela nova entra aqui ou ganha texto. */
const SEM_AJUDA: Record<string, string> = {
  "/admin/blog": "institucional, só a plataforma abre",
  "/admin/checkin-qr/$appointmentId":
    "mostra um QR de um agendamento; o botão que a abre já explica",
  "/admin/sofia": "tela interna fechada (sofia-telas-internas.ts)",
  "/admin/sofia/$threadId": "conversa interna fechada (sofia-telas-internas.ts)",
};

const rotasDosArquivos = (
  readdirSync("src/routes/_authenticated/admin", { recursive: true }) as string[]
)
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => f.endsWith(".tsx") && !/(^|\/)route\.tsx$/.test(f))
  .map((f) =>
    f
      .replace(/\.tsx$/, "")
      .replace(/\./g, "/")
      .replace(/(^|\/)index$/, ""),
  )
  .map((f) => (f ? `/admin/${f}` : "/admin"));

// a área do profissional: cada arquivo "professional.x.tsx" é uma tela; "professional.tsx" é o layout
const rotasDoProfissional = readdirSync("src/routes/_authenticated")
  .filter((f) => /^professional\..+\.tsx$/.test(f))
  .map((f) => f.replace(/\.tsx$/, "").replace(/\./g, "/"))
  .map((f) => `/${f.replace(/\/index$/, "")}`);

describe("ajuda por tela (item 1.281)", () => {
  it("toda rota de /admin tem ajuda ou motivo para não ter", () => {
    expect(rotasDosArquivos.filter((r) => !ajudaDaTela(r) && !SEM_AJUDA[r])).toEqual([]);
  });

  it("não sobra texto nem exceção de rota que não existe", () => {
    const existe = new Set([...rotasDosArquivos, ...rotasDoProfissional]);
    const sobra = [...Object.keys(AJUDA_DAS_TELAS), ...Object.keys(SEM_AJUDA)].filter(
      (r) => !existe.has(r),
    );
    expect(sobra).toEqual([]);
  });

  it("toda tela da área do profissional tem ajuda", () => {
    expect(rotasDoProfissional.length).toBeGreaterThan(0);
    expect(rotasDoProfissional.filter((r) => !ajudaDaTela(r))).toEqual([]);
  });

  it("toda tela do menu tem texto: tela nova sem ajuda derruba este teste", () => {
    expect(rotasDoMenu.filter((r) => !ajudaDaTela(r))).toEqual([]);
  });

  it("nenhum texto presume barbearia nem usa palavra de código", () => {
    const tudo = Object.values(AJUDA_DAS_TELAS).flat().join(" ");
    expect(tudo).not.toMatch(/barbearia|barbeiro|salão|shop|RPC|slug/i);
  });

  it("casa o endereço exato, com ou sem barra no fim; o resto não tem ajuda", () => {
    expect(ajudaDaTela("/admin/agenda/")).toBe(AJUDA_DAS_TELAS["/admin/agenda"]);
    expect(ajudaDaTela("/admin/checkin-qr/123")).toBeNull();
    expect(ajudaDaTela("/admin/tela-que-nao-existe")).toBeNull();
    expect(ajudaDaTela("constructor")).toBeNull();
  });
});
