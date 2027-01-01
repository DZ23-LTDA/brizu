import { useEffect, useState, useCallback, useRef } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  enablePush,
  disablePush,
  pushDisponivel,
  pushNativoDisponivel,
  getPermission,
  inscricaoComChaveAtual,
} from "@/lib/infra/push-client";
import { useAuth } from "@/hooks/use-auth";
import { COMO_CONFIRMAR } from "@/lib/conta/pedido-do-numero";
import { platform } from "@/lib/mobile/plataforma";
import { logger } from "@/lib/infra/logger";

interface Props {
  shopId?: string;
  variant?: "default" | "ghost" | "outline" | "secondary";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
  /** mostra o texto do botão também no celular (na conta do cliente ele é o único rótulo) */
  rotuloSempre?: boolean;
  /** chamado quando um clique termina (quem mostra o motivo de não funcionar confere de novo) */
  aoTerminar?: () => void;
}

/** O botão nunca fica girando para sempre: passado o prazo, mostra erro. */
const PRAZO_DO_CLIQUE_MS = 30_000;

function comPrazo<T>(operacao: Promise<T>, aoEsgotar: T): Promise<T> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<T>((resolver) => {
    relogio = setTimeout(() => resolver(aoEsgotar), PRAZO_DO_CLIQUE_MS);
  });
  return Promise.race([operacao, prazo]).finally(() => clearTimeout(relogio));
}

