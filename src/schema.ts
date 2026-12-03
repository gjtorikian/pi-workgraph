/**
 * Schema helpers shared by the protocol, the store types and the tools.
 *
 * `StringEnum` used to come from `@earendil-works/pi-ai`. Since pi-ai 1.5.0
 * that function returns a pi-schema `Schema<T>` (a plain JSON Schema
 * object), not a TypeBox schema. TypeBox's `Static` infers `unknown` from it
 * and `Type.Optional()` no longer marks it optional, so every `Static<>` type
 * in this package that named an enum field went wrong at the type level.
 * This local version builds the same JSON (`{ type: "string", enum }`) as a
 * TypeBox schema, so `Static`, `Type.Optional` and `Value.Check` all treat it
 * as the string literal union it is.
 */
import { Type } from "typebox";

/**
 * A string enum as `{ type: "string", enum: [...] }`: the form every
 * provider accepts, including the ones that reject `anyOf`/`const`.
 */
export function StringEnum<const T extends readonly string[]>(
  values: T,
  options?: { description?: string; default?: T[number] },
) {
  return Type.Unsafe<T[number]>({
    type: "string",
    enum: [...values],
    ...(options?.description ? { description: options.description } : {}),
    ...(options?.default ? { default: options.default } : {}),
  });
}
