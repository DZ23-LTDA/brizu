import { useEffect, useState, useCallback } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  enablePush,
  disablePush,
  isPushSupported,
  getPermission,
  getCurrentEndpoint,
} from "@/lib/push-client";
import { platform } from "@/lib/secure-storage";

interface Props {
  shopId?: string;
  variant?: "default" | "ghost" | "outline" | "secondary";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
}

export function EnablePushButton({ shopId, variant = "outline", size = "sm", className }: Props) {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [loading, setLoading] = useState(false);
  // No app nativo o push não passa por service worker: vai por FCM/APNs. Sem
  // este ramo, `isPushSupported()` era falso dentro da WebView e o botão
  // simplesmente NÃO APARECIA — quem instalasse o aplicativo não tinha como
  // ativar notificação nenhuma.
  const [nativo, setNativo] = useState(false);

  const refresh = useCallback(async () => {
    const p = await platform();
    const ehNativo = p !== "web";
    setNativo(ehNativo);

    if (ehNativo) {
      setSupported(true);
      setPermission("default");
      return;
    }

    setSupported(isPushSupported());
    setPermission(getPermission());
    if (isPushSupported()) {
      const ep = await getCurrentEndpoint();
      setEnabled(Boolean(ep));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!supported) return null;

  const onClick = async () => {
    setLoading(true);
    try {
      if (nativo) {
        // O registro nativo exige a loja (device_tokens.tenant_id é NOT NULL e a
        // policy da migration 236 confere o vínculo) e o token da sessão.
        if (!shopId) {
          toast.error("Selecione um estabelecimento antes de ativar as notificações.");
          return;
        }
        const { supabase } = await import("@/integrations/supabase/client");
        const { data } = await supabase.auth.getSession();
        const accessToken = data.session?.access_token;
        if (!accessToken) {
          toast.error("Entre na sua conta para ativar as notificações.");
          return;
        }
        const { registrarPushNativo } = await import("@/lib/mobile/native-push");
        const r = await registrarPushNativo(shopId, accessToken);
        if (r.ok) {
          setEnabled(true);
          toast.success("Notificações ativadas neste aparelho");
        } else if (r.motivo === "permissao_negada") {
          toast.error("Permissão negada. Habilite nas configurações do aparelho.");
        } else if (r.motivo === "falha_no_servidor") {
          toast.error("Não foi possível registrar este aparelho. Tente de novo.");
        } else {
          toast.error("Não foi possível obter o registro de notificação do aparelho.");
        }
        return;
      }

      if (enabled) {
        await disablePush();
        toast.success("Notificações desativadas");
      } else {
        const res = await enablePush(shopId);
        if (res.ok) {
          toast.success("Notificações ativadas neste dispositivo");
        } else if (res.error === "denied") {
          toast.error("Permissão negada. Habilite nas configurações do navegador.");
        } else if (res.error === "unsupported") {
          toast.error("Este navegador não suporta notificações push.");
        } else if (res.error === "no_sw") {
          toast.error("Service worker indisponível. Tente recarregar a página.");
        } else {
          toast.error("Falha ao ativar notificações.");
        }
      }
      await refresh();
    } finally {
      setLoading(false);
    }
  };

  const Icon = enabled ? BellRing : permission === "denied" ? BellOff : Bell;
  const label = enabled ? "Notificações ativas" : "Ativar notificações";

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={onClick}
      disabled={loading || permission === "denied"}
      className={className}
      aria-label={label}
      title={permission === "denied" ? "Permissão bloqueada no navegador" : label}
    >
      <Icon className="h-4 w-4" />
      {size !== "icon" && <span className="ml-2 hidden sm:inline">{label}</span>}
    </Button>
  );
}
