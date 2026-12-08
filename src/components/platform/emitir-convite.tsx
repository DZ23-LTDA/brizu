import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Copy, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { issuePreRegistrationInvite } from "@/lib/pre-registration.server";
import { acaoDeConvite, textoDaEmissaoDeConvite } from "@/lib/emissao-de-convite";

type Fase =
  | { fase: "parado" }
  | { fase: "confirmar" }
  | { fase: "emitindo" }
  | { fase: "pronto"; link: string; expiraEm: string; copiado: boolean | null }
  | { fase: "erro"; texto: string };

/**
 * Botão "Emitir convite" de um pré-cadastro (pendência da auditoria da migração
 * 20261124002050). Trava síncrona contra duplo clique: a segunda chamada
 * rotacionaria o convite e mataria o link da primeira. O link aparece uma vez,
 * para copiar (o banco guarda só o hash). Só a plataforma (super_admin) abre
 * esta tela; o servidor confere de novo.
 */
export function EmitirConvite({
  cadastro,
  aoAtualizarLista,
}: {
  cadastro: { id: string; name: string; status: string; readiness: string };
  aoAtualizarLista: () => void;
}) {
  const emitirFn = useServerFn(issuePreRegistrationInvite);
  const travado = useRef(false);
  const [estado, setEstado] = useState<Fase>({ fase: "parado" });
  const acao = acaoDeConvite(cadastro);

  // com o diálogo aberto (link na tela, erro) ele continua montado mesmo que a
  // lista recarregue com outro status: um refetch não pode apagar o link
  const semBotao = acao.tipo === "indisponivel" || acao.tipo === "link_aberto";
  const avisoLinkAberto = (
    <span className="self-center text-xs text-muted-foreground">Link já aberto pelo dono</span>
  );
  if (semBotao && estado.fase === "parado") {
    return acao.tipo === "link_aberto" ? avisoLinkAberto : null;
  }

  async function emitir() {
    if (travado.current) return;
    travado.current = true;
    setEstado({ fase: "emitindo" });
    try {
      // o status que esta tela viu: se outra aba ou operador emitiu no meio, o
      // servidor recusa (invite_state_changed) em vez de matar o link do outro
      const statusEsperado = cadastro.status === "INVITED" ? "INVITED" : "READY_FOR_INVITE";
      const r = await emitirFn({ data: { id: cadastro.id, status_esperado: statusEsperado } });
      setEstado({
        fase: "pronto",
        link: new URL(r.claim_url, window.location.origin).toString(),
        expiraEm: r.expires_at,
        copiado: null,
      });
      // a lista só é atualizada ao fechar: o link não some com um refetch
    } catch (e) {
      setEstado({
        fase: "erro",
        texto: textoDaEmissaoDeConvite(e instanceof Error ? e.message : null),
      });
    } finally {
      travado.current = false;
    }
  }

  async function copiar(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setEstado((s) => (s.fase === "pronto" ? { ...s, copiado: true } : s));
    } catch {
      // sem permissão de área de transferência: o campo fica selecionado
      setEstado((s) => (s.fase === "pronto" ? { ...s, copiado: false } : s));
    }
  }

  function fecharEAtualizar() {
    setEstado({ fase: "parado" });
    aoAtualizarLista();
  }

  const aberto = estado.fase !== "parado";
  const travaFechar = estado.fase === "emitindo" || estado.fase === "pronto";
  const reemissao = acao.tipo === "reemitir";

  return (
    <>
      {semBotao ? (
        acao.tipo === "link_aberto" && avisoLinkAberto
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          disabled={estado.fase === "emitindo"}
          onClick={() => (reemissao ? setEstado({ fase: "confirmar" }) : void emitir())}
        >
          <Send className="size-3.5" aria-hidden="true" />
          {estado.fase === "emitindo"
            ? "Emitindo…"
            : reemissao
              ? "Gerar novo link"
              : "Emitir convite"}
        </Button>
      )}
      <Dialog
        open={aberto}
        onOpenChange={(abrir) => {
          // durante o envio e com o link na tela o diálogo NÃO fecha por Esc, clique
          // fora ou X: o link aparece uma vez só (o banco guarda só o hash), e
          // perdê-lo obrigaria a rotacionar, matando um link talvez já enviado.
          // Com o link, só "Já copiei o link" fecha
          if (!abrir && !travaFechar) {
            // saindo de um erro (estado mudou, link já aberto): a lista recarrega
            if (estado.fase === "erro") fecharEAtualizar();
            else setEstado({ fase: "parado" });
          }
        }}
      >
        <DialogContent
          className={travaFechar ? "[&>button.absolute]:hidden" : undefined}
          onEscapeKeyDown={(e) => travaFechar && e.preventDefault()}
          onInteractOutside={(e) => travaFechar && e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {estado.fase === "pronto" ? "Convite emitido" : `Convite para ${cadastro.name}`}
            </DialogTitle>
            <DialogDescription>
              {estado.fase === "confirmar" &&
                "Já existe um convite para este cadastro. Gerar um novo link faz o anterior deixar de valer."}
              {estado.fase === "emitindo" && "Emitindo o convite…"}
              {estado.fase === "pronto" &&
                "Copie o link agora e envie ao dono do negócio. Ele aparece só desta vez."}
              {estado.fase === "erro" && "A emissão não foi concluída."}
            </DialogDescription>
          </DialogHeader>

          {estado.fase === "pronto" && (
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={estado.link}
                  aria-label="Link do convite"
                  onFocus={(e) => e.currentTarget.select()}
                  autoFocus
                />
                <Button
                  type="button"
                  variant="outline"
                  className="gap-1"
                  onClick={() => void copiar(estado.link)}
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                  Copiar
                </Button>
              </div>
              <p role="status" className="text-xs text-muted-foreground">
                {estado.copiado === true && "Link copiado. "}
                {estado.copiado === false &&
                  "Não foi possível copiar automaticamente: selecione o link e copie com Ctrl+C. "}
                Vale até {new Date(estado.expiraEm).toLocaleDateString("pt-BR")}.
              </p>
            </div>
          )}

          {estado.fase === "erro" && (
            <p role="alert" className="text-sm text-destructive">
              {estado.texto}
            </p>
          )}

          <DialogFooter>
            {estado.fase === "confirmar" && (
              <>
                <Button variant="outline" onClick={() => setEstado({ fase: "parado" })}>
                  Cancelar
                </Button>
                <Button onClick={() => void emitir()}>Gerar novo link</Button>
              </>
            )}
            {estado.fase === "emitindo" && <Button disabled>Emitindo…</Button>}
            {estado.fase === "pronto" && (
              <Button variant="outline" onClick={fecharEAtualizar}>
                Já copiei o link
              </Button>
            )}
            {estado.fase === "erro" && (
              <Button variant="outline" onClick={fecharEAtualizar}>
                Fechar
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
