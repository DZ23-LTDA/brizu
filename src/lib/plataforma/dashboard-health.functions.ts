import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BackendAvailability } from "@/lib/contracts/backend-contract";

type HealthItem = {
  status: BackendAvailability;
  detail: string;
};

type ProviderRow = {
  enabled: boolean;
  last_status: string | null;
  provider: string;
};

export const getDashboardIntegrationHealth = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ shopId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: isMember, error: membershipError } = await supabaseAdmin.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (membershipError || isMember !== true) throw new Error("forbidden");

    const [shopResult, professionalsResult, paymentsResult] = await Promise.all([
      supabaseAdmin
        .from("shops")
        .select("whatsapp_instance_name, whatsapp_status")
        .eq("id", data.shopId)
        .single(),
      supabaseAdmin.from("professionals").select("id").eq("shop_id", data.shopId),
      supabaseAdmin
        .from("integration_providers")
        .select("enabled, last_status, provider")
        .eq("shop_id", data.shopId)
        .eq("kind", "payments"),
    ]);

    if (shopResult.error) throw shopResult.error;
    if (professionalsResult.error) throw professionalsResult.error;
    if (paymentsResult.error) throw paymentsResult.error;

    const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");
    const instance = instanciaDaLoja(data.shopId, shopResult.data.whatsapp_instance_name);
    let whatsapp: HealthItem;
    if (!instance) {
      whatsapp = { status: "NOT_CONFIGURED", detail: "Nenhuma instância configurada" };
    } else {
      try {
        const { getConnectionState } = await import("@/lib/atendimento/evolution.server");
        const providerState = await getConnectionState(instance);
        const state = providerState.instance?.state ?? providerState.state ?? "unknown";
        whatsapp =
          state === "open"
            ? { status: "CONNECTED", detail: "Evolution conectada" }
            : { status: "ACTION_REQUIRED", detail: `Evolution ${state}` };
      } catch {
        whatsapp = { status: "ERROR", detail: "Evolution indisponível" };
      }
    }

    const professionalIds = (professionalsResult.data ?? []).map((row) => row.id);
    let googleCalendar: HealthItem;
    if (professionalIds.length === 0) {
      googleCalendar = { status: "NOT_CONFIGURED", detail: "Nenhum profissional cadastrado" };
    } else {
      const { data: calendarRows, error: calendarError } = await supabaseAdmin
        .from("professional_calendar_tokens")
        .select("professional_id, state")
        .eq("provider", "google")
        .in("professional_id", professionalIds);
      if (calendarError) throw calendarError;
      const connected = (calendarRows ?? []).filter((row) =>
        ["CONNECTED", "SYNCING"].includes(row.state),
      ).length;
      const attention = (calendarRows ?? []).some((row) =>
        ["ERROR", "TOKEN_EXPIRED", "ATTENTION_REQUIRED"].includes(row.state),
      );
      if (attention) {
        googleCalendar = { status: "ACTION_REQUIRED", detail: "Autorização requer atenção" };
      } else if (connected === professionalIds.length) {
        googleCalendar = {
          status: "CONNECTED",
          detail: `${connected}/${professionalIds.length} profissionais conectados`,
        };
      } else if (connected > 0) {
        googleCalendar = {
          status: "DEGRADED",
          detail: `${connected}/${professionalIds.length} profissionais conectados`,
        };
      } else {
        googleCalendar = {
          status: "NOT_CONFIGURED",
          detail: `0/${professionalIds.length} profissionais conectados`,
        };
      }
    }

    const paymentRows = (paymentsResult.data ?? []) as ProviderRow[];
    const enabledPayment = paymentRows.find((row) => row.enabled);
    let payments: HealthItem;
    if (!enabledPayment) {
      payments = { status: "NOT_CONFIGURED", detail: "Nenhum provedor ativo" };
    } else if (enabledPayment.last_status === "error") {
      payments = { status: "ERROR", detail: `${enabledPayment.provider} com erro` };
    } else if (enabledPayment.last_status === "success") {
      payments = { status: "CONNECTED", detail: `${enabledPayment.provider} verificado` };
    } else {
      payments = {
        status: "ACTION_REQUIRED",
        detail: `${enabledPayment.provider} ainda não verificado`,
      };
    }

    return { whatsapp, googleCalendar, payments };
  });
