/**
 * Send SMS Hook do Supabase Auth: POST /api/public/hooks/auth-sms.
 *
 * O Auth chama esta rota para mandar o código por SMS (troca de telefone,
 * login e confirmação). Assinatura, limites, número e envio ficam em
 * `@/lib/sms/hook-sms.server` (testado com dublê do provedor); a rota só
 * entrega o pedido. Ligar no painel do Supabase: Authentication → Hooks →
 * Send SMS → HTTPS, com esta URL e o segredo em SUPABASE_SEND_SMS_HOOK_SECRET
 * (roteiro de deploy).
 */
import { createFileRoute } from "@tanstack/react-router";
import { tratarHookSms } from "@/lib/sms/hook-sms.server";

export const Route = createFileRoute("/api/public/hooks/auth-sms")({
  server: {
    handlers: {
      POST: async ({ request }) => tratarHookSms(request),
    },
  },
});
