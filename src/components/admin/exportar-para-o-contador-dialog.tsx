import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { dataCurta } from "@/lib/clientes/data-curta";
import { baixarCsv } from "@/lib/comum/csv";
import { dataPuraBR } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { separarDevolucoes } from "@/lib/financeiro/devolucoes";
import {
  PrecisaEntrarDeNovo,
  ROTULO_DO_MOTIVO,
  csvDoContador,
  esteMes,
  lerAjustesDoContador,
  lerExportacoesDoContador,
  lerParaOContador,
  mesPassado,
  nomeDoArquivoDoContador,
  problemaNoPeriodo,
  type ArquivoDoContador,
  type Periodo,
  type PeriodoComAjustes,
} from "@/lib/financeiro/exportar-para-o-contador";
import { diaNaLoja, horarioNaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

const ESCOLHAS = [
  { valor: "passado", rotulo: "Mês passado" },
  { valor: "este", rotulo: "Este mês até hoje" },
  { valor: "outro", rotulo: "Outro período" },
] as const;

const brl = (centavos: number) =>
  (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const doPeriodo = (p: Periodo) => `${dataPuraBR(p.de)} a ${dataPuraBR(p.ate)}`;
const linhas = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "linha" : "linhas"}`;

function Totais({ totais }: { totais: ArquivoDoContador["totais"] }) {
  const { devolucoes, despesas, resultado } = separarDevolucoes(totais);
  const itens = [
    ["Receitas", totais.receitas_centavos],
    ["Devoluções e contestações", devolucoes],
    ["Despesas", despesas],
    ["Resultado (antes das comissões)", resultado],
    ["Comissões lançadas (competência)", totais.comissoes_centavos],
    ["Comissões pagas (despesa)", totais.comissoes_pagas_centavos],
  ] as const;
  return (
    <dl className="space-y-1">
      {itens.map(([nome, valor]) => (
        <div key={nome} className="flex justify-between gap-3">
          <dt>{nome}</dt>
          <dd className="font-medium tabular-nums">{brl(valor)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Um período já enviado que mudou: o que mudou (ou "não dá para comparar") e o botão de baixar de novo. */
function CartaoDePeriodo({
  p,
  fuso,
  baixando,
  ocupado,
  onBaixar,
}: {
  p: PeriodoComAjustes;
  fuso: string;
  baixando: boolean;
  ocupado: boolean;
  onBaixar: () => void;
}) {
  return (
    <li className="space-y-2 rounded-md border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">{doPeriodo(p)}</p>
          <p className="text-xs text-muted-foreground">
            Enviado em {dataCurta(diaNaLoja(p.baixado_em, fuso), fuso)}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="min-h-11"
          disabled={ocupado}
          aria-busy={baixando}
          onClick={onBaixar}
        >
          {baixando ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
          {baixando ? "Baixando…" : "Baixar de novo"}
        </Button>
      </div>
      {p.comparavel ? (
        <ul className="space-y-1">
          {p.ajustes.map((a, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-2">
              <span>
                {ROTULO_DO_MOTIVO[a.motivo]}
                {a.codigo ? ` · ${a.codigo}` : ""}
                {" · "}
                {a.motivo === "mudou_de_dia" && a.dia_novo
                  ? `${dataPuraBR(a.dia)} → ${dataPuraBR(a.dia_novo)}`
                  : dataPuraBR(a.dia)}
              </span>
              <span className="tabular-nums">{brl(a.centavos)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">Não dá para comparar: baixado antes deste recurso.</p>
      )}
    </li>
  );
}

/** Botão e janela do arquivo do contador. Só para a dona e a sócia: quem confere é o banco. */
export function ExportarParaOContadorDialog({ shopId, fuso }: { shopId: string; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const [aberto, setAberto] = useState(false);
  const [escolha, setEscolha] = useState<(typeof ESCOLHAS)[number]["valor"]>("passado");
  const [outro, setOutro] = useState<Periodo>(() => mesPassado(new Date(), fuso));
  const [gerando, setGerando] = useState(false);
  const [baixandoPeriodo, setBaixandoPeriodo] = useState<string | null>(null);
  // qualquer download em curso (o do formulário OU um "Baixar de novo" de período): trava os OUTROS gatilhos
  // para não sair dois downloads ao mesmo tempo. É o mesmo "ocupado" que os cartões de período já usavam.
  const ocupado = gerando || baixandoPeriodo !== null;
  const [erro, setErro] = useState<string | null>(null);
  const [entrarDeNovo, setEntrarDeNovo] = useState(false);
  const [gerado, setGerado] = useState<{ periodo: Periodo; arquivo: ArquivoDoContador } | null>(
    null,
  );
  const navigate = useNavigate();
  const qc = useQueryClient();
  const chave = ["exportacoes-para-o-contador", shopId];
  const chaveAjustes = ["ajustes-do-contador", shopId];
  const feitas = useQuery({
    queryKey: chave,
    enabled: aberto,
    queryFn: () => lerExportacoesDoContador(shopId),
  });
  const ajustes = useQuery({
    queryKey: chaveAjustes,
    enabled: aberto,
    queryFn: () => lerAjustesDoContador(shopId),
  });

  const periodo =
    escolha === "outro" ? outro : (escolha === "este" ? esteMes : mesPassado)(new Date(), fuso);

  function limpar() {
    setErro(null);
    setEntrarDeNovo(false);
    setGerado(null);
  }

  /**
   * Baixa o CSV do período. `marca` diz qual botão gira: "form" (o do formulário) ou a chave de um período
   * ("de|ate") quando é o "Baixar de novo" de um período já enviado que mudou.
   */
  async function baixar(p: Periodo, marca: "form" | string) {
    limpar();
    const problema = problemaNoPeriodo(p);
    if (problema) {
      setErro(problema);
      return;
    }
    if (marca === "form") setGerando(true);
    else setBaixandoPeriodo(marca);
    try {
      const arquivo = await lerParaOContador(shopId, p);
      if (
        arquivo.lancamentos.length + arquivo.comissoes.length + arquivo.comissoes_pagas.length ===
        0
      ) {
        setErro(
          "Não há lançamentos, comissões nem comissões pagas neste período. Escolha outras datas.",
        );
        return;
      }
      baixarCsv(nomeDoArquivoDoContador(p), csvDoContador(arquivo));
      setGerado({ periodo: p, arquivo });
      toast.success("Arquivo do contador gerado.");
    } catch (e) {
      if (e instanceof PrecisaEntrarDeNovo) setEntrarDeNovo(true);
      else setErro(mensagemDeErroParaTela(e));
    } finally {
      if (marca === "form") setGerando(false);
      else setBaixandoPeriodo(null);
      void qc.invalidateQueries({ queryKey: chave });
      void qc.invalidateQueries({ queryKey: chaveAjustes });
    }
  }

  async function sairEEntrar() {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    await navigate({ to: "/login", search: { redirect: "/admin/financeiro" } });
  }

  return (
    <Dialog
      open={aberto}
      onOpenChange={(abrir) => {
        setAberto(abrir);
        limpar();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="min-h-11">
          <Download aria-hidden />
          Exportar para o contador
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Exportar para o contador</DialogTitle>
          <DialogDescription>
            O arquivo abre no Excel e no Google Planilhas, com receitas, despesas, devoluções e
            comissões, uma por linha. A dona recebe um e-mail a cada exportação.
          </DialogDescription>
        </DialogHeader>

        <fieldset className="space-y-3" disabled={ocupado}>
          <legend className="text-sm font-medium">Qual período</legend>
          <div className="flex flex-wrap gap-2">
            {ESCOLHAS.map((e) => (
              <label
                key={e.valor}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input
                  type="radio"
                  name="exportar-contador-periodo"
                  checked={escolha === e.valor}
                  onChange={() => {
                    setEscolha(e.valor);
                    limpar();
                  }}
                  className="accent-primary"
                />
                {e.rotulo}
              </label>
            ))}
          </div>
          {escolha === "outro" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(["de", "ate"] as const).map((ponta) => (
                <div key={ponta} className="space-y-1">
                  <Label htmlFor={`contador-${ponta}`}>{ponta === "de" ? "De" : "Até"}</Label>
                  <Input
                    id={`contador-${ponta}`}
                    type="date"
                    className="min-h-11"
                    value={outro[ponta]}
                    onChange={(ev) => {
                      setOutro({ ...outro, [ponta]: ev.target.value });
                      limpar();
                    }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{doPeriodo(periodo)}</p>
          )}
        </fieldset>

        <p className="text-sm text-muted-foreground">
          {doRamo(
            "Nome, telefone e e-mail de cliente não vão: só o código do atendimento ou da comanda. A descrição das despesas vai como foi escrita. A comissão tem duas colunas próprias — lançada (competência) e paga (despesa realizada) — e nenhuma entra nas saídas, para o contador não contar a mesma comissão duas vezes. A comissão paga é a despesa reconhecida, não o dinheiro desembolsado (um adiantamento pode reduzir o desembolso); somada às saídas, ela fecha com as despesas do Financeiro.",
          )}
        </p>

        {entrarDeNovo && (
          <div role="alert" className="space-y-2 rounded-md border border-border p-3 text-sm">
            <p>
              Por segurança, exportar pede que você tenha entrado há pouco. Entre de novo e você
              volta para o Financeiro.
            </p>
            <Button className="min-h-11" onClick={() => void sairEEntrar()}>
              Entrar de novo
            </Button>
          </div>
        )}

        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}

        {gerado && (
          <section
            role="status"
            aria-label="Totais do arquivo"
            className="space-y-2 rounded-md border border-border p-3 text-sm"
          >
            <p className="font-medium">Arquivo de {doPeriodo(gerado.periodo)}</p>
            <Totais totais={gerado.arquivo.totais} />
          </section>
        )}

        <section aria-labelledby="ajustes-periodos-enviados" className="space-y-2">
          <h3 id="ajustes-periodos-enviados" className="text-sm font-medium">
            Ajustes de períodos já enviados
          </h3>
          <p className="text-sm text-muted-foreground">
            Períodos que você já baixou e que mudaram depois — uma venda que trocou de mês, um
            estorno, uma correção. Baixe de novo para o contador ter a versão certa.
          </p>
          {ajustes.isPending ? (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          ) : ajustes.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Não foi possível ver os períodos que mudaram.</span>
              <Button size="sm" variant="outline" onClick={() => void ajustes.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : ajustes.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum período enviado mudou.</p>
          ) : (
            <ul className="space-y-2">
              {ajustes.data.map((p) => {
                const marca = `${p.de}|${p.ate}`;
                return (
                  <CartaoDePeriodo
                    key={marca}
                    p={p}
                    fuso={fuso}
                    baixando={baixandoPeriodo === marca}
                    ocupado={ocupado}
                    onBaixar={() => void baixar({ de: p.de, ate: p.ate }, marca)}
                  />
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="exportacoes-do-contador" className="space-y-2">
          <h3 id="exportacoes-do-contador" className="text-sm font-medium">
            Últimas exportações
          </h3>
          {feitas.isPending ? (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          ) : feitas.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Não foi possível carregar as exportações.</span>
              <Button size="sm" variant="outline" onClick={() => void feitas.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : feitas.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ninguém exportou para o contador ainda.</p>
          ) : (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sm" tabIndex={0}>
              {feitas.data.map((x) => (
                <li key={x.id}>
                  {dataCurta(diaNaLoja(x.quando, fuso), fuso)} às {horarioNaLoja(x.quando, fuso)},{" "}
                  {x.quem ?? "Pessoa sem nome no perfil"}: {doPeriodo(x)}, {linhas(x.quantidade)}
                </li>
              ))}
            </ul>
          )}
        </section>

        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={() => setAberto(false)}>
            Fechar
          </Button>
          <Button
            className="min-h-11"
            disabled={ocupado}
            aria-busy={gerando}
            onClick={() => void baixar(periodo, "form")}
          >
            {gerando ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
            {gerando ? "Gerando…" : "Baixar arquivo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
