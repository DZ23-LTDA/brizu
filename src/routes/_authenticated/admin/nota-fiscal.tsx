import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { PrecisoEmitirNota } from "@/components/admin/preciso-emitir-nota";
import { ServicoNaNota } from "@/components/admin/servico-na-nota";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  FALHAS_DO_TESTE,
  mostrarCodigo,
  MOTIVOS_DA_CHAVE,
  NOME_DO_EMISSOR,
  RECUSAS,
  type EmissorNaTela,
} from "@/lib/fiscal/emissor";
import {
  gravarChaveDoEmissor,
  removerChaveDoEmissor,
  testarChaveDoEmissor,
  verEmissorDeNota,
} from "@/lib/fiscal/emissor.functions";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/nota-fiscal")({
  component: NotaFiscalPage,
});

const ACAO = { cadastrou: "Chave cadastrada", trocou: "Chave trocada", removeu: "Chave removida" };
const SEM_AVISO = "Não conseguimos mandar o e-mail de aviso à dona. A mudança está no histórico.";

function textoDaSituacao(chave: NonNullable<EmissorNaTela["chave"]>): string {
  if (chave.situacao === "sem_teste") return "Falta testar esta chave.";
  if (chave.situacao === "certa") return "Chave conferida, no ambiente de testes do emissor.";
  if (chave.situacao === "cnpj_mudou")
    return "O CNPJ do estabelecimento mudou depois do teste. Teste de novo.";
  return chave.motivo ? MOTIVOS_DA_CHAVE[chave.motivo] : "A chave não passou no teste.";
}

/** Notas do mês é rota filha desta: com ela aberta, mostra só ela e o caminho de volta, como no Financeiro. */
function NotaFiscalPage() {
  if (useChildMatches().length === 0) return <ConfiguracaoDaNota />;
  return (
    <div className="space-y-3">
      <Link
        to="/admin/nota-fiscal"
        className="inline-flex min-h-10 any-pointer-coarse:min-h-11 items-center text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        ← Nota fiscal
      </Link>
      <Outlet />
    </div>
  );
}

function ConfiguracaoDaNota() {
  const { shop, loading, error } = useActiveShop({ kind: "admin" });
  const ver = useServerFn(verEmissorDeNota);
  const chaveDaConsulta = ["emissor-de-nota", shop?.id] as const;
  const consulta = useQuery({
    queryKey: chaveDaConsulta,
    enabled: !!shop?.id,
    queryFn: () => ver({ data: { shopId: shop!.id } }),
  });

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Nota fiscal</h1>
        <p className="mt-1 text-muted-foreground">
          Quem emite a nota é o seu estabelecimento, com o CNPJ dele. O Brizu só envia o pedido.
          Nota de produto não sai por aqui.
        </p>
        <Link
          to="/admin/nota-fiscal/notas"
          className="mt-2 inline-flex min-h-11 items-center underline underline-offset-4"
        >
          Ver as notas do mês
        </Link>
      </div>

      {loading || (shop && consulta.isPending) ? (
        <div role="status" aria-label="Carregando a nota fiscal" className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !shop ? (
        <AvisoDeErro
          mensagem={
            error
              ? "Não foi possível carregar o seu estabelecimento."
              : "Escolha um estabelecimento para continuar."
          }
          onTentar={() => window.location.reload()}
        />
      ) : consulta.isError ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar a configuração da nota fiscal."
          onTentar={() => void consulta.refetch()}
          tentando={consulta.isFetching}
        />
      ) : consulta.data && !consulta.data.ok ? (
        <p role="alert">{RECUSAS[consulta.data.porque]}</p>
      ) : consulta.data?.ok ? (
        <>
          <PrecisoEmitirNota
            key={`resposta-${shop.id}`}
            shopId={shop.id}
            fuso={relogioDaLoja(shop)}
          />
          <Configuracao
            key={shop.id}
            shopId={shop.id}
            fuso={relogioDaLoja(shop)}
            emissor={consulta.data.emissor}
            chaveDaConsulta={chaveDaConsulta}
          />
        </>
      ) : null}
    </div>
  );
}

type PropsDaConfiguracao = {
  shopId: string;
  fuso: string;
  emissor: EmissorNaTela;
  chaveDaConsulta: readonly unknown[];
};

