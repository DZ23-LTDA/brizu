import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  QrCode,
  CalendarDays,
  Contact,
  CreditCard,
  Mail,
  Bot,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Settings2,
  Clock,
  HelpCircle,
  Loader2,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useActiveShop } from "@/hooks/use-active-shop";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { CATALOG, type ProviderRow } from "@/lib/plataforma/integration-hub-catalog";
import { listProviders } from "@/lib/plataforma/integration-hub.functions";
import { lerSituacaoDosContatos } from "@/lib/clientes/google-contatos-situacao.functions";
import type { SituacaoDosContatos } from "@/lib/clientes/google-contatos-situacao";
import { cn } from "@/lib/utils";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/configuracoes/integracoes")({
  component: IntegrationCenterPage,
});

/**
 * Estado real de uma integração, derivado exclusivamente de `integration_providers`
 * (mesma fonte que a tela de Recebimentos usa). Não existe estado "inventado":
 * quando o servidor não sabe, a UI diz que não sabe.
 */
type IntegrationState =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "connected";
      providerLabel: string;
      lastCheckedAt: string | null;
      /** quando existe, substitui a linha "última verificação" (integrações sem teste de conexão) */
      detail?: string;
    }
  | {
      kind: "degraded";
      providerLabel: string;
      lastCheckedAt: string | null;
      lastError: string;
      detail?: string;
    }
  /** conectado, mas falta uma permissão: o dono precisa agir (não é erro do sistema) */
  | { kind: "attention"; note: string }
  | { kind: "disabled"; providerLabel: string }
  | { kind: "not_configured" }
  /** O servidor não expõe esse estado nesta tela — dizemos isso em vez de chutar. */
  | { kind: "unknown"; note: string };

/** Rótulo humano do provider vindo do catálogo; cai no próprio código se for desconhecido. */
function providerLabel(kind: string, provider: string): string {
  const entries = (CATALOG as Record<string, { provider: string; label: string }[]>)[kind] ?? [];
  return entries.find((e) => e.provider === provider)?.label ?? provider;
}

function formatChecked(iso: string | null, fuso: string): string {
  if (!iso) return "nunca verificada";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "nunca verificada" : formatDateTimeLocal(d, fuso);
}

