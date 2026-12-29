/**
 * Plataforma: um estabelecimento, com o necessário para atender. Abre com motivo, vale 30 minutos, e quem
 * responde pelo estabelecimento vê a data e o motivo. Nada de cliente, conversa, ficha nem valor de venda.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useEffect, useState } from "react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { buscaDaFicha } from "@/lib/comum/buscas-das-rotas";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { PLANO, rotulo } from "@/lib/comum/rotulos";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { dataCurta } from "@/lib/lgpd/datas";
import { mensalidadesDaLoja } from "@/lib/plataforma/devolucao-do-plano.functions";
import {
  CODIGOS_DE_MOTIVO,
  type FichaDoSuporte,
  type MotivoDoSuporte,
  MOTIVOS_DO_SUPORTE,
  nomeDaFalha,
  textoDaCobranca,
  textoDoUso,
  textoDoWhatsapp,
} from "@/lib/plataforma/ficha-do-suporte";
import {
  ABERTURA_FALHOU,
  abrirFicha,
  FICHA_FALHOU,
  lerFicha,
} from "@/lib/plataforma/ficha-do-suporte.functions";

export const Route = createFileRoute("/_authenticated/platform/ficha-do-estabelecimento")({
  validateSearch: buscaDaFicha,
  head: () => privatePageMeta("Ficha do estabelecimento · Plataforma Brizu"),
  component: PaginaDoEstabelecimento,
});

const BLOCO_FALHOU = "Não deu para carregar agora.";

function PaginaDoEstabelecimento() {
  const { loja } = Route.useSearch();
  return (
    <div className="space-y-4">
      <Link
        to="/platform/barbershops"
        className="inline-flex min-h-11 items-center text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        ← Empresas
      </Link>
      {loja ? (
        <Conteudo key={loja} shopId={loja} />
      ) : (
        <SemFicha>
          <p role="alert" className="text-sm">
            Escolha o estabelecimento em Empresas e abra a ficha por lá.
          </p>
        </SemFicha>
      )}
    </div>
  );
}

/** Sem a ficha na tela (nada escolhido, carregando ou erro), o título é o da página: quem usa leitor de tela navega por ele. */
function SemFicha({ children }: { children: ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-semibold">Ficha do estabelecimento</h1>
      {children}
    </>
  );
}

function Conteudo({ shopId }: { shopId: string }) {
  const ler = useServerFn(lerFicha);
  const { data, dataUpdatedAt, error, isFetching, isPending, refetch } = useQuery({
    queryKey: ["ficha-do-suporte", shopId],
    queryFn: () => ler({ data: { shopId } }),
    // saiu da tela, não fica guardada: ao voltar, o servidor confere de novo se a abertura ainda vale
    gcTime: 0,
  });
  // no fim do prazo a ficha some na hora, sem esperar a rede. O banco diz quanto falta: o relógio do aparelho pode estar errado
  const cache = useQueryClient();
  const falta = data?.segundos_restantes;
  const [abriu, setAbriu] = useState(false);
  useEffect(() => {
    if (falta === undefined) return;
    setAbriu(true);
    const relogio = setTimeout(
      () => cache.setQueryData(["ficha-do-suporte", shopId], null),
      dataUpdatedAt + falta * 1000 - Date.now(),
    );
    return () => clearTimeout(relogio);
  }, [falta, dataUpdatedAt, cache, shopId]);

  if (isPending) {
    return (
      <SemFicha>
        <Card className="p-6 text-sm text-muted-foreground" role="status">
          Carregando…
        </Card>
      </SemFicha>
    );
  }
  if (error) {
    return (
      <SemFicha>
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error, FICHA_FALHOU)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      </SemFicha>
    );
  }
  if (data === null) return <PedirAbertura shopId={shopId} venceu={abriu} />;
  return <Ficha shopId={shopId} ficha={data} />;
}

