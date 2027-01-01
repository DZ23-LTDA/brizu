import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { baixarNota, type TipoDoArquivo } from "@/lib/fiscal/baixar-nota";

/** Os botões que baixam o PDF e o XML de uma nota. O que ainda não chegou do emissor não tem botão. */
export function ArquivosDaNota({ id, pdf, xml }: { id: string; pdf: boolean; xml: boolean }) {
  const [baixando, setBaixando] = useState<TipoDoArquivo | null>(null);
  const tipos = [...(pdf ? ["pdf" as const] : []), ...(xml ? ["xml" as const] : [])];

  const baixar = async (tipo: TipoDoArquivo) => {
    setBaixando(tipo);
    const falha = await baixarNota(id, tipo);
    setBaixando(null);
    if (falha) toast.error(falha);
    else toast.success("Nota baixada");
  };

  if (tipos.length === 0)
    return <p className="text-sm text-muted-foreground">O arquivo da nota ainda está chegando.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {tipos.map((tipo) => (
        <Button
          key={tipo}
          type="button"
          variant="outline"
          size="sm"
          className="any-pointer-coarse:min-h-11"
          disabled={baixando !== null}
          aria-busy={baixando === tipo}
          onClick={() => void baixar(tipo)}
        >
          <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
          {baixando === tipo ? "Baixando…" : `Baixar nota (${tipo.toUpperCase()})`}
        </Button>
      ))}
    </div>
  );
}
