import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  getMetaEmbeddedSignupConfig,
  finalizarMetaEmbeddedSignup,
} from "@/lib/atendimento/embedded-signup.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * Conectar o WhatsApp oficial (Meta Cloud API) em um clique, pelo Cadastro
 * Incorporado da Meta: a dona não copia token nenhum. O SDK da Meta abre o passo
 * a passo, devolve ao navegador um `code` de uso único e o phone_number_id /
 * waba_id; o servidor faz o resto (troca do code, inscrição, posse, gravação).
 *
 * Coexistência é o padrão: o número segue no WhatsApp Business do celular e
 * passa a receber também pelo Brizu. O formulário manual (colar token) continua
 * abaixo, como caminho avançado.
 */

type RespostaLoginFb = {
  authResponse?: { code?: string } | null;
  status?: string;
};

declare global {
  interface Window {
    FB?: {
      init: (params: { appId: string; cookie?: boolean; xfbml?: boolean; version: string }) => void;
      login: (
        callback: (resposta: RespostaLoginFb) => void,
        opcoes: Record<string, unknown>,
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

/** Origens de onde a Meta posta o evento do Cadastro Incorporado. */
const ORIGENS_META = new Set(["https://www.facebook.com", "https://web.facebook.com"]);
const ID_SCRIPT_FB = "facebook-jssdk";

interface MetaOficialConnectorProps {
  shopId: string;
  canManage: boolean;
}

export function MetaOficialConnector({ shopId, canManage }: MetaOficialConnectorProps) {
  const queryClient = useQueryClient();
  const getConfigFn = useServerFn(getMetaEmbeddedSignupConfig);
  const finalizarFn = useServerFn(finalizarMetaEmbeddedSignup);

  const config = useQuery({
    queryKey: ["meta-embedded-config", shopId],
    queryFn: () => getConfigFn({ data: { shopId } }),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const [sdkPronto, setSdkPronto] = useState(false);
  // o que o evento WA_EMBEDDED_SIGNUP trouxe (número e conta); combinado com o
  // code do FB.login na hora de finalizar. Em ref: não dispara render e o
  // listener sempre lê o último valor.
  const dadosDoFluxo = useRef<{ phoneNumberId?: string; wabaId?: string }>({});

  const dados = config.data;
  const configurado = dados?.configurado === true;
  const appId = dados?.appId ?? "";
  const versao = dados?.graphVersion ?? "v21.0";
  const configId = dados?.configId ?? "";

  // carrega o SDK da Meta uma vez, quando a config está disponível
  useEffect(() => {
    if (!configurado || !appId) return;
    let cancelado = false;

    const iniciar = () => {
      if (cancelado || !window.FB) return;
      window.FB.init({ appId, cookie: true, xfbml: false, version: versao });
      setSdkPronto(true);
    };

    if (window.FB) {
      iniciar();
      return;
    }
    window.fbAsyncInit = iniciar;
    if (!document.getElementById(ID_SCRIPT_FB)) {
      const script = document.createElement("script");
      script.id = ID_SCRIPT_FB;
      script.src = "https://connect.facebook.net/en_US/sdk.js";
      script.async = true;
      script.defer = true;
      script.crossOrigin = "anonymous";
      script.onerror = () => {
        if (!cancelado)
          toast.error("Não foi possível carregar o conector da Meta. Tente recarregar a página.");
      };
      document.body.appendChild(script);
    }
    return () => {
      cancelado = true;
    };
  }, [configurado, appId, versao]);

  // escuta o evento do Cadastro Incorporado (número e conta escolhidos na Meta)
  useEffect(() => {
    if (!configurado) return;
    const aoReceber = (evento: MessageEvent) => {
      if (!ORIGENS_META.has(evento.origin)) return;
      try {
        const corpo = typeof evento.data === "string" ? JSON.parse(evento.data) : evento.data;
        if (corpo?.type !== "WA_EMBEDDED_SIGNUP") return;
        const d = corpo.data ?? {};
        if (d.event === "FINISH" || d.phone_number_id || d.waba_id) {
          dadosDoFluxo.current = {
            phoneNumberId: typeof d.phone_number_id === "string" ? d.phone_number_id : undefined,
            wabaId: typeof d.waba_id === "string" ? d.waba_id : undefined,
          };
        }
      } catch {
        /* mensagem de outra origem/forma: ignora */
      }
    };
    window.addEventListener("message", aoReceber);
    return () => window.removeEventListener("message", aoReceber);
  }, [configurado]);

  const finalizar = useMutation({
    mutationFn: (entrada: { code: string; phoneNumberId: string; wabaId: string }) =>
      finalizarFn({ data: { shopId, ...entrada } }),
    onSuccess: () => {
      toast.success("WhatsApp oficial conectado. As mensagens já entram no atendimento.");
      dadosDoFluxo.current = {};
      void queryClient.invalidateQueries({ queryKey: ["whatsapp-status"] });
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Não foi possível concluir a conexão.")),
  });

  const conectar = () => {
    if (!canManage) {
      toast.error("Somente o dono da empresa pode conectar o WhatsApp.");
      return;
    }
    if (!sdkPronto || !window.FB) {
      toast.error("O conector da Meta ainda está carregando. Tente de novo em instantes.");
      return;
    }
    dadosDoFluxo.current = {};
    window.FB.login(
      (resposta) => {
        const code = resposta?.authResponse?.code;
        if (!code) {
          // a dona fechou o passo a passo ou não autorizou
          toast.info("Conexão cancelada. Nenhuma credencial foi alterada.");
          return;
        }
        const { phoneNumberId, wabaId } = dadosDoFluxo.current;
        if (!phoneNumberId || !wabaId) {
          toast.error(
            "A Meta não informou o número e a conta. Refaça a conexão e escolha o número no passo a passo.",
          );
          return;
        }
        finalizar.mutate({ code, phoneNumberId, wabaId });
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
      },
    );
  };

  if (config.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando o conector oficial…
      </div>
    );
  }

  // instalação sem o app da plataforma configurado: esconde o atalho e deixa só o
  // formulário manual (abaixo na tela). Não é erro para a dona.
  if (!configurado) return null;

  return (
    <div className="rounded-lg border border-gold/20 bg-gold/5 p-4">
      <div className="flex items-start gap-4">
        <div className="h-10 w-10 shrink-0 rounded-full bg-gold/10 flex items-center justify-center">
          <ShieldCheck className="h-5 w-5 text-gold-ink" />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="font-semibold text-foreground">Conectar em um clique (recomendado)</p>
            <p className="text-sm text-muted-foreground">
              Entre com sua conta da Meta e escolha o número. Você mantém o WhatsApp Business no
              celular e passa a atender também pelo Brizu — sem copiar nenhum código.
            </p>
          </div>
          <Button
            type="button"
            onClick={conectar}
            disabled={!canManage || !sdkPronto || finalizar.isPending}
            className="bg-gold text-gold-foreground hover:bg-gold/90"
          >
            {finalizar.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4 mr-2" />
            )}
            Conectar WhatsApp oficial
          </Button>
          {!canManage && (
            <p className="text-xs text-muted-foreground">
              Somente o dono da empresa pode conectar.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
