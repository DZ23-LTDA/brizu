import { render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { Toaster } from "@/components/ui/sonner";

describe("Toaster no celular", () => {
  it("desce o aviso abaixo do cabeçalho fixo (72 px) em telas até 600 px", async () => {
    const { container } = render(<Toaster />);
    toast.error("🚨 CRÍTICO — Cliente há 20 min sem atendimento", { duration: Infinity });

    await waitFor(() => {
      const secao = container.ownerDocument.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(secao).not.toBeNull();
      expect(secao!.style.getPropertyValue("--mobile-offset-top")).toBe("72px");
    });
  });
});
