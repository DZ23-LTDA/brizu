import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ArquivosDaNota } from "@/components/fiscal/arquivos-da-nota";
import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { RECUSAS } from "@/lib/fiscal/emissor";
import {
  GRUPOS,
  JEITOS_DE_RESOLVER,
  mesAnterior,
  nomeDoMes,
  ORDEM_DOS_GRUPOS,
  podeMarcar,
  RECUSAS_DA_MARCA,
  textoDoPrazo,
  textosDaLinha,
  type Grupo,
  type JeitoDeResolver,
  type LinhaDoMes,
  type NotasDoMes,
} from "@/lib/fiscal/notas-do-mes";
import {
  desfazerResolvidaFora,
  gravarDiaDoContador,
  resolverForaDoBrizu,
  verNotasDoMes,
} from "@/lib/fiscal/notas-do-mes.functions";
import { inicioDoMes, inicioDoMesSeguinte } from "@/lib/shop-clock";

const RECUSAS_DAQUI = { ...RECUSAS, ...RECUSAS_DA_MARCA };
const codigoDaComanda = (id: string) => `Comanda ${id.slice(0, 8)}`;
type Antes = { fechadaEm: string; comandaId: string } | null;

export function NotasDoMesDaLoja({ shopId, fuso }: { shopId: string; fuso: string }) {
  const qc = useQueryClient();
  const ver = useServerFn(verNotasDoMes);
  // nulo: quem escolhe é o banco (o mês que falta entregar e o primeiro grupo com comanda)
  const [mes, setMes] = useState<string | null>(null);
  const [grupo, setGrupo] = useState<Grupo | null>(null);
  const [marcando, setMarcando] = useState<LinhaDoMes | null>(null);
  const [desfazendo, setDesfazendo] = useState<LinhaDoMes | null>(null);

  const consulta = useInfiniteQuery({
    queryKey: ["notas-do-mes", shopId, mes, grupo],
    initialPageParam: null as Antes,
    queryFn: ({ pageParam }) => ver({ data: { shopId, mes, grupo, antes: pageParam } }),
    getNextPageParam: (ultima): Antes => {
      const fim = ultima.ok && ultima.temMais ? ultima.linhas.at(-1) : undefined;
      return fim ? { fechadaEm: fim.fechadaEm, comandaId: fim.comandaId } : null;
    },
    // trocar de grupo no mesmo mês não desmonta os botões, para o foco não se perder
    placeholderData: (anterior, q) => (q?.queryKey[2] === mes ? anterior : undefined),
  });
  const reler = () => qc.invalidateQueries({ queryKey: ["notas-do-mes", shopId] });

  if (consulta.isPending)
    return (
      <Skeleton role="status" aria-label="Carregando as notas do mês" className="h-64 w-full" />
    );
  if (!consulta.data)
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as notas do mês."
        onTentar={() => void consulta.refetch()}
        tentando={consulta.isFetching}
      />
    );
  const paginas = consulta.data.pages;
  const recusada = paginas.find((p) => !p.ok);
  if (recusada && !recusada.ok) return <p role="alert">{RECUSAS[recusada.porque]}</p>;
  const lidas = paginas.filter((p) => p.ok);
  const d = lidas[0]!;
  const atual = grupo ?? d.grupo;
  const trocando = consulta.isPlaceholderData;
  // a mesma comanda pode vir em duas páginas se alguém mexer no meio
  const linhas = [...new Map(lidas.flatMap((p) => p.linhas).map((l) => [l.comandaId, l])).values()];
  const total = ORDEM_DOS_GRUPOS.reduce((soma, g) => soma + d.contagens[g], 0);
  const irPara = (outro: string) => {
    setMes(outro);
    setGrupo(null);
  };
  const feito = (aviso: string) => {
    // fica no grupo em que a pessoa está trabalhando, mesmo que ele esvazie
    setGrupo(atual);
    toast.success(aviso);
    void reler();
    void qc.invalidateQueries({ queryKey: ["comanda-nota", shopId] });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          className="min-h-11 min-w-11"
          aria-label={`Ver ${nomeDoMes(mesAnterior(d.mes))}`}
          onClick={() => irPara(mesAnterior(d.mes))}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <h2 className="text-lg font-semibold" aria-live="polite">
          {nomeDoMes(d.mes)}
        </h2>
        <Button
          variant="outline"
          className="min-h-11 min-w-11"
          aria-label={`Ver ${nomeDoMes(inicioDoMesSeguinte(d.mes))}`}
          disabled={d.mes >= inicioDoMes(d.hoje)}
          onClick={() => irPara(inicioDoMesSeguinte(d.mes))}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>

      <EnvioFechado d={d} />
      <PrazoDoContador
        key={d.diaDoContador}
        shopId={shopId}
        d={d}
        onMudou={() => {
          // o dia muda qual mês o banco escolhe: a pessoa continua no que está vendo
          setMes(d.mes);
          void reler();
        }}
      />

      {total === 0 ? (
        <p className="text-sm text-muted-foreground">
          {d.contagens.sem_valor === 0
            ? "Nenhuma comanda fechada neste mês."
            : "Nenhuma comanda com serviço a pôr em nota neste mês."}
        </p>
      ) : (
        <>
          <div role="group" aria-label="Situação da nota" className="flex flex-wrap gap-2">
            {ORDEM_DOS_GRUPOS.map((g) => (
              <Button
                key={g}
                variant={g === atual ? "default" : "outline"}
                className="min-h-11"
                aria-pressed={g === atual}
                onClick={() => setGrupo(g)}
              >
                {GRUPOS[g]} ({d.contagens[g]})
              </Button>
            ))}
          </div>
          <section aria-label={GRUPOS[atual]} aria-busy={trocando}>
            {trocando ? (
              <Skeleton role="status" aria-label="Carregando a lista" className="h-40 w-full" />
            ) : linhas.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma comanda aqui.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {linhas.map((l) => (
                  <Linha
                    key={l.comandaId}
                    l={l}
                    fuso={fuso}
                    podeEnviar={d.aberto && d.usaEmissor}
                    onMarcar={() => setMarcando(l)}
                    onDesfazer={() => setDesfazendo(l)}
                  />
                ))}
              </ul>
            )}
            {consulta.hasNextPage && !trocando ? (
              <div className="mt-4 space-y-2">
                {consulta.isFetchNextPageError ? (
                  <p role="alert" className="text-sm">
                    Não foi possível carregar mais comandas. Tente de novo.
                  </p>
                ) : null}
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={consulta.isFetching}
                  onClick={() => void consulta.fetchNextPage()}
                >
                  {consulta.isFetchingNextPage ? "Carregando…" : "Ver mais comandas"}
                </Button>
              </div>
            ) : null}
          </section>
        </>
      )}

      <p className="text-sm text-muted-foreground">
        {d.contagens.sem_valor > 0
          ? `${d.contagens.sem_valor === 1 ? "1 comanda ficou" : `${d.contagens.sem_valor} comandas ficaram`} fora da lista: só com produto, ou com o serviço sem valor. `
          : ""}
        Venda de pacote e sinal que ficou com o estabelecimento não são comanda e não aparecem aqui.
      </p>

      {marcando ? (
        <MarcarResolvida
          key={marcando.comandaId}
          shopId={shopId}
          linha={marcando}
          onFechar={() => setMarcando(null)}
          onFeito={() => feito("Comanda marcada como resolvida.")}
        />
      ) : null}
      {desfazendo?.fora ? (
        <DesfazerMarca
          shopId={shopId}
          linha={desfazendo}
          id={desfazendo.fora.id}
          onFechar={() => setDesfazendo(null)}
          onFeito={() => feito("Marca desfeita.")}
        />
      ) : null}
    </div>
  );
}