function IntegrationCenterPage() {
  const doRamo = useTextoDoRamo();
  const { shop, loading: shopLoading, error: shopError } = useActiveShop({ kind: "admin" });
  const fetchProviders = useServerFn(listProviders);
  const lerContatos = useServerFn(lerSituacaoDosContatos);

  const providers = useQuery({
    queryKey: ["integration-providers", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => fetchProviders({ data: { shop_id: shop!.id } }),
  });

  const loading = shopLoading || (!!shop?.id && providers.isPending);
  const failed = !!shopError || providers.isError;

  /**
   * Um `kind` do hub vira um estado de card. Sem linha => não configurado;
   * linha desativada => desativado; `last_status === "error"` => instável, com
   * o erro real que o teste de conexão gravou.
   */
  function stateFor(kind: string): IntegrationState {
    if (loading) return { kind: "loading" };
    if (failed) return { kind: "error" };
    const rows = ((providers.data ?? []) as ProviderRow[]).filter((p) => p.kind === kind);
    if (rows.length === 0) return { kind: "not_configured" };
    const active = rows.find((r) => r.enabled);
    if (!active) return { kind: "disabled", providerLabel: providerLabel(kind, rows[0].provider) };
    const label = providerLabel(kind, active.provider);
    if (active.last_status === "error") {
      return {
        kind: "degraded",
        providerLabel: label,
        lastCheckedAt: active.last_checked_at,
        lastError: active.last_error ?? "o último teste de conexão falhou",
      };
    }
    return { kind: "connected", providerLabel: label, lastCheckedAt: active.last_checked_at };
  }

  const contatos = useQuery({
    queryKey: ["google-contatos-situacao", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => lerContatos({ data: { shop_id: shop!.id } }),
  });
  const googleContacts = estadoDosContatos(
    shopLoading || (!!shop?.id && contatos.isPending),
    !!shopError || contatos.isError || (contatos.data ? !contatos.data.ok : false),
    contatos.data?.ok ? contatos.data.situacao : null,
  );

  const whatsapp = stateFor("whatsapp");
  const payments = stateFor("payments");
  const ai = stateFor("ai");
  const email = stateFor("email");
  // O Google Agenda é conectado por profissional (OAuth individual), não há
  // registro em `integration_providers` no nível da loja. Sem dado agregado
  // confiável, não afirmamos nada: mandamos o dono conferir profissional a
  // profissional.
  const googleCalendar: IntegrationState = {
    kind: "unknown",
    note: "A conexão é individual, por profissional.",
  };

  // até o I1 fechar o cartão da Sofia não mostra o status real da IA ao lado de "Em breve"
  const sofia: IntegrationState = TELAS_INTERNAS_DA_SOFIA_LIBERADAS
    ? ai
    : { kind: "unknown", note: "Disponível quando a Sofia atender pelo WhatsApp." };

  const cards: IntegrationState[] = [
    whatsapp,
    googleCalendar,
    googleContacts,
    payments,
    sofia,
    email,
  ];
  const connectedCount = cards.filter((s) => s.kind === "connected").length;
  const knownCount = cards.filter((s) => s.kind !== "unknown").length;

  return (
    <div className="space-y-6 max-w-5xl mx-auto p-4 md:p-6 animate-in fade-in slide-in-from-bottom-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Central de Integrações</h1>
          <p className="text-muted-foreground mt-1">
            Conecte o Brizu com suas ferramentas favoritas.
          </p>
        </div>
        <SummaryBadge
          loading={loading}
          failed={failed}
          connected={connectedCount}
          total={knownCount}
        />
      </div>

      {failed ? (
        <Card className="border-destructive/30">
          <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
            <p className="text-sm text-muted-foreground">
              Não foi possível carregar o status das integrações. Os cartões abaixo não refletem o
              estado real enquanto isso.
            </p>
            <Button variant="outline" size="sm" onClick={() => void providers.refetch()}>
              Tentar novamente
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 sm:grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<QrCode className="h-5 w-5" aria-hidden="true" />}
          name="WhatsApp Unificado"
          description="Envio de lembretes, confirmações e marketing via Evolution ou Meta API."
          state={whatsapp}
          action={<Link to="/admin/whatsapp">Painel WhatsApp</Link>}
        />
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<CalendarDays className="h-5 w-5" aria-hidden="true" />}
          name="Google Agenda"
          description="Cada profissional conecta a própria agenda para sincronizar compromissos e bloquear horários."
          state={googleCalendar}
          action={<Link to="/admin/profissionais">Ver profissionais</Link>}
        />
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<Contact className="h-5 w-5" aria-hidden="true" />}
          name="Google Contatos"
          description={doRamo(
            "Cada cliente novo vira um contato na conta Google do dono do estabelecimento, com nome e telefone.",
          )}
          state={googleContacts}
          action={<Link to="/admin/profissionais">Conectar em Profissionais</Link>}
        />
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<CreditCard className="h-5 w-5" aria-hidden="true" />}
          name="Pagamentos (Stripe)"
          description="Receba por cartão ou Pix pela conta Stripe da sua empresa."
          state={payments}
          action={<Link to="/admin/configuracoes/recebimentos">Como receber</Link>}
        />
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<Bot className="h-5 w-5" aria-hidden="true" />}
          name="Sofia IA"
          description="Inteligência artificial para atendimento e análise de perfil."
          state={sofia}
          // as telas da Sofia no painel ficam fechadas até o I1 fechar
          action={
            TELAS_INTERNAS_DA_SOFIA_LIBERADAS ? (
              <Link to="/admin/sofia-impacto">Impacto da Sofia</Link>
            ) : (
              <span className="text-xs text-muted-foreground">Em breve</span>
            )
          }
        />
        <IntegrationCard
          fuso={relogioDaLoja(shop)}
          icon={<Mail className="h-5 w-5" aria-hidden="true" />}
          name="E-mail Transacional"
          description="Notificações de sistema e recuperação de conta."
          state={email}
          action={<Link to="/admin/configuracoes">Configurações gerais</Link>}
        />
      </div>

      <Card className="border-gold/10 bg-muted/30">
        <CardContent className="p-6 flex flex-col md:flex-row items-center gap-6">
          <div className="h-12 w-12 rounded-full bg-gold/10 flex items-center justify-center text-gold-ink shrink-0">
            <Zap className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="flex-1 text-center md:text-left">
            <h3 className="font-bold text-lg">Precisa de ajuda com as conexões?</h3>
            <p className="text-sm text-muted-foreground">
              Consulte nossa documentação técnica ou entre em contato com o suporte especializado.
            </p>
          </div>
          <Button variant="outline" asChild>
            <Link to="/faq">Ver Tutoriais</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Estado do cartão de Contatos. Erro de leitura é "Não verificado", nunca "não conectado": a tela não
 * afirma o que o servidor não confirmou.
 */
function estadoDosContatos(
  carregando: boolean,
  falhou: boolean,
  situacao: SituacaoDosContatos | null,
): IntegrationState {
  if (carregando) return { kind: "loading" };
  if (falhou || !situacao) return { kind: "error" };
  switch (situacao) {
    case "ativo":
      return {
        kind: "connected",
        providerLabel: "Conta Google do dono",
        lastCheckedAt: null,
        detail: "A conta está conectada e com a permissão de Contatos.",
      };
    case "sem_permissao":
      return {
        kind: "attention",
        note: "Conectado, mas sem a permissão de Contatos. Reconecte o Google do dono e deixe a caixa de Contatos marcada.",
      };
    case "reconectar":
      return {
        kind: "degraded",
        providerLabel: "Conta Google do dono",
        lastCheckedAt: null,
        lastError: "A conexão com o Google venceu ou foi retirada. Reconecte o Google do dono.",
        detail: "Os clientes novos não vão para os Contatos até reconectar.",
      };
    case "nao_conectado":
      return { kind: "not_configured" };
    case "indeterminado":
      return {
        kind: "unknown",
        note: "Não foi possível confirmar a situação agora. Veja de novo em instantes.",
      };
    case "sem_profissional":
      return {
        kind: "unknown",
        note: "O dono precisa estar cadastrado como profissional para conectar o Google.",
      };
  }
}

/** Resumo honesto: conta o que foi realmente lido do servidor. */
function SummaryBadge({
  loading,
  failed,
  connected,
  total,
}: {
  loading: boolean;
  failed: boolean;
  connected: number;
  total: number;
}) {
  if (loading) {
    return (
      <Badge variant="outline" className="w-fit py-1 px-3 text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" aria-hidden="true" /> Verificando
        integrações…
      </Badge>
    );
  }
  if (failed) {
    return (
      <Badge
        variant="outline"
        className="w-fit py-1 px-3 text-destructive border-destructive/30"
        role="alert"
      >
        <AlertTriangle className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" /> Status indisponível
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="w-fit py-1 px-3 text-muted-foreground">
      <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" /> {connected} de {total}{" "}
      integrações conectadas
    </Badge>
  );
}

const STATUS_UI: Record<
  IntegrationState["kind"],
  { label: string; color: string; icon: LucideIcon }
> = {
  loading: { label: "Verificando", color: "text-muted-foreground bg-muted", icon: Loader2 },
  error: {
    label: "Não verificado",
    color: "text-destructive bg-destructive/10 border-destructive/20",
    icon: AlertTriangle,
  },
  connected: {
    label: "Conectado",
    color: "text-status-sucesso-fg bg-status-sucesso-bg border-status-sucesso/20",
    icon: CheckCircle2,
  },
  degraded: {
    label: "Com erro",
    color: "text-status-faltou-fg bg-status-faltou-bg border-status-faltou/20",
    icon: AlertCircle,
  },
  disabled: { label: "Desativado", color: "text-muted-foreground bg-muted", icon: Settings2 },
  attention: {
    label: "Falta permissão",
    color: "text-status-aviso-fg bg-status-aviso-bg border-status-aviso/30",
    icon: AlertTriangle,
  },
  not_configured: {
    label: "Não configurado",
    color: "text-muted-foreground bg-muted",
    icon: Settings2,
  },
  unknown: {
    label: "Não informado",
    color: "text-muted-foreground bg-muted border-dashed",
    icon: HelpCircle,
  },
};

function IntegrationCard({
  fuso,
  icon,
  name,
  description,
  state,
  action,
}: {
  /** Fuso da loja (shops.timezone) para a data da última verificação. */
  fuso: string;
  icon: React.ReactNode;
  name: string;
  description: string;
  state: IntegrationState;
  /** `Link` literal para que o TypeScript valide a rota de destino. */
  action: React.ReactNode;
}) {
  const doRamo = useTextoDoRamo();
  const ui = STATUS_UI[state.kind];
  const StatusIcon = ui.icon;

  return (
    <Card className="flex flex-col border-gold/5 hover:border-gold/20 transition-[color,background-color,border-color,box-shadow,opacity,transform] group">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between mb-2">
          <div className="p-2.5 rounded-xl bg-primary/5 text-primary group-hover:bg-gold/10 group-hover:text-gold-ink transition-colors">
            {icon}
          </div>
          <Badge variant="outline" className={cn("text-xs font-bold py-0 h-5", ui.color)}>
            <StatusIcon
              className={cn("h-3 w-3 mr-1", state.kind === "loading" && "animate-spin")}
              aria-hidden="true"
            />
            {ui.label}
          </Badge>
        </div>
        <CardTitle className="text-lg">{name}</CardTitle>
        <CardDescription className="text-xs min-h-[32px]">{description}</CardDescription>
      </CardHeader>
      <CardContent className="pt-0 mt-auto space-y-4">
        <div className="text-xs text-muted-foreground font-bold tracking-tighter min-h-[16px]">
          {(state.kind === "connected" || state.kind === "degraded") && state.detail ? (
            <span className="normal-case">{doRamo(state.detail)}</span>
          ) : null}
          {(state.kind === "connected" || state.kind === "degraded") && !state.detail && (
            <span className="flex items-center gap-1.5">
              <Clock className="h-3 w-3" aria-hidden="true" />
              {state.providerLabel}, última verificação: {formatChecked(state.lastCheckedAt, fuso)}
            </span>
          )}
          {state.kind === "attention" && (
            <span role="status" className="normal-case">
              {state.note}
            </span>
          )}
          {state.kind === "disabled" && (
            <span>{state.providerLabel} cadastrado, porém inativo</span>
          )}
          {state.kind === "unknown" && <span className="normal-case">{state.note}</span>}
          {state.kind === "error" && <span role="status">o servidor não respondeu</span>}
        </div>
        {state.kind === "degraded" && (
          <p className="text-xs text-status-faltou-fg break-words" role="alert">
            {state.lastError}
          </p>
        )}
        <Button variant="secondary" size="sm" className="w-full group/btn justify-between" asChild>
          {action}
        </Button>
      </CardContent>
    </Card>
  );
}
