/**
 * "Clientes escolhem primeiro o profissional" (F27-6): dona e gerência. Grava na
 * hora, por função própria, porque a gerência não salva o formulário da loja.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export function OrdemDoAgendamento({ shopId }: { shopId: string }) {
  const doRamo = useTextoDoRamo();
  // null: ainda não sabemos, ou a pessoa não pode mudar; nos dois casos nada aparece
  const [ligado, setLigado] = useState<boolean | null>(null);
  const [gravando, setGravando] = useState(false);

  useEffect(() => {
    let cancelado = false;
    setLigado(null);
    (async () => {
      const { data: sessao } = await supabase.auth.getSession();
      const userId = sessao.session?.user.id;
      if (!userId) return;
      const [gerencia, loja] = await Promise.all([
        supabase.rpc("is_shop_manager", { _shop_id: shopId, _user_id: userId }),
        supabase
          .from("shops")
          .select("booking_start_with_professional")
          .eq("id", shopId)
          .maybeSingle(),
      ]);
      if (cancelado || gerencia.data !== true || loja.error || !loja.data) return;
      setLigado(loja.data.booking_start_with_professional);
    })().catch((e: unknown) => logger.warn("[ajustes] ordem do agendamento não lida", e));
    return () => {
      cancelado = true;
    };
  }, [shopId]);

  if (ligado === null) return null;

  const mudar = async (valor: boolean) => {
    setGravando(true);
    setLigado(valor);
    const { error } = await supabase.rpc(
      "brizu_definir_inicio_pelo_profissional" as never,
      { _shop_id: shopId, _valor: valor } as never,
    );
    setGravando(false);
    if (error) {
      setLigado(!valor);
      toast.error("Não foi possível salvar a ordem do agendamento. Tente de novo.");
      return;
    }
    toast.success("Ordem do agendamento salva.");
  };

  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <Label htmlFor="profissional-primeiro">
          {doRamo("Clientes escolhem primeiro o profissional")}
        </Label>
        <p className="text-xs text-muted-foreground">
          No link de agendamento, a pessoa escolhe quem atende e depois o serviço. Vale com dois
          profissionais ou mais. Salva na hora.
        </p>
      </div>
      <Switch
        id="profissional-primeiro"
        checked={ligado}
        disabled={gravando}
        onCheckedChange={(valor) => void mudar(valor)}
      />
    </div>
  );
}
