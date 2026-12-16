/**
 * Reais em pt-BR ("R$ 1.234,56"), escritos à mão e sem dependências.
 *
 * Por que sem Intl: o primeiro formatador de moeda do Intl custa ~100 ms de CPU
 * num celular lento (carga do ICU), e tanto o FAQ público (pacote de toda página)
 * quanto o /agendar (preços antes de o serviço ficar clicável) passam por aqui.
 *
 * O texto é o do Intl do V8 (Node e Chromium) para valores finitos abaixo de
 * 10 trilhões em módulo: espaço sem quebra U+00A0 depois de "R$", milhar com ponto,
 * duas casas com vírgula, sinal antes de "R$" (inclusive em -0 e em negativos que
 * arredondam para zero) e arredondamento sobre a forma decimal mais curta do
 * número (String(n)), com o empate para longe do zero: 0.015 → 0,02, como o V8
 * faz, embora o binário seja 0,01499…. Outros motores podem usar U+202F ou arredondar
 * pelo binário exato; aqui o texto é o mesmo no servidor e no navegador, o que
 * também evita diferença na hidratação. NaN, infinito e valores de 10 trilhões
 * para cima, que nunca são preço, ficam com o Intl.
 */

let formatadorDeReais: Intl.NumberFormat | undefined;

export function formatMoney(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || Math.abs(n) >= 1e13) {
    formatadorDeReais ??= new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
    return formatadorDeReais.format(n);
  }
  const absoluto = Math.abs(n);
  // abaixo de 1e-6, String() usa notação exponencial; o valor arredonda para zero
  const [inteiro, fracao = ""] = absoluto < 1e-6 ? ["0"] : String(absoluto).split(".");
  let centavos = Number(inteiro) * 100 + Number(fracao.slice(0, 2).padEnd(2, "0"));
  if ((fracao[2] ?? "0") >= "5") centavos += 1;
  const reais = String(Math.floor(centavos / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const corpo = `R$\u00a0${reais},${String(centavos % 100).padStart(2, "0")}`;
  return n < 0 || Object.is(n, -0) ? `-${corpo}` : corpo;
}

/** Valor em centavos (como o banco guarda) → "R$ 1.234,56". Único lugar da conversão. */
export function formatCents(cents: number | null | undefined): string {
  return formatMoney(Number(cents ?? 0) / 100);
}
