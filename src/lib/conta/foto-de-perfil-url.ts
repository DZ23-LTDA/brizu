/**
 * URL pública da foto própria do profissional (bucket público
 * fotos-profissionais). O banco entrega `foto_propria` como
 * "<id da ficha>/<nome aleatório>.webp" (migração 20261124002010); aqui só se
 * aceita exatamente esse formato, para um valor estranho nunca virar URL. O
 * nome muda a cada envio, então não precisa de versão contra cache.
 */
import { supabase } from "@/integrations/supabase/client";
import { BUCKET_DA_FOTO, CAMINHO_OPACO } from "@/lib/conta/foto-de-perfil";

export function urlDaFotoPropria(fotoPropria: unknown): string | null {
  if (typeof fotoPropria !== "string" || !CAMINHO_OPACO.test(fotoPropria)) return null;
  const { data } = supabase.storage.from(BUCKET_DA_FOTO.profissional).getPublicUrl(fotoPropria);
  return data.publicUrl;
}
