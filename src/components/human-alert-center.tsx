// Central de alertas de atendimento humano (global).
// - Preferências de som/voz salvas em profiles.notification_preferences (cross-device)
// - Busca por nome, telefone ou motivo
// - Som/toast/escalonamento são cancelados ao ASSUMIR ou ABRIR
import { linkWhatsApp } from "@/lib/comum/format";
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
import { useActiveShop } from "@/hooks/use-active-shop";
import { assumeConversation } from "@/lib/atendimento/conversation-handoff.functions";
import { motivoRecusaConversa } from "@/components/admin/atendimento/motivo-handoff";
import { avisoParaEquipe } from "@/lib/atendimento/aviso-para-equipe";
import {
  agruparAvisos,
  planejarAvisos,
  RAJADA_VAZIA,
  ESCALONAMENTO_ENCERRADO,
  escalonamentosDoTique,
  ESPERA_DA_LEITURA_MS,
} from "@/components/admin/atendimento/avisos-da-central";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** Classe do aviso crítico, que o CSS esconde atrás de diálogos no celular. */
const AVISO_CRITICO_CLASSE = "aviso-critico";

type Pending = {
  id: string;
  phone: string;
  contact_name: string | null;
  last_message_preview: string | null;
  human_requested_at: string | null;
  ai_temperature: "cold" | "warm" | "hot" | null;
  ai_memory_summary: string | null;
  assigned_to: string | null;
  aviso_para_equipe: string | null;
  aviso_para_equipe_em: string | null;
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

/** Marca local de "já avisado" por loja e conversa. */
function marcaAviso(shopId: string | null, conversaId: string): string {
  return `human-alert-notified:${shopId ?? "-"}:${conversaId}`;
}

/** Leitura que nunca lança: armazenamento bloqueado (SecurityError, modo
 * restrito) não pode derrubar o aviso; sem armazenamento, avisa. */
function lerMarca(chave: string, conversaId: string): boolean {
  try {
    if (typeof window === "undefined") return false;
    if (window.localStorage.getItem(chave) === "1") return true;
    // Formato antigo (antes da marca por loja): ainda conta como "já avisado",
    // para o deploy não reavisar em massa; é migrado para o formato novo, que a
    // limpeza conhece.
    const antiga = `${MARCA_ANTIGA}${conversaId}`;
    if (window.localStorage.getItem(antiga) !== "1") return false;
    try {
      window.localStorage.setItem(chave, "1");
      window.localStorage.removeItem(antiga);
    } catch {
      /* ignore */
    }
    return true;
  } catch {
    return false;
  }
}

/** Prefixo da marca no formato antigo (sem loja). */
const MARCA_ANTIGA = "human-alert-notified-";

function apagarMarcas(shopId: string | null, conversaId: string): void {
  try {
    window.localStorage.removeItem(marcaAviso(shopId, conversaId));
    window.localStorage.removeItem(`${MARCA_ANTIGA}${conversaId}`);
  } catch {
    /* ignore */
  }
}

function levelOf(mins: number): "new" | "warn" | "critical" {
  if (mins >= 5) return "critical";
  if (mins >= 3) return "warn";
  return "new";
}

export function HumanAlertCenter() {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "admin" });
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
          "id, phone, contact_name, last_message_preview, human_requested_at, ai_temperature, ai_memory_summary, assigned_to, aviso_para_equipe, aviso_para_equipe_em",
        )
        .eq("shop_id", shopId!)
        .eq("human_requested", true)
        // Arquivada ou fechada não pode ser assumida (assume_conversation recusa
        // 'closed' e 'archived') e não deve virar alerta. Exclui os terminais em
        // vez de listar os permitidos: um status novo continua aparecendo.
        .not("status", "in", "(closed,archived)")
        .order("human_requested_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Pending[];
    },
  });

  // Em erro, nada de fila "acionável" com dado antigo (o pedido pode já ter sido
  // assumido): mostra só o aviso de falha, com "Tentar de novo".
  const pending = useMemo(
    // Sem dono (fila) OU comigo: com atendimento humano ativo, um pedido novo
    // fica com o dono (regra do banco, migração 001680) e só ele é avisado.
    () =>
      (q.isError ? [] : (q.data ?? [])).filter(
        (p) => !p.assigned_to || (!!user?.id && p.assigned_to === user.id),
      ),
    [q.data, q.isError, user?.id],
  );
  const count = pending.length;
  // Falha na leitura não pode parecer "nenhum pedido": esta é a central única.
  const falhou = q.isError;
  // Leitura confirmada E terminada: dado de cache durante um refetch não decide
  // aviso nem limpeza de marca (pode trazer pedido já assumido).
  const leituraFresca = q.isSuccess && !q.isFetching;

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
    // uma rajada de mudanças (várias conversas indo para a equipe juntas) vira
    // uma leitura só: os avisos dela saem agrupados, não um a um
    let leituraMarcada: ReturnType<typeof setTimeout> | null = null;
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
          if (leituraMarcada) return;
          leituraMarcada = setTimeout(() => {
            leituraMarcada = null;
            qc.invalidateQueries({ queryKey: ["human-alert-pending", shopId] });
          }, ESPERA_DA_LEITURA_MS);
        },
      );
    }
    ch.subscribe();
    return () => {
      if (leituraMarcada) clearTimeout(leituraMarcada);
      supabase.removeChannel(ch);
    };
  }, [shopId, qc]);

  // Dispensa todos os alertas de uma conversa (som parado, toasts, escalonamento)
  const dismissAlertsFor = useCallback((id: string) => {
    toast.dismiss(`human-${id}`);
    toast.dismiss(`human-esc-${id}`);
    toast.dismiss(`human-crit-${id}`);
    escalatedRef.current.set(id, ESCALONAMENTO_ENCERRADO); // não escala mais
    stopSpeak();
  }, []);

  // Avisa pedidos novos: um por pedido até o limite; acima dele, um resumo
  // a rajada conta entre leituras: pedidos espaçados (uma leitura cada) também
  // viram resumo depois dos primeiros avisos individuais da janela
  const rajadaRef = useRef(RAJADA_VAZIA);
  const avisarPedidosNovos = useCallback(
    (novos: Pending[]) => {
      const aviso = planejarAvisos(novos, rajadaRef.current, Date.now());
      rajadaRef.current = aviso.estado;
      if (aviso.tipo === "resumo") {
        toast.warning(`🔔 ${aviso.quantos} pedidos de atendimento humano aguardando`, {
          id: "human-resumo",
          duration: 12_000,
        });
        if (!aviso.tocar) return;
        if (soundOn) {
          beep(880, 200);
          setTimeout(() => beep(660, 200), 240);
        }
        if (voiceOn) speak(`${aviso.quantos} pedidos de atendimento humano aguardando.`);
      } else if (aviso.tipo === "individuais") {
        for (const p of aviso.itens) {
          const who = p.contact_name || p.phone || doRamo("Cliente");
          toast.warning(`🔔 ${who} solicitou atendimento humano`, {
            id: `human-${p.id}`,
            duration: 12_000,
          });
          if (soundOn) {
            beep(880, 200);
            setTimeout(() => beep(660, 200), 240);
          }
          if (voiceOn) speak(`${who} solicitou atendimento humano.`);
        }
      }
    },
    [soundOn, voiceOn, doRamo],
  );

  // Detecta novas solicitações
  const knownRef = useRef<Set<string>>(new Set());
  const initRef = useRef(false);
  // Troca de loja sem desmontar o cabeçalho: começa do zero, como uma montagem
  // nova (a primeira leitura da loja passa pela marca de "já avisado").
  const lojaRef = useRef(shopId);
  useEffect(() => {
    if (lojaRef.current === shopId) return;
    lojaRef.current = shopId;
    initRef.current = false;
    knownRef.current = new Set();
    escalatedRef.current.clear();
    rajadaRef.current = RAJADA_VAZIA;
  }, [shopId]);
  useEffect(() => {
    // Só compara leituras confirmadas: carregando ou em erro, a lista vazia não
    // é "ninguém pediu" (evita reavisar tudo quando a leitura volta).
    if (!leituraFresca) return;
    const cur = new Set(pending.map((p) => p.id));
    if (!initRef.current) {
      // Se o painel foi aberto depois do pedido humano chegar, ainda precisamos
      // tocar/avisar. Antes isso só registrava como "conhecido" e o alerta
      // visual ficava silencioso, parecendo que a notificação não chegou.
      // Sem teto de tempo: o banco pode manter o human_requested_at antigo num
      // novo pedido; quem decide é a marca de "já avisado" deste navegador.
      const novos = pending.filter((p) => !lerMarca(marcaAviso(shopId, p.id), p.id));
      avisarPedidosNovos(novos);
      for (const p of novos) {
        try {
          localStorage.setItem(marcaAviso(shopId, p.id), "1");
        } catch {
          /* ignore */
        }
      }
      knownRef.current = cur;
      initRef.current = true;
      return;
    }
    // os novos desde a última leitura: até o limite, um aviso por pedido; acima
    // dele (rajada, ex.: queda da fila da Sofia), um aviso-resumo, um som, uma voz
    const novos = pending.filter((p) => !knownRef.current.has(p.id));
    avisarPedidosNovos(novos);
    for (const p of novos) {
      try {
        localStorage.setItem(marcaAviso(shopId, p.id), "1");
      } catch {
        /* ignore */
      }
    }
    knownRef.current = cur;
  }, [pending, avisarPedidosNovos, leituraFresca, shopId]);

  // Escalonamento 1/3/5 min
  const escalatedRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (count === 0) return;
    const tick = () => {
      // os que sobem de nível neste tique, por nível: até o limite, um aviso
      // por conversa; acima dele (muitas conversas esperando juntas), um só
      const porNivel = escalonamentosDoTique(
        pending,
        (p) => minutesSince(p.human_requested_at),
        escalatedRef.current,
      );
      for (const [level, lista] of porNivel) {
        const aviso = agruparAvisos(lista);
        if (aviso.tipo === "nenhum") continue;
        if (level === 0) {
          if (soundOn) beep(880, 180);
        } else if (level === 1) {
          if (soundOn) {
            beep(1000, 220);
            setTimeout(() => beep(800, 220), 260);
          }
        } else if (soundOn) {
          beep(1200, 260);
          setTimeout(() => beep(900, 260), 300);
          setTimeout(() => beep(1200, 260), 600);
        }
        if (aviso.tipo === "resumo") {
          const n = aviso.quantos;
          if (level === 0) {
            if (voiceOn) speak(doRamo`${n} clientes aguardam atendimento há 1 minuto.`);
          } else if (level === 1) {
            if (voiceOn) speak(doRamo`Atenção: ${n} clientes aguardam há 3 minutos.`);
            toast.warning(doRamo`⏰ ${n} clientes aguardam há 3 min ou mais`, {
              id: "human-esc-resumo",
            });
          } else {
            if (voiceOn)
              speak(doRamo`Alerta crítico! ${n} clientes aguardam há 5 minutos sem atendimento.`);
            toast.error(doRamo`🚨 CRÍTICO — ${n} clientes há 5 min ou mais sem atendimento`, {
              id: "human-crit-resumo",
              duration: Infinity,
              className: AVISO_CRITICO_CLASSE,
            });
          }
          continue;
        }
        for (const p of aviso.itens) {
          const m = minutesSince(p.human_requested_at);
          const who = p.contact_name || p.phone || doRamo("Cliente");
          if (level === 0) {
            if (voiceOn) speak(`${who} aguarda há ${m} minuto.`);
          } else if (level === 1) {
            if (voiceOn) speak(`Atenção: ${who} aguarda há ${m} minutos.`);
            toast.warning(`⏰ ${who} aguarda há ${m} min`, { id: `human-esc-${p.id}` });
          } else {
            if (voiceOn) speak(`Alerta crítico! ${who} aguarda há ${m} minutos sem atendimento.`);
            toast.error(`🚨 CRÍTICO — ${who} há ${m} min sem atendimento`, {
              id: `human-crit-${p.id}`,
              duration: Infinity,
              // sem fim, ele cobria o título dos diálogos no celular: com um diálogo aberto
              // fica oculto (src/styles.css) e volta quando fecha; o sino do cabeçalho segue
              className: AVISO_CRITICO_CLASSE,
            });
          }
        }
      }
    };
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, [pending, count, soundOn, voiceOn, doRamo]);

  // fila vazia: os avisos-resumo (que não são de uma conversa só) saem também
  useEffect(() => {
    if (count > 0) return;
    toast.dismiss("human-resumo");
    toast.dismiss("human-esc-resumo");
    toast.dismiss("human-crit-resumo");
  }, [count]);

  // Pedido que não está mais pendente (assumido, fechado, resolvido, inclusive
  // em outra aba) perde a marca de "já avisado" na próxima leitura confirmada
  // em que não aparece: se a mesma conversa pedir atendente de novo, avisa de
  // novo. Limite: se assumir E pedir de novo acontecerem os dois com o painel
  // fechado, a marca fica, porque o banco não renova human_requested_at
  // (pendência do banco: carimbar cada novo pedido).
  useEffect(() => {
    if (!shopId || !leituraFresca) return;
    const ids = new Set(pending.map((p) => p.id));
    const prefixo = marcaAviso(shopId, "");
    try {
      for (const chave of Object.keys(localStorage)) {
        // Só marcas DESTA loja. As do formato antigo (sem loja) não são varridas:
        // não dá para saber de que loja são; migram quando a conversa é lida.
        if (chave.startsWith(prefixo) && !ids.has(chave.slice(prefixo.length))) {
          localStorage.removeItem(chave);
        }
      }
    } catch {
      /* ignore */
    }
  }, [pending, leituraFresca, shopId]);

  // Limpa estado quando item sai da lista (só em leitura confirmada: um erro
  // transitório não pode zerar o escalonamento e reavisar tudo depois)
  useEffect(() => {
    if (!leituraFresca) return;
    const ids = new Set(pending.map((p) => p.id));
    for (const id of Array.from(escalatedRef.current.keys())) {
      if (!ids.has(id)) {
        escalatedRef.current.delete(id);
        toast.dismiss(`human-${id}`);
        toast.dismiss(`human-esc-${id}`);
        toast.dismiss(`human-crit-${id}`);
      }
    }
  }, [pending, leituraFresca]);

  const assumeFn = useServerFn(assumeConversation);
  const assume = useMutation({
    mutationFn: (id: string) =>
      shopId
        ? assumeFn({ data: { conversationId: id, shopId } })
        : Promise.reject(new Error("O estabelecimento ainda não carregou. Tente de novo.")),
    onMutate: (id: string) => {
      dismissAlertsFor(id);
    },
    onSuccess: (_r, id) => {
      // Assumida: um novo pedido da mesma conversa tem de avisar de novo.
      apagarMarcas(shopId, id);
      const jaEraMinha = (q.data ?? []).some((p) => p.id === id && p.assigned_to === user?.id);
      toast.success(jaEraMinha ? "Pedido marcado como visto" : "Conversa assumida");
      qc.invalidateQueries({ queryKey: ["human-alert-pending", shopId] });
    },
    onError: (e: Error) => {
      // Corrida entre operadores: o banco recusa; a tela diz o motivo e
      // atualiza a fila (o pedido some daqui se já tem dono).
      const r = motivoRecusaConversa(e, "Não foi possível assumir agora. Tente de novo.");
      toast.error(r.mensagem);
      if (r.atualizarFila) qc.invalidateQueries({ queryKey: ["human-alert-pending", shopId] });
    },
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
          "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-semibold transition any-pointer-coarse:min-h-11",
          count > 0
            ? "bg-status-erro text-white shadow-lg animate-pulse hover:bg-status-erro/90"
            : falhou
              ? "bg-status-aviso-bg text-status-aviso-fg hover:bg-status-aviso-bg/80"
              : "bg-muted text-muted-foreground hover:bg-muted/80",
        )}
        title={doRamo("Clientes pedindo para falar com alguém da equipe")}
        aria-label={count > 0 ? `Pedidos de atendente: ${count}` : "Pedidos de atendente"}
        aria-describedby={falhou ? "human-alert-falha" : undefined}
      >
        <Bell className="h-3.5 w-3.5" />
        <span aria-hidden="true">Atendente</span>
        {count > 0 && (
          <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1 text-xs font-bold text-status-erro">
            {count}
          </span>
        )}
        {falhou && count === 0 && <AlertTriangle className="ml-1 h-3.5 w-3.5" aria-hidden="true" />}
        {/* sem contagem, o lugar da bolinha fica reservado: a largura do botão não muda quando a
            primeira solicitação chega (a fileira do cabeçalho não refaz a quebra de linha) */}
        {count === 0 && !falhou && (
          <span aria-hidden="true" className="ml-1 inline-block h-5 min-w-5" />
        )}
      </button>
      {falhou && (
        <span id="human-alert-falha" className="sr-only">
          Não foi possível verificar os pedidos de atendimento agora.
        </span>
      )}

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
                    count > 0 ? "text-status-erro-fg" : "text-muted-foreground",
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
              {falhou && (
                <div
                  role="alert"
                  className="m-2 flex items-center justify-between gap-2 rounded-md bg-status-aviso-bg p-2 text-xs text-status-aviso-fg"
                >
                  <span>Não foi possível verificar os pedidos agora.</span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => void q.refetch()}
                  >
                    Tentar de novo
                  </Button>
                </div>
              )}
              {filtered.length === 0 ? (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  {falhou
                    ? "Sem como confirmar se há pedidos pendentes."
                    : pending.length === 0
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
                          lvl === "critical" && "bg-status-erro-bg border-l-4 border-l-status-erro",
                          lvl === "warn" && "bg-status-aviso-bg border-l-4 border-l-status-aviso",
                          lvl === "new" && "border-l-4 border-l-status-erro/40",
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
                              lvl === "critical" && "bg-status-erro text-white animate-pulse",
                              lvl === "warn" && "bg-status-aviso text-white",
                              lvl === "new" && "bg-status-erro-bg text-status-erro-fg",
                            )}
                          >
                            {mins < 1 ? "agora" : `${mins} min`}
                          </span>
                        </div>

                        {avisoParaEquipe({ ...p, human_requested: true }) && (
                          <p className="flex items-start gap-1 text-xs font-medium text-status-aviso-fg">
                            <AlertTriangle
                              className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{avisoParaEquipe({ ...p, human_requested: true })}</span>
                          </p>
                        )}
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
                            <UserCheck className="h-3 w-3 mr-1" />{" "}
                            {/* já é minha (atendimento ativo): assumir de novo só dá ciência e zera o pedido */}
                            {user?.id && p.assigned_to === user.id ? "Ciente" : "Assumir"}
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
                              search={{ phone: p.phone }}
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
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-status-sucesso/40 bg-status-sucesso-bg px-2 text-xs text-status-sucesso-fg hover:border-status-sucesso hover:underline"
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
