/** O formato reservado às lojas: a instância da plataforma (códigos de login) nunca pode ter um nome assim. */
export function pareceInstanciaDeLoja(nome: string): boolean {
  return /^dz23_[0-9a-z]{1,24}(_r[0-9]+)?$/i.test(nome.trim());
}
