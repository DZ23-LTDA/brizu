import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { CalendarOff, Loader2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  rotuloData,
  type RespostaFeriadosRegionais,
} from "@/lib/agenda/expediente/feriados-agenda";
import {
  definirDiasFechados,
  listarFeriadosRegionaisDaLoja,
} from "@/lib/agenda/expediente/feriados.functions";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

const FONTE_URL = "https://github.com/joaopbini/feriados-brasil";

function mensagem(erro: unknown, padrao: string): string {
  const texto = erro instanceof Error ? erro.message : "";
  // Só repassa mensagens nossas (em português, curtas); o resto vira a padrão.
  return /^[A-ZÀ-Ú][^\n]{3,120}[.)]$/.test(texto) && !/error|failed|fetch/i.test(texto)
    ? texto
    : padrao;
}

function avisoDeAgendamentos(n: number, doRamo: TextoDoRamo) {
  if (n <= 0) return null;
  return (
    <p className="text-xs text-status-aviso-fg">
      {n === 1
        ? doRamo("Há 1 agendamento marcado neste dia: confira com o cliente.")
        : doRamo`Há ${n} agendamentos marcados neste dia: confira com os clientes.`}
    </p>
  );
}

/**
 * Feriados da cidade e do estado da loja (conjunto aberto feriados-brasil) e os
 * dias que a gestão fecha à mão ("Outro dia fechado"). Nada fecha sozinho: cada
 * feriado é uma sugestão que a gestão liga. A recepção só vê.
 */
