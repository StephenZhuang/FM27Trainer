import { api } from "./api.js";

let cached = null;

export async function loadCatalog() {
  if (cached) return cached;
  const result = await api.catalog();
  if (!result.ok) throw new Error(result.message);
  cached = result.data;
  return cached;
}
