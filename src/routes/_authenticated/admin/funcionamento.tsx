import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { CopiarHorario } from "@/components/admin/copiar-horario";
import { DiasEspeciais } from "@/components/admin/dias-especiais";
import { FeriadosDaLoja } from "@/components/admin/feriados-da-loja";
import { FeriadosRegionaisDaLoja } from "@/components/admin/feriados-regionais-da-loja";
import { HorarioDaSemana } from "@/components/admin/horario-da-semana";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { supabase } from "@/integrations/supabase/client";
import {
  corpoDoSalvar,
  diasAlterados,
  erroDoDia,
  nomesDosDias,
  semanaDasLinhas,
  type DiaEditavel,
} from "@/lib/agenda/expediente/expediente-da-semana";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/funcionamento")({
  component: FuncionamentoPage,
});

// o mesmo que is_shop_manager no banco; papel ainda desconhecido fica só leitura
const PAPEIS_QUE_EDITAM = new Set(["owner", "admin", "manager"]);

type Leitura =
  | { tipo: "lendo" }
  | { tipo: "erro" }
  | { tipo: "pronto"; lidos: DiaEditavel[]; editados: DiaEditavel[] };

function FuncionamentoPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const shopId = shop?.id ?? null;
  const [leitura, setLeitura] = useState<Leitura>({ tipo: "lendo" });
  const [tentativa, setTentativa] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const { contexts } = useUserContexts();
  const [dataEspecial, setDataEspecial] = useState<{
    loja: string;
    dia: string;
    marca: number;
  }>();
  // um dia reaberto pelo horário especial: os cartões de feriados leem de novo
  const [reaberturas, setReaberturas] = useState(0);
  // trocar de estabelecimento esquece a data tocada: ela não vale no outro
  if (dataEspecial && dataEspecial.loja !== shopId) setDataEspecial(undefined);
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shopId)?.role;

  // lê o horário da loja; trocar de loja ou copiar o horário lê de novo (e descarta o que estava sendo editado)
  useEffect(() => {
    if (!shopId) return;
    let vivo = true;
    setLeitura({ tipo: "lendo" });
    void (async () => {
      const { data, error } = await supabase
        .from("business_hours")
        .select("weekday, opens_at, closes_at, break_start, break_end, closed")
        .eq("shop_id", shopId);
      if (!vivo) return;
      if (error) {
        setLeitura({ tipo: "erro" });
        return;
      }
      const lidos = semanaDasLinhas(data ?? []);
      setLeitura({ tipo: "pronto", lidos, editados: lidos });
    })();
    return () => {
      vivo = false;
    };
  }, [shopId, tentativa]);

  const mudar = useCallback((weekday: number, novo: DiaEditavel) => {
    setLeitura((l) =>
      l.tipo === "pronto"
        ? { ...l, editados: l.editados.map((d) => (d.weekday === weekday ? novo : d)) }
        : l,
    );
  }, []);

  const pronto = leitura.tipo === "pronto" ? leitura : null;
  const alterados = pronto ? diasAlterados(pronto.editados, pronto.lidos, true) : [];
  // só os dias que a pessoa mexeu travam o Salvar: um dia antigo inválido que ela não tocou continua com o aviso
  // no dia, mas não impede de salvar os outros
  const comErro = alterados.some((d) => erroDoDia(d) !== null);
  const semHorario = pronto ? pronto.lidos.every((d) => !d.existe) : false;

  async function salvar() {
    if (!shopId || !pronto || alterados.length === 0 || comErro) return;
    setSalvando(true);
    const { error } = await supabase.rpc("salvar_expediente_cas", {
      _shop_id: shopId,
      _dias: corpoDoSalvar(alterados, pronto.lidos, true),
    });
    setSalvando(false);
    if (error) {
      if (error.code === "BH409") {
        const wds = (error.message.split(":")[1] ?? "").split(",").map(Number);
        toast.error(
          `O horário de ${nomesDosDias(wds)} mudou em outra tela; nada foi alterado. Veja o horário atual e refaça a mudança.`,
        );
        setTentativa((n) => n + 1);
      } else {
        toast.error(
          mensagemDeErroParaTela(error, "Não foi possível salvar o horário. Tente de novo."),
        );
      }
      return;
    }
    toast.success("Horário de funcionamento salvo.");
    setTentativa((n) => n + 1);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Horário de funcionamento</h1>
          <p className="max-w-prose text-sm text-muted-foreground">
            Abertura, fechamento e intervalo de cada dia da semana.
          </p>
        </div>
        {leitura.tipo === "lendo" ? (
          <p role="status" className="text-sm text-muted-foreground">
            Carregando o horário…
          </p>
        ) : leitura.tipo === "erro" ? (
          <AvisoDeErro
            mensagem="Não foi possível carregar o horário de funcionamento."
            onTentar={() => setTentativa((n) => n + 1)}
          />
        ) : (
          <>
            {semHorario && (
              <p className="text-sm text-muted-foreground">
                Nenhum horário cadastrado ainda. Abra os dias em que o estabelecimento atende e
                salve.
              </p>
            )}
            <HorarioDaSemana
              dias={leitura.editados}
              onMudar={mudar}
              comIntervalo
              desabilitado={salvando}
              idBase="funcionamento"
            />
            <p className="max-w-prose text-sm text-muted-foreground">
              Para fechar depois da meia-noite, use o horário do dia seguinte (por exemplo, das
              18:00 às 02:00).
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={() => void salvar()}
                disabled={salvando || alterados.length === 0 || comErro}
              >
                {salvando ? "Salvando…" : "Salvar horário"}
              </Button>
              {comErro && (
                <span role="status" className="text-xs text-status-faltou-fg">
                  Corrija os dias com aviso para salvar.
                </span>
              )}
              {alterados.length > 0 && !comErro && (
                <span role="status" className="text-xs text-muted-foreground">
                  {alterados.length === 1 ? "1 dia alterado" : `${alterados.length} dias alterados`}
                </span>
              )}
            </div>
          </>
        )}
        {shopId && (
          <CopiarHorario
            key={shopId}
            shopId={shopId}
            onCopiado={() => setTentativa((n) => n + 1)}
          />
        )}
      </div>

      {shop?.id && (
        <DiasEspeciais
          key={shop.id}
          shopId={shop.id}
          fuso={relogioDaLoja(shop)}
          podeEditar={!!papel && PAPEIS_QUE_EDITAM.has(papel)}
          dataEscolhida={dataEspecial?.loja === shop.id ? dataEspecial : undefined}
          onFechamentoMudou={() => setReaberturas((n) => n + 1)}
        />
      )}
      {shop?.id && (
        <FeriadosDaLoja
          key={`feriados-${shop.id}-${reaberturas}`}
          shopId={shop.id}
          onHorarioEspecial={(dia) =>
            setDataEspecial((d) => ({ loja: shop.id, dia, marca: (d?.marca ?? 0) + 1 }))
          }
        />
      )}
      {shop?.id && (
        <FeriadosRegionaisDaLoja key={`regionais-${shop.id}-${reaberturas}`} shopId={shop.id} />
      )}

      <Card className="p-4 bg-muted/30 border-dashed text-xs text-muted-foreground">
        <p>
          <strong>Dica:</strong> Para fechar só um profissional ou parte do dia, use a aba
          <Link
            to="/admin/agenda"
            search={{ aba: "bloqueios" }}
            className="text-primary underline mx-1"
          >
            Bloqueios da Agenda
          </Link>
          . Para quem trabalha em dias ou horas diferentes, use
          <Link to="/admin/horarios-da-equipe" className="text-primary underline mx-1">
            Horário da equipe
          </Link>
          . O sistema Sofia IA respeita automaticamente estes horários para agendamentos
          automáticos.
        </p>
      </Card>
    </div>
  );
}
