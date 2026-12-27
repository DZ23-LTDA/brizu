import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CampoDeFoto, type FotoEscolhida } from "@/components/admin/campo-de-foto";
import { toast } from "sonner";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(cleanup);

const visto = vi.fn();
const ocupou = vi.fn();
function Tela({ gravada, preparar }: { gravada: string | null; preparar?: () => Promise<string> }) {
  const [foto, setFoto] = useState<FotoEscolhida>(undefined);
  visto(foto);
  return (
    <CampoDeFoto
      id="f"
      rotulo="Foto"
      ajuda="JPEG, PNG ou WebP."
      gravada={gravada}
      mostrar={(v) => (v.startsWith("https://fora") ? null : v)}
      escolhida={foto}
      aoEscolher={setFoto}
      aoPreparar={ocupou}
      preparar={preparar ?? (async () => "QUJD")}
    />
  );
}
const escolher = () =>
  fireEvent.change(screen.getByTestId("f-arquivo"), {
    target: { files: [new File(["x"], "a.jpg")] },
  });

describe("campo de foto", () => {
  it("não tem campo de link: só arquivo", () => {
    const { container } = render(<Tela gravada={null} />);
    expect(container.querySelectorAll("input")).toHaveLength(1);
    expect(container.querySelector("input")!.type).toBe("file");
    expect(screen.getByRole("button", { name: "Escolher foto" })).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("link de outro site não vira imagem, e a tela diz por quê", () => {
    render(<Tela gravada="https://fora.exemplo/a.jpg" />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText(/era um link de outro site e não aparece/)).toBeInTheDocument();
    // abrir a tela não muda o que está gravado
    expect(visto).toHaveBeenLastCalledWith(undefined);
  });

  it("escolher mostra a foto nova; tirar volta ao vazio", async () => {
    render(<Tela gravada="/a.webp" />);
    escolher();
    await waitFor(() =>
      expect(screen.getByRole("img")).toHaveAttribute("src", "data:image/webp;base64,QUJD"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Tirar foto" }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(visto).toHaveBeenLastCalledWith(null);
  });

  it("arquivo recusado avisa e mantém a foto que estava", async () => {
    render(
      <Tela
        gravada="/a.webp"
        preparar={() => Promise.reject(new Error("A foto passa de 2 MB."))}
      />,
    );
    escolher();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("A foto passa de 2 MB."));
    expect(screen.getByRole("img")).toHaveAttribute("src", "/a.webp");
    expect(ocupou.mock.calls.slice(-2)).toEqual([[true], [false]]);
  });
});