function PedirAbertura({ shopId, venceu }: { shopId: string; venceu: boolean }) {
  const abrir = useServerFn(abrirFicha);
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState<MotivoDoSuporte | null>(null);
  const abertura = useMutation({
    mutationFn: (escolhido: MotivoDoSuporte) => abrir({ data: { shopId, motivo: escolhido } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ficha-do-suporte", shopId] }),
  });

  return (
    <Card className="max-w-xl p-5">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (motivo) abertura.mutate(motivo);
        }}
      >
        <div className="space-y-1">
          {venceu && (
            <p role="alert" className="text-sm font-medium">
              O tempo desta ficha acabou. Abra de novo para continuar.
            </p>
          )}
          <h1 id="titulo-da-abertura" className="text-xl font-semibold">
            Abrir a ficha deste estabelecimento
          </h1>
          <p id="aviso-da-abertura" className="text-sm text-muted-foreground">
            Escolha o motivo. A abertura fica registrada, e quem é responsável pelo estabelecimento
            vê a data e o motivo.
          </p>
          <p className="text-sm text-muted-foreground">
            A ficha fica aberta por 30 minutos. Ela não mostra clientes, conversas, fichas de saúde
            nem valores de venda.
          </p>
        </div>
        <fieldset aria-labelledby="titulo-da-abertura" aria-describedby="aviso-da-abertura">
          {CODIGOS_DE_MOTIVO.map((codigo) => (
            <label key={codigo} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="radio"
                name="motivo"
                value={codigo}
                checked={motivo === codigo}
                onChange={() => setMotivo(codigo)}
                className="size-4 accent-primary"
              />
              {MOTIVOS_DO_SUPORTE[codigo]}
            </label>
          ))}
        </fieldset>
        {abertura.isError && (
          <p role="alert" className="text-sm text-destructive">
            {mensagemDeErroParaTela(abertura.error, ABERTURA_FALHOU)}
          </p>
        )}
        <Button type="submit" className="min-h-11" disabled={!motivo || abertura.isPending}>
          {abertura.isPending ? "Abrindo…" : "Abrir a ficha"}
        </Button>
      </form>
    </Card>
  );
}

function Bloco({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <Card className="space-y-2 p-5 text-sm">
      <h2 className="text-base font-semibold">{titulo}</h2>
      {children}
    </Card>
  );
}

