import { CartaoBaixarMeusDados } from "@/components/conta/cartao-baixar-meus-dados";
import { CartaoAcessosDoSuporte } from "@/components/conta/cartao-acessos-do-suporte";
import { CartaoExcluirConta } from "@/components/conta/cartao-excluir-conta";
import { CartaoSairDaEquipe } from "@/components/conta/cartao-sair-da-equipe";
import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";
import { CartaoSegundoFator } from "@/components/conta/cartao-segundo-fator";
import { FotoDePerfil } from "@/components/perfil/foto-de-perfil";
import { MeuHorario } from "@/components/perfil/meu-horario";
import { createFileRoute, useSearch } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useEffect, useId, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Calendar, Loader2, Link2Off, CheckCircle2 } from "lucide-react";
import {
  getMyCalendarStatus,
  disconnectMyCalendar,
  getGoogleAuthUrl,
} from "@/lib/google/google-calendar.functions";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/professional/perfil")({
  validateSearch: (s: Record<string, unknown>) => ({
    gcal: typeof s.gcal === "string" ? s.gcal : undefined,
    reason: typeof s.reason === "string" ? s.reason : undefined,
  }),
  component: ProPerfil,
});

function ProPerfil() {
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "professional" });
  const search = useSearch({ from: "/_authenticated/professional/perfil" });
  const idDoNome = useId();
  const idDoTelefone = useId();
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (search.gcal === "ok") toast.success("Google Calendar conectado!");
    else if (search.gcal === "error")
      toast.error(
        mensagemDeErroParaTela(
          search.reason ?? "",
          "Falha ao conectar o Google Agenda. Tente de novo.",
        ),
      );
  }, [search.gcal, search.reason]);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("full_name,phone")
        .eq("id", user.id)
        .maybeSingle();
      if (cancelled) return;
      const p = (data as { full_name: string | null; phone: string | null } | null) ?? null;
      setFullName(p?.full_name ?? "");
      setPhone(p?.phone ?? "");
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  async function save() {
    if (!user?.id) return;
    setSaving(true);
    const { error } = await supabase
      .from("profiles")
      .update({ full_name: fullName, phone })
      .eq("id", user.id);
    setSaving(false);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else toast.success("Perfil atualizado");
  }

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h1 className="text-2xl font-bold">Meu perfil</h1>
        <p className="text-sm text-muted-foreground">{user?.email}</p>
      </div>
      {user?.id && (
        <Card className="p-5 space-y-3">
          <h2 className="font-semibold">Foto de perfil</h2>
          <FotoDePerfil tipo="profissional" userId={user.id} nome={fullName || null} />
        </Card>
      )}

      <Card className="p-5 space-y-4">
        <div>
          <Label htmlFor={idDoNome}>Nome completo</Label>
          <Input
            id={idDoNome}
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            disabled={loading}
          />
        </div>
        <div>
          <Label htmlFor={idDoTelefone}>Telefone</Label>
          <Input
            id={idDoTelefone}
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={loading}
          />
        </div>
        <Button onClick={save} disabled={saving || loading}>
          {saving ? "Salvando…" : "Salvar"}
        </Button>
      </Card>

      <MeuHorario shopId={shop?.id ?? null} />

      <GoogleCalendarCard />

      <CartaoSegundoFator />
      <CartaoPasskeys />
      <CartaoBaixarMeusDados />
      <CartaoSairDaEquipe tela="professional" />
      <CartaoAcessosDoSuporte />
      <CartaoExcluirConta />
    </div>
  );
}

function GoogleCalendarCard() {
  const { shop } = useActiveShop({ kind: "professional" });
  const qc = useQueryClient();
  const fetchStatus = useServerFn(getMyCalendarStatus);
  const disconnectMutFn = useServerFn(disconnectMyCalendar);
  const getAuthUrlFn = useServerFn(getGoogleAuthUrl);

  const statusQ = useQuery({
    queryKey: ["my-gcal-status"],
    queryFn: () => fetchStatus({ data: undefined }),
  });

  const disconnectMut = useMutation({
    mutationFn: () => disconnectMutFn({ data: undefined }),
    onSuccess: () => {
      toast.success("Google Calendar desconectado");
      qc.invalidateQueries({ queryKey: ["my-gcal-status"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const connected = statusQ.data?.state === "CONNECTED";
  const calendarLabel =
    statusQ.data?.calendarName ?? statusQ.data?.calendarId ?? "Calendário principal";
  const accountLabel = statusQ.data?.googleAccountEmail ?? "Conta Google conectada";

  async function connect() {
    try {
      const { url } = await getAuthUrlFn({
        data: {
          professionalId: "me", // Backend uses context.userId if "me" or similar logic
          origin: window.location.origin,
        },
      });
      window.location.href = url;
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Falha ao iniciar conexão"));
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-center gap-2">
        <Calendar className="h-5 w-5 text-primary" />
        <h2 className="font-semibold">Google Calendar</h2>
        {connected && (
          <Badge variant="default" className="ml-auto">
            <CheckCircle2 className="h-3 w-3 mr-1" /> Conectado
          </Badge>
        )}
      </div>
      {statusQ.isLoading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Verificando…
        </p>
      ) : connected ? (
        <div className="space-y-2">
          <dl className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
            <div>
              <dt className="font-medium text-foreground">Conta Google</dt>
              <dd>{accountLabel}</dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Calendário</dt>
              <dd>{calendarLabel}</dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Última sincronização</dt>
              <dd>
                {statusQ.data?.lastSyncedAt
                  ? formatDateTimeLocal(statusQ.data.lastSyncedAt, relogioDaLoja(shop))
                  : "Aguardando primeira sincronização"}
              </dd>
            </div>
          </dl>
          <Button
            variant="outline"
            onClick={() => disconnectMut.mutate()}
            disabled={disconnectMut.isPending}
          >
            <Link2Off className="h-4 w-4 mr-2" />
            {disconnectMut.isPending ? "Desconectando…" : "Desconectar"}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Conecte sua conta Google para sincronizar agendamentos com o seu Google Calendar.
          </p>
          <Button onClick={connect}>
            <Calendar className="h-4 w-4 mr-2" /> Conectar Google Calendar
          </Button>
        </div>
      )}
    </Card>
  );
}
