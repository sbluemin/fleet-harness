export function closedObject<const P extends Record<string, unknown>>(
  properties: P,
  required?: readonly (keyof P & string)[],
) {
  return {
    type: "object",
    properties,
    ...(required ? { required } : {}),
    additionalProperties: false,
  } as const;
}
