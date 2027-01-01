import { useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

/**
 * Assina as mudanças de agenda em tempo real e avisa quem depende delas.
 *
 * EXISTE NOS DOIS PRODUTOS. O Beleza tem sua própria cópia deste arquivo,
 * usada por src/routes/admin/agenda.tsx — a afirmação anterior, de que só o
 * Barber tinha tempo real, ficou desatualizada quando o hook foi portado.
 * Ao mexer aqui, mexa lá também: as duas cópias já divergiram uma vez.
 *
 * AUTORIDADE: o servidor. Este hook nunca aplica o payload do evento no estado
 * local — ele apenas dispara um recarregamento contra o banco. Assim um evento
 * fora de ordem, duplicado ou atrasado não consegue "desfazer" um estado mais
 * novo: a verdade continua sendo a que o servidor devolve na releitura.
 *
 * RECONEXÃO: ao voltar de uma queda de conexão ou de segundo plano, o cliente
 * pode ter perdido eventos. Em vez de confiar no que ficou em memória,
 * recarregamos — servidor vence.
 *
 * UM BINDING RUIM DERRUBA O CANAL INTEIRO. Este hook assinava também
 * `appointment_holds`, que não está na publicação `supabase_realtime`. O
 * Realtime respondia:
 *
 *   system: "Unable to subscribe to changes with given parameters. Please check
 *   Realtime is enabled for the given connect parameters:
 *   [event: *, schema: public, table: appointment_holds, ...]"  status: error
 *
 * e recusava o canal com os TRÊS bindings. Efeito medido em ensaio, com duas
 * sessões e dois navegadores: o cliente cancelava e a agenda da loja continuava
 * mostrando `data-status="confirmed"` indefinidamente. A página do cliente, que
 * assina só `appointments`, atualizava normalmente — por isso o defeito era
 * assimétrico e passava despercebido.
 *
 * O binding saiu porque nenhuma tela lê `appointment_holds`: a única outra
 * menção no código é um comentário. Publicar a tabela seria criar encanamento
 * para uma funcionalidade que não existe — e a RLS dela (`held_by = uid()`)
 * nem deixaria a equipe da loja ver hold de cliente.
 */
export function useAppointmentsRealtime(
  opts: { shopId?: string | null; professionalId?: string | null; enabled?: boolean },
  onChange: () => void,
) {
  const cbRef = useRef(onChange);
  cbRef.current = onChange;

  const enabled = opts.enabled !== false;
  const shopId = opts.shopId ?? null;
  const professionalId = opts.professionalId ?? null;

  useEffect(() => {
    if (!enabled) return;
    /*
     * SEM ESCOPO NÃO ASSINA. Sem shopId nem professionalId o binding ia sem
     * `filter` — canal `appts-rt:*:*`, assinando TODA mudança de appointments
     * da base. Acontecia no primeiro render, antes de a loja resolver. Esperar
     * o escopo custa nada: quando ele chega, o efeito roda de novo (está nas
     * dependências) e assina já filtrado.
     */
    if (!shopId && !professionalId) return;

    const channelName = `appts-rt:${shopId ?? "*"}:${professionalId ?? "*"}:${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const channel = supabase.channel(channelName);

    const apptFilter = shopId
      ? `shop_id=eq.${shopId}`
      : professionalId
        ? `professional_id=eq.${professionalId}`
        : undefined;

    for (const event of ["INSERT", "UPDATE"] as const) {
      channel.on(
        "postgres_changes",
        {
          event,
          schema: "public",
          table: "appointments",
          ...(apptFilter ? { filter: apptFilter } : {}),
        },
        () => cbRef.current(),
      );
    }

    if (shopId) {
      for (const event of ["INSERT", "UPDATE"] as const) {
        channel.on(
          "postgres_changes",
          {
            event,
            schema: "public",
            table: "barber_schedule_blocks",
            filter: `shop_id=eq.${shopId}`,
          },
          () => cbRef.current(),
        );
      }
    }

    /*
     * `CLOSED` é o estado NORMAL de quem sai da página: o cleanup abaixo chama
     * removeChannel e o Realtime responde CLOSED. Registrar isso como erro
     * enchia o console a cada navegação e afogava justamente CHANNEL_ERROR e
     * TIMED_OUT — os que este log foi criado para mostrar. Só é erro quando NÃO
     * fomos nós que fechamos.
     */
    let desmontando = false;

    channel.subscribe((status, erro) => {
      // Reassinou depois de cair: pode ter perdido evento no intervalo.
      if (status === "SUBSCRIBED") {
        cbRef.current();
        return;
      }
      // O silêncio era o problema: um binding recusado derruba o CANAL INTEIRO,
      // e a agenda simplesmente parava de atualizar sem nada na tela nem no
      // console. Agora aparece — e com o nome do canal, que carrega o shopId.
      if (status === "CLOSED" && desmontando) return;
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        logger.error(`[realtime] canal de agenda em ${status}: ${channelName}`, erro ?? "");
      }
    });

    function onOnline() {
      cbRef.current();
    }
    function onVisible() {
      if (document.visibilityState === "visible") cbRef.current();
    }
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      desmontando = true;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [enabled, shopId, professionalId]);
}
