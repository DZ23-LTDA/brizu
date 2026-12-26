import { toast } from "@/lib/aviso";

export async function copyPixCode(code: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(code);
    toast.success("Código PIX copiado.");
    return true;
  } catch {
    toast.error("Não foi possível copiar. Selecione o código PIX e copie manualmente.");
    return false;
  }
}