function Configuracao({ shopId, fuso, emissor, chaveDaConsulta }: PropsDaConfiguracao) {
  const doRamo = useTextoDoRamo();
  const queryClient = useQueryClient();
  const gravar = useServerFn(gravarChaveDoEmissor);
  const testar = useServerFn(testarChaveDoEmissor);
  const remover = useServerFn(removerChaveDoEmissor);
  const { chave } = emissor;
  const [nova, setNova] = useState("");
  const [trocando, setTrocando] = useState(false);
  const [removendo, setRemovendo] = useState(false);
  const reler = () => queryClient.invalidateQueries({ queryKey: chaveDaConsulta });

  const salvar = useMutation({
    mutationFn: () => gravar({ data: { shopId, chave: nova, versao: chave?.versao ?? null } }),
    onSuccess: (r) => {
      if (!r.ok) {
        toast.error(RECUSAS[r.porque]);
        if (r.porque === "mudou") void reler();
        return;
      }
      setNova("");
      setTrocando(false);
      toast.success("Chave salva. Agora teste.");
      if (!r.avisou) toast.warning(SEM_AVISO);
      void reler();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const teste = useMutation({
    mutationFn: () => testar({ data: { shopId } }),
    onSuccess: (r) => {
      if (!r.ok) toast.error(RECUSAS[r.porque]);
      else if (r.motivo === null) toast.success("A chave funciona.");
      else toast.error({ ...MOTIVOS_DA_CHAVE, ...FALHAS_DO_TESTE }[r.motivo]);
      void reler();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const confirmarRemocao = async () => {
    // outra pessoa removeu com este diálogo aberto
    if (!chave) throw new ErroComMensagemPronta(RECUSAS.mudou);
    const r = await remover({ data: { shopId, versao: chave.versao } });
    void reler();
    if (!r.ok) throw new ErroComMensagemPronta(RECUSAS[r.porque]);
    toast.success("Chave removida.");
    if (!r.avisou) toast.warning(SEM_AVISO);
  };

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (nova.trim() && !salvar.isPending) salvar.mutate();
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{NOME_DO_EMISSOR}</CardTitle>
          <CardDescription>
            {chave
              ? `Chave cadastrada, termina em ••••${chave.final}.`
              : "Nenhuma chave cadastrada."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {chave && (
            <div role="status" className="text-sm">
              <p>{textoDaSituacao(chave)}</p>
              {chave.testadaEm && (
                <p className="text-muted-foreground">
                  Último teste em {formatDateTimeLocal(chave.testadaEm, fuso)}.
                </p>
              )}
              {chave.codigo && (
                <p className="text-muted-foreground">
                  Código do serviço no emissor: {mostrarCodigo(chave.codigo)}
                </p>
              )}
            </div>
          )}

          {!emissor.aberto && (
            <p className="text-sm">A configuração do emissor ainda não está disponível.</p>
          )}
          {emissor.aberto && !emissor.temCnpj && (
            <p className="text-sm">
              Falta o CNPJ do estabelecimento. A dona cadastra em Configurações, Geral.
            </p>
          )}

          {emissor.aberto && (!chave || trocando) && (
            <form onSubmit={enviar} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="chave-do-emissor">Chave do emissor</Label>
                <Input
                  id="chave-do-emissor"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={512}
                  value={nova}
                  aria-describedby="chave-do-emissor-ajuda"
                  onChange={(e) => setNova(e.target.value)}
                />
                <p id="chave-do-emissor-ajuda" className="text-sm text-muted-foreground">
                  Use a chave do ambiente de testes. Depois de salva, ela não aparece mais aqui.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <Button
                  type="submit"
                  className="min-h-11"
                  disabled={!nova.trim() || salvar.isPending}
                >
                  {salvar.isPending ? "Salvando…" : "Salvar chave"}
                </Button>
                {trocando && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => {
                      setNova("");
                      setTrocando(false);
                    }}
                  >
                    Cancelar
                  </Button>
                )}
              </div>
            </form>
          )}

          {emissor.aberto && chave && !trocando && (
            <div className="flex flex-wrap gap-3">
              <Button
                className="min-h-11"
                disabled={teste.isPending}
                onClick={() => teste.mutate()}
              >
                {teste.isPending ? "Testando…" : "Testar chave"}
              </Button>
              <Button variant="outline" className="min-h-11" onClick={() => setTrocando(true)}>
                Trocar chave
              </Button>
              {emissor.podeRemover && (
                <Button
                  variant="outline"
                  className="min-h-11 text-destructive"
                  onClick={() => setRemovendo(true)}
                >
                  Remover
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Serviços na nota</CardTitle>
          <CardDescription>
            {doRamo(
              "Em branco, a nota usa o nome do serviço e o código do emissor. Se o nome revela algo da saúde do cliente, escreva um texto mais geral. O código quem informa é o seu contador.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {emissor.servicos.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum serviço ativo.</p>
          ) : (
            <ul className="divide-y">
              {emissor.servicos.map((s) => (
                <ServicoNaNota
                  // mudou no banco: os campos recomeçam com o que está gravado
                  key={`${s.id}:${s.texto}:${s.codigo}`}
                  shopId={shopId}
                  servico={s}
                  codigoNoEmissor={chave?.codigo ?? null}
                  chaveDaConsulta={chaveDaConsulta}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {emissor.historico.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Quem mexeu na chave</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {emissor.historico.map((h) => (
                <li key={`${h.quando}-${h.acao}-${h.final}`}>
                  {formatDateTimeLocal(h.quando, fuso)}: {ACAO[h.acao]}, final ••••{h.final}, por{" "}
                  {h.quem || "alguém da equipe"}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <ConfirmarAcao
        aberto={removendo}
        onFechar={() => setRemovendo(false)}
        titulo="Remover a chave do emissor?"
        descricao="O estabelecimento deixa de poder pedir nota pelo Brizu. A nota que ainda espera resposta, arquivo ou cancelamento usa a chave até terminar, e depois o Brizu a apaga. A chave continua valendo no emissor: se ela vazou, cancele lá também."
        rotuloConfirmar="Remover chave"
        onConfirmar={confirmarRemocao}
      />
    </>
  );
}
