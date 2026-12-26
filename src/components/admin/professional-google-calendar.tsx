import { GOOGLE_STATE_LABELS } from "@/components/admin/google-calendar-labels";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  AlertTriangle,
  CalendarCheck,
  CalendarX,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import type { BackendResult } from "@/lib/contracts/backend-contract";
import {
  CALENDAR_MODES,
  CALENDAR_MODE_LABELS,
  DEFAULT_CALENDAR_MODE,
  googleCalendarApi,
  type CalendarMode,
  type GoogleCalendarOption,
  type GoogleCalendarState,
  type GoogleCalendarStatus,
  type GoogleConnectInvite,
} from "@/lib/contracts/google-calendar.contract";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const STATE_TONE: Record<GoogleCalendarState, string> = {
  NOT_CONNECTED: "bg-muted text-muted-foreground border-border",
  CONNECTING: "bg-muted text-muted-foreground border-border",
  CONNECTED: "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/30",
  SYNCING: "bg-muted text-muted-foreground border-border",
  ATTENTION_REQUIRED: "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/30",
  TOKEN_EXPIRED: "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/30",
  ERROR: "bg-destructive/10 text-destructive border-destructive/30",
  DISCONNECTED: "bg-muted text-muted-foreground border-border",
};

const NEUTRAL_TONE = "bg-muted text-muted-foreground border-border";

interface ProfessionalGoogleCalendarProps {
  professionalId: string | null;
  professionalName: string;
  /** true quando o profissional NÃO possui login DZ23 (fluxo de convite). */
  hasSystemAccess: boolean;
  /** shops.timezone: as horas do cartão são as da loja, não as do aparelho. */
  fuso: string;
  /**
   * Status pré-carregado (ex.: em testes). Quando a prop é omitida, o
   * componente busca o status real no servidor.
   */
  status?: GoogleCalendarStatus | null;
}

/**
 * Seção "Google Agenda" do profissional.
 *
 * O frontend não executa OAuth e nunca recebe access_token/refresh_token: as
 * ações chamam /api/professionals/:id/google-calendar/** e o consentimento
 * acontece no domínio do Google.
 */
