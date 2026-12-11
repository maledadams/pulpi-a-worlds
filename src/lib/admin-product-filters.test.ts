import { describe, expect, it } from "vitest";
import { matchesAdminSearch } from "@/lib/admin-search";
import {
  NO_ADMIN_PRODUCT_FILTERS,
  adminProductSearchParts,
  adminStockState,
  countAdminProductFilterOptions,
  hasAdminProductFilters,
  matchesAdminProductFilters,
  matchesAdminProductScope,
  rankExactAdminMatchesFirst,
  type AdminProductFilters,
} from "@/lib/admin-product-filters";
import type { AdminProductRecord } from "@/lib/admin-types";

function product(id: string, overrides: Partial<AdminProductRecord> = {}): AdminProductRecord {
  return {
    id,
    slug: id,
    name: id,
    vibe: "moon",
    secondaryVibe: null,
    sortOrder: 0,
    categories: ["corsets"],
    primaryCategory: "corsets",
    description: "",
    price: 1000,
    compareAtPrice: null,
    available: true,
    hidden: false,
    stock: 10,
    featured: false,
    newArrival: false,
    isNsfw: false,
    images: [],
    featuredImage: null,
    sizes: ["S"],
    colors: [{ name: "Negro", hex: "#000000" }],
    variants: [],
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    motherId: null,
    ...overrides,
  };
}

const filters = (overrides: Partial<AdminProductFilters>): AdminProductFilters => ({
  ...NO_ADMIN_PRODUCT_FILTERS,
  ...overrides,
});

const catalog = [
  product("plenty"),
  product("few", { stock: 3 }),
  product("none", { stock: 0, available: false, hidden: true }),
  // Live case: "Capa Negra Transparente Con Capucha", stock 3 with Disponible off.
  product("off-with-stock", { stock: 3, available: false }),
  product("fresh", { newArrival: true }),
  product("sale", { price: 800, compareAtPrice: 1000 }),
];
const ids = (list: AdminProductRecord[]) => list.map((entry) => entry.id);
const pick = (f: AdminProductFilters) =>
  ids(catalog.filter((entry) => matchesAdminProductFilters(entry, f)));

describe("adminStockState", () => {
  it("matches the list's Agotado / Poco stock / Disponible badge", () => {
    expect(adminStockState({ available: true, stock: 10 })).toBe("disponible");
    expect(adminStockState({ available: true, stock: 4 })).toBe("poco");
    expect(adminStockState({ available: true, stock: 0 })).toBe("agotado");
    expect(adminStockState({ available: true, stock: null })).toBe("agotado");
    expect(adminStockState({ available: false, stock: 3 })).toBe("agotado");
  });
});

describe("matchesAdminProductFilters", () => {
  it("shows everything with no filter", () => {
    expect(pick(NO_ADMIN_PRODUCT_FILTERS)).toHaveLength(catalog.length);
    expect(hasAdminProductFilters(NO_ADMIN_PRODUCT_FILTERS)).toBe(false);
    expect(hasAdminProductFilters(filters({ nuevo: "si" }))).toBe(true);
  });

  it("filters by stock, counting poco stock as disponible", () => {
    expect(pick(filters({ stock: "agotado" }))).toEqual(["none", "off-with-stock"]);
    expect(pick(filters({ stock: "poco" }))).toEqual(["few"]);
    expect(pick(filters({ stock: "disponible" }))).toEqual(["plenty", "few", "fresh", "sale"]);
  });

  it("filters by visibility, nuevo and oferta", () => {
    expect(pick(filters({ visibility: "oculto" }))).toEqual(["none"]);
    expect(pick(filters({ visibility: "visible" }))).not.toContain("none");
    expect(pick(filters({ nuevo: "si" }))).toEqual(["fresh"]);
    expect(pick(filters({ nuevo: "no" }))).not.toContain("fresh");
    expect(pick(filters({ oferta: "si" }))).toEqual(["sale"]);
    expect(pick(filters({ oferta: "no" }))).not.toContain("sale");
  });

  it("combines filters with AND", () => {
    expect(pick(filters({ stock: "agotado", visibility: "oculto" }))).toEqual(["none"]);
    expect(pick(filters({ stock: "agotado", nuevo: "si" }))).toEqual([]);
  });
});

