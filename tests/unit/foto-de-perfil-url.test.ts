// A URL da foto própria é montada sem o cliente do Supabase (para a vitrine
// pública não carregar o cliente); ela tem de sair igual à do supabase-js.
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUCKET_DA_FOTO } from "@/lib/conta/foto-de-perfil";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";

const CAMINHO = "5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("urlDaFotoPropria", () => {
  it.each(["http://localhost:8100", "https://abcdefgh.supabase.co/", "https://brizu.test/sb"])(
    "igual à do supabase-js com a URL %s",
    (url) => {
      vi.stubEnv("VITE_SUPABASE_URL", url);
      const esperado = createClient(url, "chave-publica-de-teste")
        .storage.from(BUCKET_DA_FOTO.profissional)
        .getPublicUrl(CAMINHO).data.publicUrl;
      expect(urlDaFotoPropria(CAMINHO)).toBe(esperado);
    },
  );

  it.each([null, 42, "", "../segredo.webp", `/${CAMINHO}`, `${CAMINHO}?x=1`])(
    "recusa o valor %s",
    (valor) => {
      vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:8100");
      expect(urlDaFotoPropria(valor)).toBeNull();
    },
  );

  it("sem a URL do Supabase no ambiente, não inventa endereço", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_URL", "");
    expect(urlDaFotoPropria(CAMINHO)).toBeNull();
  });
});
