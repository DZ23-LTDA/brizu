import { render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { Toaster } from "@/components/ui/sonner";

const AVISO = "🚨 CRÍTICO — Cliente há 20 min sem atendimento";
const DESLOCAMENTO =
  "calc(min(var(--fim-do-cabecalho, var(--altura-cabecalho, 16px)), 50vh) + 16px)";

function secaoDoAviso(container: HTMLElement): HTMLElement | null {
  return container.ownerDocument.querySelector<HTMLElement>("[data-sonner-toaster]");
}

describe("Toaster abaixo do cabeçalho do painel", () => {
  it("no celular (até 600 px) desce o aviso até onde o cabeçalho termina", async () => {
    const { container } = render(<Toaster />);
    toast.error(AVISO, { duration: Infinity });

    await waitFor(() => {
      const secao = secaoDoAviso(container);
      expect(secao).not.toBeNull();
      expect(secao!.style.getPropertyValue("--mobile-offset-top")).toBe(DESLOCAMENTO);
    });
  });

  it("no desktop também desce o aviso até onde o cabeçalho termina", async () => {
    const { container } = render(<Toaster />);
    toast.error(AVISO, { duration: Infinity });

    await waitFor(() => {
      const secao = secaoDoAviso(container);
      expect(secao).not.toBeNull();
      expect(secao!.style.getPropertyValue("--offset-top")).toBe(DESLOCAMENTO);
    });
  });
});
