import { useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import {
  horarioDoDiaValido,
  MENSAGEM_DURACAO_ZERO,
  viraODia,
} from "@/lib/agenda/expediente/horario-valido";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const DIAS = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

type Dia = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  break_start: string | null;
  break_end: string | null;
  closed: boolean | null;
};

const resumo = (d: Dia) =>
  d.closed
    ? "fechado"
    : `${d.opens_at?.slice(0, 5) ?? "—"} às ${d.closes_at?.slice(0, 5) ?? "—"}${
        viraODia({ ...d, closed: false }) ? " do dia seguinte" : ""
      }`;

/**
 * Copia o horário de UM dia, escolhido pela pessoa, para os outros seis. Pergunta
 * antes: substitui o que está lá. Quem usa passa `key={shopId}`: o que foi lido de uma
 * loja some na troca.
 */
export function CopiarHorario({ shopId, onCopiado }: { shopId: string; onCopiado: () => void }) {
  const [dias, setDias] = useState<Dia[] | null>(null);
  const [escolhido, setEscolhido] = useState(1);
  const [ocupado, setOcupado] = useState(false);

  async function abrir() {
    setOcupado(true);
    const { data, error } = await supabase
      .from("business_hours")
      .select("*")
      .eq("shop_id", shopId)
      .order("weekday", { ascending: true });
    setOcupado(false);
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      return;
    }
    const lidos = (data ?? []) as Dia[];
    if (!lidos.length) {
      toast.error("Configure ao menos um dia antes de copiar.");
      return;
    }
    // começa na segunda, se configurada
    setEscolhido((lidos.find((d) => d.weekday === 1) ?? lidos[0]).weekday);
    setDias(lidos);
  }

  async function copiar() {
    const origem = dias?.find((d) => d.weekday === escolhido);
    if (!origem) return;
    // a regra única do horário (F20): um dia com abertura igual ao fechamento não é copiado para os outros seis
    if (!horarioDoDiaValido({ ...origem, closed: origem.closed === true })) {
      toast.error(MENSAGEM_DURACAO_ZERO);
      return;
    }
    setOcupado(true);
    const { error } = await supabase.from("business_hours").upsert(
      [0, 1, 2, 3, 4, 5, 6]
        .filter((d) => d !== origem.weekday)
        .map((weekday) => ({
          shop_id: shopId,
          weekday,
          opens_at: origem.opens_at,
          closes_at: origem.closes_at,
          break_start: origem.break_start,
          break_end: origem.break_end,
          closed: origem.closed,
        })) as never,
      { onConflict: "shop_id,weekday" },
    );
    setOcupado(false);
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      return;
    }
    setDias(null);
    toast.success("Horários copiados para todos os dias!");
    onCopiado();
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={() => void abrir()}
        disabled={ocupado}
      >
        <Copy className="h-3 w-3 mr-2" /> Copiar p/ todos os dias
      </Button>
      {/* gravando, nem o Esc fecha: a cópia terminaria de todo jeito, como se não tivesse sido
          cancelada */}
      <AlertDialog
        open={dias !== null}
        onOpenChange={(aberto) => !aberto && !ocupado && setDias(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Copiar para todos os dias</AlertDialogTitle>
            <AlertDialogDescription>
              Isso substitui o horário dos outros 6 dias, inclusive o intervalo e se o
              estabelecimento abre.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="copiar-horario-dia">Copiar o horário de</Label>
            <select
              id="copiar-horario-dia"
              value={escolhido}
              onChange={(e) => setEscolhido(Number(e.target.value))}
              className="h-10 any-pointer-coarse:h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {dias?.map((d) => (
                <option key={d.weekday} value={d.weekday}>
                  {DIAS[d.weekday]} ({resumo(d)})
                </option>
              ))}
            </select>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado}>Cancelar</AlertDialogCancel>
            <Button onClick={() => void copiar()} disabled={ocupado}>
              {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Copiar
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
