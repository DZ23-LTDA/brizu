import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { emSuporte, OBSERVACAO_OCULTA } from "@/lib/conta/aba-do-suporte";
import { Calendar } from "@/components/ui/calendar";
import { Badge } from "@/components/ui/badge";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { format } from "date-fns";
import { Clock, Users } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { formatDateBR } from "@/lib/comum/format";
import { getPublicAvailability } from "@/lib/availability.functions";
import { NOTA_DE_DEPENDENCIA, NOTA_DE_LIMITE } from "@/lib/disponibilidade-estado";
import type { TimelineAppt } from "./timeline-day";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type WaitingItem = {
  id: string;
  window_start: string | null;
  notes: string | null;
  client: { name: string | null } | null;
};

export function AgendaSidePanel({
  shopId,
  date,
  setDate,
  appointments: _appointments,
  fuso,
}: {
  shopId: string | undefined;
  /** Fuso da loja (shops.timezone): o dia da preferência é o dela, não o do aparelho. */
  fuso: string;
  date: string;
  setDate: (d: string) => void;
  appointments: TimelineAppt[];
}) {
  const doRamo = useTextoDoRamo();
  const selected = new Date(`${date}T00:00:00`);
  // o calendário mostra o mês do dia escolhido (sem isto abre no mês de hoje) e ainda deixa folhear
  const [mes, setMes] = useState(selected);
  useEffect(() => setMes(new Date(`${date}T00:00:00`)), [date]);
  const [waiting, setWaiting] = useState<WaitingItem[]>([]);
  const [free, setFree] = useState<string[]>([]);
  // carregando / vazio / erro são estados diferentes: leitura que falha não vira
  // "Lista vazia." nem "Nenhum horário livre." (PLANO-BRIZU 2.3b)
  const [estadoEspera, setEstadoEspera] = useState<"lendo" | "ok" | "erro">("lendo");
  const [estadoLivres, setEstadoLivres] = useState<"lendo" | "ok" | "erro">("lendo");
  const [releituraEspera, setReleituraEspera] = useState(0);
  const [releituraLivres, setReleituraLivres] = useState(0);
  const availabilityFn = useServerFn(getPublicAvailability);
  const [limitado, setLimitado] = useState(false);

  useEffect(() => {
    if (!shopId) {
      // sem loja não há o que ler: não fica em "Carregando…" para sempre
      setWaiting([]);
      setEstadoEspera("ok");
      return;
    }
    let cancelled = false;
    setEstadoEspera("lendo");
    (async () => {
      try {
        const { data, error } = await supabase
          .from("fila_de_espera")
          .select("id, window_start, notes, client:clients(name)")
          .eq("shop_id", shopId)
          .eq("status", "waiting")
          .gt("window_end", new Date().toISOString())
          .order("created_at", { ascending: true })
          .limit(20);
        if (cancelled) return;
        setWaiting(error ? [] : ((data ?? []) as unknown as WaitingItem[]));
        setEstadoEspera(error ? "erro" : "ok");
      } catch {
        // falha de rede (promessa rejeitada) também vira o aviso com Tentar de novo
        if (cancelled) return;
        setWaiting([]);
        setEstadoEspera("erro");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shopId, date, releituraEspera]);

  // Free slots: usa o motor único de disponibilidade (respeita business_hours real).
  useEffect(() => {
    if (!shopId) {
      setFree([]);
      setEstadoLivres("ok");
      return;
    }
    let cancelled = false;
    setEstadoLivres("lendo");
    (async () => {
      try {
        const res = await availabilityFn({ data: { shopId, dateISO: date } });
        if (cancelled) return;
        // barrada pelo limite ou sem uma leitura necessária não é "nenhum horário
        // livre": cai no aviso de erro
        const barrada = res.notes?.includes(NOTA_DE_LIMITE) ?? false;
        setLimitado(barrada);
        if (barrada || res.notes?.includes(NOTA_DE_DEPENDENCIA)) {
          setFree([]);
          setEstadoLivres("erro");
          return;
        }
        const uniq = Array.from(new Set(res.slots.map((s) => s.label))).sort();
        setFree(uniq);
        setEstadoLivres("ok");
      } catch {
        if (cancelled) return;
        setFree([]);
        setLimitado(false);
        setEstadoLivres("erro");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shopId, date, availabilityFn, releituraLivres]);

  return (
    <div className="flex flex-col gap-4">
      {/* o mini calendário só de lg para cima: abaixo disso a data se escolhe na barra do dia (celular) ou no
          campo Data do cabeçalho, e o cartão ocupava ~310 px abaixo da grade; centralizado, a grade de dias não
          fica colada à esquerda. O contêiner usa gap (não space-y), que ignora o cartão escondido */}
      <Card className="hidden justify-center p-2 lg:flex">
        <Calendar
          mode="single"
          selected={selected}
          month={mes}
          onMonthChange={setMes}
          onSelect={(d) => {
            // dia do calendário escolhido: em UTC, um aparelho a leste de Londres mudaria o dia
            if (d) setDate(format(d, "yyyy-MM-dd"));
          }}
          className="pointer-events-auto"
        />
      </Card>

      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-semibold text-sm">Horários disponíveis</h3>
        </div>
        {estadoLivres === "lendo" ? (
          <p className="text-xs text-muted-foreground">Carregando…</p>
        ) : estadoLivres === "erro" ? (
          <AvisoDeErro
            className="p-3 text-xs"
            mensagem={
              limitado
                ? "Muitas consultas em pouco tempo. Aguarde alguns minutos."
                : "Não foi possível consultar os horários livres."
            }
            onTentar={() => setReleituraLivres((n) => n + 1)}
          />
        ) : free.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nenhum horário livre.</p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {free.slice(0, 18).map((t) => (
              <Badge key={t} variant="outline" className="text-xs">
                {t}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Users className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-semibold text-sm">Lista de espera</h3>
        </div>
        {estadoEspera === "lendo" ? (
          <p className="text-xs text-muted-foreground">Carregando…</p>
        ) : estadoEspera === "erro" ? (
          <AvisoDeErro
            className="p-3 text-xs"
            mensagem="Não foi possível carregar a lista de espera."
            onTentar={() => setReleituraEspera((n) => n + 1)}
          />
        ) : waiting.length === 0 ? (
          <p className="text-xs text-muted-foreground">Lista vazia.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {emSuporte() && <li className="text-xs text-muted-foreground">{OBSERVACAO_OCULTA}</li>}
            {waiting.map((w) => (
              <li key={w.id} className="border-b border-border/50 pb-2 last:border-0">
                <div className="font-medium">{w.client?.name ?? doRamo("Cliente")}</div>
                {w.window_start && (
                  <div className="text-xs text-muted-foreground">
                    Preferência: {formatDateBR(w.window_start, fuso)}
                  </div>
                )}
                {w.notes && !emSuporte() && (
                  <div className="text-xs text-muted-foreground">{w.notes}</div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
