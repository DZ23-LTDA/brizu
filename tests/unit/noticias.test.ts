/** Notícias para o cliente (item 1.211): o que entra, em que ordem, e de quais estabelecimentos. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return m.sb;
  },
}));

import { noticiasDoCliente } from "@/lib/cliente/noticias-do-cliente";
import { lerNoticias } from "@/lib/loja/noticias";

const dias = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const noticia = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  shop_id: "loja-1",
  title: `Título ${id}`,
  body: null,
  image_url: null,
  active: true,
  published_at: null,
  expires_at: null,
  ...extra,
});
const ids = (l: { id: string }[]) => l.map((n) => n.id);

function montar(noticias: Record<string, unknown>[], publicada = true) {
  m.sb = makeSupabaseMock({
    shop_news: noticias,
    client_booked_shops: [{ id: "loja-1" }, { id: "loja-oculta" }],
    barber_catalog_profiles_scoped: [
      {
        shop_id: "loja-1",
        name: "Estúdio de Prova",
        slug: "estudio-de-prova",
        published: publicada,
      },
    ],
  });
}

describe("notícias do estabelecimento", () => {
  beforeEach(() => montar([]));

  it("só as ativas e dentro da validade", async () => {
    montar([
      noticia("vale"),
      noticia("desligada", { active: false }),
      noticia("agendada", { published_at: dias(1) }),
      noticia("vencida", { expires_at: dias(-1) }),
      noticia("de-outra", { shop_id: "loja-2" }),
    ]);
    expect(ids(await lerNoticias(m.sb as never, ["loja-1"]))).toEqual(["vale"]);
  });

  it("sem data na frente, depois da mais nova para a mais antiga, no máximo seis", async () => {
    montar([
      noticia("antiga", { published_at: dias(-9) }),
      noticia("sem-data"),
      noticia("nova", { published_at: dias(-1) }),
      ...[2, 3, 4, 5].map((n) => noticia(`n${n}`, { published_at: dias(-n) })),
    ]);
    expect(ids(await lerNoticias(m.sb as never, ["loja-1"]))).toEqual([
      "sem-data",
      "nova",
      "n2",
      "n3",
      "n4",
      "n5",
    ]);
  });

  it("no aplicativo, estabelecimento sem perfil publicado não aparece", async () => {
    montar([noticia("vale"), noticia("escondida", { shop_id: "loja-oculta" })]);
    expect(await noticiasDoCliente()).toEqual([
      expect.objectContaining({
        id: "vale",
        loja: { nome: "Estúdio de Prova", slug: "estudio-de-prova" },
      }),
    ]);
    montar([noticia("vale")], false);
    expect(await noticiasDoCliente()).toEqual([]);
  });

  it("falha de leitura é erro, não lista vazia", async () => {
    m.sb = makeSupabaseMock(
      { client_booked_shops: [{ id: "loja-1" }] },
      { erros: { "barber_catalog_profiles_scoped.select": { message: "caiu" } } },
    );
    await expect(noticiasDoCliente()).rejects.toThrow();
  });
});