/** Enquanto o app não envia nota, a lista serve para conferir o mês. Não é defeito, e o texto diz isso. */
function EnvioFechado({ d }: { d: NotasDoMes }) {
  if (d.aberto && d.usaEmissor) return null;
  return (
    <div role="note" className="space-y-1 rounded-md border bg-muted/40 p-4 text-sm">
      <p>
        {d.aberto
          ? "O estabelecimento ainda não usa um emissor pelo Brizu."
          : "O envio de notas pelo Brizu ainda não está aberto."}{" "}
        Use esta lista para conferir o mês com o contador.
      </p>
      {d.situacao === "ja_emito" ? (
        <p>Você emite por outro sistema: marque aqui as que já saíram.</p>
      ) : (
        <Link
          to="/admin/nota-fiscal"
          className="inline-flex min-h-11 items-center underline underline-offset-4"
        >
          {d.situacao === null
            ? "Responder como está a nota no seu estabelecimento"
            : "Ver a configuração em Nota fiscal"}
        </Link>
      )}
    </div>
  );
}

function PrazoDoContador({
  shopId,
  d,
  onMudou,
}: {
  shopId: string;
  d: NotasDoMes;
  onMudou: () => void;
}) {
  const id = useId();
  const gravar = useServerFn(gravarDiaDoContador);
  const [editando, setEditando] = useState(false);
  const [dia, setDia] = useState(d.diaDoContador === null ? "" : String(d.diaDoContador));
  const numero = /^\d{1,2}$/.test(dia) ? Number(dia) : 0;
  const serve = numero >= 1 && numero <= 28;
  const envio = useMutation({
    mutationFn: (novo: number | null) => gravar({ data: { shopId, dia: novo } }),
    onSuccess: (r, novo) => {
      if (!r.ok) {
        toast.error(RECUSAS[r.porque]);
        return;
      }
      toast.success(novo === null ? "Dia tirado." : "Dia salvo.");
      setEditando(false);
      onMudou();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const salvar = (e: FormEvent) => {
    e.preventDefault();
    if (serve && !envio.isPending) envio.mutate(numero);
  };

  if (editando)
    return (
      <form onSubmit={salvar} className="space-y-3 rounded-md border p-4">
        <div className="space-y-1.5">
          <Label htmlFor={id}>Até que dia do mês seguinte o contador quer as notas?</Label>
          <Input
            id={id}
            inputMode="numeric"
            maxLength={2}
            autoComplete="off"
            className="min-h-11 max-w-24"
            value={dia}
            aria-invalid={dia !== "" && !serve}
            aria-describedby={`${id}-ajuda`}
            onChange={(e) => setDia(e.target.value)}
          />
          <p id={`${id}-ajuda`} className="text-sm text-muted-foreground">
            De 1 a 28. Quem diz o dia é o seu contador.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-11" disabled={!serve || envio.isPending}>
            {envio.isPending ? "Salvando…" : "Salvar dia"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setEditando(false)}
          >
            Cancelar
          </Button>
          {d.diaDoContador !== null ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={envio.isPending}
              onClick={() => envio.mutate(null)}
            >
              Tirar o dia
            </Button>
          ) : null}
        </div>
      </form>
    );
  if (d.diaDoContador === null)
    return (
      <Button variant="link" className="min-h-11 px-0" onClick={() => setEditando(true)}>
        Informar o dia combinado com o contador
      </Button>
    );
  return (
    <section aria-labelledby={`${id}-titulo`} className="rounded-md border p-4">
      <h3 id={`${id}-titulo`} className="text-sm font-medium">
        Dia combinado com o contador
      </h3>
      <p className="mt-1 text-sm">
        {textoDoPrazo(d, d.diaDoContador, d.contagens.atencao + d.contagens.sem_nota)}
      </p>
      <Button variant="link" className="min-h-11 px-0" onClick={() => setEditando(true)}>
        Mudar o dia
      </Button>
    </section>
  );
}

function Linha({
  l,
  fuso,
  podeEnviar,
  onMarcar,
  onDesfazer,
}: {
  l: LinhaDoMes;
  fuso: string;
  podeEnviar: boolean;
  onMarcar: () => void;
  onDesfazer: () => void;
}) {
  const nome = codigoDaComanda(l.comandaId);
  return (
    <li className="space-y-2 p-4 text-sm">
      <div className="flex flex-wrap justify-between gap-x-4">
        <p className="font-medium">
          {nome}
          {l.numero ? `, nota nº ${l.numero}` : ""}
        </p>
        <p className="font-medium tabular-nums">{formatCents(l.valorCentavos)}</p>
      </div>
      <p className="text-muted-foreground">Fechada em {formatDateTimeLocal(l.fechadaEm, fuso)}</p>
      {textosDaLinha(l, podeEnviar).map((t) => (
        <p key={t}>{t}</p>
      ))}
      {l.fora ? (
        <p className="text-muted-foreground">
          Marcado por {l.fora.por || "alguém da equipe"} em {formatDateTimeLocal(l.fora.em, fuso)}
        </p>
      ) : null}
      {!l.fora && l.notaId && (l.estado === "emitida" || l.estado === "cancelada") ? (
        <ArquivosDaNota id={l.notaId} pdf={l.temPdf} xml={l.temXml} />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link
          to="/admin/comandas"
          search={{ comanda: l.comandaId }}
          className="inline-flex min-h-11 items-center underline underline-offset-4"
        >
          Abrir a comanda<span className="sr-only"> {l.comandaId.slice(0, 8)}</span>
        </Link>
        {podeMarcar(l) ? (
          <Button variant="outline" className="min-h-11" onClick={onMarcar}>
            Já resolvi fora do Brizu<span className="sr-only">, {nome}</span>
          </Button>
        ) : null}
        {l.fora ? (
          <Button variant="outline" className="min-h-11" onClick={onDesfazer}>
            Desfazer<span className="sr-only"> a marca, {nome}</span>
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function MarcarResolvida({
  shopId,
  linha,
  onFechar,
  onFeito,
}: {
  shopId: string;
  linha: LinhaDoMes;
  onFechar: () => void;
  onFeito: () => void;
}) {
  const id = useId();
  const resolver = useServerFn(resolverForaDoBrizu);
  const [como, setComo] = useState<JeitoDeResolver | null>(null);
  const [numero, setNumero] = useState("");

  const confirmar = async () => {
    if (!como) throw new ErroComMensagemPronta("Escolha como a nota foi resolvida.");
    const digitado = como === "direto_no_emissor" ? numero.trim() : "";
    if (!/^\d{0,15}$/.test(digitado))
      throw new ErroComMensagemPronta("O número da nota tem só algarismos, até 15.");
    const r = await resolver({
      data: { shopId, comandaId: linha.comandaId, como, numero: digitado || null },
    });
    if (!r.ok) throw new ErroComMensagemPronta(RECUSAS_DAQUI[r.porque]);
    onFeito();
  };

  return (
    <ConfirmarAcao
      aberto
      onFechar={onFechar}
      destrutiva={false}
      titulo="Já resolvi fora do Brizu"
      rotuloConfirmar="Marcar como resolvida"
      onConfirmar={confirmar}
      descricao={
        <span className="block space-y-4 text-left">
          <span className="block">
            {codigoDaComanda(linha.comandaId)}, {formatCents(linha.valorCentavos)}. Marcada, ela
            deixa de aceitar nota pelo Brizu, para não sair em dobro. Dá para desfazer.
          </span>
          <span role="radiogroup" aria-label="Como foi resolvida" className="block">
            {(Object.keys(JEITOS_DE_RESOLVER) as JeitoDeResolver[]).map((j) => (
              <label key={j} className="flex min-h-11 items-center gap-2 text-foreground">
                <input
                  type="radio"
                  className="h-5 w-5"
                  name={`${id}-como`}
                  checked={como === j}
                  onChange={() => setComo(j)}
                />
                {JEITOS_DE_RESOLVER[j]}
              </label>
            ))}
          </span>
          {como === "direto_no_emissor" ? (
            <span className="block space-y-1.5">
              <Label htmlFor={`${id}-numero`}>Número da nota, se tiver</Label>
              <Input
                id={`${id}-numero`}
                inputMode="numeric"
                maxLength={15}
                autoComplete="off"
                className="min-h-11"
                value={numero}
                onChange={(e) => setNumero(e.target.value)}
              />
            </span>
          ) : null}
        </span>
      }
    />
  );
}

function DesfazerMarca({
  shopId,
  linha,
  id,
  onFechar,
  onFeito,
}: {
  shopId: string;
  linha: LinhaDoMes;
  id: string;
  onFechar: () => void;
  onFeito: () => void;
}) {
  const desfazer = useServerFn(desfazerResolvidaFora);
  return (
    <ConfirmarAcao
      aberto
      onFechar={onFechar}
      destrutiva={false}
      titulo="Desfazer a marca?"
      descricao={`${codigoDaComanda(linha.comandaId)} volta para a lista do mês e pode aceitar nota pelo Brizu de novo. O registro de quem marcou fica guardado.`}
      rotuloConfirmar="Desfazer a marca"
      onConfirmar={async () => {
        const r = await desfazer({ data: { shopId, id } });
        if (!r.ok) throw new ErroComMensagemPronta(RECUSAS_DAQUI[r.porque]);
        onFeito();
      }}
    />
  );
}
