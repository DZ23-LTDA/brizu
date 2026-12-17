import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toggle: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.toggle }));
vi.mock("@/lib/sofia/sofia-barber.functions", () => ({
  setShopAiAutoReply: Symbol("setShopAiAutoReply"),
}));

import { SofiaAutoReplyToggle } from "@/components/sofia/SofiaAutoReplyToggle";

describe("SofiaAutoReplyToggle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.toggle.mockResolvedValue(undefined);
  });

  it("changes state only after server confirmation", async () => {
    render(<SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000001" enabled={false} />);
    const button = screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Desligar a resposta automática da Sofia" }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    expect(mocks.toggle).toHaveBeenCalledWith({
      data: { shop_id: "00000000-0000-0000-0000-000000000001", enabled: true },
    });
  });

  it("blocks a duplicate submit while saving", async () => {
    let resolveToggle!: () => void;
    mocks.toggle.mockReturnValue(new Promise<void>((resolve) => (resolveToggle = resolve)));
    render(<SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000001" enabled={false} />);
    const button = screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.toggle).toHaveBeenCalledOnce();
    resolveToggle();
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it("keeps the previous state and exposes a useful error", async () => {
    mocks.toggle.mockRejectedValue(new Error("backend unavailable"));
    render(<SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000001" enabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível salvar agora"),
    );
    expect(
      screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("resets to the selected shop when the context changes", () => {
    const view = render(
      <SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000001" enabled={false} />,
    );
    view.rerender(
      <SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000002" enabled={true} />,
    );
    expect(
      screen.getByRole("button", { name: "Desligar a resposta automática da Sofia" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("recovers from a timeout without claiming success", async () => {
    vi.useFakeTimers();
    mocks.toggle.mockReturnValue(new Promise<void>(() => undefined));
    render(<SofiaAutoReplyToggle shopId="00000000-0000-0000-0000-000000000001" enabled={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" }));
    await act(async () => {
      vi.advanceTimersByTime(8_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível salvar agora");
    expect(
      screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: "Ligar a resposta automática da Sofia" }),
    ).not.toBeDisabled();
    vi.useRealTimers();
  });
});
