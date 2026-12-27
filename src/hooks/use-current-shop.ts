import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Shop } from "@/integrations/supabase/types-helpers";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

// Safe column list — explicitly excludes sensitive columns
// (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance, whatsapp_instance_name)
// revoked from `authenticated` at the column-grant level and only readable by
// owners/admins via the `get_shop_sensitive_settings` RPC.
const SHOP_SAFE_COLUMNS =
  "id, owner_id, name, slug, phone, plan, plan_status, logo_url, primary_color, address, " +
  "created_at, updated_at, cover_url, city, state, codigo_ibge, timezone, fuso_escolhido, fuso_confirmado_em, zip, instagram_url, facebook_url, " +
  "tiktok_url, website_url, business_hours, branding, public_domain, onboarding_completed_at, automations, " +
  "latitude, longitude, whatsapp_status, ai_auto_reply_enabled, ai_paused_until, ai_resume_minutes, " +
  "business_type, ai_voice_enabled, ai_voice_id, ai_voice_provider, ai_voice_mode, ai_voice_profile, " +
  "trial_ends_at, plan_cycle, marketplace_visible, marketplace_premium, marketplace_premium_until, " +
  "source, import_id, amenities, cashback_pct, payment_methods, source_platform, source_url, " +
  "claim_status, claimed_at, has_real_photos, photo_status, primary_image_type, whatsapp, " +
  "description, neighborhood, rating, bookings_enabled, ramos";

const EVENTO_RAMOS = "brizu:ramos-trocados";

/** Avisa as telas abertas que os ramos gravados mudaram. */
export function avisarRamosTrocados(shopId: string, ramos: string[]) {
  window.dispatchEvent(new CustomEvent(EVENTO_RAMOS, { detail: { shopId, ramos } }));
}

/**
 * Lê a loja `activeShopId` para a pessoa `userId`, conferindo o vínculo em
 * shop_members (sem vínculo: shop=null e erro explícito).
 *
 * Não adivinha mais loja nenhuma: SEM `activeShopId` devolve shop=null. O
 * fallback antigo ("a primeira loja de que a pessoa é membro") fazia quem tem
 * várias lojas ler e gravar na loja errada sem perceber. Quem precisa da loja
 * de uma tela usa `useActiveShop`, que resolve a loja do contexto ativo (ou a
 * ÚNICA possível) e só então chama este hook com o id.
 */
// activeShopId é obrigatório (pode ser null): um chamador esquecido quebra na compilação
// em vez de receber "sem loja" em silêncio
export function useCurrentShop(userId: string | null | undefined, activeShopId: string | null) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // sem pessoa ou sem loja escolhida: nenhuma loja (nunca "a primeira")
    if (!userId || !activeShopId) {
      setShop(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    // trocou o ramo em Ajustes: cada leitura desta loja acompanha, sem buscar nada de novo. A resposta que já vinha a
    // caminho traz o ramo antigo, e o trocado vale por cima dela
    let trocados: Partial<Pick<Shop, "ramos">> = {};
    const aoTrocar = (e: Event) => {
      const { shopId, ramos } = (e as CustomEvent<{ shopId: string; ramos: string[] }>).detail;
      if (shopId !== activeShopId) return;
      trocados = { ramos };
      setShop((s) => s && { ...s, ramos });
    };
    window.addEventListener(EVENTO_RAMOS, aoTrocar);
    setLoading(true);
    setError(null);
    (async () => {
      // loja escolhida: confere o vínculo e lê a loja
      const { data: membership, error: mErr } = await supabase
        .from("shop_members")
        .select("shop_id")
        .eq("user_id", userId)
        .eq("shop_id", activeShopId)
        .limit(1)
        .maybeSingle();
      if (cancelled) return;
      if (mErr) {
        setShop(null);
        setError(mensagemDeErroParaTela(mErr, "Não foi possível carregar o estabelecimento."));
        setLoading(false);
        return;
      }
      if (!membership) {
        setShop(null);
        setError("sem acesso a este estabelecimento");
        setLoading(false);
        return;
      }
      const { data: s, error: sErr } = await supabase
        .from("shops")
        .select(SHOP_SAFE_COLUMNS)
        .eq("id", activeShopId)
        .eq("business_type", MOTOR_DE_AGENDA)
        .maybeSingle();
      if (cancelled) return;
      setShop(s ? { ...(s as unknown as Shop), ...trocados } : null);
      setError(
        sErr ? mensagemDeErroParaTela(sErr, "Não foi possível carregar o estabelecimento.") : null,
      );
      setLoading(false);
    })();
    return () => {
      cancelled = true;
      window.removeEventListener(EVENTO_RAMOS, aoTrocar);
    };
  }, [userId, activeShopId]);

  return { shop, loading, error };
}
