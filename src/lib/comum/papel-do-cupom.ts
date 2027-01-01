/** Os papéis do cupom (A4 e bobinas), a escolha lembrada no aparelho e a regra de página. */
export const PAPEIS = {
  a4: { rotulo: "A4", util: 180 },
  "80": { rotulo: "Bobina 80 mm", util: 72 },
  "58": { rotulo: "Bobina 58 mm", util: 48 },
} as const;
export type Papel = keyof typeof PAPEIS;

const CHAVE = "brizu:papel-do-cupom";

export function lerPapel(): Papel {
  try {
    const guardado = window.localStorage.getItem(CHAVE);
    if (guardado === "80" || guardado === "58") return guardado;
  } catch {
    // aparelho sem armazenamento: vale o padrão
  }
  return "a4";
}

export function guardarPapel(papel: Papel): void {
  try {
    window.localStorage.setItem(CHAVE, papel);
  } catch {
    // só não lembra da próxima vez
  }
}

/** A regra de página. A bobina pede largura E altura: "58mm auto" não vale. */
export function regraDoPapel(papel: Papel, alturaMm: number): string {
  const pagina =
    papel === "a4" ? "size: A4; margin: 12mm;" : `size: ${papel}mm ${alturaMm}mm; margin: 0;`;
  // na de 58 mm os tamanhos das classes dariam linhas quebradas demais: tudo no mesmo corpo pequeno, e o
  // preço desce para a linha de baixo quando o nome precisa da largura toda
  const miudo =
    papel === "58"
      ? "#cupom-impressao * { font-size: 11px !important; line-height: 1.35 !important; }\n#cupom-impressao li { flex-wrap: wrap; row-gap: 0 !important; }\n#cupom-impressao li > span:last-child { margin-left: auto; }\n"
      : "";
  return `#cupom-impressao { position: absolute; left: -10000px; top: 0; visibility: hidden; width: ${PAPEIS[papel].util}mm; }
${miudo}@media print {
  @page { ${pagina} }
  html, body { height: auto !important; overflow: visible !important; position: static !important; margin: 0 !important; padding: 0 !important; background: #fff !important; }
  body > *:not(#cupom-impressao) { display: none !important; }
  #cupom-impressao { position: static; visibility: visible !important; margin: 0 auto; }
  #cupom-impressao * { visibility: visible !important; color: #000 !important; border-color: #000 !important; }
}`;
}
