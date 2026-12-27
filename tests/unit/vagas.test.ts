import { describe, expect, it } from "vitest";
import { criarVagas } from "@/lib/infra/vagas.server";

const tique = () => new Promise((r) => setTimeout(r, 0));

describe("limite de trabalhos pesados ao mesmo tempo", () => {
  it("nunca passa do limite, respeita a ordem e recusa quem não cabe", async () => {
    const comVaga = criarVagas({ aoMesmoTempo: 2, porPessoa: 2, naFila: 1 });
    const soltar: Array<() => void> = [];
    const comecaram: string[] = [];
    const pedir = (nome: string, pessoa = nome) =>
      comVaga(pessoa, async () => {
        comecaram.push(nome);
        await new Promise<void>((r) => soltar.push(r));
        return nome;
      });
    const a = pedir("a");
    const b = pedir("b");
    const c = pedir("c");
    await expect(pedir("d")).resolves.toBeNull();
    await tique();
    expect(comecaram).toEqual(["a", "b"]);
    soltar[0]!();
    await expect(a).resolves.toBe("a");
    await tique();
    expect(comecaram).toEqual(["a", "b", "c"]);
    soltar[1]!();
    soltar[2]!();
    await expect(Promise.all([b, c])).resolves.toEqual(["b", "c"]);
  });

  it("uma pessoa não ocupa tudo, e falha devolve a vaga", async () => {
    const comVaga = criarVagas({ aoMesmoTempo: 1, porPessoa: 1, naFila: 5 });
    let soltar = () => {};
    const primeiro = comVaga("ana", () => new Promise<string>((r) => (soltar = () => r("ok"))));
    await expect(comVaga("ana", async () => "não")).resolves.toBeNull();
    soltar();
    await expect(primeiro).resolves.toBe("ok");
    await expect(comVaga("ana", () => Promise.reject(new Error("caiu")))).rejects.toThrow("caiu");
    await expect(comVaga("ana", async () => "de novo")).resolves.toBe("de novo");
  });
});
