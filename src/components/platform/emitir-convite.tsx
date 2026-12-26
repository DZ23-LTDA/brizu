import { useId, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Copy, RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { issuePreRegistrationInvite } from "@/lib/plataforma/pre-registration.server";
import {
  acaoDeConvite,
  codigoDaEmissaoDeConvite,
  motivoValido,
  statusEsperadoDoConvite,
  textoDaEmissaoDeConvite,
} from "@/lib/conta/emissao-de-convite";

/** Sem resposta em 20 s, a tela mostra o erro e libera o botão (não fica presa). */
const PRAZO_DA_EMISSAO_MS = 20_000;
const SEM_RESPOSTA = "emissao_sem_resposta";

type Fase =
  | { fase: "parado" }
  | { fase: "confirmar" }
  | { fase: "forcar"; motivo: string }
  | { fase: "emitindo" }
  | { fase: "pronto"; link: string; expiraEm: string; copiado: boolean | null; forcada: boolean }
  | { fase: "erro"; texto: string; podeForcar: boolean };

/**
 * Botão "Emitir convite" de um pré-cadastro (migrações 20261124002050 e
 * 20261124002080). Trava síncrona contra duplo clique: a segunda chamada
 * rotacionaria o convite e mataria o link da primeira. Manda o status que a
 * tela viu; o banco confere com a linha travada. Com o link já aberto, só a
 * reemissão forçada, com motivo (auditada no banco). O link aparece uma vez,
 * para copiar (o banco guarda só o hash). Só a plataforma (super_admin com o
 * segundo fator) abre esta tela; o servidor confere de novo.
 */
export function EmitirConvite({
  cadastro,
  aoAtualizarLista,
}: {
  cadastro: {
    id: string;
    name: string;
    status: string;
    readiness: string;
    invite_version: number;
  };
  aoAtualizarLista: () => void;
}) {
  const emitirFn = useServerFn(issuePreRegistrationInvite);
  const travado = useRef(false);
  const idMotivo = useId();
  const [estado, setEstado] = useState<Fase>({ fase: "parado" });
  const acao = acaoDeConvite(cadastro);

  // com o diálogo aberto (link na tela, erro) ele continua montado mesmo que a
  // lista recarregue com outro status: um refetch não pode apagar o link
  const semBotao = acao.tipo === "indisponivel" || acao.tipo === "aviso";
  const aviso =
    acao.tipo === "aviso" ? (
      <span className="self-center text-xs text-muted-foreground">{acao.texto}</span>
    ) : null;
  if (semBotao && estado.fase === "parado") return aviso;

  function mostrarLink(r: { claim_url: string; expires_at: string; forcada?: boolean }) {
    setEstado({
      fase: "pronto",
      link: new URL(r.claim_url, window.location.origin).toString(),
      expiraEm: r.expires_at,
      copiado: null,
      forcada: r.forcada === true,
    });
  }

  async function emitir(forcar: boolean, motivo?: string) {
    if (travado.current) return;
    travado.current = true;
    setEstado({ fase: "emitindo" });
    let chamada: ReturnType<typeof emitirFn> | undefined;
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<never>((_, rejeitar) => {
      relogio = setTimeout(() => rejeitar(new Error(SEM_RESPOSTA)), PRAZO_DA_EMISSAO_MS);
    });
    try {
      // o que esta tela viu (status e versão do convite): se outra aba, outro
      // operador ou a tentativa anterior (que estourou o prazo) emitiu no meio,
      // ou o dono abriu o link, o banco recusa (invite_state_changed) em vez de
      // matar o link de alguém. Dentro do try: um erro síncrono não prende a tela
      chamada = emitirFn({
        data: {
          id: cadastro.id,
          status_esperado: statusEsperadoDoConvite(cadastro.status),
          versao_esperada: cadastro.invite_version,
          forcar,
          ...(forcar ? { motivo: (motivo ?? "").trim() } : {}),
        },
      });
      mostrarLink(await Promise.race([chamada, prazo]));
      // a lista só é atualizada ao fechar: o link não some com um refetch
    } catch (e) {
      const mensagem = e instanceof Error ? e.message : null;
      setEstado({
        fase: "erro",
        texto: textoDaEmissaoDeConvite(mensagem),
        // link aberto num cadastro ainda INVITED (abertura antiga pela metade):
        // o caminho é a reemissão forçada (o mesmo código que escolhe o texto)
        podeForcar: !forcar && codigoDaEmissaoDeConvite(mensagem) === "invite_already_opened",
      });
      if (mensagem === SEM_RESPOSTA && chamada) {
        // a resposta que chega DEPOIS do prazo é DESCARTADA: no meio-tempo outro
        // operador pode ter reemitido, e o link dela já estaria revogado
        // (auditoria 002080, rodada 2). Se ela emitiu, o operador gera outro
        // link: a versão do convite impede que isso mate o link de alguém
        chamada.catch(() => undefined);
      }
    } finally {
      clearTimeout(relogio);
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

  function abrirPeloBotao() {
    if (acao.tipo === "reemitir") setEstado({ fase: "confirmar" });
    else if (acao.tipo === "forcar") setEstado({ fase: "forcar", motivo: "" });
    else void emitir(false);
  }

  return (
    <>
      {semBotao ? (
        aviso
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          disabled={estado.fase === "emitindo"}
          onClick={abrirPeloBotao}
        >
          {acao.tipo === "forcar" ? (
            <RotateCcw className="size-3.5" aria-hidden="true" />
          ) : (
            <Send className="size-3.5" aria-hidden="true" />
          )}
          {estado.fase === "emitindo"
            ? "Emitindo…"
            : acao.tipo === "reemitir"
              ? "Gerar novo link"
              : acao.tipo === "forcar"
                ? "Reemitir link"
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
              {estado.fase === "pronto"
                ? estado.forcada
                  ? "Convite reemitido"
                  : "Convite emitido"
                : estado.fase === "forcar"
                  ? `Reemitir o link de ${cadastro.name}`
                  : `Convite para ${cadastro.name}`}
            </DialogTitle>
            <DialogDescription>
              {estado.fase === "confirmar" &&
                "Já existe um convite para este cadastro. Gerar um novo link faz o anterior deixar de valer."}
              {estado.fase === "forcar" &&
                "O dono já abriu o link atual e pode estar no meio da verificação agora. Gerar outro faz o link aberto deixar de valer: use só se ele perdeu o link. O motivo fica registrado na auditoria da plataforma."}
              {estado.fase === "emitindo" && "Emitindo o convite…"}
              {estado.fase === "pronto" &&
                "Copie o link agora e envie ao dono do negócio. Ele aparece só desta vez."}
              {estado.fase === "erro" && "A emissão não foi concluída."}
            </DialogDescription>
          </DialogHeader>

          {estado.fase === "forcar" && (
            <div className="space-y-2">
              <Label htmlFor={idMotivo}>Motivo da reemissão</Label>
              <Textarea
                id={idMotivo}
                value={estado.motivo}
                maxLength={500}
                rows={3}
                placeholder="Ex.: o dono apagou a mensagem com o link e pediu outro."
                onChange={(e) => setEstado({ fase: "forcar", motivo: e.target.value })}
                aria-describedby={`${idMotivo}-ajuda`}
              />
              <p id={`${idMotivo}-ajuda`} className="text-xs text-muted-foreground">
                De 5 a 500 caracteres ({estado.motivo.trim().length}/500).
              </p>
            </div>
          )}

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
                <Button onClick={() => void emitir(false)}>Gerar novo link</Button>
              </>
            )}
            {estado.fase === "forcar" && (
              <>
                <Button variant="outline" onClick={() => setEstado({ fase: "parado" })}>
                  Cancelar
                </Button>
                <Button
                  variant="destructive"
                  disabled={!motivoValido(estado.motivo)}
                  onClick={() => void emitir(true, estado.motivo)}
                >
                  Reemitir mesmo assim
                </Button>
              </>
            )}
            {estado.fase === "emitindo" && <Button disabled>Emitindo…</Button>}
            {estado.fase === "pronto" && (
              <Button variant="outline" onClick={fecharEAtualizar}>
                Já copiei o link
              </Button>
            )}
            {estado.fase === "erro" && (
              <>
                {estado.podeForcar && (
                  <Button
                    variant="outline"
                    onClick={() => setEstado({ fase: "forcar", motivo: "" })}
                  >
                    Reemitir com motivo
                  </Button>
                )}
                <Button variant="outline" onClick={fecharEAtualizar}>
                  Fechar
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
