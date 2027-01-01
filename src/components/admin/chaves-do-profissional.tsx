/**
 * O que o profissional faz sozinho pelo celular (item 1.204): dona e sócia. Grava na hora, por função própria;
 * o banco recusa quem mais tentar.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useUserContexts } from "@/hooks/use-contexts";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

const CHAVES = [
  {
    coluna: "profissional_pausa",
    parametro: "_pausa",
    rotulo: "Profissionais podem bloquear a própria agenda",
    ajuda: "Uma pausa no mesmo dia, de até 2 horas.",
  },
  {
    coluna: "profissional_folga",
    parametro: "_folga",
    rotulo: "Profissionais podem marcar folga sozinhos",
    ajuda: "Períodos maiores e outros dias, só onde não há ninguém marcado.",
  },
  {
    coluna: "profissional_atende_sem_hora",
    parametro: "_atende_sem_hora",
    rotulo: "Profissionais podem atender sem hora marcada",
    ajuda: "Na própria agenda, começando na hora.",
  },
] as const;

type Coluna = (typeof CHAVES)[number]["coluna"];

export function ChavesDoProfissional({ shopId }: { shopId: string }) {
  const { contexts } = useUserContexts();
  const ehDona = contexts.some(
    (c) => c.kind === "admin" && c.shopId === shopId && c.role === "owner",
  );
  // null: ainda não sabemos; nada aparece
  const [valores, setValores] = useState<Record<Coluna, boolean> | null>(null);
  const [gravando, setGravando] = useState(false);

  useEffect(() => {
    if (!ehDona) return;
    let cancelado = false;
    setValores(null);
    void (async () => {
      const { data, error } = await supabase
        .from("shops")
        .select("profissional_pausa, profissional_folga, profissional_atende_sem_hora")
        .eq("id", shopId)
        .maybeSingle();
      if (error) logger.warn("[ajustes] chaves do profissional não lidas", error);
      if (!cancelado && data) setValores(data);
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId, ehDona]);

  if (!ehDona || valores === null) return null;

  const mudar = async (chave: (typeof CHAVES)[number], valor: boolean) => {
    setGravando(true);
    setValores({ ...valores, [chave.coluna]: valor });
    const { data, error } = await supabase.rpc("brizu_definir_chaves_do_profissional", {
      _shop_id: shopId,
      [chave.parametro]: valor,
    });
    setGravando(false);
    if (error || !(data as { ok?: boolean } | null)?.ok) {
      setValores(valores);
      toast.error("Não foi possível salvar. Tente de novo.");
      return;
    }
    toast.success("Salvo.");
  };

  return (
    <div className="space-y-4">
      {CHAVES.map((chave) => (
        <div key={chave.coluna} className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor={chave.coluna}>{chave.rotulo}</Label>
            <p className="text-xs text-muted-foreground">{chave.ajuda}</p>
          </div>
          <Switch
            id={chave.coluna}
            checked={valores[chave.coluna]}
            disabled={gravando}
            onCheckedChange={(valor) => void mudar(chave, valor)}
          />
        </div>
      ))}
    </div>
  );
}
