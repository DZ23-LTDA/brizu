import { useEffect, useRef, useState } from "react";
import { Bell, MessageCircle, CalendarDays, Star } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

type Row = {
  id: string;
  phone: string;
  contact_name: string | null;
  last_message_preview: string | null;
  human_requested_at: string | null;
  priority: string;
};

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

function rel(iso: string | null) {
  if (!iso) return "";
  const d = Date.now() - new Date(iso).getTime();
  const m = Math.floor(d / 60_000);
  if (m < 1) return "agora";
  if (m < 60) return `${m}min`;
  return `${Math.floor(m / 60)}h`;
}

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
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const prefs = usePrefs(user?.id);
  const [open, setOpen] = useState(false);
  const seenRef = useRef<Set<string>>(new Set());
  const initRef = useRef(false);

  const human = useQuery({
    queryKey: ["notif-human-req", shop?.id],
    enabled: !!shop?.id,
    refetchInterval: 10_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_conversations")
        .select("id, phone, contact_name, last_message_preview, human_requested_at, priority")
        .eq("shop_id", shop!.id)
        .eq("human_requested", true)
        .neq("status", "archived")
        .order("human_requested_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as Row[];
    },
  });

  const unreadMsgs = useQuery({
    queryKey: ["notif-unread", shop?.id],
    enabled: !!shop?.id && prefs.notifyNewMessage,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { count } = await supabase
        .from("whatsapp_conversations")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gt("unread_count", 0)
        .neq("status", "archived");
      return count ?? 0;
    },
  });

  const todayAppts = useQuery({
    queryKey: ["notif-appts", shop?.id],
    enabled: !!shop?.id && prefs.notifyAppointment,
    refetchInterval: 60_000,
    queryFn: async () => {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      const { count } = await supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gte("starts_at", start.toISOString())
        .lte("starts_at", end.toISOString())
        .in("status", ["pending", "confirmed"]);
      return count ?? 0;
    },
  });

  const recentReviews = useQuery({
    queryKey: ["notif-reviews", shop?.id],
    enabled: !!shop?.id && prefs.notifyReview,
    refetchInterval: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count } = await supabase
        .from("shop_reviews")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop!.id)
        .gte("created_at", since);
      return count ?? 0;
    },
  });

  useEffect(() => {
    const rows = human.data ?? [];
    if (!initRef.current) {
      rows.forEach((r) => {
        seenRef.current.add(r.id);
        const storageKey = `notif-human-seen-${r.id}`;
        const alreadyNotified =
          typeof window !== "undefined" && localStorage.getItem(storageKey) === "1";
        const requestedAt = r.human_requested_at ? new Date(r.human_requested_at).getTime() : 0;
        const isRecent = requestedAt > 0 && Date.now() - requestedAt <= 10 * 60_000;
        if (!alreadyNotified && isRecent) {
          toast.warning(`👤 ${r.contact_name || r.phone} pediu atendente humano`, {
            duration: 8000,
          });
          try {
            localStorage.setItem(storageKey, "1");
          } catch {
            /* ignore */
          }
        }
      });
      initRef.current = true;
      return;
    }
    rows.forEach((r) => {
      if (!seenRef.current.has(r.id)) {
        seenRef.current.add(r.id);
        toast.warning(`👤 ${r.contact_name || r.phone} pediu atendente humano`, {
          duration: 8000,
        });
        try {
          localStorage.setItem(`notif-human-seen-${r.id}`, "1");
        } catch {
          /* ignore */
        }
      }
    });
  }, [human.data]);

  const rows = human.data ?? [];
  const unread = prefs.notifyNewMessage ? (unreadMsgs.data ?? 0) : 0;
  const appts = prefs.notifyAppointment ? (todayAppts.data ?? 0) : 0;
  const reviews = prefs.notifyReview ? (recentReviews.data ?? 0) : 0;
  const summaryCount = (unread > 0 ? 1 : 0) + (appts > 0 ? 1 : 0) + (reviews > 0 ? 1 : 0);
  const count = rows.length + summaryCount;
  const critical = rows.length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="relative inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-accent transition"
          aria-label={`Notificações${count > 0 ? ` (${count})` : ""}`}
        >
          <Bell className={cn("h-4 w-4", critical && "text-red-700 dark:text-red-400")} />
          {count > 0 && (
            <span
              className={cn(
                "absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold text-white",
                critical ? "bg-red-600 animate-pulse" : "bg-primary",
              )}
            >
              {count > 9 ? "9+" : count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="px-3 py-2 border-b border-border flex items-center justify-between">
          <h4 className="text-sm font-semibold">Notificações</h4>
          <span className="text-[10px] text-muted-foreground">
            {count} pendente{count !== 1 ? "s" : ""}
          </span>
        </div>
        <div className="max-h-96 overflow-y-auto">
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
          {count === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">Tudo em dia 🎉</div>
          ) : (
            rows.map((r) => (
              <Link
                key={r.id}
                to="/admin/atendimento"
                onClick={() => setOpen(false)}
                className="block px-3 py-2.5 border-b border-border hover:bg-accent transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-medium truncate">{r.contact_name || r.phone}</div>
                  <span className="text-[10px] text-muted-foreground shrink-0">
                    {rel(r.human_requested_at)}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                  {r.last_message_preview || "—"}
                </div>
                <span className="inline-block mt-1 text-[9px] px-1.5 py-0.5 rounded bg-red-600 text-white font-semibold">
                  👤 PEDIU HUMANO
                </span>
              </Link>
            ))
          )}
        </div>
        <div className="px-3 py-2 border-t border-border text-right">
          <Link
            to="/admin/preferencias"
            onClick={() => setOpen(false)}
            className="text-[11px] text-muted-foreground hover:text-foreground"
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
  icon,
  title,
  hint,
  onClick,
}: {
  to: "/admin/atendimento" | "/admin/agenda" | "/admin/satisfacao";
  icon: React.ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <Link
      to={to}
      onClick={onClick}
      className="flex items-center gap-3 px-3 py-2.5 border-b border-border hover:bg-accent transition"
    >
      <div className="shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium truncate">{title}</div>
        <div className="text-[11px] text-muted-foreground truncate">{hint}</div>
      </div>
    </Link>
  );
}
