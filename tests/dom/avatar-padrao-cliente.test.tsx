import { readFileSync } from "node:fs";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { getCustomerAvatar, handleCustomerAvatarError } from "@/lib/conteudo/default-images";

/** O mesmo <img> que a lista de usuários da plataforma usa (platform.users.tsx). */
function Avatar({ url }: { url: string | null }) {
  return <img alt="avatar" src={getCustomerAvatar(url)} onError={handleCustomerAvatarError} />;
}

describe("avatar padrão do cliente", () => {
  it("a tela que mostra o avatar usa estes dois auxiliares (o <img> acima é o mesmo dela)", () => {
    const tela = readFileSync("src/routes/_authenticated/platform.users.tsx", "utf8");
    expect(tela).toMatch(/src=\{getCustomerAvatar\(/);
    expect(tela).toMatch(/onError=\{handleCustomerAvatarError\}/);
  });

  it("sem foto, mostra o WebP padrão", () => {
    render(<Avatar url={null} />);
    expect(screen.getByAltText("avatar").getAttribute("src")).toBe(
      "/defaults/customer-avatar.webp",
    );
  });

  it("foto que não carrega cai no WebP padrão, uma vez só", () => {
    render(<Avatar url="https://exemplo.invalid/foto-quebrada.jpg" />);
    const img = screen.getByAltText("avatar") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("https://exemplo.invalid/foto-quebrada.jpg");
    fireEvent.error(img);
    expect(img.src.endsWith("/defaults/customer-avatar.webp")).toBe(true);
    // se o próprio padrão falhar, não entra em laço
    fireEvent.error(img);
    expect(img.src.endsWith("/defaults/customer-avatar.webp")).toBe(true);
  });
});
