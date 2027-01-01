import { EM_ABERTO } from "@/lib/estados-agendamento";
import { rotuloDosMarcados } from "@/lib/agenda/bloqueio";
import { hojeNaLoja, instanteNaLoja, somarDias } from "@/lib/shop-clock";
import { useEffect, useState } from "react";
import {
  CalendarOff,
  AlertTriangle,
  Bell,
  Bot,
  MessageCircle,
  CalendarDays,
  ShieldAlert,
  Star,
  Lock,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { avisosDoSino } from "@/lib/loja/avisos-do-sino";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type Prefs = {
  notifyNewMessage: boolean;
  notifyAppointment: boolean;
  notifyReview: boolean;
};

const DEFAULT_PREFS: Prefs = {
  notifyNewMessage: true,
  notifyAppointment: true,
  notifyReview: true,
};

function usePrefs(uid?: string): Prefs {
  const [p, setP] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("notification_preferences")
        .eq("id", uid)
        .maybeSingle();
      if (cancelled) return;
      const stored = (data?.notification_preferences ?? {}) as Partial<Prefs>;
      setP({ ...DEFAULT_PREFS, ...stored });
    })();
    return () => {
      cancelled = true;
    };
  }, [uid]);
  return p;
}

export function NotificationCenter() {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "admin" });
  const prefs = usePrefs(user?.id);
  const { contexts } = useUserContexts();
  const daGestao = gerenciaALoja(contexts, shop?.id);
  const [open, setOpen] = useState(false);

  const unreadMsgs = useQuery({
    queryKey: ["notif-unread", shop?.id],
    enabled: !!shop?.id && prefs.notifyNewMessage,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("whatsapp_conversations")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gt("unread_count", 0)
        .neq("status", "archived");
      if (error) throw error;
      return count ?? 0;
    },
  });

  const todayAppts = useQuery({
    queryKey: ["notif-appts", shop?.id, shop?.timezone],
    enabled: !!shop?.id && prefs.notifyAppointment,
    refetchInterval: 60_000,
    queryFn: async () => {
      // o dia de hoje no relógio da loja, em qualquer fuso do aparelho
      const { timezone: fuso } = shop!;
      const hoje = hojeNaLoja(new Date(), fuso);
      const { count, error } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gte("starts_at", instanteNaLoja(hoje, "00:00", fuso).toISOString())
        .lt("starts_at", instanteNaLoja(somarDias(hoje, 1), "00:00", fuso).toISOString())
        .in("status", [...EM_ABERTO]);
      if (error) throw error;
      return count ?? 0;
    },
  });

  const recentReviews = useQuery({
    queryKey: ["notif-reviews", shop?.id],
    enabled: !!shop?.id && prefs.notifyReview,
    refetchInterval: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count, error } = await supabase
        .from("shop_reviews")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gte("created_at", since);
      if (error) throw error;
      return count ?? 0;
    },
  });

  // sem preferência para desligar: são avisos de que algo mudou para a equipe
  const avisos = useQuery({
    queryKey: ["notif-avisos", shop?.id, user?.id],
    enabled: !!shop?.id,
    refetchInterval: 60_000,
    queryFn: () => avisosDoSino(shop!.id),
  });

  // o profissional fecha a própria agenda sem pedir: a gestão fica sabendo, também sem preferência para desligar
  const bloqueiosDaEquipe = useQuery({
    queryKey: ["notif-bloqueios-da-equipe", shop?.id, user?.id],
    enabled: !!shop?.id && daGestao,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_bloqueios_da_equipe_a_ver", {
        _shop_id: shop!.id,
      });
      if (error) throw error;
      return data ?? 0;
    },
  });
  // quem está marcado embaixo deles, contado a cada leitura; se falhar, o aviso do bloqueio continua
  const marcadosEmbaixo = useQuery({
    queryKey: ["notif-marcados-sob-bloqueios", shop?.id, user?.id],
    enabled: !!shop?.id && daGestao,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_marcados_sob_bloqueios_da_equipe", {
        _shop_id: shop!.id,
      });
      if (error) throw error;
      return (data ?? []).reduce((n, b) => n + (b.na_campainha ? b.marcados : 0), 0);
    },
  });

  // ausência de hoje e pedido de folga: a gestão fica sabendo mesmo sem o aviso no aparelho
  const ausencias = useQuery({
    queryKey: ["notif-ausencias", shop?.id, user?.id],
    enabled: !!shop?.id && daGestao,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("brizu_ausencias_do_estabelecimento", {
        _shop_id: shop!.id,
      });
      if (error) throw error;
      const lista = (data ?? []) as Array<{ situacao: string; tipo: string; marcados: number }>;
      return lista.filter((a) => a.situacao === "pedida" || (a.tipo === "hoje" && a.marcados > 0))
        .length;
    },
  });

  // Pedido de atendente humano NÃO passa por aqui: a central única é a
  // HumanAlertCenter (botão "Atendente", montada ao lado), com toast, som,
  // escalonamento e "Assumir". Antes o mesmo pedido aparecia nas duas, com
  // filtros diferentes (uma contava conversas já assumidas ou fechadas).
  // Erro de leitura não vira zero: o resumo daquele item some e o sino avisa
  // que não deu para verificar (sem número falso).
  const unread = prefs.notifyNewMessage && !unreadMsgs.isError ? (unreadMsgs.data ?? 0) : 0;
  const appts = prefs.notifyAppointment && !todayAppts.isError ? (todayAppts.data ?? 0) : 0;
  const reviews = prefs.notifyReview && !recentReviews.isError ? (recentReviews.data ?? 0) : 0;
  const sofiaNoTeto = avisos.data?.sofiaNoTeto === true;
  const sofiaSemContatosNovos = avisos.data?.sofiaSemContatosNovos === true;
  const sofiaSemAudios = avisos.data?.sofiaSemAudios === true;
  const muitaReserva = avisos.data?.muitaReserva === true;
  const confirmacaoSuspensa = avisos.data?.confirmacaoSuspensa === true;
  const bloqueios = daGestao && !bloqueiosDaEquipe.isError ? (bloqueiosDaEquipe.data ?? 0) : 0;
  const faltas = daGestao && !ausencias.isError ? (ausencias.data ?? 0) : 0;
  const count = [
    muitaReserva,
    confirmacaoSuspensa,
    sofiaNoTeto,
    sofiaSemContatosNovos,
    sofiaSemAudios,
    faltas > 0,
    bloqueios > 0,
    unread > 0,
    appts > 0,
    reviews > 0,
  ].filter(Boolean).length;
  const comFalha = [
    prefs.notifyNewMessage && unreadMsgs,
    prefs.notifyAppointment && todayAppts,
    prefs.notifyReview && recentReviews,
    avisos,
    daGestao && bloqueiosDaEquipe,
    daGestao && ausencias,
  ].filter((c) => c && c.isError) as Array<{ refetch: () => unknown }>;
  const falhou = comFalha.length > 0;
  const tentarDeNovo = () => comFalha.forEach((c) => void c.refetch());

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="relative inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-accent transition any-pointer-coarse:h-11 any-pointer-coarse:w-11"
          // o número do selo tem de aparecer no nome como palavra solta (WCAG 2.5.3): "(1)" não vale
          aria-label={`Notificações${count > 0 ? ` ${count > 9 ? "9+" : count}` : ""}`}
          aria-describedby={falhou ? "notif-falha" : undefined}
        >
          <Bell className="h-4 w-4" />
          {/* falha parcial também: o número mostrado está incompleto */}
          {falhou && (
            <AlertTriangle
              className={
                count > 0
                  ? "absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 text-status-aviso-fg"
                  : "absolute -top-0.5 -right-0.5 h-3.5 w-3.5 text-status-aviso-fg"
              }
              aria-hidden="true"
            />
          )}
          {count > 0 && (
            <span className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-primary-foreground">
              {count > 9 ? "9+" : count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      {falhou && (
        <span id="notif-falha" className="sr-only">
          Não foi possível verificar todas as notificações agora.
        </span>
      )}
      <PopoverContent align="end" className="w-80 p-0">
        <div className="px-3 py-2 border-b border-border flex items-center justify-between">
          <h4 className="text-sm font-semibold">Notificações</h4>
          <span className="text-xs text-muted-foreground">
            {falhou ? "incompleto" : `${count} pendente${count !== 1 ? "s" : ""}`}
          </span>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {falhou && (
            <div
              role="alert"
              className="m-2 flex items-center justify-between gap-2 rounded-md bg-status-aviso-bg p-2 text-xs text-status-aviso-fg"
            >
              <span>Não foi possível verificar tudo agora.</span>
              <button
                type="button"
                onClick={tentarDeNovo}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-muted"
              >
                Tentar de novo
              </button>
            </div>
          )}
          {muitaReserva && (
            <SummaryRow
              to="/admin/configuracoes/recebimentos"
              icon={<ShieldAlert className="h-4 w-4 text-status-aviso-fg" />}
              title="Muitas reservas em pouco tempo"
              hint="Se forem falsas, passe a cobrar sinal"
              onClick={() => setOpen(false)}
            />
          )}
          {confirmacaoSuspensa && (
            <SummaryRow
              to="/admin/whatsapp"
              icon={<ShieldAlert className="h-4 w-4 text-status-aviso-fg" />}
              title="A confirmação do telefone está suspensa"
              hint="O WhatsApp desconectou. Conecte de novo e ela volta sozinha"
              onClick={() => setOpen(false)}
            />
          )}
          {sofiaNoTeto && (
            <SummaryRow
              to="/admin/atendimento"
              aba="fila"
              icon={<Bot className="h-4 w-4 text-status-aviso-fg" />}
              title="A Sofia atingiu o limite do mês"
              hint="As conversas vão para a equipe responder"
              onClick={() => setOpen(false)}
            />
          )}
          {sofiaSemContatosNovos && (
            <SummaryRow
              to="/admin/atendimento"
              aba="fila"
              icon={<Bot className="h-4 w-4 text-status-aviso-fg" />}
              title="A Sofia parou de responder contatos novos até o fim do mês"
              hint={doRamo(
                "Quem já é cliente continua sendo atendido por ela. As conversas novas estão chegando para a equipe.",
              )}
              onClick={() => setOpen(false)}
            />
          )}
          {sofiaSemAudios && (
            <SummaryRow
              to="/admin/atendimento"
              aba="fila"
              icon={<Bot className="h-4 w-4 text-status-aviso-fg" />}
              title="A Sofia parou de ouvir áudios até o fim do mês"
              hint="Por texto ela continua respondendo. Quem manda áudio está chegando para a equipe."
              onClick={() => setOpen(false)}
            />
          )}
          {faltas > 0 && (
            <SummaryRow
              to="/admin/agenda"
              icon={<CalendarOff className="h-4 w-4 text-primary" />}
              title={
                faltas === 1 ? "1 ausência para resolver" : `${faltas} ausências para resolver`
              }
              hint="Abra Bloqueios, na Agenda"
              onClick={() => setOpen(false)}
            />
          )}
          {bloqueios > 0 && (
            <SummaryRow
              to="/admin/agenda"
              icon={<Lock className="h-4 w-4 text-primary" />}
              title={
                bloqueios === 1
                  ? "1 bloqueio lançado pela equipe"
                  : `${bloqueios} bloqueios lançados pela equipe`
              }
              hint={
                marcadosEmbaixo.data
                  ? `${rotuloDosMarcados(marcadosEmbaixo.data)}. Para remarcar, abra Bloqueios, na Agenda`
                  : "Quem, quando e o motivo estão em Bloqueios, na Agenda"
              }
              onClick={() => setOpen(false)}
            />
          )}
          {unread > 0 && (
            <SummaryRow
              to="/admin/atendimento"
              icon={<MessageCircle className="h-4 w-4 text-primary" />}
              title={`${unread} conversa${unread !== 1 ? "s" : ""} com mensagem nova`}
              hint="Abrir Central de Atendimento"
              onClick={() => setOpen(false)}
            />
          )}
          {appts > 0 && (
            <SummaryRow
              to="/admin/agenda"
              icon={<CalendarDays className="h-4 w-4 text-primary" />}
              title={`${appts} agendamento${appts !== 1 ? "s" : ""} hoje`}
              hint="Abrir Agenda"
              onClick={() => setOpen(false)}
            />
          )}
          {reviews > 0 && (
            <SummaryRow
              to="/admin/satisfacao"
              icon={<Star className="h-4 w-4 text-primary" />}
              title={`${reviews} avaliação${reviews !== 1 ? "ões" : ""} nas últimas 24h`}
              hint="Ver avaliações"
              onClick={() => setOpen(false)}
            />
          )}
          {count === 0 && !falhou && (
            <div className="p-6 text-center text-xs text-muted-foreground">
              Nada novo por aqui. Pedidos de atendente aparecem no botão “Atendente”.
            </div>
          )}
        </div>
        <div className="px-3 py-2 border-t border-border text-right">
          <Link
            to="/admin/preferencias"
            onClick={() => setOpen(false)}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Configurar notificações →
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SummaryRow({
  to,
  aba,
  icon,
  title,
  hint,
  onClick,
}: {
  to:
    | "/admin/atendimento"
    | "/admin/agenda"
    | "/admin/satisfacao"
    | "/admin/whatsapp"
    | "/admin/configuracoes/recebimentos";
  /** Atendimento aberto nas conversas que ninguém assumiu */
  aba?: "fila";
  icon: React.ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <Link
      to={to}
      search={aba ? { aba } : undefined}
      onClick={onClick}
      className="flex items-center gap-3 px-3 py-2.5 border-b border-border hover:bg-accent transition"
    >
      <div className="shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
    </Link>
  );
}
