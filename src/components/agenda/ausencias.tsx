import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CalendarOff, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CLASSE_DO_SELECT } from "@/components/agenda/blocks-panel";
import { HorariosParaResolver } from "@/components/agenda/horarios-para-resolver";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { periodoDoBloqueio, rotuloDoPeriodo } from "@/lib/agenda/bloqueio";
import {
  type Ausencia,
  decidirFolga,
  desfazerAusencia,
  listarAusencias,
  naoVouHoje,
  pedirFolga,
} from "@/lib/ausencia.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { hojeNaLoja } from "@/lib/shop-clock";

type Props = {
  shopId: string;
  fuso: string;
  /** a agenda da própria pessoa; sem ela, é a tela da equipe */
  propria?: string;
  /** na tela da equipe: de quem se pode registrar a ausência de hoje */
  profissionais?: Array<{ id: string; name: string }>;
  /** a agenda abriu ou fechou */
  onMudou?: () => void;
};
type Aberto = "hoje" | "folga" | null;

const paraResolver = (n: number) =>
  n === 1 ? "1 horário para resolver" : `${n} horários para resolver`;

const situacaoDe = (a: Ausencia) =>
  a.situacao === "pedida" ? "Aguardando aprovação" : a.tipo === "hoje" ? "Ausente" : "Aprovada";

