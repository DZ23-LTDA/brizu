// Central de alertas de atendimento humano (global).
// - Preferências de som/voz salvas em profiles.notification_preferences (cross-device)
// - Busca por nome, telefone ou motivo
// - Som/toast/escalonamento são cancelados ao ASSUMIR ou ABRIR
import { linkWhatsApp } from "@/lib/format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  Bell,
  CalendarPlus,
  MessageSquare,
  Phone,
  Search,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { assumeConversation } from "@/lib/conversation-handoff.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Pending = {
  id: string;
  phone: string;
  contact_name: string | null;
  last_message_preview: string | null;
  human_requested_at: string | null;
  ai_temperature: "cold" | "warm" | "hot" | null;
  ai_memory_summary: string | null;
  assigned_to: string | null;
};

type LevelFilter = "all" | "new" | "warn" | "critical";

function beep(freq = 880, ms = 220, vol = 0.08) {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = freq;
    g.gain.value = vol;
    osc.connect(g).connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, ms);
  } catch {
    /* ignore */
  }
}

function speak(text: string) {
  try {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "pt-BR";
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}

function stopSpeak() {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* */
  }
}

function minutesSince(iso: string | null): number {
  if (!iso) return 0;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
}

function levelOf(mins: number): "new" | "warn" | "critical" {
  if (mins >= 5) return "critical";
  if (mins >= 3) return "warn";
  return "new";
}

