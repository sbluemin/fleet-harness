import type { ApiCatalogEntry, ApiCatalogGate, ApiCatalogMethod, ApiCatalogTransport } from "@fleet-console/infra/http/catalog";

/** Describes routes in the API catalog. The router enforces access separately. */
export function catalogEntry(
  category: string,
  method: ApiCatalogMethod,
  gate: ApiCatalogGate,
  transport: ApiCatalogTransport = "http",
) {
  return (path: string, summary: string): ApiCatalogEntry => ({
    method,
    path,
    summary,
    category,
    gate,
    transport,
  });
}
