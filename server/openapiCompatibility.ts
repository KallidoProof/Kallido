export function toOpenApi30(canonical: Record<string, unknown>): Record<string, unknown> {
  if (canonical.openapi !== "3.1.0") {
    throw new Error("Expected a canonical OpenAPI 3.1 document");
  }
  const compatible = structuredClone(canonical);
  compatible.openapi = "3.0.3";
  delete compatible.webhooks;

  function convert(node: unknown): void {
    if (Array.isArray(node)) {
      node.forEach(convert);
      return;
    }
    if (!node || typeof node !== "object") return;
    const schema = node as Record<string, unknown>;
    if (Array.isArray(schema.type)) {
      const types = schema.type;
      const nonNullTypes = types.filter(type => type !== "null");
      if (types.length !== 2 || nonNullTypes.length !== 1 ||
          typeof nonNullTypes[0] !== "string" || !types.includes("null")) {
        throw new Error("Unsupported OpenAPI 3.1 type union in 3.0 compatibility document");
      }
      schema.type = nonNullTypes[0];
      schema.nullable = true;
    }
    Object.values(schema).forEach(convert);
  }
  convert(compatible);
  return compatible;
}