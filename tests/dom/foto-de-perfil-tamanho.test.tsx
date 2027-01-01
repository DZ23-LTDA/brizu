// @vitest-environment jsdom
// Envio da foto: o navegador reduz a qualidade até caber; se não couber, avisa e
// não envia. O codificador do canvas é simulado.
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enviar = vi.fn(async (_arg: { data: { webpBase64: string } }) => ({}));
const toast = { error: vi.fn(), success: vi.fn() };
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => enviar,
}));
vi.mock("@/lib/conta/foto-de-perfil.functions", () => ({
  enviarFotoDePerfil: {},
  removerFotoDePerfil: {},
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
  };
  return { supabase: { from: () => consulta } };
});

const { FotoDePerfil } = await import("@/components/perfil/foto-de-perfil");

const qualidades: number[] = [];
let tamanhoPara: (q: number) => number;

/** WebP VP8L sintético de 512×512 com `total` bytes (par). */
function webp(total: number) {
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  const texto = (s: string, i: number) =>
    b.set(
      [...s].map((c) => c.charCodeAt(0)),
      i,
    );
  texto("RIFF", 0);
  v.setUint32(4, total - 8, true);
  texto("WEBPVP8L", 8);
  v.setUint32(16, total - 20, true);
  b[20] = 0x2f;
  v.setUint32(21, 511 | (511 << 14), true);
  return b;
}

beforeEach(() => {
  qualidades.length = 0;
  vi.stubGlobal("createImageBitmap", async () => ({ width: 800, height: 600, close: () => {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: () => {},
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((ok, _tipo, q) => {
    qualidades.push(q as number);
    const bytes = webp(tamanhoPara(q as number));
    ok({ type: "image/webp", arrayBuffer: async () => bytes.buffer } as Blob);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  enviar.mockClear();
  toast.error.mockClear();
});

const escolher = () => {
  const { container } = render(<FotoDePerfil tipo="profissional" userId="u1" nome="Ana" />);
  const arquivo = new File([new Uint8Array(10)], "f.jpg", { type: "image/jpeg" });
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [arquivo] },
  });
};

describe("foto de perfil com até 100 KB", () => {
  it("baixa a qualidade até 50 KB e envia o resultado", async () => {
    tamanhoPara = (q) => (q > 0.7 ? 80_000 : 40_000);
    escolher();
    await waitFor(() => expect(enviar).toHaveBeenCalled());
    expect(qualidades).toEqual([0.85, 0.75, 0.65]);
    expect(atob(enviar.mock.calls[0]![0].data.webpBase64)).toHaveLength(40_000);
  });

  it("detalhada demais: avisa e não envia", async () => {
    tamanhoPara = () => 150_000;
    escolher();
    await waitFor(() => expect(toast.error).toHaveBeenCalled(), { timeout: 20_000 });
    expect(toast.error.mock.calls[0]).toEqual(["Essa foto tem detalhes demais; tente outra."]);
    expect(qualidades).toEqual([0.85, 0.75, 0.65, 0.55]);
    expect(enviar).not.toHaveBeenCalled();
  });
});
