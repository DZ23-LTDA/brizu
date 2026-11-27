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
} from "@/lib/evolution.functions";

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

export function EvolutionConnector({ shopId, shopData, canManage }: EvolutionConnectorProps) {
  const queryClient = useQueryClient();
  const shop = shopData;
  const isValid = !!shop;

  const statusFn = useServerFn(evolutionStatus);
  const connectFn = useServerFn(evolutionConnect);
  const logoutFn = useServerFn(evolutionLogout);
  const syncHistoryFn = useServerFn(evolutionSyncHistory);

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
        toast.error(result.error);
        return;
      }
      toast.success("QR Code atualizado. Escaneie-o no WhatsApp.");
      void status.refetch();
      void queryClient.invalidateQueries({ queryKey: ["whatsapp-status", shopId] });
    },
    onError: (error: Error) => toast.error(error.message || "Falha ao iniciar conexão."),
  });

  const logout = useMutation({
    mutationFn: () => logoutFn({ data: { shopId } }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("WhatsApp desconectado.");
      void status.refetch();
      void queryClient.invalidateQueries({ queryKey: ["whatsapp-status", shopId] });
    },
    onError: (error: Error) => toast.error(error.message || "Falha ao desconectar."),
  });

  const syncHistory = useMutation({
    mutationFn: () => syncHistoryFn({ data: { shopId } }),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const resumo = `${result.contactsUpserted} contatos e ${result.messagesInserted} mensagens`;
      if (result.parcial) {
        // só as mensagens mais recentes entram; as antigas ficam de fora
        toast.warning(
          `Histórico sincronizado em parte: ${resumo}. ${
            result.importacao.naoProcessadas +
            result.importacao.semTelefone +
            result.importacao.semConversa +
            result.importacao.semId
          } mensagens não foram importadas (antigas além do limite, de grupo ou sem contato).`,
        );
        return;
      }
      toast.success(`Histórico sincronizado: ${resumo}.`);
    },
    onError: (error: Error) => toast.error(error.message || "Falha ao sincronizar histórico."),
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
          <code className="font-mono">{instanceName}</code>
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
        <Button variant="outline" onClick={() => status.refetch()} disabled={status.isFetching}>
          <RefreshCw className={status.isFetching ? "h-4 w-4 mr-2 animate-spin" : "h-4 w-4 mr-2"} />
          Status
        </Button>
        {isConnected && (
          <>
            {canManage && (
              <Button
                variant="outline"
                onClick={() => syncHistory.mutate()}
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
              Pairing Code: <code className="font-mono font-bold">{pairingCode}</code>
            </div>
          )}
        </div>
      )}

      {isConnected && (
        <div className="rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 p-4 text-sm font-medium border border-emerald-500/20">
          ✅ Instância conectada e operacional.
        </div>
      )}
    </div>
  );
}
