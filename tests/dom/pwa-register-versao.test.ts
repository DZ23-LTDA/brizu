import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PWA: a primeira tomada de controle do service worker é a instalação (sem
 * aviso); as seguintes são versão nova (aviso, sem recarregar sozinho). Parte
 * antiga do app que sumiu também mostra o aviso.
 */
type Ouvinte = () => void;

function prepararServiceWorker(controladorInicial: boolean) {
  const ouvintes: Record<string, Ouvinte[]> = {};
  const sw = {
    controller: controladorInicial ? {} : null,
    addEventListener: (nome: string, fn: Ouvinte) => {
      (ouvintes[nome] ??= []).push(fn);
    },
    register: vi.fn().mockResolvedValue({}),
    getRegistrations: vi.fn().mockResolvedValue([]),
  };
  Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
  return { disparar: (nome: string) => (ouvintes[nome] ?? []).forEach((f) => f()), sw };
}

describe("registro do service worker: aviso de versão nova", () => {
  const reload = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("PROD", true);
    vi.stubEnv("VITE_PWA_LOCAL", "1");
    vi.stubGlobal("location", { ...window.location, reload, hostname: "localhost" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    reload.mockReset();
  });

  it("primeira visita: a instalação não vira aviso; a troca seguinte vira", async () => {
    const { disparar, sw } = prepararServiceWorker(false);
    const mod = await import("@/lib/infra/pwa-register");
    const avisos = vi.fn();
    window.addEventListener(mod.EVENTO_NOVA_VERSAO, avisos);
    mod.registerPwa();
    expect(sw.register).toHaveBeenCalled(); // load já aconteceu no jsdom: registra na hora
    disparar("controllerchange"); // instalação
    expect(avisos).not.toHaveBeenCalled();
    expect(mod.haNovaVersao()).toBe(false);
    disparar("controllerchange"); // versão nova
    expect(avisos).toHaveBeenCalledOnce();
    expect(mod.haNovaVersao()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    window.removeEventListener(mod.EVENTO_NOVA_VERSAO, avisos);
  });

  it("aba já controlada: a primeira troca já é versão nova", async () => {
    const { disparar } = prepararServiceWorker(true);
    const mod = await import("@/lib/infra/pwa-register");
    mod.registerPwa();
    disparar("controllerchange");
    expect(mod.haNovaVersao()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it("parte antiga do app que sumiu (vite:preloadError) mostra o aviso", async () => {
    prepararServiceWorker(true);
    const mod = await import("@/lib/infra/pwa-register");
    mod.registerPwa();
    window.dispatchEvent(new Event("vite:preloadError"));
    expect(mod.haNovaVersao()).toBe(true);
  });
});
