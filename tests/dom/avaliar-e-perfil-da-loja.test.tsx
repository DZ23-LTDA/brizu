import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Página pública da loja: quem não entrou ganha o caminho para avaliar, e o aviso de
 * "perfil não reivindicado" fica só no perfil não reivindicado.
 */
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/clientes/review-notifications.functions", () => ({ notifyReviewReply: vi.fn() }));

import { AvisoParaEntrarEAvaliar } from "@/components/shop/shop-reviews";

describe("avaliar sem conta e aviso de perfil", () => {
  afterEach(cleanup);

  it("quem não entrou ganha o link de login que volta ao bloco das avaliações", () => {
    render(<AvisoParaEntrarEAvaliar volta="/minha-loja#avaliar" />);
    const link = screen.getByRole("link", { name: "Entrar para avaliar" });
    expect(link.getAttribute("href")).toBe("/login?redirect=%2Fminha-loja%23avaliar");
  });

  it("o aviso de perfil não reivindicado só aparece para perfil não reivindicado", () => {
    const pagina = readFileSync(resolve(__dirname, "../..", "src/routes/$slug.tsx"), "utf8");
    expect(pagina).toMatch(
      /\{unclaimed \? \(\s*<div>\s*<h2 className="titulo-cartao">Sobre as informações/,
    );
  });
});
