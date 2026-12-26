/**
 * O cartaz do QR de check-in (/admin/checkin-qr/$appointmentId) não tinha título de página: o nome
 * da loja era um <div>. Leitor de tela e a varredura do axe precisam de um h1 (WCAG 2.4.6).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("cartaz do QR de check-in", () => {
  it("o nome da loja é o h1 da página", () => {
    const fonte = readFileSync(
      "src/routes/_authenticated/admin/checkin-qr.$appointmentId.tsx",
      "utf8",
    );
    expect(fonte).toMatch(/<h1 className="text-2xl font-bold mt-1">\{apt\.shops\?\.name/);
    expect(fonte.match(/<h1/g)?.length).toBe(1);
  });

  it("o QR tem nome acessível: o svg vira imagem e sem título o axe acusa svg-img-alt", () => {
    const fonte = readFileSync(
      "src/routes/_authenticated/admin/checkin-qr.$appointmentId.tsx",
      "utf8",
    );
    expect(fonte).toMatch(/<QRCodeSVG[\s\S]*?title="QR Code de check-in do agendamento"/);
  });
});
