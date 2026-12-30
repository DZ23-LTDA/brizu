import { useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Upload } from "lucide-react";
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
import { dataCurta } from "@/lib/clientes/data-curta";
import {
  conferirClientes,
  csvDoQueFicouDeFora,
  DECLARACAO,
  desfazerImportacao,
  explicarLinha,
  importarClientes,
  lerImportacoes,
  type LinhaConferida,
} from "@/lib/clientes/importar-clientes";
import {
  CAMPOS,
  LIMITE_DE_LINHAS,
  lerPlanilha,
  linhasParaImportar,
  modeloDaPlanilha,
  type Colunas,
  type LinhaDaPlanilha,
  type Planilha,
} from "@/lib/clientes/planilha-de-clientes";
import { baixarCsv } from "@/lib/comum/csv";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { diaNaLoja, horarioNaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

const numero = (n: number) => n.toLocaleString("pt-BR");
const clientes = (n: number, doRamo: TextoDoRamo) =>
  `${numero(n)} ${doRamo(n === 1 ? "cliente" : "clientes")}`;

/** Quantas linhas de fora aparecem na tela; a lista inteira vai no arquivo. */
const NA_TELA = 50;

type Conferida = {
  linhas: LinhaDaPlanilha[];
  resultado: LinhaConferida[];
  /** a mesma em cada nova tentativa deste envio: repetir não importa duas vezes */
  chave: string;
};
type Fazendo = "lendo" | "conferindo" | "importando" | null;

/** Botão e janela de importar clientes. Só para a gestão: quem confere é o banco. */
export function ImportarClientesDialog({
  shopId,
  fuso,
  onMudou,
}: {
  shopId: string;
  fuso: string;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const id = useId();
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [planilha, setPlanilha] = useState<Planilha | null>(null);
  const [colunas, setColunas] = useState<Colunas | null>(null);
  const [conferida, setConferida] = useState<Conferida | null>(null);
  const [declarou, setDeclarou] = useState(false);
  const [entraram, setEntraram] = useState<number | null>(null);
  const [fazendo, setFazendo] = useState<Fazendo>(null);
  const [erro, setErro] = useState<string | null>(null);
  // resposta de uma planilha que a pessoa já trocou não entra na tela
  const vez = useRef(0);

  function recomecar() {
    vez.current += 1;
    setPlanilha(null);
    setColunas(null);
    setConferida(null);
    setDeclarou(false);
    setEntraram(null);
    setFazendo(null);
    setErro(null);
  }

  async function conferir(p: Planilha, c: Colunas) {
    if (c.nome === null || c.telefone === null) return;
    const minha = ++vez.current;
    setConferida(null);
    setDeclarou(false);
    setErro(null);
    setFazendo("conferindo");
    const linhas = linhasParaImportar(p, c);
    try {
      const resultado = await conferirClientes(shopId, linhas);
      if (minha === vez.current) setConferida({ linhas, resultado, chave: crypto.randomUUID() });
    } catch (e) {
      if (minha === vez.current) setErro(mensagemDeErroParaTela(e));
    } finally {
      if (minha === vez.current) setFazendo(null);
    }
  }

  async function escolher(arquivo: File | undefined) {
    if (!arquivo) return;
    recomecar();
    const minha = vez.current;
    setFazendo("lendo");
    try {
      const lida = await lerPlanilha(arquivo);
      if (minha !== vez.current) return;
      setPlanilha(lida);
      setColunas(lida.colunas);
      setFazendo(null);
      await conferir(lida, lida.colunas);
    } catch (e) {
      if (minha !== vez.current) return;
      setErro(mensagemDeErroParaTela(e));
      setFazendo(null);
    }
  }

  async function importar() {
    if (!conferida) return;
    setFazendo("importando");
    setErro(null);
    try {
      const n = await importarClientes(shopId, conferida.chave, conferida.linhas);
      setEntraram(n);
      onMudou();
      void qc.invalidateQueries({ queryKey: ["importacoes-de-clientes", shopId] });
    } catch (e) {
      setErro(mensagemDeErroParaTela(e));
    } finally {
      setFazendo(null);
    }
  }

  const novas = conferida?.resultado.filter((r) => r.situacao === "nova").length ?? 0;
  const deFora = conferida?.resultado.filter((r) => r.situacao !== "nova") ?? [];
  const faltaColuna = colunas !== null && (colunas.nome === null || colunas.telefone === null);

  return (
    <Dialog
      open={aberto}
      onOpenChange={(abrir) => {
        // no meio da gravação a janela fica: fechar agora esconderia o resultado
        if (fazendo === "importando") return;
        setAberto(abrir);
        if (!abrir) recomecar();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload aria-hidden />
          Importar
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{doRamo("Importar clientes")}</DialogTitle>
          <DialogDescription>
            {doRamo(
              `Traga sua lista do Excel ou em CSV, com até ${numero(LIMITE_DE_LINHAS)} clientes. Você vê o que vai entrar antes de confirmar. Quem já é cliente não muda.`,
            )}
          </DialogDescription>
        </DialogHeader>

        {entraram !== null ? (
          <div role="status" className="space-y-1 text-sm">
            <p className="text-base font-medium">
              {entraram === 0
                ? doRamo("Nenhum cliente entrou")
                : entraram === 1
                  ? doRamo("1 cliente cadastrado")
                  : `${clientes(entraram, doRamo)} cadastrados`}
            </p>
            <p className="text-muted-foreground">
              {entraram === 0
                ? "Todos já estavam cadastrados."
                : "Se algo saiu errado, você pode desfazer em até 30 dias, na lista abaixo."}
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor={`${id}-arquivo`}>Planilha</Label>
              <Input
                id={`${id}-arquivo`}
                type="file"
                accept=".xlsx,.csv,.txt"
                disabled={fazendo !== null}
                className="h-11"
                onChange={(e) => {
                  void escolher(e.target.files?.[0]);
                  // escolher o mesmo arquivo, já corrigido, tem de valer de novo
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="link"
                className="h-auto min-h-11 whitespace-normal p-0 text-left"
                onClick={() => baixarCsv("modelo-de-clientes.csv", modeloDaPlanilha())}
              >
                Baixar um modelo para preencher
              </Button>
            </div>

            {planilha && colunas && (
              <fieldset className="space-y-3" disabled={fazendo !== null}>
                <legend className="text-sm font-medium">O que é cada coluna</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {CAMPOS.map(({ campo, rotulo, obrigatorio }) => (
                    <div key={campo} className="grid min-w-0 gap-1.5">
                      <Label htmlFor={`${id}-${campo}`}>{rotulo}</Label>
                      <select
                        id={`${id}-${campo}`}
                        value={colunas[campo] ?? ""}
                        required={obrigatorio}
                        onChange={(e) => {
                          const v = e.target.value;
                          const novasColunas = { ...colunas, [campo]: v === "" ? null : Number(v) };
                          setColunas(novasColunas);
                          setConferida(null);
                          void conferir(planilha, novasColunas);
                        }}
                        className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                      >
                        <option value="">{obrigatorio ? "Escolha a coluna" : "Não tem"}</option>
                        {planilha.titulos.map((titulo, i) => (
                          <option key={i} value={i}>
                            {titulo}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground">
                  {faltaColuna
                    ? "Escolha as colunas do nome e do telefone para continuar."
                    : "As outras colunas não são importadas."}
                </p>
              </fieldset>
            )}

            {conferida && (
              <section aria-labelledby={`${id}-previa`} className="space-y-3 text-sm">
                <h3 id={`${id}-previa`} role="status" className="text-base font-medium">
                  {novas === 0
                    ? doRamo("Nenhum cliente novo")
                    : `${clientes(novas, doRamo)} para cadastrar`}
                  {deFora.length > 0 &&
                    `, ${numero(deFora.length)} ${deFora.length === 1 ? "linha fica" : "linhas ficam"} de fora`}
                </h3>
                {deFora.length > 0 && (
                  <>
                    <ul
                      className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      tabIndex={0}
                      aria-label="Linhas que ficam de fora"
                    >
                      {deFora.slice(0, NA_TELA).map((l) => (
                        <li key={l.linha}>
                          <span className="font-medium">Linha {l.linha}:</span> {explicarLinha(l)}
                        </li>
                      ))}
                      {deFora.length > NA_TELA && (
                        <li className="text-muted-foreground">
                          E mais {numero(deFora.length - NA_TELA)}. A lista inteira está no arquivo.
                        </li>
                      )}
                    </ul>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        baixarCsv(
                          "clientes-que-ficaram-de-fora.csv",
                          csvDoQueFicouDeFora(conferida.linhas, conferida.resultado),
                        )
                      }
                    >
                      Baixar as linhas de fora
                    </Button>
                  </>
                )}
                {novas > 0 && (
                  <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 has-focus-visible:ring-2 has-focus-visible:ring-ring">
                    <input
                      type="checkbox"
                      checked={declarou}
                      disabled={fazendo !== null}
                      onChange={(e) => setDeclarou(e.target.checked)}
                      className="mt-0.5 size-5 shrink-0 accent-primary"
                    />
                    <span>{DECLARACAO}</span>
                  </label>
                )}
              </section>
            )}
          </>
        )}

        {(fazendo === "lendo" || fazendo === "conferindo") && (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {fazendo === "lendo" ? "Lendo a planilha…" : doRamo("Conferindo os clientes…")}
          </p>
        )}
        {erro && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
            {planilha && colunas && !conferida && !faltaColuna && fazendo === null && (
              <Button size="sm" variant="outline" onClick={() => void conferir(planilha, colunas)}>
                Conferir de novo
              </Button>
            )}
          </div>
        )}

        {(planilha === null || entraram !== null) && (
          <ImportacoesFeitas
            shopId={shopId}
            fuso={fuso}
            aberto={aberto}
            onMudou={onMudou}
            doRamo={doRamo}
          />
        )}

        <DialogFooter>
          {entraram !== null ? (
            <>
              <Button variant="outline" onClick={recomecar}>
                Importar outra planilha
              </Button>
              <Button onClick={() => setAberto(false)}>Concluir</Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={fazendo === "importando"}
                onClick={() => {
                  setAberto(false);
                  recomecar();
                }}
              >
                Fechar
              </Button>
              {novas > 0 && (
                <Button disabled={!declarou || fazendo !== null} onClick={() => void importar()}>
                  {fazendo === "importando" && <Loader2 className="animate-spin" aria-hidden />}
                  {fazendo === "importando" ? "Importando…" : `Importar ${clientes(novas, doRamo)}`}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportacoesFeitas({
  shopId,
  fuso,
  aberto,
  onMudou,
  doRamo,
}: {
  shopId: string;
  fuso: string;
  aberto: boolean;
  onMudou: () => void;
  doRamo: TextoDoRamo;
}) {
  const id = useId();
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [desfazendo, setDesfazendo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const feitas = useQuery({
    queryKey: ["importacoes-de-clientes", shopId],
    enabled: aberto,
    queryFn: () => lerImportacoes(shopId),
  });

  async function desfazer(importacaoId: string) {
    setDesfazendo(true);
    setErro(null);
    try {
      const { apagadas, mantidas } = await desfazerImportacao(shopId, importacaoId);
      const feito = `${clientes(apagadas, doRamo)} ${apagadas === 1 ? "apagado" : "apagados"}.`;
      toast.success(
        mantidas === 0
          ? feito
          : `${feito} ${clientes(mantidas, doRamo)} ${mantidas === 1 ? "ficou" : "ficaram"}, por já ter uso, alteração ou conta.`,
      );
      setConfirmando(null);
      onMudou();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e));
    } finally {
      setDesfazendo(false);
      void feitas.refetch();
    }
  }

  return (
    <section aria-labelledby={`${id}-feitas`} className="space-y-2 text-sm">
      <h3 id={`${id}-feitas`} className="font-medium">
        Últimas importações
      </h3>
      {feitas.isPending ? (
        <p className="text-muted-foreground">Carregando…</p>
      ) : feitas.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>Não foi possível carregar as importações.</span>
          <Button size="sm" variant="outline" onClick={() => void feitas.refetch()}>
            Tentar de novo
          </Button>
        </div>
      ) : feitas.data.length === 0 ? (
        <p className="text-muted-foreground">{doRamo("Ninguém importou clientes ainda.")}</p>
      ) : (
        <ul className="space-y-2">
          {feitas.data.map((x) => {
            const quando = `${dataCurta(diaNaLoja(x.quando, fuso), fuso)} às ${horarioNaLoja(x.quando, fuso)}`;
            return (
              <li key={x.id} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {quando}, {x.quem ?? "Pessoa sem nome no perfil"}: {clientes(x.criadas, doRamo)}
                    {x.desfeita_em && ` (desfeita: ${clientes(x.apagadas ?? 0, doRamo)} a menos)`}
                  </span>
                  {x.pode_desfazer && confirmando !== x.id && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Desfazer a importação de ${quando}`}
                      disabled={desfazendo}
                      onClick={() => setConfirmando(x.id)}
                    >
                      Desfazer
                    </Button>
                  )}
                </div>
                {confirmando === x.id && (
                  <div
                    role="group"
                    aria-label="Confirmar"
                    className="space-y-2 rounded-md border border-border p-3"
                  >
                    <p>
                      {doRamo(
                        "Apaga os clientes desta importação que ainda não foram usados. Quem já tem agendamento, compra, alteração na ficha ou conta fica. Não dá para voltar atrás. O contato que o Brizu criou no Google sai também, em algumas horas, se a conta ainda estiver ligada.",
                      )}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={desfazendo}
                        onClick={() => void desfazer(x.id)}
                      >
                        {desfazendo ? "Apagando…" : doRamo("Apagar os clientes importados")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        autoFocus
                        disabled={desfazendo}
                        onClick={() => setConfirmando(null)}
                      >
                        Voltar
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
    </section>
  );
}
