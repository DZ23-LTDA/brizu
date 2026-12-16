import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";

afterEach(() => {
  cleanup();
});

/**
 * ESPERA DOS `findBy*` / `waitFor`: 1 s (padrão) → 5 s.
 *
 * Medido em 2026-11-23 no Docker com Node 22: `simple-crud-persistence` passa
 * sozinho (3 de 3) e o projeto `dom` inteiro passa (31 de 31), mas falha quando
 * os 303 arquivos rodam juntos — a tela demora mais de 1 s para renderizar com a
 * máquina carregada. O que o teste confere não muda; só o tempo máximo de espera.
 * Teste que espera algo que nunca aparece continua falhando (em 5 s).
 */
configure({ asyncUtilTimeout: 5000 });

/**
 * ARMAZENAMENTO DO JSDOM, também no Node 25 ou mais novo.
 *
 * Desde o Node 25 há um `localStorage` e um `Storage` do próprio Node no global, e o
 * vitest não põe os do jsdom por cima: `localStorage` chegava indefinido e
 * `vi.spyOn(Storage.prototype, …)` espiava uma classe que ninguém usava. No Node 22
 * (o do CI) os três já são os do jsdom e este bloco não muda nada.
 */
const doJsdom = (globalThis as { jsdom?: { window: Window & typeof globalThis } }).jsdom?.window;
if (doJsdom) {
  for (const nome of ["Storage", "localStorage", "sessionStorage"] as const) {
    Object.defineProperty(globalThis, nome, {
      value: doJsdom[nome],
      configurable: true,
      writable: true,
    });
  }
} else if (typeof window !== "undefined") {
  // há tela mas não há o jsdom do vitest: falha aqui, com o motivo, e não em 40 testes
  throw new Error("vitest.dom.setup: globalThis.jsdom não existe; o armazenamento ficaria errado");
}