export function FeriadosRegionaisDaLoja({ shopId }: { shopId: string }) {
  const doRamo = useTextoDoRamo();
  const listar = useServerFn(listarFeriadosRegionaisDaLoja);
  const definir = useServerFn(definirDiasFechados);
  const idData = useId();
  const idNome = useId();
  const [ano, setAno] = useState<number | undefined>(undefined);
  const [resposta, setResposta] = useState<RespostaFeriadosRegionais | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [novaData, setNovaData] = useState("");
  const [novoNome, setNovoNome] = useState("");
  const pedido = useRef(0);

  const carregar = useCallback(async () => {
    const id = ++pedido.current;
    setCarregando(true);
    setErro(null);
    try {
      const r = await listar({ data: { shopId, ano } });
      if (id === pedido.current) setResposta(r);
    } catch (e) {
      if (id === pedido.current) {
        setResposta(null);
        setErro(mensagem(e, "Não foi possível carregar os feriados da sua região agora."));
      }
    } finally {
      if (id === pedido.current) setCarregando(false);
    }
  }, [listar, shopId, ano]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function gravar(corpo: Parameters<typeof definir>[0]["data"]) {
    if (salvando) return false;
    setSalvando(true);
    setErro(null);
    try {
      await definir({ data: corpo });
      await carregar();
      return true;
    } catch (e) {
      const texto = mensagem(e, "Não foi possível salvar agora. Tente de novo.");
      // mostra o que ficou de fato gravado (o servidor pode ter concluído antes da falha)
      await carregar();
      setErro(texto);
      return false;
    } finally {
      setSalvando(false);
    }
  }

  async function fecharDiaProprio(e: React.FormEvent) {
    e.preventDefault();
    if (!resposta) return;
    if (!novaData || !novoNome.trim()) {
      setErro("Escolha a data e dê um nome ao dia fechado.");
      return;
    }
    const ok = await gravar({
      tipo: "proprio",
      shopId,
      ano: Number(novaData.slice(0, 4)),
      data: novaData,
      nome: novoNome.trim(),
      fechado: true,
    });
    if (ok) {
      // mostra o ano do dia fechado (pode ser o próximo)
      setAno(Number(novaData.slice(0, 4)));
      setNovaData("");
      setNovoNome("");
    }
  }

  const podeEditar = resposta?.podeEditar ?? false;
  const anoAtual = resposta?.ano;
  const limites = resposta
    ? { min: `${Math.min(...resposta.anos)}-01-01`, max: `${Math.max(...resposta.anos)}-12-31` }
    : null;

  return (
    <Card className="p-4 space-y-4" aria-busy={carregando || salvando}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <CalendarOff className="h-4 w-4" aria-hidden /> Feriados da sua cidade e do seu estado
          </h2>
          <p className="text-sm text-muted-foreground">
            {resposta?.municipio ? `${resposta.municipio.nome}/${resposta.municipio.uf}. ` : ""}
            {podeEditar || !resposta
              ? "Sugestões: o estabelecimento só fecha nos que você ligar."
              : "Só a gestão do estabelecimento muda os feriados. Aqui você vê em quais o estabelecimento fecha."}
          </p>
        </div>
        <div role="group" aria-label="Ano dos feriados da região" className="flex gap-1">
          {(resposta?.anos ?? []).map((a) => (
            <Button
              key={a}
              type="button"
              size="sm"
              variant={a === anoAtual ? "default" : "outline"}
              aria-pressed={a === anoAtual}
              disabled={salvando}
              onClick={() => setAno(a)}
            >
              {a}
            </Button>
          ))}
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
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Carregando os feriados da região…
        </p>
      ) : resposta && !resposta.municipio ? (
        <p role="status" className="text-sm text-muted-foreground">
          Escolha o município do estabelecimento em{" "}
          <Link to="/admin/configuracoes" className="text-primary underline">
            Configurações
          </Link>{" "}
          para ver os feriados da cidade e do estado.
        </p>
      ) : resposta && !resposta.carregado ? (
        <p role="status" className="text-sm text-muted-foreground">
          Ainda não temos os feriados de {resposta.ano} da sua região. Se o estabelecimento fecha em
          algum dia, use &quot;Outro dia fechado&quot; abaixo.
        </p>
      ) : resposta && resposta.feriados.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          Nenhum feriado da cidade ou do estado em {resposta.ano} além dos nacionais.
        </p>
      ) : resposta ? (
        <ul className="divide-y">
          {resposta.feriados.map((f) => {
            const rotulo = `${f.nome} (${rotuloData(f.data)})`;
            return (
              <li key={f.data} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${f.passado ? "text-muted-foreground" : ""}`}>
                    {f.nome}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {rotuloData(f.data)}, {f.tipo === "estadual" ? "estadual" : "municipal"}
                    {f.passado && ", já passou"}
                  </p>
                  {!f.passado && f.fechado && avisoDeAgendamentos(f.agendamentos, doRamo)}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant={f.fechado ? "destructive" : "outline"}>
                    {f.fechado ? "Fechado" : "Aberto"}
                  </Badge>
                  {podeEditar && (
                    <Switch
                      checked={f.fechado}
                      disabled={!f.podeFechar || salvando || carregando}
                      aria-label={`Fechar o estabelecimento em ${rotulo}`}
                      onCheckedChange={(v) =>
                        void gravar({
                          tipo: "regional",
                          shopId,
                          ano: resposta.ano,
                          datas: [f.data],
                          fechado: v,
                        })
                      }
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {resposta?.carregado && resposta.municipio && (
        <p className="text-xs text-muted-foreground">
          Fonte:{" "}
          <a href={FONTE_URL} target="_blank" rel="noreferrer" className="underline">
            conjunto aberto feriados-brasil
          </a>{" "}
          (licença MIT). Confira as datas: a lista pode ter falhas.
        </p>
      )}

      {resposta && resposta.foraDaLista.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Fechados que saíram da lista da sua região</p>
          <p className="text-xs text-muted-foreground">
            O município do estabelecimento mudou ou a fonte corrigiu a data. O estabelecimento
            continua fechado nesses dias até alguém da gestão reabrir.
          </p>
          <ul className="divide-y">
            {resposta.foraDaLista.map((d) => (
              <li key={d.data} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${d.passado ? "text-muted-foreground" : ""}`}>
                    {d.nome}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {rotuloData(d.data)}
                    {d.passado && ", já passou"}
                  </p>
                  {!d.passado && avisoDeAgendamentos(d.agendamentos, doRamo)}
                </div>
                {podeEditar && !d.passado && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={salvando}
                    aria-label={`Reabrir o estabelecimento em ${d.nome} (${rotuloData(d.data)})`}
                    onClick={() =>
                      void gravar({
                        tipo: "regional",
                        shopId,
                        ano: Number(d.data.slice(0, 4)),
                        datas: [d.data],
                        fechado: false,
                      })
                    }
                  >
                    Reabrir
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {resposta && (
        <div className="space-y-3 border-t pt-4">
          <h3 className="text-sm font-semibold">Outro dia fechado</h3>
          {resposta.diasFechados.length > 0 ? (
            <ul className="divide-y">
              {resposta.diasFechados.map((d) => (
                <li key={d.data} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-medium ${d.passado ? "text-muted-foreground" : ""}`}
                    >
                      {d.nome}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {rotuloData(d.data)}
                      {d.passado && ", já passou"}
                    </p>
                    {!d.passado && avisoDeAgendamentos(d.agendamentos, doRamo)}
                  </div>
                  {podeEditar && !d.passado && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={salvando}
                      aria-label={`Reabrir o estabelecimento em ${d.nome} (${rotuloData(d.data)})`}
                      onClick={() =>
                        void gravar({
                          tipo: "proprio",
                          shopId,
                          ano: Number(d.data.slice(0, 4)),
                          data: d.data,
                          fechado: false,
                        })
                      }
                    >
                      Reabrir
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              Nenhum outro dia fechado em {resposta.ano}.
            </p>
          )}
          {podeEditar && limites && (
            <form onSubmit={(e) => void fecharDiaProprio(e)} className="grid gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor={idData}>Data</Label>
                <Input
                  id={idData}
                  type="date"
                  min={limites.min}
                  max={limites.max}
                  value={novaData}
                  onChange={(e) => setNovaData(e.target.value)}
                  required
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={idNome}>Nome (ex.: Padroeiro, recesso)</Label>
                <Input
                  id={idNome}
                  value={novoNome}
                  maxLength={80}
                  onChange={(e) => setNovoNome(e.target.value)}
                  required
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={salvando}>
                  Fechar este dia
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Card>
  );
}
