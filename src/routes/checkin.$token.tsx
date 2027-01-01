// Public QR check-in page. No auth required.
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, XCircle, Loader2, XOctagon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { cancelByToken, checkInByToken } from "@/lib/agenda-v2.functions";
import { contatosDaLoja } from "@/lib/loja/contato-loja";
import { quandoNaLoja } from "@/lib/cliente/fuso-da-loja";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { slugReservado } from "@/lib/loja/slugs-reservados";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { PORQUE_NAO_CANCELA, type MotivoParaNaoCancelar } from "@/lib/link-do-horario";

export const Route = createFileRoute("/checkin/$token")({
  head: () => privatePageMeta("Confirmar chegada — Brizu"),
  component: CheckinPage,
});

type Result =
  | { state: "loading" }
  | { state: "error"; error: string }
  | {
      state: "ok";
      already: boolean;
      appointment: {
        clientName: string;
        serviceName: string;
        shopName: string;
        shopSlug?: string | null;
        shopPhone?: string | null;
        shopTimezone?: string | null;
        startsAt: string;
      };
    };

/**
 * Slug só no formato de endereço público e que não seja página fixa do site
 * (nome reservado); qualquer outra coisa não vira link.
 */
function slugSeguro(slug: string | null | undefined): string | null {
  return slug && /^[a-z0-9-]{1,160}$/.test(slug) && !slugReservado(slug) ? slug : null;
}

/*
 * Vitrine isolada (G1b): o check-in vem do link ou QR da loja. Mostra a
 * identidade dela quando o token foi aceito (nome, página e telefone comercial)
 * e, em todos os estados, só o rodapé mínimo; nada do diretório.
 */
function Casca({ result, children }: { result: Result; children: ReactNode }) {
  const loja = result.state === "ok" && result.appointment.shopName ? result.appointment : null;
  const contato = loja ? contatosDaLoja({ name: loja.shopName, phone: loja.shopPhone }) : null;
  const slug = loja ? slugSeguro(loja.shopSlug) : null;
  return (
    <div className="flex min-h-screen flex-col bg-background">
      {loja && contato ? (
        <VitrineCabecalho
          loja={{
            nome: loja.shopName,
            href: slug ? `/${slug}` : null,
            whatsapp: contato.whatsapp,
            telefone: contato.telefone,
          }}
        />
      ) : null}
      <main className="flex flex-1 items-center justify-center p-4">{children}</main>
      <VitrineRodape />
    </div>
  );
}

/** O cabeçalho da loja mostra WhatsApp ou telefone (o mesmo cálculo da Casca)? */
function temContatoNoTopo(result: Result): boolean {
  if (result.state !== "ok" || !result.appointment.shopName) return false;
  const c = contatosDaLoja({
    name: result.appointment.shopName,
    phone: result.appointment.shopPhone,
  });
  return Boolean(c.whatsapp || c.telefone);
}

