/**
 * URL pública da foto própria do profissional (bucket público
 * fotos-profissionais). O banco entrega `foto_propria` como
 * "<id da ficha>/<nome aleatório>.webp" (migração 20261124002010); aqui só se
 * aceita exatamente esse formato, para um valor estranho nunca virar URL. O
 * nome muda a cada envio, então não precisa de versão contra cache.
 *
 * Monta a URL sem o cliente do Supabase: a vitrine pública (/<slug>) usa esta
 * função, e importar o cliente puxava os ~200 KB dele para o carregamento
 * inicial da página, disputando a banda com a foto do LCP. O formato é o mesmo
 * de `storage.from(balde).getPublicUrl(caminho)` do supabase-js (o teste
 * foto-de-perfil-url compara os dois).
 */
import { lerAmbientePublico } from "@/lib/config/publico";
import { BUCKET_DA_FOTO, CAMINHO_OPACO } from "@/lib/conta/foto-de-perfil";

/** Raiz do Storage ("<url do Supabase>/storage/v1"), como o supabase-js monta. */
export function raizDoStorage(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL || lerAmbientePublico("SUPABASE_URL");
  if (!url) return null;
  try {
    return new URL("storage/v1", url.endsWith("/") ? url : `${url}/`).href;
  } catch {
    return null;
  }
}

export function urlDaFotoPropria(fotoPropria: unknown): string | null {
  if (typeof fotoPropria !== "string" || !CAMINHO_OPACO.test(fotoPropria)) return null;
  const raiz = raizDoStorage();
  if (!raiz) return null;
  return encodeURI(`${raiz}/object/public/${BUCKET_DA_FOTO.profissional}/${fotoPropria}`);
}
