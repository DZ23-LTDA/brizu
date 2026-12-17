import { describe, expect, it } from "vitest";
import { formatCents, formatMoney, linkWhatsApp } from "@/lib/comum/format";
import { MARCA } from "@/lib/infra/marca";
import { BLOG_BRANDS, PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";

// o Intl pt-BR separa "R$" do número com espaço não separável (NBSP ou NNBSP)
const ESPACOS_DO_INTL = new RegExp(`[${String.fromCharCode(0xa0, 0x202f)}]`, "g");
const semNbsp = (s: string) => s.replace(ESPACOS_DO_INTL, " ");

describe("formatação e contatos num lugar só", () => {
  it("centavos viram reais com milhar e vírgula", () => {
    expect(semNbsp(formatCents(123456))).toBe("R$ 1.234,56");
    expect(semNbsp(formatCents(null))).toBe("R$ 0,00");
    expect(formatCents(9990)).toBe(formatMoney(99.9));
  });

  it("link do WhatsApp: só dígitos e texto codificado", () => {
    expect(linkWhatsApp("+55 (61) 98100-3000")).toBe("https://wa.me/5561981003000");
    expect(linkWhatsApp(MARCA.whatsappSuporte, "Olá! [origem:BRIZU]")).toBe(
      `https://wa.me/${MARCA.whatsappSuporte.replace(/\D/g, "")}?text=Ol%C3%A1!%20%5Borigem%3ABRIZU%5D`,
    );
    expect(linkWhatsApp(null, "oi")).toBe("https://wa.me/?text=oi");
  });

  it("marca do blog público está entre as marcas aceitas", () => {
    expect(BLOG_BRANDS).toContain(PUBLIC_BLOG_BRAND);
  });
});
