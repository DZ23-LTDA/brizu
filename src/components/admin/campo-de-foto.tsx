import { useRef, useState } from "react";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { cn } from "@/lib/utils";

/** `undefined`: não mexeu; `null`: tirou; texto: a foto nova, em base64, pronta para enviar. */
export type FotoEscolhida = string | null | undefined;

/** Escolher um arquivo de foto dentro de um formulário: nada é enviado até a pessoa salvar. */
export function CampoDeFoto({
  id,
  rotulo,
  ajuda,
  gravada,
  mostrar,
  escolhida,
  aoEscolher,
  preparar,
  aoPreparar,
  redonda = false,
  desativado = false,
}: {
  id: string;
  rotulo: string;
  ajuda: string;
  /** o que está no banco, mesmo que não apareça */
  gravada: string | null | undefined;
  /** endereço que o navegador consegue abrir, ou null (link de fora) */
  mostrar: (gravada: string) => string | null;
  escolhida: FotoEscolhida;
  aoEscolher: (foto: FotoEscolhida) => void;
  preparar: (arquivo: File) => Promise<string>;
  /** enquanto prepara, quem chama segura o Salvar: senão a foto escolhida se perderia sem aviso */
  aoPreparar: (preparando: boolean) => void;
  redonda?: boolean;
  desativado?: boolean;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const [preparando, setPreparando] = useState(false);
  const emVigor = escolhida === undefined ? gravada || null : escolhida;
  const url = escolhida ? `data:image/webp;base64,${escolhida}` : emVigor ? mostrar(emVigor) : null;

  async function escolher(arquivo: File | undefined) {
    if (!arquivo) return;
    setPreparando(true);
    aoPreparar(true);
    try {
      aoEscolher(await preparar(arquivo));
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não conseguimos usar esta foto. Escolha outra."));
    } finally {
      setPreparando(false);
      aoPreparar(false);
      if (entrada.current) entrada.current.value = "";
    }
  }

  const ocupado = preparando || desativado;
  return (
    <div role="group" aria-labelledby={`${id}-rotulo`} className="grid gap-1.5">
      <span id={`${id}-rotulo`} className="text-sm font-medium leading-none">
        {rotulo}
      </span>
      <div className="flex flex-wrap items-center gap-3">
        {url ? (
          <img
            src={url}
            alt={escolhida ? "Foto escolhida, ainda não salva" : "Foto atual"}
            className={cn(
              "shrink-0 object-cover",
              redonda ? "h-12 w-12 rounded-full" : "h-20 w-36 rounded-md",
            )}
          />
        ) : null}
        <input
          ref={entrada}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          // quem aciona é o botão ao lado: o campo oculto não entra no Tab nem no leitor de tela
          hidden
          data-testid={`${id}-arquivo`}
          onChange={(e) => void escolher(e.target.files?.[0])}
          disabled={ocupado}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={ocupado}
          aria-describedby={`${id}-ajuda`}
          onClick={() => entrada.current?.click()}
        >
          {preparando ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="h-4 w-4" aria-hidden="true" />
          )}
          {url ? "Trocar foto" : "Escolher foto"}
        </Button>
        {emVigor ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={ocupado}
            onClick={() => aoEscolher(gravada ? null : undefined)}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" /> Tirar foto
          </Button>
        ) : null}
      </div>
      <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
        {emVigor && !url
          ? "A foto de antes era um link de outro site e não aparece para ninguém. Escolha o arquivo da foto."
          : ajuda}
      </p>
    </div>
  );
}
