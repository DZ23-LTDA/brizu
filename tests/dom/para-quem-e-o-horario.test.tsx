import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParaQuemEOHorario } from "@/components/booking-wizard/ParaQuemEOHorario";
import {
  criarBookingClientSchema,
  MENSAGEM_DECLARACAO,
  type BookingClientInput,
} from "@/lib/comum/validation";
import { normalizarApelido } from "@/lib/comum/apelido";
import {
  DECLARACAO_DO_RESPONSAVEL,
  escolherParaQuem,
  type DeclaracaoDoResponsavel,
} from "@/lib/atendimento/declaracao-do-responsavel";

/**
 * R61, fatia 2: a declaração do responsável. A decidida é a caixa de marcar
 * (DECLARACAO_DO_RESPONSAVEL); o componente também aceita o aviso sem caixa ou
 * nenhum, para que trocar a forma no futuro não mexa no resto da tela.
 */
function Formulario({
  declaracao,
  aoEnviar,
  atendidoInicial = "Pedro",
}: {
  declaracao: DeclaracaoDoResponsavel | null;
  aoEnviar: (v: BookingClientInput) => void;
  atendidoInicial?: string;
}) {
  const {
    register,
    handleSubmit,
    setValue,
    clearErrors,
    watch,
    formState: { errors },
  } = useForm<BookingClientInput>({
    resolver: zodResolver(
      criarBookingClientSchema({ exigeDeclaracao: !!declaracao?.exigeConfirmacao }),
    ),
    defaultValues: {
      name: "João",
      phone: "61988887777",
      paymentMethod: "LOCAL",
      paraOutraPessoa: true,
      atendidoNome: atendidoInicial,
    },
  });
  return (
    <form onSubmit={handleSubmit(aoEnviar)} aria-label="dados">
      <ParaQuemEOHorario
        paraOutraPessoa={watch("paraOutraPessoa") === true}
        aoEscolher={(v) => escolherParaQuem({ setValue, clearErrors }, v)}
        register={register}
        errors={errors}
        declaracao={declaracao}
        atendidoPreenchido={normalizarApelido(watch("atendidoNome")) !== null}
      />
    </form>
  );
}

const TEXTO = DECLARACAO_DO_RESPONSAVEL.texto;
const CAIXA = { texto: TEXTO, exigeConfirmacao: true, versao: "r61-v1" };
const AVISO = { texto: TEXTO, exigeConfirmacao: false, versao: "r61-v1" };

async function enviar() {
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "dados" }));
  });
}

describe("declaração do responsável", () => {
  afterEach(cleanup);

  it("o texto decidido, palavra por palavra", () => {
    expect(TEXTO).toBe(
      "Confirmo que posso agendar para essa pessoa. Se ela for menor de idade, sou responsável por ela ou tenho a autorização de quem é.",
    );
    expect(DECLARACAO_DO_RESPONSAVEL.exigeConfirmacao).toBe(true);
  });

  it("sem declaração configurada: só a orientação", async () => {
    const aoEnviar = vi.fn();
    render(<Formulario declaracao={null} aoEnviar={aoEnviar} />);
    expect(screen.queryByText(TEXTO)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    await enviar();
    expect(aoEnviar).toHaveBeenCalledTimes(1);
  });

  it("aviso em destaque: aparece ligado ao campo e não trava o envio", async () => {
    const aoEnviar = vi.fn();
    render(<Formulario declaracao={AVISO} aoEnviar={aoEnviar} />);
    const aviso = screen.getByText(TEXTO).closest("[id]")!;
    expect(
      screen.getByLabelText("Nome de quem será atendido").getAttribute("aria-describedby"),
    ).toContain(aviso.id);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await enviar();
    expect(aoEnviar).toHaveBeenCalledTimes(1);
  });

  it("caixa de marcar: começa desmarcada; sem marcar não envia e o foco vai nela; marcada, envia", async () => {
    const aoEnviar = vi.fn();
    render(<Formulario declaracao={CAIXA} aoEnviar={aoEnviar} />);
    const caixa = screen.getByRole("checkbox", { name: TEXTO }) as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    await enviar();
    expect(aoEnviar).not.toHaveBeenCalled();
    expect(await screen.findByText(MENSAGEM_DECLARACAO)).toBeTruthy();
    expect(caixa.getAttribute("aria-invalid")).toBe("true");
    expect(caixa.getAttribute("aria-describedby")).toBe("declaracao-erro");
    await waitFor(() => expect(document.activeElement).toBe(caixa));
    // o rótulo inteiro é a área de toque, com 44 px de altura mínima
    expect(caixa.closest("label")!.className).toContain("min-h-11");
    fireEvent.click(caixa);
    await enviar();
    expect(aoEnviar).toHaveBeenCalledTimes(1);
    expect(aoEnviar.mock.calls[0]![0]).toMatchObject({ declaracaoAceita: true });
  });

  it("a caixa só aparece com o nome preenchido; sem nome, o erro é o do nome", async () => {
    const aoEnviar = vi.fn();
    render(<Formulario declaracao={CAIXA} aoEnviar={aoEnviar} atendidoInicial="" />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await enviar();
    expect(aoEnviar).not.toHaveBeenCalled();
    expect(screen.queryByText(MENSAGEM_DECLARACAO)).toBeNull();
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    expect(screen.getByRole("checkbox", { name: TEXTO })).toBeTruthy();
    expect(
      screen.getByLabelText("Nome de quem será atendido").getAttribute("aria-describedby"),
    ).toContain("atendido-declaracao");
  });

  it("a declaração some junto com o campo quando o horário é para quem agenda", () => {
    render(<Formulario declaracao={CAIXA} aoEnviar={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Para mim"));
    expect(screen.queryByText(TEXTO)).toBeNull();
  });

  it("marcou, voltou para 'Para mim' e voltou: a caixa está desmarcada e trava de novo", async () => {
    const aoEnviar = vi.fn();
    render(<Formulario declaracao={CAIXA} aoEnviar={aoEnviar} />);
    fireEvent.click(screen.getByRole("checkbox", { name: TEXTO }));
    fireEvent.click(screen.getByLabelText("Para mim"));
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    const caixa = screen.getByRole("checkbox", { name: TEXTO }) as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    await enviar();
    expect(aoEnviar).not.toHaveBeenCalled();
  });
});
