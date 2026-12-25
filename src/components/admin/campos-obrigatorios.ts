import type { FieldDef } from "./simple-crud";

/** Os campos obrigatórios que ficaram vazios. */
export function missingRequiredFields(fields: FieldDef[], form: Record<string, unknown>): string[] {
  return fields
    .filter((field) => field.required)
    .filter((field) => {
      const value = form[field.name];
      return (
        value === null ||
        value === undefined ||
        (typeof value === "string" && !value.trim()) ||
        (Array.isArray(value) && value.length === 0)
      );
    })
    .map((field) => field.name);
}
