import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.308: o código de chegada sai pela função do banco, só quando a equipe abre o QR (20261124003580).
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value, title }: { value: string; title?: string }) => <i title={title}>{value}</i>,
}));

import { QrDoCheckin } from "@/components/agenda/qr-do-checkin";

const abrir = () => {
  render(<QrDoCheckin appointmentId="ag-1" />);
  fireEvent.click(screen.getByRole("button", { name: "QR de chegada" }));
};

beforeEach(() => {
  window.sessionStorage.clear();
  rpc.mockReset().mockResolvedValue({ data: "tok-1", error: null });
});
afterEach(cleanup);

describe("QR de chegada na agenda", () => {
  it("só pede o código ao abrir, e mostra o endereço", async () => {
    render(<QrDoCheckin appointmentId="ag-1" />);
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "QR de chegada" }));
    expect((await screen.findAllByText(/\/checkin\/tok-1$/)).length).toBe(2);
    expect(screen.getByTitle("QR de chegada do horário")).toHaveTextContent(/tok-1$/);
    expect(rpc.mock.calls).toEqual([["brizu_codigo_do_checkin", { _appointment_id: "ag-1" }]]);
  });

  it("falhou: avisa, e tentar de novo carrega", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    abrir();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar o QR de chegada. Tente de novo.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect((await screen.findAllByText(/tok-1$/)).length).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("horário sem código: diz isso, sem QR", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    abrir();
    expect(await screen.findByText(/^Este horário ainda não tem QR de chegada\.$/)).toBeTruthy();
    expect(screen.queryByTitle("QR de chegada do horário")).toBeNull();
  });

  it("ATAQUE: a aba do suporte não tem o botão nem pede o código", () => {
    window.sessionStorage.setItem("brizu-suporte", "1");
    render(<QrDoCheckin appointmentId="ag-1" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("nenhuma das duas telas pede a coluna na tabela: sem a leitura dela, a consulta inteira falha", () => {
    for (const tela of ["agenda", "checkin-qr.$appointmentId"])
      expect(readFileSync(`src/routes/_authenticated/admin/${tela}.tsx`, "utf8")).not.toContain(
        "check_in_token",
      );
  });
});
