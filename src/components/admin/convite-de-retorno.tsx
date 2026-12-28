import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { conviteDeRetorno } from "@/lib/atendimento/mensagens-whatsapp";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import {
  lerConviteDeRetorno,
  ligarConviteDeRetorno,
  MOTIVOS_DE_FORA,
  type ConviteDeRetorno as Convite,
} from "@/lib/loja/retorno-automatico";

const pessoas = (n: number) => (n === 1 ? "1 pessoa" : `${n} pessoas`);

const codigoDe = (erro: unknown) => (erro as { message?: string } | null)?.message;

/**
 * Convite de retorno por WhatsApp (3484): a tela conta quantas pessoas recebem ANTES de ligar, e por que as outras ficam de fora.
 */
export function ConviteDeRetorno({ shop }: { shop: { id: string; name: string } }) {
  const cliente = useQueryClient();
  const chave = ["convite-de-retorno", shop.id];
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: chave,
    queryFn: () => lerConviteDeRetorno(shop.id),
    retry: (vezes, erro) => codigoDe(erro) !== "forbidden" && vezes < 2,
  });
  const [confirmando, setConfirmando] = useState(false);

  async function mudar(ligar: boolean) {
    try {
      cliente.setQueryData(chave, await ligarConviteDeRetorno(shop.id, ligar));
    } catch (erro) {
      throw new ErroComMensagemPronta(
        codigoDe(erro) === "plano_sem_acesso"
          ? "O plano do estabelecimento não permite ligar agora."
          : "Não foi possível salvar. Confira a conexão e tente de novo.",
      );
    }
    toast.success(ligar ? "Convite de retorno ligado." : "Convite de retorno desligado.");
  }

  // recepção e profissional não veem quantas pessoas aceitaram divulgação
  if (codigoDe(error) === "forbidden") return null;

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
          <CalendarClock className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Convite de retorno</h3>
            {data ? (
              <Badge variant={data.ligado_em ? "default" : "outline"}>
                {data.ligado_em ? "Ligado" : "Desligado"}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Na data de volta de cada atendimento, a pessoa recebe um convite por WhatsApp, das 9h às
            20h. No máximo uma divulgação por pessoa em 7 dias, contando as campanhas.
          </p>
        </div>
      </div>
      {error ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar o convite de retorno."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : !data ? (
        <p role="status" className="text-sm text-muted-foreground">
          Contando quem recebe…
        </p>
      ) : (
        <>
          <Alcance convite={data} />
          {data.pela_meta ? (
            <p className="text-sm">
              Este número usa a conexão oficial da Meta, que só aceita mensagem até 24 horas depois
              da última conversa. Quase nenhum convite sai por ela.
            </p>
          ) : null}
          <figure className="rounded-md border bg-muted/30 p-3 text-sm">
            <figcaption className="mb-1 text-xs text-muted-foreground">
              A mensagem não diz qual foi o serviço:
            </figcaption>
            <p className="whitespace-pre-line [overflow-wrap:anywhere]">
              {conviteDeRetorno({ nome: "Ana", loja: shop.name, link: "(link para agendar)" })}
            </p>
          </figure>
          {!data.pode_mudar ? (
            <p className="text-sm text-muted-foreground">
              Só a dona, a sócia ou a administração liga e desliga.
            </p>
          ) : data.ligado_em ? (
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() =>
                void mudar(false).catch((e: ErroComMensagemPronta) => toast.error(e.message))
              }
            >
              Desligar convites
            </Button>
          ) : (
            <Button
              className="min-h-11"
              disabled={data.servicos_com_prazo === 0}
              onClick={() => setConfirmando(true)}
            >
              Ligar convites
            </Button>
          )}
          <ConfirmarAcao
            aberto={confirmando}
            onFechar={() => setConfirmando(false)}
            titulo="Ligar o convite de retorno?"
            descricao={`${pessoas(data.recebem)} ${data.recebem === 1 ? "deve" : "devem"} receber o convite nos próximos 30 dias. Quem já passou da data não recebe. Você pode desligar quando quiser.`}
            rotuloConfirmar="Ligar convites"
            destrutiva={false}
            onConfirmar={() => mudar(true)}
          />
        </>
      )}
    </Card>
  );
}

function Alcance({ convite }: { convite: Convite }) {
  if (convite.servicos_com_prazo === 0) {
    return (
      <p className="text-sm">
        Nenhum serviço tem prazo de retorno. Abra{" "}
        <Link to="/admin/servicos" className="text-primary underline">
          Serviços
        </Link>{" "}
        e diga em quantos dias a pessoa costuma voltar.
      </p>
    );
  }
  const semAceite = convite.de_fora.aceite ?? 0;
  const outros = Object.entries(MOTIVOS_DE_FORA).filter(([motivo]) => convite.de_fora[motivo]);
  return (
    <div className="space-y-2 text-sm">
      <p>
        <strong className="font-semibold">{pessoas(convite.recebem)}</strong>{" "}
        {convite.recebem === 1 ? "deve" : "devem"} receber o convite nos próximos 30 dias.
        {convite.enviados_em_30_dias > 0
          ? ` Nos últimos 30 dias saíram ${convite.enviados_em_30_dias}.`
          : ""}
      </p>
      {semAceite > 0 ? (
        <p>
          {pessoas(semAceite)} {semAceite === 1 ? "não aceitou" : "não aceitaram"} receber
          divulgação. Na próxima visita, peça para a própria pessoa aceitar no aplicativo ou ao
          agendar pelo link. Você não pode marcar por ela.
        </p>
      ) : null}
      {outros.length > 0 ? (
        <>
          <p>Também ficam de fora:</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            {outros.map(([motivo, texto]) => (
              <li key={motivo}>
                {convite.de_fora[motivo]} que {texto}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {!convite.pagina_no_ar ? (
        <p>
          A página de agendamento não está no ar. Os convites esperam até ela voltar, por no máximo
          7 dias.
        </p>
      ) : null}
    </div>
  );
}
