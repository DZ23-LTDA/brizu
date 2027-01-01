import { useServerFn } from "@tanstack/react-start";
import { CalendarOff, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { rotuloData, type RespostaFeriados } from "@/lib/agenda/expediente/feriados-agenda";
import {
  definirFeriadosFechados,
  listarFeriadosDaLoja,
} from "@/lib/agenda/expediente/feriados.functions";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

function mensagem(erro: unknown, padrao: string): string {
  const texto = erro instanceof Error ? erro.message : "";
  // Só repassa mensagens nossas (em português, curtas); o resto vira a padrão.
  return /^[A-ZÀ-Ú][^\n]{3,120}\.$/.test(texto) && !/error|failed|fetch/i.test(texto)
    ? texto
    : padrao;
}

/**
 * Feriados nacionais do ano (BrasilAPI). Para cada um a gestão (dona, admin,
 * gerente) escolhe se a loja fecha; fechar vira um bloqueio da loja inteira no
 * dia, que a agenda pública e a Sofia já respeitam. A recepção só vê.
 */
export function FeriadosDaLoja({
  shopId,
  anoInicial,
  onHorarioEspecial,
}: {
  shopId: string;
  anoInicial?: number;
  /** leva a data ao cartão de horário especial */
  onHorarioEspecial?: (dia: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const listar = useServerFn(listarFeriadosDaLoja);
  const definir = useServerFn(definirFeriadosFechados);
  // Sem ano escolhido, o servidor usa o ano atual no fuso da LOJA e diz quais anos valem.
  const [ano, setAno] = useState<number | undefined>(anoInicial);
  const [resposta, setResposta] = useState<RespostaFeriados | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const id = ++pedido.current;
    setCarregando(true);
    setErro(null);
    try {
      // Leitura: uma nova tentativa curta antes de mostrar erro (falha passageira de rede/sessão).
      const r = await listar({ data: { shopId, ano } }).catch(async () => {
        await new Promise((ok) => setTimeout(ok, 800));
        if (id !== pedido.current) throw new Error("cancelado");
        return listar({ data: { shopId, ano } });
      });
      if (id === pedido.current) setResposta(r);
    } catch (e) {
      if (id === pedido.current) {
        setResposta(null);
        setErro(mensagem(e, "Não foi possível carregar os feriados agora."));
      }
    } finally {
      if (id === pedido.current) setCarregando(false);
    }
  }, [listar, shopId, ano]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function aplicar(datas: string[], fechado: boolean) {
    if (salvando || !datas.length || !resposta) return;
    setSalvando(true);
    setErro(null);
    try {
      await definir({ data: { shopId, ano: resposta.ano, datas, fechado } });
      await carregar();
    } catch (e) {
      const texto = mensagem(e, "Não foi possível salvar agora. Tente de novo.");
      // Mostra o que ficou de fato gravado (o servidor pode ter concluído antes da falha de rede).
      await carregar();
      setErro(texto);
    } finally {
      setSalvando(false);
    }
  }

  const podeEditar = resposta?.podeEditar ?? false;
  const futuros = resposta?.feriados.filter((f) => f.podeFechar) ?? [];
  const abertos = futuros.filter((f) => !f.fechado).map((f) => f.data);

  return (
    <Card className="p-4 space-y-4" aria-busy={carregando || salvando}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <CalendarOff className="h-4 w-4" aria-hidden /> Feriados nacionais
          </h2>
          <p className="text-sm text-muted-foreground">
            {podeEditar || !resposta
              ? "Escolha em quais feriados o estabelecimento fecha. Nesses dias ninguém consegue agendar."
              : "Só a gestão do estabelecimento muda os feriados. Aqui você vê em quais o estabelecimento fecha."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="Ano" className="flex gap-1">
            {(resposta?.anos ?? []).map((a) => (
              <Button
                key={a}
                type="button"
                size="sm"
                variant={a === resposta?.ano ? "default" : "outline"}
                aria-pressed={a === resposta?.ano}
                disabled={salvando}
                onClick={() => setAno(a)}
              >
                {a}
              </Button>
            ))}
          </div>
          {podeEditar && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={carregando || salvando || abertos.length === 0}
              onClick={() => void aplicar(abertos, true)}
            >
              Fechar em todos
            </Button>
          )}
        </div>
      </div>

      {erro && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
          {!resposta && !carregando && (
            <Button type="button" size="sm" variant="outline" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          )}
        </div>
      )}

      {carregando && !resposta ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Carregando feriados…
        </p>
      ) : resposta && !resposta.disponivel ? (
        <p role="status" className="text-sm text-muted-foreground">
          A lista de feriados está fora do ar agora. Tente de novo em alguns minutos.
        </p>
      ) : resposta ? (
        <ul className="divide-y">
          {resposta.feriados.map((f) => {
            const rotulo = `${f.nome} (${rotuloData(f.data)})`;
            return (
              <li
                key={f.data}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
              >
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${f.passado ? "text-muted-foreground" : ""}`}>
                    {f.nome}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {rotuloData(f.data)}
                    {f.passado && ", já passou"}
                    {!f.passado &&
                      !f.podeFechar &&
                      ", data não confirmada, ajuste em Bloqueios de Agenda"}
                  </p>
                  {!f.passado && f.fechado && f.agendamentos > 0 && (
                    <p className="text-xs text-status-aviso-fg">
                      {f.agendamentos === 1
                        ? doRamo("Há 1 agendamento marcado neste dia: confira com o cliente.")
                        : doRamo`Há ${f.agendamentos} agendamentos marcados neste dia: confira com os clientes.`}
                    </p>
                  )}
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <Badge variant={f.fechado ? "destructive" : "outline"}>
                    {f.fechado ? "Fechado" : "Aberto"}
                  </Badge>
                  {podeEditar && onHorarioEspecial && f.podeFechar && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Horário especial em ${rotulo}`}
                      onClick={() => onHorarioEspecial(f.data)}
                    >
                      Horário especial
                    </Button>
                  )}
                  {podeEditar && (
                    <Switch
                      checked={f.fechado}
                      disabled={!f.podeFechar || salvando || carregando}
                      aria-label={`Fechar o estabelecimento em ${rotulo}`}
                      onCheckedChange={(v) => void aplicar([f.data], v)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}
