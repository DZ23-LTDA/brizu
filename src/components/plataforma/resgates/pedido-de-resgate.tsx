import { useState } from "react";
import { toast } from "sonner";

import { Conferencia } from "@/components/plataforma/resgates/conferencia";
import {
  CANAIS,
  chamar,
  conferenciaCompleta,
  NADA_CONFERIDO,
  ESTADOS,
  type Candidata,
  type Resgate,
} from "@/components/plataforma/resgates/dados";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { formatQuando } from "@/lib/comum/datetime";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

const quando = (iso: string | null) => (iso ? formatQuando(iso, FUSO_PLATAFORMA) : "sem registro");

const impedimento = (c: Candidata) =>
  c.plataforma
    ? "Conta da plataforma não é recuperada por esta tela."
    : c.sem_papel && !c.guardada
      ? "É conta de cliente: ela volta pelo WhatsApp."
      : c.em_resgate
        ? "Já tem um resgate em andamento."
        : null;

export function PedidoDeResgate({
  resgate: r,
  lista,
  onMudou,
}: {
  resgate: Resgate;
  lista: string[];
  onMudou: () => void;
}) {
  const [conta, setConta] = useState<string | null>(null);
  const [conferido, setConferido] = useState(NADA_CONFERIDO);
  const [ciente, setCiente] = useState(false);
  const [motivoDoFim, setMotivoDoFim] = useState("");
  const [dialogo, setDialogo] = useState<"aprovar" | "confirmar" | "encerrar" | "link" | null>(
    null,
  );

  const candidatas = r.candidatas ?? [];
  const escolhida = candidatas.find((c) => c.id === conta && !impedimento(c)) ?? null;
  const semEspera = escolhida?.sem_espera === true;
  const ninguem = !semEspera && escolhida?.canais.length === 0;
  // com outra pessoa na super administração, a espera curta depende da confirmação dela
  const espera = ninguem || (r.ha_outra_pessoa && !semEspera) ? 14 : 7;
  const aberto = ["pedido", "em_espera", "liberado"].includes(r.estado);
  const falharam = r.avisos.filter((a) => a.estado === "falhou");
  const encerrar = r.estado === "pedido" ? "Recusar" : "Cancelar o resgate";

  async function aprovar() {
    const libera = await chamar<string>(
      supabase.rpc("brizu_aprovar_resgate", {
        _id: r.id,
        _conta: escolhida!.id,
        _conferido: conferido.itens,
        _motivo: conferido.motivo,
        _sei_que_ninguem_foi_avisado: ciente,
      }),
    );
    toast.success(`Aprovado. A espera termina em ${quando(libera)}.`);
    onMudou();
  }

  async function confirmar() {
    const libera = await chamar<string>(supabase.rpc("brizu_confirmar_resgate", { _id: r.id }));
    toast.success(`Confirmado. A espera termina em ${quando(libera)}.`);
    onMudou();
  }

  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold">{r.estabelecimento}</h3>
          <p className="text-sm text-muted-foreground">Pedido em {quando(r.criado_em)}</p>
        </div>
        <Badge variant={aberto ? "default" : "secondary"}>{ESTADOS[r.estado]}</Badge>
      </div>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        {[
          ["Entrava com", r.informado],
          ["E-mail novo, já confirmado", r.email_novo],
          ["Telefone para contato", r.contato],
          ...(r.conta ? [["Conta", r.conta]] : []),
          ...(r.decidido_em
            ? [["Decidido por", `${r.decidido_por ?? "conta excluída"}, ${quando(r.decidido_em)}`]]
            : []),
          ...(r.confirmado_em
            ? [
                [
                  "Confirmado por",
                  `${r.confirmado_por ?? "conta excluída"}, ${quando(r.confirmado_em)}`,
                ],
              ]
            : []),
          ...(r.estado === "em_espera" ? [["Termina em", quando(r.libera_em)]] : []),
          ...(r.trava_ate ? [["Recebimento travado até", quando(r.trava_ate)]] : []),
        ].map(([rotulo, valor]) => (
          <div key={rotulo} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{rotulo}</dt>
            <dd className="break-words">{valor}</dd>
          </div>
        ))}
      </dl>
      {r.motivo && <p className="text-sm">Motivo registrado: {r.motivo}</p>}
      {r.falta_segunda && (
        <p className="text-sm">
          {r.fui_eu_que_aprovei
            ? "Falta outra pessoa da super administração confirmar. Com a confirmação, a espera fica menor; sem ela, termina na data acima."
            : "Leia o motivo e fale com quem aprovou antes de confirmar. Com a sua confirmação, a espera fica menor; sem ela, termina na data acima."}
        </p>
      )}

      {r.email_novo_ocupado && (
        <p role="alert" className="text-sm text-destructive">
          O e-mail novo já é de outra conta. Este pedido não pode seguir: recuse e peça outro e-mail
          à pessoa.
        </p>
      )}
      {r.ninguem_avisado && (
        <p className="text-sm text-destructive">Ninguém pôde ser avisado nesta conta.</p>
      )}
      {r.avisos.length > 0 && (
        <details className="text-sm" open={falharam.length > 0}>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">
            {falharam.length > 0
              ? `Avisos: ${falharam.length} não ${falharam.length === 1 ? "chegou" : "chegaram"} a sair`
              : "Avisos enviados"}
          </summary>
          <ul className="space-y-1">
            {r.avisos.map((a, n) => (
              <li key={n} className="flex justify-between gap-3">
                <span>
                  {CANAIS[a.canal]}
                  {a.canal !== "email_saiu" && `, ${a.rodada}º aviso`}
                </span>
                <span
                  className={a.estado === "falhou" ? "text-destructive" : "text-muted-foreground"}
                >
                  {a.estado === "enviado"
                    ? "Enviado"
                    : a.estado === "falhou"
                      ? "Falhou"
                      : "Na fila"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {r.estado === "liberado" && (
        <p className="text-sm">
          {r.link_a_enviar
            ? r.link_falhas >= 5
              ? "O link não saiu depois de cinco tentativas. Confira o e-mail novo e mande de novo."
              : "O link para criar a senha está saindo."
            : `Link enviado em ${quando(r.link_enviado_em)}, vale até ${quando(r.link_expira)}. Só a pessoa vê o link.`}
        </p>
      )}

      {r.estado === "pedido" && !r.email_novo_ocupado && (
        <div className="space-y-4 border-t border-border pt-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Qual é a conta</legend>
            {candidatas.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Nenhuma conta com esse e-mail, telefone ou nome de estabelecimento. Fale com a
                pessoa, recuse este pedido e peça que ela faça outro com o dado certo.
              </p>
            )}
            {candidatas.map((c) => {
              const nao = impedimento(c);
              return (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm has-[:checked]:border-primary has-[:disabled]:cursor-not-allowed"
                >
                  <input
                    type="radio"
                    name={`conta-${r.id}`}
                    className="mt-0.5 h-4 w-4 accent-primary"
                    disabled={nao !== null}
                    checked={conta === c.id}
                    onChange={() => {
                      setConta(c.id);
                      // a conferência é de uma conta: não passa para outra
                      setConferido(NADA_CONFERIDO);
                      setCiente(false);
                    }}
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-medium">{c.nome || "Sem nome"}</span>
                    <span className="block break-words text-muted-foreground">
                      {[
                        c.email ?? "sem e-mail",
                        c.telefone_final && `telefone com final ${c.telefone_final}`,
                        c.lojas.join(", "),
                      ]
                        .filter(Boolean)
                        .join("; ")}
                    </span>
                    <span className="block text-muted-foreground">
                      Conta de {quando(c.criada_em)}; último uso: {quando(c.ultimo_uso)}
                    </span>
                    {!c.pelo_que_escreveu && (
                      <span className="block">Achada só pelo nome do estabelecimento.</span>
                    )}
                    {nao && <span className="block text-destructive">{nao}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {escolhida && (
            <>
              <p className="text-sm">
                {semEspera
                  ? `Conta guardada por número parado: ninguém a usa. A espera será de ${espera} dias. As fichas dela voltam quando a pessoa criar a senha.`
                  : ninguem
                    ? "Ninguém pode ser avisado nesta conta. A espera será de 14 dias."
                    : `Serão avisados: ${escolhida.canais.map((c) => CANAIS[c].toLowerCase()).join(", ")}. A espera será de ${espera} dias.`}
                {r.ha_outra_pessoa &&
                  !ninguem &&
                  ` Se outra pessoa da super administração confirmar, ${semEspera ? "a espera acaba na hora" : "ela cai para 7 dias"}.`}
              </p>
              <Conferencia lista={lista} valor={conferido} onMudar={setConferido} />
              {ninguem && (
                <div className="flex min-h-11 items-center gap-3">
                  <Checkbox
                    id={`ciente-${r.id}`}
                    checked={ciente}
                    onCheckedChange={(sim) => setCiente(sim === true)}
                  />
                  <Label
                    htmlFor={`ciente-${r.id}`}
                    className="flex min-h-11 items-center font-normal leading-snug"
                  >
                    Sei que a dona da conta não vai receber aviso
                  </Label>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {aberto && (
        <div className="flex flex-wrap gap-2">
          {r.estado === "pedido" && !r.email_novo_ocupado && (
            <Button
              className="min-h-11"
              disabled={
                !escolhida || !conferenciaCompleta(lista, conferido) || (ninguem && !ciente)
              }
              onClick={() => setDialogo("aprovar")}
            >
              Aprovar
            </Button>
          )}
          {r.falta_segunda && !r.fui_eu_que_aprovei && (
            <Button className="min-h-11" onClick={() => setDialogo("confirmar")}>
              Confirmar a aprovação
            </Button>
          )}
          {r.estado === "liberado" && (
            <Button variant="outline" className="min-h-11" onClick={() => setDialogo("link")}>
              Mandar outro link
            </Button>
          )}
          <Button variant="outline" className="min-h-11" onClick={() => setDialogo("encerrar")}>
            {encerrar}
          </Button>
        </div>
      )}

      <ConfirmarAcao
        aberto={dialogo === "aprovar"}
        onFechar={() => setDialogo(null)}
        titulo={`Aprovar o resgate da conta de ${escolhida?.nome || "pessoa sem nome"}?`}
        descricao={`No fim da espera de ${espera} dias, a conta passa a usar ${r.email_novo}. Até lá, e por 72 horas depois, o estabelecimento não troca a conta de recebimento, não exporta clientes e não muda de dona nem de sócia. Toda a super administração recebe um aviso.`}
        rotuloConfirmar="Aprovar"
        destrutiva={false}
        onConfirmar={aprovar}
      />
      <ConfirmarAcao
        aberto={dialogo === "confirmar"}
        onFechar={() => setDialogo(null)}
        titulo={`Confirmar o resgate da conta de ${r.conta || "pessoa sem nome"}?`}
        descricao={`Você confirma que ${r.decidido_por ?? "quem aprovou"} conferiu quem é a pessoa. No fim da espera, a conta passa a usar ${r.email_novo}. O seu nome fica no registro.`}
        rotuloConfirmar="Confirmar"
        destrutiva={false}
        onConfirmar={confirmar}
      />
      <ConfirmarAcao
        aberto={dialogo === "link"}
        onFechar={() => setDialogo(null)}
        titulo="Mandar outro link?"
        descricao={`Ele vai para ${r.email_novo} em até um minuto e vale por 24 horas. O link anterior deixa de valer.`}
        rotuloConfirmar="Mandar"
        destrutiva={false}
        onConfirmar={async () => {
          await chamar(supabase.rpc("brizu_reenviar_link_do_resgate", { _id: r.id }));
          toast.success("O link sai em até um minuto.");
          onMudou();
        }}
      />
      <ConfirmarAcao
        aberto={dialogo === "encerrar"}
        onFechar={() => setDialogo(null)}
        titulo={r.estado === "pedido" ? "Recusar o pedido?" : "Cancelar o resgate?"}
        descricao={
          <span className="grid gap-2">
            <span>
              {r.estado === "pedido"
                ? "Nada muda na conta. A pessoa não recebe aviso do sistema: fale com ela pelo telefone do pedido."
                : "A conta continua com o e-mail de hoje, e as travas saem na hora."}
            </span>
            <Label htmlFor={`fim-${r.id}`} className="text-foreground">
              Motivo
            </Label>
            <Textarea
              id={`fim-${r.id}`}
              value={motivoDoFim}
              maxLength={1000}
              onChange={(e) => setMotivoDoFim(e.target.value)}
            />
          </span>
        }
        rotuloConfirmar={encerrar}
        rotuloCancelar="Voltar"
        onConfirmar={async () => {
          await chamar(supabase.rpc("brizu_encerrar_resgate", { _id: r.id, _motivo: motivoDoFim }));
          toast.success(r.estado === "pedido" ? "Pedido recusado." : "Resgate cancelado.");
          onMudou();
        }}
      />
    </Card>
  );
}