function Linha({ nome, children }: { nome: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">{nome}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

const quando = (iso: string | null) => (iso ? dataCurta(iso) : "Nunca");

function Ficha({ shopId, ficha }: { shopId: string; ficha: FichaDoSuporte }) {
  const { estabelecimento: e, responsavel, cobranca, uso, atividade, envios, lgpd } = ficha;
  return (
    <>
      <div className="space-y-2">
        <h1 className="break-words text-2xl font-semibold">{e.nome}</h1>
        <p className="text-sm text-muted-foreground">
          No Brizu desde {dataCurta(e.criado_em)}. Este acesso ficou registrado e aparece para quem
          é responsável pelo estabelecimento.
        </p>
        <div className="flex flex-wrap gap-2">
          {e.suspenso_em && <Badge variant="destructive">Suspenso</Badge>}
          {e.oculto_em && <Badge variant="secondary">Oculto da vitrine</Badge>}
          {!e.suspenso_em && !e.oculto_em && <Badge variant="outline">No ar</Badge>}
        </div>
        {e.motivo_da_suspensao && (
          <p className="break-words text-sm">Motivo da suspensão: {e.motivo_da_suspensao}</p>
        )}
        {e.motivo_da_ocultacao && (
          <p className="break-words text-sm">Motivo da ocultação: {e.motivo_da_ocultacao}</p>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Bloco titulo="Quem é responsável">
          {responsavel === undefined ? (
            <p>{BLOCO_FALHOU}</p>
          ) : responsavel === null ? (
            <p>Ninguém assumiu este estabelecimento ainda.</p>
          ) : (
            <dl className="space-y-1">
              <Linha nome="Nome">{responsavel.nome ?? "Sem nome"}</Linha>
              <Linha nome="E-mail">{responsavel.email ?? "Sem e-mail"}</Linha>
            </dl>
          )}
        </Bloco>
        <Bloco titulo="Plano e cobrança">
          {cobranca ? (
            <dl className="space-y-1">
              <Linha nome="Cobrança">{textoDaCobranca(cobranca)}</Linha>
              <Linha nome="Plano">{rotulo(PLANO, cobranca.plano)}</Linha>
              {cobranca.acesso === "RESTRICTED" && <Linha nome="Painel">Em modo de leitura</Linha>}
              <Linha nome="Conta para receber dos clientes">
                {cobranca.recebimentos ? "Ligada" : "Não ligada"}
              </Linha>
            </dl>
          ) : (
            <p>{BLOCO_FALHOU}</p>
          )}
        </Bloco>
        <Mensalidades shopId={shopId} />
        <Bloco titulo="Limite do plano">
          <p>{uso ? textoDoUso(uso) : BLOCO_FALHOU}</p>
        </Bloco>
        <Bloco titulo="Última atividade">
          {atividade ? (
            <dl className="space-y-1">
              <Linha nome="Último login de quem é responsável">
                {quando(atividade.ultimo_acesso)}
              </Linha>
              <Linha nome="Último agendamento criado">{quando(atividade.ultimo_agendamento)}</Linha>
            </dl>
          ) : (
            <p>{BLOCO_FALHOU}</p>
          )}
        </Bloco>
        <Bloco titulo="Envios">
          {envios ? (
            <>
              <dl className="space-y-1">
                <Linha nome="WhatsApp">{textoDoWhatsapp(envios.whatsapp)}</Linha>
              </dl>
              {envios.falhas.length === 0 ? (
                <p>Nenhum envio falhou nos últimos 7 dias.</p>
              ) : (
                <>
                  <p className="text-muted-foreground">Envios que falharam nos últimos 7 dias</p>
                  <dl className="space-y-1">
                    {envios.falhas.map((f) => (
                      <Linha key={`${f.canal} ${f.tipo}`} nome={nomeDaFalha(f.canal, f.tipo)}>
                        {f.quantas}, a última em {dataCurta(f.ultima)}
                      </Linha>
                    ))}
                  </dl>
                </>
              )}
            </>
          ) : (
            <p>{BLOCO_FALHOU}</p>
          )}
        </Bloco>
        <Bloco titulo="Pedidos sobre dados pessoais">
          <p>
            {!lgpd
              ? BLOCO_FALHOU
              : lgpd.abertos === 0
                ? "Nenhum pedido aberto."
                : `${lgpd.abertos} ${lgpd.abertos === 1 ? "aberto" : "abertos"}${lgpd.prazo ? `; o prazo mais próximo é ${dataCurta(lgpd.prazo)}` : ""}.`}
          </p>
        </Bloco>
      </div>
    </>
  );
}

/** As mensalidades vêm da mesma leitura da tela de cobrança, que confere a plataforma de novo. */
function Mensalidades({ shopId }: { shopId: string }) {
  const ler = useServerFn(mensalidadesDaLoja);
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ["ficha-do-suporte-mensalidades", shopId],
    queryFn: () => ler({ data: { shopId } }),
    gcTime: 0,
  });
  if (isPending) {
    return (
      <Bloco titulo="Mensalidades">
        <p role="status">Carregando…</p>
      </Bloco>
    );
  }
  if (isError) {
    return (
      <Bloco titulo="Mensalidades">
        <AvisoDeErro
          mensagem="Não foi possível ler as mensalidades."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      </Bloco>
    );
  }
  const pagas = [
    ...data.faturas.map((f) => ({ ...f, quando: f.pagaEm, meio: f.meio ?? "Stripe" })),
    ...data.pixDaWoovi.map((p) => ({ ...p, quando: p.pagoEm, meio: "Pix" })),
  ].sort((a, b) => b.quando.localeCompare(a.quando));
  return (
    <Bloco titulo="Mensalidades">
      {pagas.length === 0 ? (
        <p>Nenhuma mensalidade paga.</p>
      ) : (
        <dl className="space-y-1">
          {pagas.map((m) => (
            <Linha key={m.id} nome={`${dataCurta(m.quando)}, ${m.meio}`}>
              {formatarReais(m.pagoCentavos)}
              {m.devolvidoCentavos > 0 && ` (devolvido: ${formatarReais(m.devolvidoCentavos)})`}
            </Linha>
          ))}
        </dl>
      )}
      {data.incompleta && (
        <p className="text-muted-foreground">Há mensalidades mais antigas na Stripe.</p>
      )}
    </Bloco>
  );
}
