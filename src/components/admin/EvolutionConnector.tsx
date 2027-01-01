import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Loader2, RefreshCw, LogOut, QrCode } from "lucide-react";
import { toast } from "sonner";
import {
  evolutionStatus,
  evolutionConnect,
  evolutionLogout,
  evolutionSyncHistory,
  evolutionConferirWebhook,
} from "@/lib/atendimento/evolution.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

interface EvolutionConnectorProps {
  shopId: string;
  canManage: boolean;
  /** Loja ativa. Só os campos que este componente realmente lê. */
  shopData?: {
    slug?: string | null;
    whatsapp_instance_name?: string | null;
    whatsapp_status?: string | null;
  } | null;
}

// ponto de retomada por loja guardado no navegador: recarregar a página ou
// sair e voltar não recomeça a importação do zero (a retomada relê uma página
// e o upsert deduplica, então um valor velho nunca perde mensagem)
const CHAVE_CONTINUACAO = "brizu:evolution:continuar:";
function lerContinuacao(loja: string): number | null {
  try {
    const v = Number(window.localStorage.getItem(CHAVE_CONTINUACAO + loja));
    return Number.isInteger(v) && v >= 1 ? v : null;
  } catch {
    return null;
  }
}
function gravarContinuacao(loja: string, pagina: number | null) {
  try {
    if (pagina === null) window.localStorage.removeItem(CHAVE_CONTINUACAO + loja);
    else window.localStorage.setItem(CHAVE_CONTINUACAO + loja, String(pagina));
  } catch {
    /* armazenamento indisponível: a retomada fica só na tela */
  }
}

