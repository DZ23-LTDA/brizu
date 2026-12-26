import { afterEach, describe, expect, it, vi } from "vitest";
import { sendMetaText } from "@/lib/atendimento/meta-whatsapp.server";

const envio = { phoneNumberId: "p1", accessToken: "t", to: "5511900000000", text: "Oi" };
const resposta = (status: number) =>
  vi.fn(
    async () => new Response(JSON.stringify({ error: { message: `http ${status}` } }), { status }),
  );

afterEach(() => vi.unstubAllGlobals());

describe("desfecho do envio da Meta", () => {
  it.each([
    [400, false, false],
    [401, false, false],
    [408, true, false],
    [429, false, true],
    [500, true, false],
    [503, true, false],
  ])("HTTP %i: incerto=%s, limite=%s", async (status, incerto, limite) => {
    vi.stubGlobal("fetch", resposta(status));
    const r = await sendMetaText(envio);
    expect(r).toMatchObject({ sent: false, incerto, limite });
  });

  it("5xx com código de recusa continua incerto: nem limite nem recusa", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 131047 } }), { status: 500 })),
    );
    const r = await sendMetaText(envio);
    expect(r).toMatchObject({ sent: false, incerto: true });
    expect([r.limite, r.recusa]).toEqual([false, undefined]);
  });

  it("rede caiu: incerto", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect(await sendMetaText(envio)).toMatchObject({ sent: false, incerto: true });
  });
});
