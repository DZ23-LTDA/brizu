import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvisoSemConexao } from "@/components/pwa/AvisoSemConexao";
import {
  aplicarCorDaBarra,
  COR_DA_BARRA,
  MEDIA_DA_BARRA,
  MEDIA_DESLIGADA,
} from "@/lib/comum/tema-cor";

/*
 * PWA sem rede: a faixa só aparece com o aparelho offline, avisa quando a
 * conexão volta e some sozinha; a região de status existe sempre (leitor de tela
 * só anuncia o que entra numa região que já estava na página).
 */
function mudarConexao(online: boolean) {
  Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
  act(() => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

describe("AvisoSemConexao", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("começa vazio, com a região de status já na página", () => {
    render(<AvisoSemConexao />);
    const regiao = screen.getByRole("status");
    expect(regiao).toBeEmptyDOMElement();
  });

  it("marca data-pronto só no navegador, depois de montar e escutar a conexão", () => {
    // o HTML do servidor não traz o sinal: quem espera por ele sabe que a página hidratou
    expect(renderToString(<AvisoSemConexao />)).not.toContain("data-pronto");
    render(<AvisoSemConexao />);
    const regiao = screen.getByRole("status");
    expect(regiao).toHaveAttribute("data-pronto", "sim");
    // e já escuta: o evento offline logo depois do sinal mostra o aviso
    mudarConexao(false);
    expect(regiao).toHaveTextContent("Você está sem conexão");
  });

  it("mostra o aviso offline, e depois 'A conexão voltou' por alguns segundos", () => {
    render(<AvisoSemConexao />);
    mudarConexao(false);
    expect(screen.getByRole("status")).toHaveTextContent("Você está sem conexão");

    mudarConexao(true);
    expect(screen.getByRole("status")).toHaveTextContent("A conexão voltou.");

    act(() => {
      vi.advanceTimersByTime(4100);
    });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("abre já offline quando o aparelho começou sem conexão", () => {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(<AvisoSemConexao />);
    expect(screen.getByRole("status")).toHaveTextContent("Você está sem conexão");
  });
});

describe("cor da barra do sistema", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
  });

  it("cria a marca theme-color quando a página ainda não tem", () => {
    aplicarCorDaBarra("light");
    const marcas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    expect(marcas).toHaveLength(1);
    expect(marcas[0]!.content).toBe(COR_DA_BARRA.light);
  });

  it("na marca criada, troca de tema sem duplicar", () => {
    aplicarCorDaBarra("dark");
    aplicarCorDaBarra("light");
    aplicarCorDaBarra("dark");
    const marcas = Array.from(
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    );
    const valendo = marcas.filter((m) => !m.hasAttribute("media"));
    expect(valendo.map((m) => m.content)).toEqual([COR_DA_BARRA.dark]);
    expect(new Set(marcas.map((m) => m.content)).size).toBe(marcas.length);
  });

  it("com as duas marcas do servidor, o tema vence pelo media e a cor nunca muda", () => {
    document.head.innerHTML = `
      <meta name="theme-color" content="${COR_DA_BARRA.light}" media="${MEDIA_DA_BARRA.light}">
      <meta name="theme-color" content="${COR_DA_BARRA.dark}" media="${MEDIA_DA_BARRA.dark}">`;
    const marcas = () =>
      Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')).map(
        (m) => [m.content, m.getAttribute("media")],
      );
    aplicarCorDaBarra("light");
    expect(marcas()).toEqual([
      [COR_DA_BARRA.light, null],
      [COR_DA_BARRA.dark, MEDIA_DESLIGADA],
    ]);
    aplicarCorDaBarra("dark");
    expect(marcas()).toEqual([
      [COR_DA_BARRA.light, MEDIA_DESLIGADA],
      [COR_DA_BARRA.dark, null],
    ]);
  });
});