export function EvolutionConnector({ shopId, shopData, canManage }: EvolutionConnectorProps) {
  const queryClient = useQueryClient();
  const shop = shopData;
  const isValid = !!shop;

  const statusFn = useServerFn(evolutionStatus);
  const connectFn = useServerFn(evolutionConnect);
  const logoutFn = useServerFn(evolutionLogout);
  const syncHistoryFn = useServerFn(evolutionSyncHistory);
  const conferirWebhookFn = useServerFn(evolutionConferirWebhook);

  const status = useQuery({
    queryKey: ["evo-status", shopId],
    queryFn: () => statusFn({ data: { shopId } }),
    refetchInterval: 5000,
    enabled: isValid,
    retry: false,
  });

  const connect = useMutation({
    mutationFn: () => connectFn({ data: { shopId } }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(mensagemDeErroParaTela(result.error));
        return;
      }
      toast.success("QR Code atualizado. Escaneie-o no WhatsApp.");
      if (result.webhookAviso) toast.warning(result.webhookAviso);
      void status.refetch();
      void queryClient.invalidateQueries({ queryKey: ["whatsapp-status", shopId] });
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Falha ao iniciar conexão.")),
  });

  const logout = useMutation({
    mutationFn: () => logoutFn({ data: { shopId } }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(mensagemDeErroParaTela(result.error));
        return;
      }
      toast.success("WhatsApp desconectado.");
      void status.refetch();
      void queryClient.invalidateQueries({ queryKey: ["whatsapp-status", shopId] });
    },
    onError: (error: Error) => toast.error(mensagemDeErroParaTela(error, "Falha ao desconectar.")),
  });

  // "Status" também regrava o webhook (dona): endereço antigo ou segredo trocado
  // voltam a valer sem desconectar nem pedir QR. O status é relido DEPOIS (o
  // lease da regravação descartaria um probe feito ao mesmo tempo)
  const conferirWebhook = useMutation({
    mutationFn: () => conferirWebhookFn({ data: { shopId } }),
    onSettled: () => void status.refetch(),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(mensagemDeErroParaTela(result.error));
        return;
      }
      if (result.situacao === "regravado") {
        toast.success("A ligação do WhatsApp com o Brizu foi atualizada.");
      }
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Falha ao conferir o webhook.")),
  });

  // de onde continuar a importação do histórico (fica na tela, não só no aviso)
  const [continuarDe, setContinuarDe] = useState<number | null>(null);
  // outra loja: a continuação era da anterior
  // a ref acompanha a loja no commit (antes de qualquer efeito/resposta):
  // render descartado não a altera
  const lojaAtual = useRef(shopId);
  useLayoutEffect(() => {
    lojaAtual.current = shopId;
  }, [shopId]);
  useEffect(() => {
    setContinuarDe(lerContinuacao(shopId));
  }, [shopId]);
  const syncHistory = useMutation({
    // desdePagina: continuar das mensagens mais antigas (o servidor lê em páginas)
    mutationFn: async (desdePagina?: number) => ({
      loja: shopId,
      result: await syncHistoryFn({ data: desdePagina ? { shopId, desdePagina } : { shopId } }),
    }),
    onSuccess: ({ loja, result }) => {
      // resposta de uma loja que já não está na tela: ignora
      if (loja !== lojaAtual.current) return;
      // guarda de onde continuar, também quando a chamada terminou com erro
      // só a resposta da sincronização mexe no ponto de retomada (erro de acesso não apaga)
      if ("proximaPagina" in result) {
        setContinuarDe(result.proximaPagina ?? null);
        gravarContinuacao(loja, result.proximaPagina ?? null);
      }
      if (!result.ok) {
        toast.error(mensagemDeErroParaTela(result.error));
        return;
      }
      const resumo = `${result.contactsUpserted} contatos e ${result.messagesInserted} mensagens`;
      const semContato =
        result.importacao.semTelefone + result.importacao.semConversa + result.importacao.semId;
      if (result.proximaPagina) {
        // ainda há mensagens mais antigas: o botão "Continuar importação" fica na tela
        toast.warning(
          `Histórico sincronizado em parte: ${resumo}. Há mensagens mais antigas: use "Continuar importação"${
            semContato > 0 ? ` (${semContato} de grupo ou sem contato ficaram de fora)` : ""
          }.`,
        );
        return;
      }
      if ("paginacaoIgnorada" in result && result.paginacaoIgnorada) {
        toast.warning(
          `Histórico sincronizado em parte: ${resumo}. O provedor do WhatsApp não entregou as mensagens mais antigas.`,
        );
        return;
      }
      if (result.parcial) {
        toast.warning(
          `Histórico sincronizado: ${resumo}. ${semContato} mensagens não foram importadas (de grupo ou sem contato).`,
        );
        return;
      }
      toast.success(`Histórico sincronizado: ${resumo}.`);
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Falha ao sincronizar histórico.")),
  });

  const hubStatus = status.data?.ok ? status.data.status : null;
  const state = hubStatus?.state ?? "NO_INSTANCE";
  const isConnected = state === "CONNECTED";
  const instanceName =
    hubStatus?.instanceName ??
    (connect.data?.ok ? connect.data.instanceName : null) ??
    shop?.whatsapp_instance_name ??
    null;

  const qrBase64 = connect.data?.ok ? connect.data.qr?.base64 : undefined;
  const pairingCode = connect.data?.ok ? connect.data.qr?.pairingCode : undefined;

  return (
    <div className="w-full space-y-4">
      {instanceName && (
        <div className="rounded border bg-muted/30 px-3 py-2 text-sm">
          <span className="text-muted-foreground">Instância vinculada: </span>
          {/* nome longo sem espaço quebra a linha em 390 px (PLANO-BRIZU 2.3e) */}
          <code className="font-mono break-all">{instanceName}</code>
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        {canManage && !isConnected && (
          <Button
            onClick={() => connect.mutate()}
            disabled={connect.isPending || !isValid}
            className="bg-gold text-gold-foreground hover:bg-gold/90"
          >
            {connect.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <QrCode className="h-4 w-4 mr-2" />
            )}
            Gerar QR Code
          </Button>
        )}
        <Button
          variant="outline"
          onClick={() => {
            // a dona regrava o webhook e o status é relido ao fim; os demais só releem
            if (canManage && instanceName) conferirWebhook.mutate();
            else void status.refetch();
          }}
          disabled={status.isFetching || conferirWebhook.isPending}
        >
          <RefreshCw
            className={
              status.isFetching || conferirWebhook.isPending
                ? "h-4 w-4 mr-2 animate-spin"
                : "h-4 w-4 mr-2"
            }
          />
          Status
        </Button>
        {isConnected && (
          <>
            {canManage && (
              <Button
                variant="outline"
                onClick={() => syncHistory.mutate(undefined)}
                disabled={syncHistory.isPending}
              >
                {syncHistory.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 mr-2" />
                )}
                Sincronizar histórico
              </Button>
            )}
            {canManage && continuarDe !== null && (
              <Button
                variant="outline"
                onClick={() => syncHistory.mutate(continuarDe)}
                disabled={syncHistory.isPending}
              >
                Continuar importação (mais antigas)
              </Button>
            )}
            {canManage && (
              <Button
                variant="destructive"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
              >
                <LogOut className="h-4 w-4 mr-2" />
                Desconectar
              </Button>
            )}
          </>
        )}
      </div>

      {!canManage && (
        <p className="rounded border bg-muted/30 p-3 text-xs text-muted-foreground">
          Somente o dono da empresa pode conectar, desconectar ou trocar o provedor. Você pode
          consultar o status e operar a Central de Atendimento.
        </p>
      )}

      {status.data && !status.data.ok && (
        <div className="text-sm text-destructive rounded border border-destructive/30 bg-destructive/5 p-3">
          {status.data.error}
        </div>
      )}

      {status.isError && (
        <div className="text-sm text-destructive rounded border border-destructive/30 bg-destructive/5 p-3">
          Não foi possível consultar o estado da Evolution.
        </div>
      )}

      {!isConnected && qrBase64 && (
        <div className="flex flex-col items-center gap-3 pt-4 border-t">
          <img
            src={qrBase64.startsWith("data:") ? qrBase64 : `data:image/png;base64,${qrBase64}`}
            alt="QR Code WhatsApp"
            className="w-48 h-48 border rounded bg-white p-2"
          />
          {pairingCode && (
            <div className="text-sm">
              Código de pareamento: <code className="font-mono font-bold">{pairingCode}</code>
            </div>
          )}
        </div>
      )}

      {isConnected && (
        <div className="rounded-lg bg-status-sucesso-bg text-status-sucesso-fg p-4 text-sm font-medium border border-status-sucesso/20">
          Instância conectada e operacional.
        </div>
      )}
    </div>
  );
}