export function ProfessionalGoogleCalendar({
  professionalId,
  professionalName,
  hasSystemAccess,
  fuso,
  status: statusOverride,
}: ProfessionalGoogleCalendarProps) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [invite, setInvite] = useState<GoogleConnectInvite | null>(null);
  const [calendars, setCalendars] = useState<GoogleCalendarOption[] | null>(null);

  const statusKey = ["google-calendar-status", professionalId] as const;
  const statusQuery = useQuery({
    queryKey: statusKey,
    queryFn: async (): Promise<GoogleCalendarStatus> => {
      const result = await googleCalendarApi.getStatus(professionalId as string);
      // O erro vira exceção para o React Query distinguir "sem dado" de "vazio".
      if (!result.ok) throw new Error(result.message);
      return result.data;
    },
    enabled: !!professionalId && statusOverride === undefined,
    retry: false,
  });

  const status: GoogleCalendarStatus | null =
    statusOverride !== undefined ? statusOverride : (statusQuery.data ?? null);
  const isLoadingStatus = statusOverride === undefined && !!professionalId && statusQuery.isLoading;
  const statusError =
    statusOverride === undefined && statusQuery.isError
      ? mensagemDeErroParaTela(statusQuery.error, "Não foi possível ler a conexão com o Google.")
      : null;

  const mode: CalendarMode = status?.mode ?? DEFAULT_CALENDAR_MODE;
  const busy = pending !== null;
  /** Sem linha de conexão o servidor não persiste modo nem calendário. */
  const hasConnection = !!status && status.state !== "NOT_CONNECTED";

  function applyStatus(next: GoogleCalendarStatus) {
    queryClient.setQueryData(statusKey, next);
  }

  async function runAction<T>(
    action: string,
    call: (id: string) => Promise<BackendResult<T>>,
    onSuccess?: (data: T) => void,
  ) {
    if (!professionalId) {
      toast.error("Salve o profissional antes de configurar a Google Agenda.");
      return;
    }
    setPending(action);
    try {
      const result = await call(professionalId);
      if (!result.ok) {
        toast.error(mensagemDeErroParaTela(result));
        return;
      }
      onSuccess?.(result.data);
    } catch {
      toast.error("Falha inesperada. Tente novamente em instantes.");
    } finally {
      setPending(null);
    }
  }

  function startOAuth(action: "connect" | "reconnect") {
    void runAction(
      action,
      // O servidor só aceita URL absoluta; ele usa apenas o origin dela.
      (id) => googleCalendarApi.connect(id, window.location.href),
      (data) => {
        // O consentimento acontece no Google: saímos da aplicação de propósito.
        window.location.assign(data.authorizationUrl);
      },
    );
  }

  function handleModeChange(value: string) {
    const next = value as CalendarMode;
    void runAction(
      "mode",
      (id) => googleCalendarApi.setMode(id, next),
      (data) => {
        applyStatus(data);
        if (data.mode !== next) {
          toast.error("O servidor não aplicou o novo modo. Verifique a conexão com o Google.");
          return;
        }
        toast.success("Modo da agenda atualizado.");
      },
    );
  }

  const badgeLabel = isLoadingStatus
    ? "Carregando…"
    : statusError
      ? "Status indisponível"
      : status
        ? GOOGLE_STATE_LABELS[status.state]
        : "Sem status";
  const badgeTone =
    status && !isLoadingStatus && !statusError ? STATE_TONE[status.state] : NEUTRAL_TONE;

  function fieldValue(value: string | null, empty: string): string {
    if (isLoadingStatus) return "Carregando…";
    if (statusError) return "—";
    return value ?? empty;
  }

  return (
    <section aria-labelledby="google-agenda-heading" className="rounded-lg border p-4 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="google-agenda-heading" className="font-semibold flex items-center gap-2">
            <CalendarCheck aria-hidden="true" className="h-4 w-4 text-gold-ink" />
            Google Agenda
          </h3>
          <p className="text-xs text-muted-foreground max-w-md">
            Seus compromissos pessoais apenas bloqueiam o horário. A empresa não vê os detalhes dos
            seus eventos pessoais.
          </p>
        </div>
        <Badge variant="outline" className={cn("shrink-0", badgeTone)}>
          {badgeLabel}
        </Badge>
      </header>

      {!professionalId && (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          Salve o profissional para poder conectar a Google Agenda dele.
        </p>
      )}

      {statusError && (
        <div
          role="alert"
          className="flex flex-wrap items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0" />
          <span className="flex-1">{statusError}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void statusQuery.refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      )}

      <dl className="grid gap-3 sm:grid-cols-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Conta Google</dt>
          <dd className="truncate">
            {fieldValue(status?.googleAccountEmail ?? null, "Nenhuma conta conectada")}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Calendário</dt>
          <dd className="truncate">
            {fieldValue(status?.calendarName ?? null, "Nenhum calendário escolhido")}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Última sincronização</dt>
          <dd>
            {isLoadingStatus
              ? "Carregando…"
              : statusError
                ? "—"
                : status?.lastSyncedAt
                  ? formatDateTimeLocal(status.lastSyncedAt, fuso)
                  : "Nunca sincronizado"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Modo da agenda</dt>
          <dd>{isLoadingStatus || statusError ? "—" : CALENDAR_MODE_LABELS[mode].title}</dd>
        </div>
      </dl>

      {status?.errorMessage && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <AlertTriangle aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0" />
          {status.errorMessage}
        </p>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="calendar-mode">Como o Brizu deve usar esta agenda</Label>
        <Select value={mode} disabled={busy || !hasConnection} onValueChange={handleModeChange}>
          <SelectTrigger id="calendar-mode" className="w-full">
            <SelectValue placeholder="Selecione o modo" />
          </SelectTrigger>
          <SelectContent>
            {CALENDAR_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {CALENDAR_MODE_LABELS[m].title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {pending === "mode"
            ? "Aplicando o novo modo…"
            : hasConnection
              ? CALENDAR_MODE_LABELS[mode].description
              : "Conecte uma conta Google para escolher o modo desta agenda."}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !professionalId}
          onClick={() => startOAuth("connect")}
        >
          {pending === "connect" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {hasConnection ? "Trocar conta Google" : "Conectar Google Agenda"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !professionalId}
          onClick={() =>
            void runAction("calendars", (id) => googleCalendarApi.listCalendars(id), setCalendars)
          }
        >
          {pending === "calendars" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Escolher calendário
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !professionalId}
          onClick={() =>
            void runAction(
              "sync",
              (id) => googleCalendarApi.syncNow(id),
              (data) => {
                applyStatus(data);
                toast.success("Sincronização concluída.");
              },
            )
          }
        >
          {pending === "sync" ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw aria-hidden="true" className="mr-2 h-4 w-4" />
          )}
          Sincronizar agora
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !professionalId}
          onClick={() => startOAuth("reconnect")}
        >
          {pending === "reconnect" ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <ShieldAlert aria-hidden="true" className="mr-2 h-4 w-4" />
          )}
          Reconectar
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          disabled={busy || !professionalId}
          onClick={() =>
            void runAction(
              "disconnect",
              (id) => googleCalendarApi.disconnect(id),
              () => {
                setCalendars(null);
                // A rota só devolve { state }: o status completo vem do servidor.
                void statusQuery.refetch();
                toast.success("Conta Google desconectada.");
              },
            )
          }
        >
          {pending === "disconnect" ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Unplug aria-hidden="true" className="mr-2 h-4 w-4" />
          )}
          Desconectar
        </Button>
      </div>

      {calendars !== null &&
        (calendars.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhum calendário com permissão de escrita nessa conta Google.
          </p>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="calendar-choice">Calendário de trabalho</Label>
            <Select
              value={status?.calendarId ?? undefined}
              disabled={busy}
              onValueChange={(calendarId) =>
                void runAction(
                  "select-calendar",
                  (id) => googleCalendarApi.selectCalendar(id, calendarId),
                  (data) => {
                    applyStatus(data);
                    toast.success("Calendário atualizado.");
                  },
                )
              }
            >
              <SelectTrigger id="calendar-choice" className="w-full">
                <SelectValue placeholder="Selecione o calendário" />
              </SelectTrigger>
              <SelectContent>
                {calendars.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                    {c.primary ? " (principal)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}

      {!hasSystemAccess && (
        <div className="rounded-md border border-dashed p-3 space-y-3">
          <div className="flex items-start gap-2">
            <Link2 aria-hidden="true" className="h-4 w-4 mt-0.5 text-gold-ink shrink-0" />
            <div className="text-sm">
              <p className="font-medium">{professionalName} não tem login no Brizu</p>
              <p className="text-xs text-muted-foreground">
                Gere um link de convite. O profissional abre o link no celular, clica em "Continuar
                com Google" e autoriza o acesso à agenda. Nenhum usuário do sistema é criado nesse
                processo.
              </p>
            </div>
          </div>

          {invite ? (
            <div className="space-y-2">
              <Label htmlFor="invite-url">Link de conexão (uso único)</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="invite-url"
                  readOnly
                  value={invite.url}
                  className="flex-1 rounded-md border border-input bg-muted/40 px-3 py-2 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(invite.url);
                    toast.success("Link copiado");
                  }}
                >
                  <Copy aria-hidden="true" className="mr-2 h-4 w-4" /> Copiar
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={busy || invite.status !== "PENDING"}
                  onClick={() => {
                    const inviteId = invite.inviteId;
                    void runAction(
                      "revoke-invite",
                      () => googleCalendarApi.revokeConnectInvite(inviteId),
                      () => {
                        setInvite(null);
                        toast.success("Link de convite revogado.");
                      },
                    );
                  }}
                >
                  {pending === "revoke-invite" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Revogar
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Expira em {formatDateTimeLocal(invite.expiresAt, fuso)}, situação: {invite.status}
              </p>
            </div>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !professionalId}
              onClick={() =>
                void runAction(
                  "invite",
                  (id) => googleCalendarApi.createConnectInvite(id),
                  setInvite,
                )
              }
            >
              {pending === "invite" ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <CalendarX aria-hidden="true" className="mr-2 h-4 w-4" />
              )}
              Gerar link de conexão do Google
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
