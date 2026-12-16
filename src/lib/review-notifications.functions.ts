import { lerAmbiente } from "@/lib/config/ambiente.server";
import { respostaDaAvaliacao } from "@/lib/mensagens-whatsapp";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { mascararTelefone, paraEnvioWhatsApp, semTelefone } from "@/lib/phone";

/**
 * Escapa entidades HTML para prevenir XSS em templates de e-mail.
 * Cobre todos os campos dinâmicos injetados no HTML enviado.
 */
function escapeHtml(input: unknown): string {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

type LogRow = {
  review_id: string;
  shop_id: string;
  channel: "whatsapp" | "email";
  status: "sent" | "skipped" | "failed";
  reason?: string | null;
  recipient?: string | null;
  payload?: Record<string, unknown> | null;
};

export const notifyReviewReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { reviewId: string }) => z.object({ reviewId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1) Autorização: usa o client autenticado (RLS) para garantir que o caller
    //    consegue ler a review (ou seja, é membro da loja). Em seguida, valida
    //    via RPC `is_shop_owner` que ele é owner — só owner pode disparar reply.
    const { data: reviewAuth, error: authErr } = await supabase
      .from("shop_reviews")
      .select("id, shop_id")
      .eq("id", data.reviewId)
      .maybeSingle();
    if (authErr || !reviewAuth) {
      throw new Error("Forbidden: review not accessible");
    }

    const { data: isOwner, error: ownerErr } = await supabase.rpc("is_shop_owner", {
      _shop_id: reviewAuth.shop_id,
      _user_id: userId,
    });
    if (ownerErr || isOwner !== true) {
      throw new Error("Forbidden: only shop owner can send review reply");
    }

    // 2) A partir daqui, eleva para supabaseAdmin apenas para ler dados
    //    necessários (auth.admin.getUserById, profiles.phone) e gravar logs.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: review, error } = await supabaseAdmin
      .from("shop_reviews")
      .select("id, user_id, author_name, owner_reply, shop_id, shops(name)")
      .eq("id", data.reviewId)
      .single();
    if (error || !review) throw new Error("review not found");
    if (review.shop_id !== reviewAuth.shop_id) {
      // Defesa em profundidade: payload do client não deve mudar o shop alvo.
      throw new Error("Forbidden: shop mismatch");
    }
    if (!review.owner_reply) return { skipped: "no_reply" };

    const shopName =
      (review as unknown as { shops: { name: string } | null }).shops?.name ?? "a empresa";
    const authorName = review.author_name ?? "cliente";
    const ownerReply = review.owner_reply;

    // WhatsApp é texto puro — não precisa de escape HTML, mas mantemos sem injeção.
    const text = respostaDaAvaliacao({ nome: authorName, loja: shopName, resposta: ownerReply });

    const logs: LogRow[] = [];

    // --- WhatsApp ---
    // só número brasileiro válido, com o 55; fora do padrão é pulado e o
    // registro diz o motivo, sem o número (decisão do orquestrador, 2026-12-02)
    let phone: string | null = null;
    let temTelefone = false;
    if (review.user_id) {
      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("phone")
        .eq("id", review.user_id)
        .maybeSingle();
      temTelefone = Boolean(profile?.phone);
      phone = profile?.phone ? paraEnvioWhatsApp(profile.phone) : null;
    }
    if (!phone) {
      logs.push({
        review_id: review.id,
        shop_id: review.shop_id,
        channel: "whatsapp",
        status: "skipped",
        reason: temTelefone ? "invalid_phone" : "no_phone",
      });
    } else {
      try {
        const hub = await import("./whatsapp-hub.server");
        const result = await hub.sendText({
          to: phone,
          text,
          shopId: review.shop_id,
          externalId: `review-reply:${review.id}`,
        });
        // o registro (que os membros da loja leem) nunca leva o número inteiro:
        // destinatário mascarado (decisão do orquestrador, 2026-12-02); da
        // resposta do provedor, que pode trazer o número (remoteJid), não vai
        // para o registro: só que ela foi aceita
        logs.push({
          review_id: review.id,
          shop_id: review.shop_id,
          channel: "whatsapp",
          status: "sent",
          recipient: mascararTelefone(phone),
          payload: { aceito: result != null },
        });
      } catch (e) {
        logs.push({
          review_id: review.id,
          shop_id: review.shop_id,
          channel: "whatsapp",
          status: "failed",
          recipient: mascararTelefone(phone),
          reason: semTelefone(e instanceof Error ? e.message : "unknown", phone),
        });
      }
    }

    // --- Email (best-effort via Lovable Emails, if configured) ---
    let email: string | null = null;
    if (review.user_id) {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(review.user_id);
      email = u?.user?.email ?? null;
    }
    if (!email) {
      logs.push({
        review_id: review.id,
        shop_id: review.shop_id,
        channel: "email",
        status: "skipped",
        reason: "no_email",
      });
    } else {
      try {
        // Escape de TODO conteúdo dinâmico injetado no HTML — previne XSS via
        // author_name, shopName ou owner_reply contendo tags maliciosas.
        const safeShop = escapeHtml(shopName);
        const safeAuthor = escapeHtml(authorName);
        const safeReply = escapeHtml(ownerReply);
        const html = `<p>Olá ${safeAuthor},</p><p>${safeShop} respondeu sua avaliação:</p><blockquote style="border-left:3px solid #ddd;padding-left:12px;color:#555">${safeReply}</blockquote>`;
        const subject = `${shopName} respondeu sua avaliação`;

        const res = await fetch(
          `${lerAmbiente("SUPABASE_URL")}/functions/v1/send-transactional-email`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY")}`,
            },
            body: JSON.stringify({ to: email, subject, html }),
          },
        );
        if (res.ok) {
          logs.push({
            review_id: review.id,
            shop_id: review.shop_id,
            channel: "email",
            status: "sent",
            recipient: email,
          });
        } else {
          logs.push({
            review_id: review.id,
            shop_id: review.shop_id,
            channel: "email",
            status: "skipped",
            recipient: email,
            reason: `email_unavailable_${res.status}`,
          });
        }
      } catch {
        logs.push({
          review_id: review.id,
          shop_id: review.shop_id,
          channel: "email",
          status: "skipped",
          recipient: email,
          reason: "email_not_configured",
        });
      }
    }

    await supabaseAdmin.from("review_notifications").insert(logs as never);

    return {
      whatsapp: logs.find((l) => l.channel === "whatsapp")?.status,
      email: logs.find((l) => l.channel === "email")?.status,
    };
  });
