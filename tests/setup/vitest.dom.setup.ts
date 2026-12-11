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
 * O VITEST 4 NÃO TRANSPORTA `localStorage` DO JSDOM.
 *
 * Medido, não presumido:
 *
 *   new JSDOM(..., { url }).window.localStorage .... object   ✅ (jsdom 30.0.1 puro)
 *   dentro do vitest 4.1.11 · globalThis.sessionStorage ... object   ✅
 *   dentro do vitest 4.1.11 · globalThis.localStorage ...... undefined  ✗
 *   dentro do vitest 4.1.11 · globalThis.window ............ object   ✅
 *
 * o teste `use-contexts-vertical-boundary` morria no `beforeEach`, em
 * `localStorage.clear()`, antes de exercitar qualquer coisa:
 *
 *   TypeError: Cannot read properties of undefined (reading 'clear')
 *
 * o mesmo defeito derrubava ** 44 testes ** no repositório do Beleza — mesma
 * versão de vitest, mesma causa. lá a correção foi feita no #69; aqui é o mesmo
 * shim, no setup que o projeto `dom` já usava.
 *
 * instala só o que falta: se o vitest passar a transportar a storage verdadeira,
 * este bloco vira no-op.
 */
class StorageShim implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  key(index: number) {
    return Array.from(this.data.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(String(key), String(value));
  }
}

for (const name of ["localStorage", "sessionStorage"] as const) {
  const atual = (globalThis as Record<string, unknown>)[name];
  if (atual !== undefined && atual !== null) continue;
  const doWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window?.[name];
  const valor = doWindow ?? new StorageShim();
  Object.defineProperty(globalThis, name, { value: valor, configurable: true, writable: true });
  const win = (globalThis as unknown as { window?: Record<string, unknown> }).window;
  if (win && win[name] === undefined) {
    Object.defineProperty(win, name, { value: valor, configurable: true, writable: true });
  }
}