export function EnablePushButton({
  shopId,
  variant = "outline",
  size = "sm",
  className,
  rotuloSempre = false,
  aoTerminar,
}: Props) {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [loading, setLoading] = useState(false);
  // No app nativo o push não passa por service worker: vai por FCM/APNs. Sem
  // este ramo, `isPushSupported()` era falso dentro da WebView e o botão
  // simplesmente NÃO APARECIA — quem instalasse o aplicativo não tinha como
  // ativar notificação nenhuma.
  const [nativo, setNativo] = useState(false);
  // o componente ainda está na tela? nenhum estado é mudado depois de sair
  const vivo = useRef(true);
  /** Operação do clique ainda em voo (mesmo depois do prazo de 30 s). */
  const emAndamento = useRef<Promise<void> | null>(null);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);
  const { user } = useAuth();
  const usuarioId = user?.id ?? null;

  const conferir = useCallback(async () => {
    const p = await platform();
    if (!vivo.current) return;
    const ehNativo = p !== "web";
    setNativo(ehNativo);

    if (ehNativo) {
      const { pushNativoRegistrado, concluirRemocoesNativasPendentes } =
        await import("@/lib/mobile/native-push");
      // desativações que ficaram de um logout sem rede: concluídas com esta sessão
      if (usuarioId) {
        const { supabase } = await import("@/integrations/supabase/client");
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          void concluirRemocoesNativasPendentes(data.session.access_token, usuarioId).catch(
            () => undefined,
          );
        }
      }
      // o botão só aparece quando o SERVIDOR aceita o push nativo (gravação do
      // token e envio FCM/APNs): não anuncia avisos que nunca chegariam
      const disponivel = await pushNativoDisponivel();
      if (!vivo.current) return;
      setSupported(disponivel);
      if (!disponivel) return;
      setPermission("default");
      // já registrado nesta execução do app: mostra ativo (o clique só explica
      // como desligar). Ao reabrir o app, ativar de novo regrava o mesmo token
      setEnabled(pushNativoRegistrado(shopId, usuarioId));
      return;
    }

    // só aparece quando funciona de verdade: Push API, service worker registrado
    // e servidor com VAPID configurado (experiência de app, sem botão que falha)
    const disponivel = await pushDisponivel();
    if (!vivo.current) return;
    // servidor sem resposta (rede): mantém o que já estava na tela e confere
    // de novo no próximo foco
    if (disponivel === null) return;
    setSupported(disponivel);
    setPermission(getPermission());
    if (disponivel) {
      // ativo só com inscrição feita com a chave ATUAL do servidor
      const comChaveAtual = await inscricaoComChaveAtual(usuarioId);
      // sem resposta do servidor: mantém o que já estava na tela
      if (vivo.current && comChaveAtual !== null) setEnabled(comChaveAtual);
    }
  }, [usuarioId, shopId]);

  // nenhuma falha da conferência escapa sem registro; a tela mantém o que
  // mostrava (sem botão até a primeira conferência dar certo) e confere de novo
  // no próximo foco
  const refresh = useCallback(async () => {
    try {
      await conferir();
    } catch (err) {
      logger.warn("[push] não foi possível conferir as notificações", err);
    }
  }, [conferir]);

  useEffect(() => {
    let montado = true;
    const conferirSeMontado = () => {
      if (montado) void refresh();
    };
    void refresh();
    // falha passageira não esconde o botão para sempre: confere de novo quando
    // a pessoa volta para a aba e quando o service worker fica pronto
    window.addEventListener("focus", conferirSeMontado);
    // no celular, voltar de outro app dispara visibilitychange (focus nem sempre)
    const aoFicarVisivel = () => {
      if (document.visibilityState === "visible") conferirSeMontado();
    };
    document.addEventListener("visibilitychange", aoFicarVisivel);
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.ready.then(conferirSeMontado).catch(() => undefined);
    }
    return () => {
      montado = false;
      window.removeEventListener("focus", conferirSeMontado);
      document.removeEventListener("visibilitychange", aoFicarVisivel);
    };
    // confere de novo quando o login muda (sessão restaurada depois da montagem)
  }, [refresh]);

  if (!supported) return null;

  // o clique inteiro (nativo, web e a conferência final)
  const alternar = async () => {
    {
      if (nativo && enabled) {
        // o app nativo não tem desativação pelo Brizu: quem desliga é o sistema
        toast.info("Para desativar as notificações, use os ajustes do aparelho.");
        return;
      }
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
        const usuarioDaSessao = data.session?.user.id;
        if (!usuarioDaSessao) {
          toast.error("Entre na sua conta para ativar as notificações.");
          return;
        }
        const r = await registrarPushNativo(shopId, accessToken, usuarioDaSessao);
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
        const r = await disablePush();
        if (r.ok && r.pendenteNoServidor) {
          toast.success(
            "Notificações desativadas neste aparelho. O servidor conclui a remoção sozinho.",
          );
        } else if (r.ok) {
          toast.success("Notificações desativadas");
        } else {
          toast.error("Não foi possível desativar neste aparelho. Tente de novo.");
        }
      } else {
        const res = await enablePush();
        if (res.ok) {
          toast.success("Notificações ativadas neste dispositivo");
        } else if (res.error === "denied") {
          toast.error("Permissão negada. Habilite nas configurações do navegador.");
        } else if (res.error === "unsupported") {
          toast.error("Este navegador não suporta notificações push.");
        } else if (res.error === "aparelho_a_confirmar") {
          toast.error(`Este aparelho ainda não foi confirmado. ${COMO_CONFIRMAR}`);
        } else if (res.error === "no_sw") {
          toast.error("Service worker indisponível. Tente recarregar a página.");
        } else if (res.error === "not_configured") {
          toast.error("As notificações ainda não estão disponíveis neste servidor.");
        } else {
          toast.error("Falha ao ativar notificações.");
        }
      }
      await refresh();
      aoTerminar?.();
    }
  };

  const onClick = async () => {
    // a operação anterior passou do prazo mas ainda não terminou: um segundo
    // clique não começa outra por cima (ativar e desativar se atropelariam)
    if (emAndamento.current) {
      toast.info("A ação anterior ainda está terminando. Aguarde um instante.");
      return;
    }
    const operacao = alternar();
    emAndamento.current = operacao;
    void operacao
      .catch(() => undefined)
      .finally(() => {
        if (emAndamento.current === operacao) emAndamento.current = null;
      });
    setLoading(true);
    try {
      // prazo para o CLIQUE INTEIRO; passou, o botão volta e avisa que ainda pode
      // concluir (a operação em andamento não é cancelada, então não diz "falhou")
      const desfecho = await comPrazo(
        operacao.then(() => "concluido" as const),
        "demorou" as const,
      );
      if (desfecho === "demorou") {
        // uma etapa que nunca termina (ex.: pedido de permissão pendurado) não
        // pode travar o botão para sempre: depois de mais 90 s ele volta a valer
        setTimeout(() => {
          if (emAndamento.current === operacao) emAndamento.current = null;
        }, 90_000);
        toast.info(
          "Está demorando mais que o normal. Confira o estado das notificações em instantes.",
        );
        void refresh();
      }
    } catch (err) {
      logger.error("[push] falha ao alternar as notificações", err);
      toast.error("Não foi possível alterar as notificações. Tente de novo.");
    } finally {
      if (vivo.current) setLoading(false);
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
      {size !== "icon" && (
        <span className={rotuloSempre ? "ml-2" : "ml-2 hidden sm:inline"}>{label}</span>
      )}
    </Button>
  );
}