export function Ausencias({ shopId, fuso, propria, profissionais, onMudou }: Props) {
  const id = useId();
  const listarFn = useServerFn(listarAusencias);
  const hojeFn = useServerFn(naoVouHoje);
  const folgaFn = useServerFn(pedirFolga);
  const decidirFn = useServerFn(decidirFolga);
  const desfazerFn = useServerFn(desfazerAusencia);
  const cliente = useQueryClient();
  const chave = ["ausencias", shopId];
  const lista = useQuery({
    queryKey: chave,
    queryFn: () => listarFn({ data: { shopId } }),
    refetchInterval: 60_000,
  });

  const [aberto, setAberto] = useState<Aberto>(null);
  const [quem, setQuem] = useState("");
  const [motivo, setMotivo] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [resolvendo, setResolvendo] = useState<{
    id: string;
    profissionalId: string;
    nome: string;
  } | null>(null);

  const acao = useMutation({
    mutationFn: (feito: () => Promise<string>) => feito(),
    onSuccess: (mensagem) => {
      toast.success(mensagem);
      setAberto(null);
      void cliente.invalidateQueries({ queryKey: chave });
      onMudou?.();
    },
    onError: (e) => {
      const mensagem = mensagemDeErroParaTela(e);
      if (aberto) setErro(mensagem);
      else toast.error(mensagem);
      void cliente.invalidateQueries({ queryKey: chave });
    },
  });
  const ocupado = acao.isPending;

  function abrir(qual: Exclude<Aberto, null>) {
    setMotivo("");
    setErro(null);
    setQuem(propria ?? "");
    setDe(hojeNaLoja(new Date(), fuso));
    setAte(hojeNaLoja(new Date(), fuso));
    setAberto(qual);
  }

  function confirmar() {
    if (!quem) return setErro("Escolha o profissional.");
    if (aberto === "hoje") {
      acao.mutate(async () => {
        const { marcados } = await hojeFn({ data: { professionalId: quem, motivo } });
        const horarios = marcados > 0 ? ` ${paraResolver(marcados)}.` : "";
        return propria
          ? "A sua agenda de hoje foi fechada e a equipe foi avisada."
          : `A agenda de hoje foi fechada.${horarios}`;
      });
      return;
    }
    const periodo = periodoDoBloqueio(
      {
        quando: "varios_dias",
        de,
        ate,
        diaInteiro: true,
        profissionalId: "",
        diaDaSemana: 0,
        semFim: false,
        motivo: "folga",
        qual: "",
        detalhe: "",
        inicio: "",
        fim: "",
      },
      fuso,
    );
    if (!periodo.ok) return setErro(periodo.erro);
    acao.mutate(async () => {
      const { aprovada } = await folgaFn({
        data: { professionalId: quem, inicio: periodo.startsAt, fim: periodo.endsAt, motivo },
      });
      return aprovada
        ? "Folga registrada. A agenda desse período foi fechada."
        : "Pedido enviado. A agenda continua aberta até a aprovação.";
    });
  }

  const linhas = (lista.data ?? []).filter((a) => !propria || a.minha);
  // a equipe sem nada a resolver e sem ninguém para registrar não ganha um quadro vazio
  if (!propria && !profissionais?.length && lista.isSuccess && linhas.length === 0) return null;

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <CalendarOff className="h-4 w-4" aria-hidden="true" />
          {propria ? "Ausências e folgas" : "Ausências e pedidos de folga"}
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={ocupado}
            onClick={() => abrir("hoje")}
          >
            {propria ? "Não vou hoje" : "Registrar ausência de hoje"}
          </Button>
          {propria && (
            <Button
              variant="outline"
              className="min-h-11"
              disabled={ocupado}
              onClick={() => abrir("folga")}
            >
              Pedir folga
            </Button>
          )}
        </div>
      </div>

      {lista.isError ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          Não deu para carregar as ausências.
          <Button size="sm" variant="outline" onClick={() => void lista.refetch()}>
            Tentar de novo
          </Button>
        </div>
      ) : lista.isPending ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Carregando…
        </p>
      ) : linhas.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Nenhuma de hoje em diante.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {linhas.map((a) => {
            const periodo = rotuloDoPeriodo(a.inicio, a.fim, fuso);
            const nome = `${a.profissional}, ${periodo}`;
            return (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-2"
              >
                <div className="min-w-0">
                  <div className="break-words text-sm font-medium">{propria ? periodo : nome}</div>
                  <div className="text-xs text-muted-foreground">
                    {situacaoDe(a)}
                    {a.marcados > 0 && `. ${paraResolver(a.marcados)}`}
                  </div>
                  {a.motivo && (
                    <div className="break-words text-xs text-muted-foreground">{a.motivo}</div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {!propria && a.situacao === "ativa" && a.marcados > 0 && (
                    <Button
                      size="sm"
                      className="min-h-11"
                      disabled={ocupado}
                      aria-label={`Resolver os horários de ${nome}`}
                      onClick={() =>
                        setResolvendo({ id: a.id, profissionalId: a.profissional_id, nome })
                      }
                    >
                      Resolver
                    </Button>
                  )}
                  {a.decide && a.situacao === "pedida" && (
                    <>
                      <Button
                        size="sm"
                        className="min-h-11"
                        disabled={ocupado}
                        aria-label={`Aprovar a folga de ${nome}`}
                        onClick={() =>
                          acao.mutate(async () => {
                            await decidirFn({ data: { id: a.id, aprovar: true } });
                            return "Folga aprovada.";
                          })
                        }
                      >
                        Aprovar
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="min-h-11"
                        disabled={ocupado}
                        aria-label={`Recusar a folga de ${nome}`}
                        onClick={() =>
                          acao.mutate(async () => {
                            await decidirFn({ data: { id: a.id, aprovar: false } });
                            return "Folga recusada.";
                          })
                        }
                      >
                        Recusar
                      </Button>
                    </>
                  )}
                  {a.decide && a.situacao === "ativa" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-11"
                      disabled={ocupado}
                      aria-label={`Desfazer a ausência de ${nome}`}
                      onClick={() =>
                        acao.mutate(async () => {
                          await desfazerFn({ data: { id: a.id } });
                          return "A agenda foi reaberta.";
                        })
                      }
                    >
                      Desfazer
                    </Button>
                  )}
                  {a.minha && a.situacao === "pedida" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-11"
                      disabled={ocupado}
                      aria-label={`Retirar o pedido de ${periodo}`}
                      onClick={() =>
                        acao.mutate(async () => {
                          await desfazerFn({ data: { id: a.id } });
                          return "Pedido retirado.";
                        })
                      }
                    >
                      Retirar pedido
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {resolvendo && (
        <HorariosParaResolver
          ausenciaId={resolvendo.id}
          profissionalId={resolvendo.profissionalId}
          nome={resolvendo.nome}
          fuso={fuso}
          aoFechar={() => setResolvendo(null)}
          onMudou={onMudou}
        />
      )}

      <Dialog open={aberto !== null} onOpenChange={(v) => !v && !ocupado && setAberto(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {aberto === "folga"
                ? "Pedir folga"
                : propria
                  ? "Não vou hoje"
                  : "Registrar ausência de hoje"}
            </DialogTitle>
            <DialogDescription>
              {aberto === "folga"
                ? "Escolha o primeiro e o último dia."
                : "A agenda fecha de agora até o fim do dia. Os horários já marcados continuam na lista para a equipe resolver."}
            </DialogDescription>
          </DialogHeader>
          {aberto !== null && !propria && (
            <div className="space-y-1">
              <Label htmlFor={`${id}-quem`}>Profissional</Label>
              <select
                id={`${id}-quem`}
                className={CLASSE_DO_SELECT}
                value={quem}
                onChange={(e) => setQuem(e.target.value)}
              >
                <option value="">Escolha</option>
                {profissionais?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {aberto === "folga" && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor={`${id}-de`}>De</Label>
                <Input
                  id={`${id}-de`}
                  type="date"
                  value={de}
                  onChange={(e) => setDe(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-ate`}>Até</Label>
                <Input
                  id={`${id}-ate`}
                  type="date"
                  value={ate}
                  onChange={(e) => setAte(e.target.value)}
                />
              </div>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor={`${id}-motivo`}>Motivo (opcional)</Label>
            <Textarea
              id={`${id}-motivo`}
              value={motivo}
              maxLength={300}
              aria-describedby={`${id}-aviso`}
              onChange={(e) => setMotivo(e.target.value)}
            />
            <p id={`${id}-aviso`} className="text-xs text-muted-foreground">
              Só a gestão lê. Não escreva dado de saúde.
            </p>
          </div>
          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={ocupado} onClick={() => setAberto(null)}>
              Voltar
            </Button>
            <Button disabled={ocupado} onClick={confirmar}>
              {ocupado && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {aberto === "folga" ? "Enviar pedido" : "Confirmar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