export function HumanAlertCenter() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const shopId = shop?.id ?? null;
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");

  // Preferências cross-device (profiles.notification_preferences)
  const [soundOn, setSoundOn] = useState(true);
  const [voiceOn, setVoiceOn] = useState(true);
  const prefsLoadedRef = useRef(false);

  useEffect(() => {
    if (!user?.id) return;
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("notification_preferences")
        .eq("id", user.id)
        .maybeSingle();
      const prefs = (data?.notification_preferences ?? {}) as {
        humanAlertSound?: boolean;
        humanAlertVoice?: boolean;
      };
      if (typeof prefs.humanAlertSound === "boolean") setSoundOn(prefs.humanAlertSound);
      if (typeof prefs.humanAlertVoice === "boolean") setVoiceOn(prefs.humanAlertVoice);
      prefsLoadedRef.current = true;
    })();
  }, [user?.id]);

  const savePrefs = useCallback(
    async (next: { humanAlertSound?: boolean; humanAlertVoice?: boolean }) => {
      if (!user?.id || !prefsLoadedRef.current) return;
      const { data: cur } = await supabase
        .from("profiles")
        .select("notification_preferences")
        .eq("id", user.id)
        .maybeSingle();
      const curPrefs = (cur?.notification_preferences ?? {}) as Record<string, unknown>;
      const merged = { ...curPrefs, ...next };
      await supabase
        .from("profiles")
        .update({ notification_preferences: merged })
        .eq("id", user.id);
    },
    [user?.id],
  );

  const q = useQuery({
    queryKey: ["human-alert-pending", shopId],
    enabled: !!shopId,
    refetchInterval: 15_000,
    queryFn: async (): Promise<Pending[]> => {
      const { data, error } = await supabase
        .from("whatsapp_conversations")
        .select(
          "id, phone, contact_name, last_message_preview, human_requested_at, ai_temperature, ai_memory_summary, assigned_to",
        )
        .eq("shop_id", shopId!)
        .eq("human_requested", true)
        .neq("status", "closed")
        .order("human_requested_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Pending[];
    },
  });

  const pending = useMemo(() => (q.data ?? []).filter((p) => !p.assigned_to), [q.data]);
  const count = pending.length;

  // Busca + filtro de nível
  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return pending.filter((p) => {
      if (levelFilter !== "all" && levelOf(minutesSince(p.human_requested_at)) !== levelFilter)
        return false;
      if (!s) return true;
      const hay =
        `${p.contact_name ?? ""} ${p.phone ?? ""} ${p.last_message_preview ?? ""} ${p.ai_memory_summary ?? ""}`.toLowerCase();
      return hay.includes(s);
    });
  }, [pending, search, levelFilter]);

  // Realtime
  useEffect(() => {
    if (!shopId) return;
    const ch = supabase.channel(`human-alert-${shopId}`);
    for (const event of ["INSERT", "UPDATE"] as const) {
      ch.on(
        "postgres_changes",
        {
          event,
          schema: "public",
          table: "whatsapp_conversations",
          filter: `shop_id=eq.${shopId}`,
        },
        () => {
          qc.invalidateQueries({ queryKey: ["human-alert-pending", shopId] });
        },
      );
    }
    ch.subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [shopId, qc]);

  // Dispensa todos os alertas de uma conversa (som parado, toasts, escalonamento)
  const dismissAlertsFor = useCallback((id: string) => {
    toast.dismiss(`human-${id}`);
    toast.dismiss(`human-esc-${id}`);
    toast.dismiss(`human-crit-${id}`);
    escalatedRef.current.set(id, 99); // marca como já escalado no nível máximo → não dispara mais
    stopSpeak();
  }, []);

  // Detecta novas solicitações
  const knownRef = useRef<Set<string>>(new Set());
  const initRef = useRef(false);
  useEffect(() => {
    const cur = new Set(pending.map((p) => p.id));
    if (!initRef.current) {
      // Se o painel foi aberto depois do pedido humano chegar, ainda precisamos
      // tocar/avisar. Antes isso só registrava como "conhecido" e o alerta
      // visual ficava silencioso, parecendo que a notificação não chegou.
      for (const p of pending) {
        const storageKey = `human-alert-notified-${p.id}`;
        const alreadyNotified =
          typeof window !== "undefined" && localStorage.getItem(storageKey) === "1";
        if (!alreadyNotified && minutesSince(p.human_requested_at) <= 10) {
          const who = p.contact_name || p.phone || "Cliente";
          toast.warning(`🔔 ${who} solicitou atendimento humano`, {
            id: `human-${p.id}`,
            duration: 12_000,
          });
          if (soundOn) {
            beep(880, 200);
            setTimeout(() => beep(660, 200), 240);
          }
          if (voiceOn) speak(`${who} solicitou atendimento humano.`);
          try {
            localStorage.setItem(storageKey, "1");
          } catch {
            /* ignore */
          }
        }
      }
      knownRef.current = cur;
      initRef.current = true;
      return;
    }
    for (const p of pending) {
      if (!knownRef.current.has(p.id)) {
        const who = p.contact_name || p.phone || "Cliente";
        toast.warning(`🔔 ${who} solicitou atendimento humano`, {
          id: `human-${p.id}`,
          duration: 12_000,
        });
        if (soundOn) {
          beep(880, 200);
          setTimeout(() => beep(660, 200), 240);
        }
        if (voiceOn) speak(`${who} solicitou atendimento humano.`);
        try {
          localStorage.setItem(`human-alert-notified-${p.id}`, "1");
        } catch {
          /* ignore */
        }
      }
    }
    knownRef.current = cur;
  }, [pending, soundOn, voiceOn]);

  // Escalonamento 1/3/5 min
  const escalatedRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (count === 0) return;
    const tick = () => {
      for (const p of pending) {
        const m = minutesSince(p.human_requested_at);
        const who = p.contact_name || p.phone || "Cliente";
        const prev = escalatedRef.current.get(p.id) ?? -1;
        let level = -1;
        if (m >= 5) level = 2;
        else if (m >= 3) level = 1;
        else if (m >= 1) level = 0;
        if (level > prev && prev < 99) {
          escalatedRef.current.set(p.id, level);
          if (level === 0) {
            if (soundOn) beep(880, 180);
            if (voiceOn) speak(`${who} aguarda há ${m} minuto.`);
          } else if (level === 1) {
            if (soundOn) {
              beep(1000, 220);
              setTimeout(() => beep(800, 220), 260);
            }
            if (voiceOn) speak(`Atenção: ${who} aguarda há ${m} minutos.`);
            toast.warning(`⏰ ${who} aguarda há ${m} min`, { id: `human-esc-${p.id}` });
          } else if (level === 2) {
            if (soundOn) {
              beep(1200, 260);
              setTimeout(() => beep(900, 260), 300);
              setTimeout(() => beep(1200, 260), 600);
            }
            if (voiceOn) speak(`Alerta crítico! ${who} aguarda há ${m} minutos sem atendimento.`);
            toast.error(`🚨 CRÍTICO — ${who} há ${m} min sem atendimento`, {
              id: `human-crit-${p.id}`,
              duration: Infinity,
            });
          }
        }
      }
    };
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, [pending, count, soundOn, voiceOn]);

  // Limpa estado quando item sai da lista
  useEffect(() => {
    const ids = new Set(pending.map((p) => p.id));
    for (const id of Array.from(escalatedRef.current.keys())) {
      if (!ids.has(id)) {
        escalatedRef.current.delete(id);
        toast.dismiss(`human-${id}`);
        toast.dismiss(`human-esc-${id}`);
        toast.dismiss(`human-crit-${id}`);
      }
    }
  }, [pending]);

  const assumeFn = useServerFn(assumeConversation);
  const assume = useMutation({
    mutationFn: (id: string) => assumeFn({ data: { conversationId: id } }),
    onMutate: (id: string) => {
      dismissAlertsFor(id);
    },
    onSuccess: () => {
      toast.success("Conversa assumida");
      qc.invalidateQueries({ queryKey: ["human-alert-pending", shopId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const handleOpenConv = useCallback(
    (id: string) => {
      dismissAlertsFor(id);
      setOpen(false);
    },
    [dismissAlertsFor],
  );

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    if (!next) stopSpeak();
    void savePrefs({ humanAlertSound: next });
  };
  const toggleVoice = () => {
    const next = !voiceOn;
    setVoiceOn(next);
    if (!next) stopSpeak();
    void savePrefs({ humanAlertVoice: next });
  };

  if (!shopId) return null;

  return (
    <>
      <button
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "relative inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition",
          count > 0
            ? "bg-red-600 text-white shadow-lg animate-pulse hover:bg-red-700"
            : "bg-muted text-muted-foreground hover:bg-muted/80",
        )}
        title="Solicitações de atendimento humano"
      >
        <Bell className="h-3.5 w-3.5" />
        <span>Humano</span>
        {count > 0 && (
          <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1 text-xs font-bold text-red-700">
            {count}
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-end p-4 sm:p-6"
          onClick={() => setOpen(false)}
        >
          <div
            className="mt-14 w-full max-w-md rounded-xl border border-border bg-background shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border p-3">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={cn(
                    "h-4 w-4",
                    count > 0 ? "text-red-700 dark:text-red-400" : "text-muted-foreground",
                  )}
                />
                <h3 className="text-sm font-semibold">Atendimento humano</h3>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                  {count} pendente{count === 1 ? "" : "s"}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={toggleSound}
                  className="rounded p-1 hover:bg-muted"
                  title={soundOn ? "Silenciar som" : "Ativar som"}
                >
                  {soundOn ? (
                    <Volume2 className="h-4 w-4" />
                  ) : (
                    <VolumeX className="h-4 w-4 text-muted-foreground" />
                  )}
                </button>
                <button
                  onClick={toggleVoice}
                  className={cn(
                    "rounded px-1.5 py-1 text-xs font-semibold",
                    voiceOn ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                  )}
                  title={voiceOn ? "Desativar voz" : "Ativar voz"}
                >
                  VOZ
                </button>
                <button
                  onClick={() => setOpen(false)}
                  className="rounded p-1 hover:bg-muted"
                  title="Fechar"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Busca + filtros */}
            <div className="border-b border-border p-2 space-y-2">
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por nome, telefone ou motivo..."
                  className="h-8 pl-7 text-xs"
                />
              </div>
              <div className="flex gap-1">
                {(["all", "critical", "warn", "new"] as const).map((lvl) => (
                  <button
                    key={lvl}
                    onClick={() => setLevelFilter(lvl)}
                    className={cn(
                      "rounded-full px-2 py-0.5 text-xs font-medium border transition",
                      levelFilter === lvl
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-muted-foreground border-border hover:bg-muted",
                    )}
                  >
                    {lvl === "all"
                      ? "Todas"
                      : lvl === "critical"
                        ? "🚨 Crítico"
                        : lvl === "warn"
                          ? "⏰ Atenção"
                          : "🔔 Novas"}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-[60vh] overflow-y-auto">
              {filtered.length === 0 ? (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  {pending.length === 0
                    ? "Nenhuma solicitação humana pendente. 🎉"
                    : "Nenhum resultado para os filtros."}
                </div>
              ) : (
                <ul className="divide-y divide-border">
                  {filtered.map((p) => {
                    const mins = minutesSince(p.human_requested_at);
                    const lvl = levelOf(mins);
                    const who = p.contact_name || "Sem nome";
                    return (
                      <li
                        key={p.id}
                        className={cn(
                          "p-3 space-y-2",
                          lvl === "critical" &&
                            "bg-red-50/60 dark:bg-red-950/30 border-l-4 border-l-red-600",
                          lvl === "warn" &&
                            "bg-amber-50/60 dark:bg-amber-950/30 border-l-4 border-l-amber-500",
                          lvl === "new" && "border-l-4 border-l-red-300",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-sm truncate">{who}</span>
                              {p.ai_temperature === "hot" && (
                                <span className="text-xs font-medium text-destructive">Quente</span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">{p.phone}</div>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold",
                              lvl === "critical" && "bg-red-600 text-white animate-pulse",
                              lvl === "warn" && "bg-amber-500 text-white",
                              lvl === "new" && "bg-red-100 text-red-700",
                            )}
                          >
                            {mins < 1 ? "agora" : `${mins} min`}
                          </span>
                        </div>

                        {p.ai_memory_summary && (
                          <p className="text-xs text-muted-foreground line-clamp-2">
                            {p.ai_memory_summary}
                          </p>
                        )}
                        {p.last_message_preview && (
                          <p className="text-xs italic text-foreground/80 line-clamp-2">
                            "{p.last_message_preview}"
                          </p>
                        )}

                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <Button
                            size="sm"
                            className="h-7 px-2 text-xs"
                            disabled={assume.isPending}
                            onClick={() => assume.mutate(p.id)}
                          >
                            <UserCheck className="h-3 w-3 mr-1" /> Assumir
                          </Button>
                          <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
                            <Link
                              to="/admin/atendimento"
                              search={{ conversation: p.id }}
                              onClick={() => handleOpenConv(p.id)}
                            >
                              <MessageSquare className="h-3 w-3 mr-1" /> Abrir
                            </Link>
                          </Button>
                          <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
                            <Link
                              to="/admin/agenda"
                              search={{ phone: p.phone } as never}
                              onClick={() => setOpen(false)}
                            >
                              <CalendarPlus className="h-3 w-3 mr-1" /> Agendar
                            </Link>
                          </Button>
                          <a
                            href={`tel:${p.phone}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs hover:bg-muted"
                          >
                            <Phone className="h-3 w-3" /> Ligar
                          </a>
                          <a
                            href={linkWhatsApp(p.phone)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 text-xs text-emerald-700 hover:bg-emerald-500/20"
                          >
                            WhatsApp
                          </a>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
