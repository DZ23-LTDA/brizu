/** O papel na tela e na impressora, com a escolha da bobina, imprimir, compartilhar e o arquivo PDF. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, FileText, Printer, Share2 } from "lucide-react";
import { toast } from "sonner";

import { FolhaDoCupom } from "@/components/comandas/papel-do-cupom";
import { Button } from "@/components/ui/button";
import { baixarPdf, compartilharPdf, type ResultadoDoArquivo } from "@/lib/comum/arquivo-do-cupom";
import { pdfDoCupom, type CupomDoPdf } from "@/lib/comum/cupom-pdf";
import { guardarPapel, lerPapel, PAPEIS, type Papel } from "@/lib/comum/papel-do-cupom";

// o navegador não avisa se o download aconteceu: o texto não afirma que o arquivo chegou
const BAIXANDO = "O PDF está sendo baixado. Se não aparecer nos arquivos baixados, toque de novo.";

const AVISOS_DO_PDF: Record<Exclude<ResultadoDoArquivo, "compartilhado" | "cancelado">, string> = {
  baixado: BAIXANDO,
  "sem-compartilhar": `Este aparelho não compartilha arquivos. ${BAIXANDO}`,
  "falhou-compartilhar": `Não foi possível compartilhar. ${BAIXANDO}`,
  "no-app": "No aplicativo ainda não dá para salvar o PDF. Abra o Brizu no navegador.",
};

export function CupomImpresso({
  titulo,
  texto,
  pdf,
  children: cupom,
}: {
  /** o nome do papel, para o compartilhar do aparelho e o aviso de copiado */
  titulo: string;
  texto: () => string;
  /** quem não tem arquivo PDF não mostra os botões dele */
  pdf?: { nome: string; cupom: () => CupomDoPdf };
  children: ReactNode;
}) {
  const [papel, setPapel] = useState<Papel>(lerPapel);
  const temImpressao = typeof window.print === "function";
  const [naoAbriu, setNaoAbriu] = useState(false);
  const espera = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(espera.current), []);

  function imprimir() {
    // no aplicativo o print pode não fazer nada: sem o aviso "antes de imprimir", oferece compartilhar
    let abriu = false;
    const marcar = () => {
      abriu = true;
    };
    window.addEventListener("beforeprint", marcar, { once: true });
    setNaoAbriu(false);
    window.print();
    window.clearTimeout(espera.current);
    espera.current = window.setTimeout(() => {
      window.removeEventListener("beforeprint", marcar);
      if (!abriu) setNaoAbriu(true);
    }, 1000);
  }

  async function compartilhar() {
    const text = texto();
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: titulo, text });
      } else {
        await navigator.clipboard.writeText(text);
        toast.success(`${titulo} copiado. Cole onde quiser enviar.`);
      }
    } catch (erro) {
      // fechar a janela de compartilhar não é erro
      if (erro instanceof Error && erro.name === "AbortError") return;
      toast.error("Não foi possível compartilhar. Use Imprimir ou salvar em PDF.");
    }
  }

  async function arquivo(como: "baixar" | "compartilhar") {
    if (!pdf) return;
    try {
      const bytes = pdfDoCupom(pdf.cupom(), papel) as Uint8Array<ArrayBuffer>;
      const resultado =
        como === "baixar"
          ? baixarPdf(pdf.nome, bytes)
          : await compartilharPdf(pdf.nome, titulo, bytes);
      if (resultado === "compartilhado" || resultado === "cancelado") return;
      if (resultado === "no-app") toast.error(AVISOS_DO_PDF[resultado]);
      else toast.success(AVISOS_DO_PDF[resultado]);
    } catch {
      toast.error("Não foi possível gerar o PDF. Tente de novo.");
    }
  }

  return (
    <>
      <div className="space-y-3 text-sm">{cupom}</div>
      <FolhaDoCupom papel={papel}>
        <div className="space-y-2 p-[1mm]">{cupom}</div>
      </FolhaDoCupom>
      {temImpressao || pdf ? (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Papel
          <select
            className="min-h-11 rounded-md border border-input bg-background px-3"
            value={papel}
            onChange={(e) => {
              const novo = e.target.value as Papel;
              setPapel(novo);
              guardarPapel(novo);
            }}
          >
            {Object.entries(PAPEIS).map(([valor, p]) => (
              <option key={valor} value={valor}>
                {p.rotulo}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="nao-imprimir flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {pdf ? (
          <>
            <Button type="button" className="min-h-11" onClick={() => void arquivo("baixar")}>
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              Baixar PDF
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void arquivo("compartilhar")}
            >
              <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
              Compartilhar PDF
            </Button>
          </>
        ) : null}
        {temImpressao ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={imprimir}>
            <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
            Imprimir ou salvar em PDF
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => void compartilhar()}
        >
          <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {pdf ? "Compartilhar texto" : "Compartilhar"}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {!temImpressao || naoAbriu
          ? `Se a impressão não abrir neste aparelho, use ${pdf ? "Compartilhar PDF" : "Compartilhar"}.`
          : ""}
      </p>
    </>
  );
}