function CheckinPage() {
  const { token } = Route.useParams();
  const fn = useServerFn(checkInByToken);
  const cancelFn = useServerFn(cancelByToken);
  const [result, setResult] = useState<Result>({ state: "loading" });
  const [cancelState, setCancelState] = useState<
    "idle" | "confirm" | "busy" | "cancelled" | "recusado"
  >("idle");
  const [cancelError, setCancelError] = useState<string | null>(null);
  // a regra do /horario recusou (já começou, janela de taxa, pago online, loja
  // sem plano): mostra o motivo e o que fazer, não um erro genérico
  const [recusa, setRecusa] = useState<MotivoParaNaoCancelar | null>(null);

  useEffect(() => {
    fn({ data: { token } })
      .then((r) => {
        if (!r.ok) setResult({ state: "error", error: r.error });
        else setResult({ state: "ok", already: r.already, appointment: r.appointment });
      })
      .catch((e: unknown) =>
        setResult({
          state: "error",
          error: mensagemDeErroParaTela(
            e,
            "Não foi possível registrar a chegada agora. Tente de novo.",
            { publico: true },
          ),
        }),
      );
  }, [token, fn]);

  // Passo 11 do percurso do usuario final: o cliente cancela pelo link.
  async function handleCancel() {
    setCancelState("busy");
    setCancelError(null);
    try {
      const r = await cancelFn({ data: { token } });
      if (r.ok) setCancelState("cancelled");
      else if (Object.hasOwn(PORQUE_NAO_CANCELA, r.error)) {
        // a mesma regra e o mesmo texto da página do link do /horario
        setRecusa(r.error as MotivoParaNaoCancelar);
        setCancelState("recusado");
      } else {
        setCancelError(
          r.error === "not_found"
            ? "Agendamento não encontrado."
            : r.error === "already_closed"
              ? "Este agendamento já foi encerrado e não pode mais ser cancelado."
              : mensagemDeErroParaTela(r.error, "Não foi possível cancelar agora. Tente de novo.", {
                  publico: true,
                }),
        );
        setCancelState("confirm");
      }
    } catch (e: unknown) {
      setCancelError(
        mensagemDeErroParaTela(e, "Não foi possível cancelar agora. Tente de novo.", {
          publico: true,
        }),
      );
      setCancelState("confirm");
    }
  }

  if (cancelState === "cancelled") {
    return (
      <Casca result={result}>
        <Card className="p-8 max-w-md w-full text-center">
          <XOctagon className="h-10 w-10 mx-auto text-muted-foreground" />
          <h1 className="text-xl font-bold mt-3">Agendamento cancelado</h1>
          <p className="text-sm text-muted-foreground mt-2">
            O horário foi liberado. Se quiser, você pode agendar de novo a qualquer momento.
          </p>
        </Card>
      </Casca>
    );
  }

  return (
    <Casca result={result}>
      <Card className="p-8 max-w-md w-full text-center">
        {result.state === "loading" && (
          <>
            <Loader2 className="h-10 w-10 animate-spin mx-auto text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">Confirmando sua chegada…</p>
          </>
        )}
        {result.state === "error" && (
          <>
            <XCircle className="h-10 w-10 mx-auto text-destructive" />
            <h1 className="text-xl font-bold mt-3">
              {result.error === "fora_do_horario"
                ? "Fora do horário de chegada"
                : result.error === "not_found" || result.error === "encerrado"
                  ? "Este link de chegada não vale mais"
                  : "Não foi possível registrar a chegada"}
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              {result.error === "not_found"
                ? "Agendamento não encontrado."
                : result.error === "em_falta"
                  ? "Este agendamento foi marcado como falta. Fale com a recepção: a gerência pode desfazer a falta e registrar sua chegada."
                  : result.error === "encerrado"
                    ? "Este agendamento já foi encerrado (cancelado ou concluído)."
                    : result.error === "fora_do_horario"
                      ? "A chegada pode ser confirmada a partir de 30 minutos antes do horário, até o fim do atendimento. Tente de novo quando chegar ao estabelecimento."
                      : mensagemDeErroParaTela(
                          result.error,
                          "Não foi possível registrar a chegada agora. Tente de novo.",
                          { publico: true },
                        )}
            </p>
          </>
        )}
        {result.state === "ok" && (
          <>
            <CheckCircle2 className="h-10 w-10 mx-auto text-primary" />
            <h1 className="text-xl font-bold mt-3">
              {result.already ? "Chegada já registrada" : "Chegada confirmada"}
            </h1>
            <p className="text-sm text-muted-foreground mt-2">
              {result.appointment.clientName} · {result.appointment.serviceName}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {result.appointment.shopName} ·{" "}
              {quandoNaLoja(result.appointment.startsAt, result.appointment.shopTimezone)}
            </p>

            <div className="mt-6 border-t border-border pt-4">
              {cancelState === "idle" && (
                <button
                  type="button"
                  onClick={() => setCancelState("confirm")}
                  className="text-xs text-muted-foreground underline underline-offset-4 hover:text-destructive"
                >
                  Preciso cancelar este agendamento
                </button>
              )}
              {cancelState === "confirm" && (
                <div className="space-y-3">
                  <p className="text-sm text-foreground">Cancelar este agendamento?</p>
                  <p className="text-xs text-muted-foreground">
                    O horário volta a ficar livre. Esta ação não pode ser desfeita.
                  </p>
                  {cancelError && <p className="text-xs text-destructive">{cancelError}</p>}
                  <div className="flex gap-2 justify-center">
                    <Button variant="outline" size="sm" onClick={() => setCancelState("idle")}>
                      Manter
                    </Button>
                    <Button variant="destructive" size="sm" onClick={handleCancel}>
                      Sim, cancelar
                    </Button>
                  </div>
                </div>
              )}
              {cancelState === "recusado" && recusa && (
                <div role="status" className="space-y-3">
                  <p className="text-sm text-foreground">Não dá para cancelar por aqui.</p>
                  <p className="text-xs text-muted-foreground">{PORQUE_NAO_CANCELA[recusa]}</p>
                  {recusa === "janela" && (
                    <p className="text-xs text-muted-foreground">
                      Se você agendou com uma conta no Brizu, pode cancelar por ela: lá a taxa
                      aparece antes de você confirmar.{" "}
                      <a href="/app" className="underline underline-offset-4 text-foreground">
                        Entrar na minha conta
                      </a>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {temContatoNoTopo(result)
                      ? "Os contatos da empresa estão no topo da página."
                      : "Fale com a empresa pelos canais que você já usa com ela."}
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setCancelState("idle")}>
                    Voltar
                  </Button>
                </div>
              )}
              {cancelState === "busy" && (
                <p className="text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 inline animate-spin mr-1" />
                  Cancelando…
                </p>
              )}
            </div>
          </>
        )}
      </Card>
    </Casca>
  );
}
