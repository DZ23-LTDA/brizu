/** A troca de tela no painel é anunciada, e cada tela tem um nome. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { rotuloDaTela } from "@/components/admin-nav-dados";
import { flatten, NAV } from "@/components/admin-nav-items";
import { AnuncioDeTela } from "@/components/anuncio-de-tela";

afterEach(cleanup);

describe("anúncio de tela", () => {
  it("fica calado ao abrir e anuncia a tela nova na mesma região", () => {
    const { rerender } = render(<AnuncioDeTela tela="Hoje" />);
    const regiao = screen.getByRole("status");
    expect(regiao.textContent).toBe("");
    rerender(<AnuncioDeTela tela="Agenda" />);
    expect(screen.getByRole("status")).toBe(regiao);
    expect(regiao.textContent).toBe("Tela: Agenda");
  });
});

describe("nome da tela pelo endereço", () => {
  it("todo item do menu tem o próprio nome", () => {
    for (const item of flatten(NAV)) expect(rotuloDaTela(item.to), item.to).toBe(item.label);
  });

  it("nenhuma tela do painel, no menu ou fora dele, se chama só Painel", () => {
    const pasta = join(process.cwd(), "src/routes/_authenticated/admin");
    const rotas = (readdirSync(pasta, { recursive: true }) as string[])
      .filter((arquivo) => arquivo.endsWith(".tsx"))
      .map(
        (arquivo) =>
          readFileSync(join(pasta, arquivo), "utf8").match(
            /createFileRoute\(\s*"\/_authenticated(\/admin[^"]*)"/,
          )?.[1],
      )
      // o próprio layout não é uma tela
      .filter((rota): rota is string => Boolean(rota) && rota !== "/admin");
    expect(rotas.length).toBeGreaterThan(40);
    for (const rota of rotas) expect(rotuloDaTela(rota), rota).not.toBe("Painel");
  });

  it("o mais específico vence, o dinâmico herda e o desconhecido é Painel", () => {
    expect(rotuloDaTela("/admin/")).toBe("Visão geral");
    expect(rotuloDaTela("/admin/financeiro/cartoes")).toBe("Cartões / Pagamentos");
    expect(rotuloDaTela("/admin/clientes/abc")).toBe("Clientes");
    expect(rotuloDaTela("/admin/nada")).toBe("Painel");
    expect(rotuloDaTela("/admin/checkin-qr/abc")).toBe("Check-in por QR");
    expect(rotuloDaTela("/admin/checkin-qr")).toBe("Painel");
  });
});