describe("countAdminProductFilterOptions", () => {
  it("counts each option under the other groups' choices", () => {
    const counts = countAdminProductFilterOptions(catalog, filters({ visibility: "visible" }));
    expect(counts.stock).toEqual({ all: 5, disponible: 4, poco: 1, agotado: 1 });
    // A group's own choice doesn't narrow its own counts.
    expect(counts.visibility).toEqual({ all: 6, visible: 5, oculto: 1 });
    expect(counts.oferta).toEqual({ all: 5, si: 1, no: 4 });
  });
});

describe("matchesAdminProductScope", () => {
  it("includes a product's second store", () => {
    const dual = product("dual", { vibe: "sunshine", secondaryVibe: "moon" });
    expect(matchesAdminProductScope(dual, "moon")).toBe(true);
    expect(matchesAdminProductScope(dual, "sunshine")).toBe(true);
    expect(matchesAdminProductScope(dual, "men")).toBe(false);
    expect(matchesAdminProductScope(dual, "all")).toBe(true);
  });
});

describe("adminProductSearchParts", () => {
  const search = (
    entry: AdminProductRecord,
    query: string,
    rowsById?: Map<string, AdminProductRecord>,
  ) => matchesAdminSearch(adminProductSearchParts(entry, rowsById), query);

  it("finds a category by the name the admin sees, not only its id", () => {
    const dress = product("vestido-1", { categories: ["dresses"], primaryCategory: "dresses" });
    expect(search(dress, "vestidos")).toBe(true);
    expect(search(dress, "dresses")).toBe(true);
  });

  it("finds colors, tags and a sub-product's mother", () => {
    const mother = product("mama", { name: "Corset Luna" });
    const sub = product("hija", {
      name: "Corset Rojo",
      motherId: "mama",
      colors: [{ name: "Rojo", hex: "#f00" }],
      tags: ["gotico"],
    });
    const rowsById = new Map([[mother.id, mother]]);
    expect(search(sub, "rojo")).toBe(true);
    expect(search(sub, "gotico")).toBe(true);
    expect(search(sub, "luna", rowsById)).toBe(true);
  });

  it("understands the state words she types", () => {
    const soldOut = product("x", { stock: 0, hidden: true });
    expect(search(soldOut, "agotados")).toBe(true);
    expect(search(soldOut, "agotado")).toBe(true);
    expect(search(soldOut, "ocultos")).toBe(true);
    expect(search(soldOut, "disponible")).toBe(false);
    expect(search(product("y", { newArrival: true }), "nuevos")).toBe(true);
    expect(search(product("y"), "nuevo")).toBe(false);
    expect(search(product("z", { compareAtPrice: 1500 }), "oferta")).toBe(true);
    expect(search(product("z"), "oferta")).toBe(false);
    expect(search(product("w", { stock: 2 }), "disponibles")).toBe(true);
  });
});

describe("rankExactAdminMatchesFirst", () => {
  it("puts an exact name or id match first and keeps the rest in order", () => {
    const list = [
      product("a", { name: "Falda Negra Larga" }),
      product("b", { name: "Falda Negra" }),
      product("c"),
    ];
    expect(ids(rankExactAdminMatchesFirst(list, "falda negra"))).toEqual(["b", "a", "c"]);
    expect(ids(rankExactAdminMatchesFirst(list, "C"))).toEqual(["c", "a", "b"]);
    expect(ids(rankExactAdminMatchesFirst(list, ""))).toEqual(["a", "b", "c"]);
  });
});
