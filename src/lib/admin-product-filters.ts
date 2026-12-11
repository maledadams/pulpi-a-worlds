import { getCategoryLabel } from "@/data/products";
import { normalizeSearchText } from "@/lib/admin-search";
import type { AdminProductRecord } from "@/lib/admin-types";

/**
 * Admin product filters and search text (Lucia, 2026-12-03): she couldn't
 * list only the sold-out, new or on-sale products, and typing "agotado" in
 * the search found nothing. Everything here only reads products: filtering
 * never saves or changes one.
 */

type StockFields = Pick<AdminProductRecord, "available" | "stock">;

/** The one sold-out rule: the list's badge, the filters and the search words all use it. */
export function adminStockState(product: StockFields): "agotado" | "poco" | "disponible" {
  const stock = product.stock ?? 0;
  if (!product.available || stock <= 0) return "agotado";
  if (stock <= 4) return "poco";
  return "disponible";
}

export const ADMIN_PRODUCT_FILTER_GROUPS = {
  stock: [
    { id: "all", label: "Todos" },
    { id: "disponible", label: "Disponibles" },
    { id: "poco", label: "Poco stock" },
    { id: "agotado", label: "Agotados" },
  ],
  visibility: [
    { id: "all", label: "Todos" },
    { id: "visible", label: "Visibles" },
    { id: "oculto", label: "Ocultos" },
  ],
  nuevo: [
    { id: "all", label: "Todos" },
    { id: "si", label: "Nuevos" },
    { id: "no", label: "No nuevos" },
  ],
  oferta: [
    { id: "all", label: "Todos" },
    { id: "si", label: "En oferta" },
    { id: "no", label: "Sin oferta" },
  ],
} as const;

export const ADMIN_PRODUCT_FILTER_GROUP_LABELS: Record<AdminProductFilterGroup, string> = {
  stock: "Stock",
  visibility: "Visibilidad",
  nuevo: "Nuevo",
  oferta: "Oferta",
};

export type AdminProductFilterGroup = keyof typeof ADMIN_PRODUCT_FILTER_GROUPS;
export type AdminProductFilters = {
  [G in AdminProductFilterGroup]: (typeof ADMIN_PRODUCT_FILTER_GROUPS)[G][number]["id"];
};

export const NO_ADMIN_PRODUCT_FILTERS: AdminProductFilters = {
  stock: "all",
  visibility: "all",
  nuevo: "all",
  oferta: "all",
};

export function hasAdminProductFilters(filters: AdminProductFilters) {
  return Object.values(filters).some((value) => value !== "all");
}

type FilterFields = StockFields &
  Pick<AdminProductRecord, "hidden" | "newArrival" | "compareAtPrice">;

function matchesGroup(product: FilterFields, group: AdminProductFilterGroup, value: string) {
  if (value === "all") return true;
  switch (group) {
    case "stock": {
      const state = adminStockState(product);
      // "Poco stock" is still sellable, so it counts as Disponible too.
      return value === "disponible" ? state !== "agotado" : state === value;
    }
    case "visibility":
      return value === "oculto" ? product.hidden : !product.hidden;
    case "nuevo":
      return value === "si" ? product.newArrival : !product.newArrival;
    case "oferta":
      return value === "si" ? product.compareAtPrice !== null : product.compareAtPrice === null;
  }
}

export function matchesAdminProductFilters(product: FilterFields, filters: AdminProductFilters) {
  return (Object.keys(filters) as AdminProductFilterGroup[]).every((group) =>
    matchesGroup(product, group, filters[group]),
  );
}

/**
 * How many products each option would show, given the other groups' current
 * choices (so the numbers next to "Agotados" stay true while "Nuevos" is on).
 */
export function countAdminProductFilterOptions<T extends FilterFields>(
  products: T[],
  filters: AdminProductFilters,
) {
  const counts = {} as Record<AdminProductFilterGroup, Record<string, number>>;
  for (const group of Object.keys(ADMIN_PRODUCT_FILTER_GROUPS) as AdminProductFilterGroup[]) {
    const others = { ...filters, [group]: "all" } as AdminProductFilters;
    const pool = products.filter((product) => matchesAdminProductFilters(product, others));
    counts[group] = Object.fromEntries(
      ADMIN_PRODUCT_FILTER_GROUPS[group].map((option) => [
        option.id,
        pool.filter((product) => matchesGroup(product, group, option.id)).length,
      ]),
    );
  }
  return counts;
}

/** Productos' store buttons: a product's second store counts too, as on the public store. */
export function matchesAdminProductScope(
  product: Pick<AdminProductRecord, "vibe" | "secondaryVibe">,
  scope: "all" | "moon" | "sunshine" | "men",
) {
  return scope === "all" || product.vibe === scope || product.secondaryVibe === scope;
}

/**
 * Everything an admin product search looks through: what the admin sees
 * (category names, not ids; colors; the mother's name) plus words for its
 * state, so typing "agotados", "ocultos", "nuevos" or "oferta" works.
 * Plurals are listed because the search matches typed words as substrings.
 */
export function adminProductSearchParts(
  product: AdminProductRecord,
  rowsById?: Map<string, Pick<AdminProductRecord, "name">>,
): Array<string | number | null | undefined> {
  const state = adminStockState(product);
  return [
    product.name,
    product.slug,
    product.id,
    ...product.categories.flatMap((category) => [category, getCategoryLabel(category)]),
    ...product.colors.map((color) => color.name),
    ...product.tags,
    product.motherId ? rowsById?.get(product.motherId)?.name : null,
    state === "agotado" ? "agotados agotadas" : "disponibles",
    state === "poco" ? "poco stock" : null,
    product.hidden ? "ocultos ocultas" : "visibles",
    product.newArrival ? "nuevos nuevas" : null,
    product.compareAtPrice !== null ? "ofertas" : null,
  ];
}

/** Exact name or product-id matches first; otherwise the order stays as it was. */
export function rankExactAdminMatchesFirst<T extends Pick<AdminProductRecord, "id" | "name">>(
  products: T[],
  query: string,
) {
  const wanted = normalizeSearchText(query);
  if (!wanted) return products;
  const isExact = (product: T) =>
    normalizeSearchText(product.name) === wanted || product.id.toLowerCase() === wanted;
  return [...products.filter(isExact), ...products.filter((product) => !isExact(product))];
}
