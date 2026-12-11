import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdminPanel, AdminShell, AdminTag, inquiryStatusTone } from "@/components/admin/AdminShell";
import {  AdminButton,
  AdminEmptyState,
  AdminField,
  AdminInput,
  AdminPagination,
  AdminSelect,
  AdminToast,
  type AdminToastTone,
  AdminTextarea,
  confirmAdminDestructiveAction,
  downloadAdminCsv,
  getAdminChipClassName,
} from "@/components/admin/AdminControls";
import { useAdminAutosave } from "@/hooks/use-admin-autosave";
import { enforceAdminAccess } from "@/lib/admin-access";
import { getAdminErrorMessage } from "@/lib/admin-errors";
import { matchesAdminSearch } from "@/lib/admin-search";
import { adminProductSearchParts, rankExactAdminMatchesFirst } from "@/lib/admin-product-filters";
import { getAdminCatalogProducts } from "@/lib/catalog";
import { formatPrice } from "@/data/products";
import { formatAdminInquiryChannel, formatAdminInquiryStatus } from "@/lib/admin-service";
import {
  createAdminManualOrder,
  deleteAdminOrder,
  getAdminOrders,
  resendAdminOrderConfirmation,
  updateAdminOrder,
} from "@/lib/manual-orders";
import type { AdminInquiryChannel, AdminInquiryRecord, AdminInquiryStatus, AdminProductRecord } from "@/lib/admin-types";

// Narrow screens (one column) use a fixed page. On wide screens the list fills
// whatever height the order editor beside it gives the panel.
const PAGE_SIZE = 12;
// Space kept between the last row and the pagination, on top of its mt-3 (~1cm total).
const PAGINATION_GAP = 26;

type DraftOrderLine = {
  key: string;
  productId: string;
  productQuery: string;
  quantity: number;
  variantId: string;
};

type OrderFormState = {
  channel: AdminInquiryChannel;
  customerEmail: string;
  customerName: string;
  customerPhone: string;
  fulfillmentMethod: AdminInquiryRecord["fulfillmentMethod"];
  lines: DraftOrderLine[];
  notes: string;
  paymentStatus: AdminInquiryRecord["paymentStatus"];
  sendEmails: boolean;
  shipping: number;
  shippingAddress: AdminInquiryRecord["shippingAddress"];
  status: AdminInquiryStatus;
};

function cloneInquiry(inquiry: AdminInquiryRecord): AdminInquiryRecord {
  return {
    ...inquiry,
    shippingAddress: { ...inquiry.shippingAddress },
    lines: inquiry.lines.map((line) => ({ ...line })),
  };
}

function createDraftLine(products: AdminProductRecord[]): DraftOrderLine {
  const product = products.find((entry) => entry.available) ?? products[0];
  const variant = product?.variants.find((entry) => entry.available) ?? product?.variants[0];
  return {
    key: crypto.randomUUID(),
    productId: product?.id ?? "",
    productQuery: product?.name ?? "",
    quantity: 1,
    variantId: variant?.id ?? "",
  };
}

function findProduct(products: AdminProductRecord[], productId: string) {
  return products.find((entry) => entry.id === productId);
}

function getAvailableVariants(product: AdminProductRecord | undefined) {
  return product?.variants.filter((variant) => variant.available) ?? [];
}

function buildCreateState(products: AdminProductRecord[]): OrderFormState {
  return {
    channel: "whatsapp",
    customerEmail: "",
    customerName: "",
    customerPhone: "",
    fulfillmentMethod: "pickup",
    lines: [createDraftLine(products)],
    notes: "",
    paymentStatus: "pending",
    sendEmails: true,
    shipping: 0,
    shippingAddress: { line1: "", city: "", province: "" },
    status: "new",
  };
}

function buildEditableLines(inquiry: AdminInquiryRecord, products: AdminProductRecord[]): DraftOrderLine[] {
  // The key must be deterministic (not crypto.randomUUID()) - this function
  // runs once from the initial useState() and again from the effect that
  // resyncs on selection change, including on mount. A random key would make
  // those two calls produce "different" data for the exact same order, which
  // fools the autosave hook's change-detection into firing on a page load
  // where nothing was actually edited.
  return inquiry.lines.map((line, index) => {
    const product = products.find((entry) => entry.id === line.productId);
    return {
      key: `${line.variantId || line.productId || "line"}-${index}`,
      productId: line.productId,
      productQuery: product?.name ?? line.productName,
      quantity: line.quantity,
      variantId: line.variantId,
    };
  });
}

function ProductSearchField({
  line,
  products,
  onProductSelect,
  onQueryChange,
}: {
  line: DraftOrderLine;
  products: AdminProductRecord[];
  onProductSelect: (product: AdminProductRecord) => void;
  onQueryChange: (value: string) => void;
}) {
  const matches = useMemo(() => {
    return rankExactAdminMatchesFirst(
      products.filter((entry) => matchesAdminSearch(adminProductSearchParts(entry), line.productQuery)),
      line.productQuery,
    ).slice(0, 6);
  }, [line.productQuery, products]);

  return (
    <div className="grid gap-2">
      <AdminInput
        value={line.productQuery}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Buscar producto por nombre, id o slug"
      />
      <div className="grid gap-1.5 rounded-xl bg-[var(--admin-field)] p-1.5 ring-1 ring-[var(--admin-line)]">
        {matches.map((match) => (
          <button
            key={match.id}
            type="button"
            onClick={() => onProductSelect(match)}
            className={`rounded-lg px-3 py-2 text-left text-sm transition-colors ${
              line.productId === match.id
                ? "bg-[var(--admin-accent-soft)] text-[var(--admin-accent-ink)]"
                : "bg-[var(--admin-surface)] hover:bg-[var(--admin-accent-soft)]"
            }`}
          >
            <div className="font-normal">{match.name}</div>
            <div className="text-xs opacity-70">{match.id}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

// Status filter buttons wear the same colors as their status tags, with
// their own darker hover. Selected uses the shared dark selection color.
const STATUS_FILTER_TONE: Record<AdminInquiryStatus, string> = {
  pending_contact: "bg-[var(--admin-plum-soft)] text-[var(--admin-plum)] hover:bg-[var(--admin-plum-soft-hover)] hover:text-[var(--admin-plum)]",
  new: "bg-[var(--admin-warn-soft)] text-[var(--admin-warn)] hover:bg-[var(--admin-warn-soft-hover)] hover:text-[var(--admin-warn)]",
  follow_up: "bg-[var(--admin-violet-soft)] text-[var(--admin-violet)] hover:bg-[var(--admin-violet-soft-hover)] hover:text-[var(--admin-violet)]",
  quoted: "bg-[var(--admin-cinnamon-soft)] text-[var(--admin-cinnamon)] hover:bg-[var(--admin-cinnamon-soft-hover)] hover:text-[var(--admin-cinnamon)]",
  closed: "bg-[var(--admin-ok-soft)] text-[var(--admin-ok)] hover:bg-[var(--admin-ok-soft-hover)] hover:text-[var(--admin-ok)]",
  cancelled: "bg-[var(--admin-cocoa-soft)] text-[var(--admin-cocoa)] hover:bg-[var(--admin-cocoa-soft-hover)] hover:text-[var(--admin-cocoa)]",
};

export const Route = createFileRoute("/admin/pedidos")({
  validateSearch: (search: Record<string, unknown>): { order?: string } => ({
    order: typeof search.order === "string" && search.order.trim() ? search.order.trim() : undefined,
  }),
  beforeLoad: () => enforceAdminAccess(),
  loader: async () => {
    const [inquiries, products] = await Promise.all([getAdminOrders(), getAdminCatalogProducts()]);
    return { inquiries, products };
  },
  head: () => ({ meta: [{ title: "Admin - Pedidos" }] }),
  component: AdminOrdersPage,
});

function AdminOrdersPage() {
  const { inquiries, products } = Route.useLoaderData();
  const { order: requestedOrderId } = Route.useSearch();
  const requestedOrder = requestedOrderId
    ? inquiries.find((inquiry) => inquiry.id === requestedOrderId) ?? null
    : null;
  const initialOrder = requestedOrder ?? inquiries[0] ?? null;
  const [rows, setRows] = useState(() => inquiries.map(cloneInquiry));
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | AdminInquiryStatus>(
    requestedOrder?.status === "pending_contact" ? "pending_contact" : "all",
  );
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState(initialOrder?.id ?? "");
  const activeOrderIdRef = useRef(selectedId);
  activeOrderIdRef.current = selectedId;
  const [draft, setDraft] = useState<AdminInquiryRecord | null>(initialOrder ? cloneInquiry(initialOrder) : null);
  const [draftLines, setDraftLines] = useState<DraftOrderLine[]>(() => initialOrder ? buildEditableLines(initialOrder, products) : []);
  const [toastMessage, setToastMessage] = useState("");
  const [toastTone, setToastTone] = useState<AdminToastTone>("info");
  const showToast = (text: string, tone: AdminToastTone = "info") => {
    setToastMessage(text);
    setToastTone(tone);
  };
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resending, setResending] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newOrder, setNewOrder] = useState<OrderFormState>(() => buildCreateState(products));

  const filtered = useMemo(() => {
    return rows.filter((inquiry) => {
      const matchesStatus =
        statusFilter === "all" ? inquiry.status !== "pending_contact" : inquiry.status === statusFilter;
      return (
        matchesStatus &&
        matchesAdminSearch(
          [inquiry.requestNumber, inquiry.id, inquiry.customerName, inquiry.customerEmail, inquiry.customerPhone],
          query,
        )
      );
    });
  }, [rows, query, statusFilter]);

  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const listRef = useRef<HTMLDivElement>(null);
  const hasRows = filtered.length > 0;
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      // contain:size is only on at xl (see the list's className): below that,
      // the list grows with its rows, so keep the fixed page.
      if (!getComputedStyle(list).contain.includes("size")) return setPageSize(PAGE_SIZE);
      const row = list.querySelector("tbody tr") as HTMLElement | null;
      const head = list.querySelector("thead") as HTMLElement | null;
      if (!row || !head) return;
      const fit = Math.floor((list.clientHeight - head.offsetHeight - PAGINATION_GAP) / row.offsetHeight);
      setPageSize(Math.max(1, fit));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [hasRows]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pages - 1);
  const paged = filtered.slice(safePage * pageSize, safePage * pageSize + pageSize);

  // Sets selectedId together with draft/draftLines in the same event, rather
  // than changing selectedId and letting a separate effect catch up on the
  // next render. That one-render lag meant the autosave hook's resetKey
  // (selectedId) briefly pointed at the new order while its value
  // (draft/draftLines) still held the previous order's data, so it baselined
  // against the wrong record and then "saw" a change worth saving as soon as
  // draft/draftLines caught up - firing a real save nobody asked for on a
  // plain row click.
  const selectOrder = (id: string) => {
    setSelectedId(id);
    const match = rows.find((inquiry) => inquiry.id === id) ?? null;
    setDraft(match ? cloneInquiry(match) : null);
    setDraftLines(match ? buildEditableLines(match, products) : []);
  };

  useEffect(() => {
    setPage(0);
  }, [query, statusFilter]);

  useEffect(() => {
    // On first load and whenever the page size changes (window resized), show
    // the page holding the open order. Filter/search changes still reset to page 1.
    const index = filtered.findIndex((inquiry) => inquiry.id === selectedId);
    if (index >= 0) setPage(Math.floor(index / pageSize));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageSize]);

  useEffect(() => {
    if (!filtered.length) {
      if (selectedId) selectOrder("");
      return;
    }

    if (!filtered.some((inquiry) => inquiry.id === selectedId)) {
      selectOrder(filtered[0]!.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, selectedId]);

  useEffect(() => {
    if (!toastMessage) return;
    const timeout = window.setTimeout(() => setToastMessage(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [toastMessage]);

  const updateDraftLine = (key: string, updater: (line: DraftOrderLine) => DraftOrderLine) => {
    setDraftLines((current) => current.map((line) => (line.key === key ? updater(line) : line)));
  };

  const updateCreateLine = (key: string, updater: (line: DraftOrderLine) => DraftOrderLine) => {
    setNewOrder((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.key === key ? updater(line) : line)),
    }));
  };

  const removeDraftLine = async (key: string) => {
    if (!(await confirmAdminDestructiveAction("Vas a quitar esta linea del pedido. ¿Quieres continuar?"))) {
      return;
    }
    setDraftLines((current) => (current.length > 1 ? current.filter((line) => line.key !== key) : current));
  };

  const removeCreateLine = async (key: string) => {
    if (!(await confirmAdminDestructiveAction("Vas a quitar esta linea del pedido manual. ¿Quieres continuar?"))) {
      return;
    }
    setNewOrder((current) => ({
      ...current,
      lines: current.lines.length > 1 ? current.lines.filter((line) => line.key !== key) : current.lines,
    }));
  };

  const createPreviewTotal = useMemo(
    () =>
      newOrder.lines.reduce((sum, line) => {
        const product = findProduct(products, line.productId);
        const variant = product?.variants.find((entry) => entry.id === line.variantId);
        return sum + (variant?.price ?? 0) * line.quantity;
      }, 0) + newOrder.shipping,
    [newOrder.lines, newOrder.shipping, products],
  );

  const performSave = (
    value: { draft: AdminInquiryRecord; draftLines: DraftOrderLine[] },
    options: { silent?: boolean } = {},
  ) => {
    return updateAdminOrder({
      data: {
        channel: value.draft.channel,
        customerEmail: value.draft.customerEmail,
        customerName: value.draft.customerName,
        customerPhone: value.draft.customerPhone,
        discount: value.draft.discount,
        fulfillmentMethod: value.draft.fulfillmentMethod,
        id: value.draft.id,
        lines: value.draftLines.map((line) => ({
          quantity: line.quantity,
          variantId: line.variantId,
        })),
        notes: value.draft.notes,
        paymentStatus: value.draft.paymentStatus,
        shipping: value.draft.shipping,
        shippingAddress: value.draft.shippingAddress,
        status: value.draft.status,
      },
    }).then((updated) => {
      const next = cloneInquiry(updated);
      // Saving doesn't touch the delivery badges, so keep the ones we had.
      if (next.adminTags.length === 0) next.adminTags = [...value.draft.adminTags];
      setRows((current) => current.map((inquiry) => (inquiry.id === next.id ? next : inquiry)));
      setDraft((current) => (current && current.id === value.draft.id ? next : current));
      if (activeOrderIdRef.current === value.draft.id) {
        setDraftLines(buildEditableLines(next, products));
      }
      if (!options.silent) showToast("Pedido guardado.", "success");
    });
  };

  const autosave = useAdminAutosave(
    draft ? { draft, draftLines } : null,
    (value) => performSave(value, { silent: true }),
    { resetKey: selectedId },
  );

  const handleSave = () => {
    if (!draft) return;
    setSaving(true);
    setToastMessage("");
    void performSave({ draft, draftLines })
      .catch(() => showToast("No se pudo guardar el pedido.", "error"))
      .finally(() => setSaving(false));
  };

  const handleCreateOrder = () => {
    setCreating(true);
    setToastMessage("");

    void createAdminManualOrder({
      data: {
        channel: newOrder.channel,
        customerEmail: newOrder.customerEmail,
        customerName: newOrder.customerName,
        customerPhone: newOrder.customerPhone,
        fulfillmentMethod: newOrder.fulfillmentMethod,
        lines: newOrder.lines.map((line) => ({
          quantity: line.quantity,
          variantId: line.variantId,
        })),
        notes: newOrder.notes,
        paymentStatus: newOrder.paymentStatus,
        sendEmails: newOrder.sendEmails,
        shipping: newOrder.shipping,
        shippingAddress: newOrder.shippingAddress,
        status: newOrder.status,
      },
    })
      .then((created) => {
        const next = cloneInquiry(created);
        setRows((current) => [next, ...current]);
        setSelectedId(next.id);
        setDraft(next);
        setDraftLines(buildEditableLines(next, products));
        setNewOrder(buildCreateState(products));
        showToast("Pedido manual creado.", "success");
        setIsCreating(false);
      })
      .catch((error) => {
        showToast(getAdminErrorMessage(error, "No se pudo crear el pedido manual."), "error");
      })
      .finally(() => setCreating(false));
  };

  const handleDeleteOrder = async () => {
    if (!draft) return;
    if (
      !(await confirmAdminDestructiveAction(
        `Vas a eliminar el pedido ${draft.requestNumber}. Esta accion no se puede deshacer. ¿Quieres continuar?`,
      ))
    ) {
      return;
    }

    setDeleting(true);
    setToastMessage("");
    void deleteAdminOrder({ data: { id: draft.id } })
      .then(() => {
        setRows((current) => current.filter((inquiry) => inquiry.id !== draft.id));
        showToast("Pedido eliminado.", "success");
      })
      .catch((error) => {
        showToast(getAdminErrorMessage(error, "No se pudo eliminar el pedido."), "error");
      })
      .finally(() => setDeleting(false));
  };

  const handleResendConfirmation = () => {
    if (!draft) return;
    setResending(true);
    setToastMessage("");
    const resentId = draft.id;
    void resendAdminOrderConfirmation({ data: { id: resentId } })
      .then((result) => {
        showToast(result.message, result.ok ? "success" : "error");
        if (!result.ok) return;
        const clearTag = (inquiry: AdminInquiryRecord) =>
          inquiry.id === resentId
            ? { ...inquiry, adminTags: inquiry.adminTags.filter((tag) => tag !== "Correo no enviado") }
            : inquiry;
        setRows((current) => current.map(clearTag));
        setDraft((current) => (current ? clearTag(current) : current));
      })
      .catch(() => showToast("No se pudo reenviar el correo ahora mismo.", "error"))
      .finally(() => setResending(false));
  };

  const renderLinesEditor = (
    lines: DraftOrderLine[],
    onLineChange: (key: string, updater: (line: DraftOrderLine) => DraftOrderLine) => void,
    onLineRemove: (key: string) => void,
    onLineAdd: () => void,
  ) => (
    <div className="grid gap-3">
      {lines.map((line) => {
        const product = findProduct(products, line.productId);
        const variants = getAvailableVariants(product);
        // A line whose variant has since sold out (or was removed) still shows
        // that variant; otherwise the select displayed a different one and
        // touching it switched the order to it.
        const lineVariant = product?.variants.find((variant) => variant.id === line.variantId);
        const lineVariantMissing = Boolean(line.variantId) && !variants.some((variant) => variant.id === line.variantId);

        return (
          <div key={line.key} className="rounded-2xl border border-[var(--admin-line)] bg-[var(--admin-surface)] p-4">
            <div className="grid gap-3">
              <ProductSearchField
                line={line}
                products={products}
                onQueryChange={(value) =>
                  onLineChange(line.key, (current) => ({
                    ...current,
                    productQuery: value,
                  }))
                }
                onProductSelect={(nextProduct) => {
                  const realProduct = findProduct(products, nextProduct.id) ?? products[0];
                  const firstVariant = getAvailableVariants(realProduct)[0] ?? realProduct?.variants[0];
                  onLineChange(line.key, () => ({
                    ...line,
                    productId: realProduct?.id ?? "",
                    productQuery: realProduct?.name ?? line.productQuery,
                    variantId: firstVariant?.id ?? "",
                  }));
                }}
              />

              <div className="grid gap-3 amd:grid-cols-[minmax(0,1fr)_120px_120px_auto]">
                <AdminField label="Variante">
                  <AdminSelect
                    value={line.variantId}
                    onChange={(event) => onLineChange(line.key, (current) => ({ ...current, variantId: event.target.value }))}
                  >
                    {lineVariantMissing ? (
                      <option value={line.variantId}>{lineVariant?.title ?? "Variante original"} (agotada)</option>
                    ) : null}
                    {variants.map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.title}
                      </option>
                    ))}
                  </AdminSelect>
                </AdminField>
                <AdminField label="Cantidad">
                  <AdminInput
                    type="number"
                    value={line.quantity}
                    onChange={(event) =>
                      onLineChange(line.key, (current) => ({
                        ...current,
                        quantity: Math.max(1, Number(event.target.value) || 1),
                      }))
                    }
                  />
                </AdminField>
                <div className="flex items-end">
                  <AdminButton tone="ghost" onClick={() => onLineRemove(line.key)}>
                    Quitar
                  </AdminButton>
                </div>
              </div>
            </div>
          </div>
        );
      })}

      <AdminButton tone="secondary" onClick={onLineAdd}>
        Agregar producto
      </AdminButton>
    </div>
  );

  const handleExportCsv = () => {
    downloadAdminCsv(
      `pedidos-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Numero", "Fecha", "Cliente", "Correo", "Telefono", "Canal", "Entrega", "Provincia", "Ciudad", "Estado", "Pago", "Subtotal", "Descuento", "Envio", "Total", "Notas"],
      filtered.map((inquiry) => [
        inquiry.requestNumber,
        new Date(inquiry.createdAt).toLocaleDateString("es-DO"),
        inquiry.customerName,
        inquiry.customerEmail,
        inquiry.customerPhone,
        formatAdminInquiryChannel(inquiry.channel),
        inquiry.fulfillmentMethod === "delivery" ? "Delivery" : "Recoger",
        inquiry.shippingAddress.province,
        inquiry.shippingAddress.city,
        formatAdminInquiryStatus(inquiry.status),
        inquiry.paymentStatus,
        inquiry.subtotal,
        inquiry.discount,
        inquiry.shipping,
        inquiry.total,
        inquiry.notes,
      ]),
    );
  };

  return (
    <AdminShell
      section="pedidos"
      title="Pedidos"
      actions={
        <>
          <AdminButton tone="ghost" onClick={handleExportCsv} disabled={filtered.length === 0}>
            Exportar CSV
          </AdminButton>
          <AdminButton tone={isCreating ? "secondary" : "create"} onClick={() => setIsCreating((current) => !current)}>
            {isCreating ? "Cerrar manual" : "Nuevo pedido manual"}
          </AdminButton>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 axl:grid-cols-[minmax(0,1.2fr)_460px]">
        <AdminPanel
          title="Ordenes"
          actions={
            <div className="flex flex-wrap gap-2">
              {(["all", "pending_contact", "new", "follow_up", "quoted", "closed", "cancelled"] as const).map((entry) => (
                <button key={entry} type="button" className={getAdminChipClassName(statusFilter === entry, entry === "all" || statusFilter === entry ? undefined : STATUS_FILTER_TONE[entry])} onClick={() => setStatusFilter(entry)}>
                  {entry === "all" ? "Todas" : formatAdminInquiryStatus(entry)}
                </button>
              ))}
            </div>
          }
        >
          <div className="flex h-full flex-col">
          <div className="mb-4 flex flex-col gap-3 amd:flex-row">
            <AdminInput
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por numero PUL, cliente, email o telefono"
            />
            <div className="shrink-0 px-1 py-2.5 text-sm text-[var(--admin-faint)]">
              {filtered.length} pedidos
            </div>
          </div>

          {!paged.length ? (
            <AdminEmptyState
              title="No hay pedidos aqui"
              body="Cuando alguien complete el checkout manual o cuando crees uno desde admin aparecera en esta bandeja."
            />
          ) : (
            <>
              {/* axl: contain:size keeps the rows from stretching the panel; the panel
                  takes the editor's height and the rows fill it. */}
              <div ref={listRef} className="flex-1 overflow-x-auto axl:min-h-80 axl:[contain:size]">
                <table className="min-w-full text-left text-sm">
                  <thead className="text-xs font-medium text-[var(--admin-faint)]">
                    <tr>
                      <th className="pb-3 pr-3">Pedido</th>
                      <th className="pb-3 pr-3">Cliente</th>
                      <th className="pb-3 pr-3">Canal</th>
                      <th className="pb-3 pr-3">Entrega</th>
                      <th className="pb-3 pr-3">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.map((inquiry) => (
                      <tr
                        key={inquiry.id}
                        onClick={() => selectOrder(inquiry.id)}
                        className={`cursor-pointer border-t border-[var(--admin-line)] align-top transition-colors ${
                          selectedId === inquiry.id ? "border-transparent bg-[var(--admin-accent-soft)] [&+tr]:border-transparent" : "hover:bg-[var(--admin-accent-soft)]"
                        }`}
                      >
                        <td className="py-3 pr-3">
                          <div className="font-bold">{inquiry.requestNumber}</div>
                          <div className="text-xs text-[var(--admin-muted)]">{new Date(inquiry.createdAt).toLocaleDateString("es-DO")}</div>
                        </td>
                        <td className="py-3 pr-3">
                          <div>{inquiry.customerName}</div>
                          <div className="text-xs text-[var(--admin-muted)]">{inquiry.customerPhone}</div>
                        </td>
                        <td className="py-3 pr-3">{formatAdminInquiryChannel(inquiry.channel)}</td>
                        <td className="py-3 pr-3">{inquiry.fulfillmentMethod === "delivery" ? "Delivery" : "Recoger"}</td>
                        <td className="py-3 pr-3">
                          <div className="flex flex-wrap gap-1">
                            <AdminTag tone={inquiryStatusTone(inquiry.status)}>{formatAdminInquiryStatus(inquiry.status)}</AdminTag>
                            {inquiry.adminTags.map((tag) => (
                              <AdminTag key={tag} tone={tag === "Correo no enviado" ? "danger" : "warn"}>
                                {tag}
                              </AdminTag>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3">
                <AdminPagination page={safePage} pages={pages} onChange={setPage} />
              </div>
            </>
          )}
          </div>
        </AdminPanel>

        <div className="grid gap-4">
          {isCreating ? (
            <AdminPanel editor
              title="Nuevo pedido manual"
              actions={
                <AdminButton tone="primary" onClick={handleCreateOrder} disabled={creating}>
                  {creating ? "Creando..." : "Crear pedido"}
                </AdminButton>
              }
            >
              <div className="grid gap-4">
                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Nombre">
                    <AdminInput value={newOrder.customerName} onChange={(event) => setNewOrder((current) => ({ ...current, customerName: event.target.value }))} />
                  </AdminField>
                  <AdminField label="Correo">
                    <AdminInput value={newOrder.customerEmail} onChange={(event) => setNewOrder((current) => ({ ...current, customerEmail: event.target.value }))} />
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Telefono">
                    <AdminInput value={newOrder.customerPhone} onChange={(event) => setNewOrder((current) => ({ ...current, customerPhone: event.target.value }))} />
                  </AdminField>
                  <AdminField label="Canal">
                    <AdminSelect value={newOrder.channel} onChange={(event) => setNewOrder((current) => ({ ...current, channel: event.target.value as AdminInquiryChannel }))}>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="formulario">Formulario</option>
                      <option value="instagram">Instagram</option>
                      <option value="email">Email</option>
                    </AdminSelect>
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Entrega">
                    <AdminSelect
                      value={newOrder.fulfillmentMethod}
                      onChange={(event) =>
                        setNewOrder((current) => ({
                          ...current,
                          fulfillmentMethod: event.target.value as OrderFormState["fulfillmentMethod"],
                          shipping: event.target.value === "delivery" ? current.shipping : 0,
                        }))
                      }
                    >
                      <option value="pickup">Recoger</option>
                      <option value="delivery">Delivery</option>
                    </AdminSelect>
                  </AdminField>
                  <AdminField label="Estado">
                    <AdminSelect value={newOrder.status} onChange={(event) => setNewOrder((current) => ({ ...current, status: event.target.value as AdminInquiryStatus }))}>
                      <option value="new">Nuevo</option>
                      <option value="follow_up">Seguimiento</option>
                      <option value="quoted">Cotizada</option>
                      <option value="closed">Cerrada</option>
                      <option value="cancelled">Cancelada</option>
                    </AdminSelect>
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Pago">
                    <AdminSelect value={newOrder.paymentStatus} onChange={(event) => setNewOrder((current) => ({ ...current, paymentStatus: event.target.value as AdminInquiryRecord["paymentStatus"] }))}>
                      <option value="pending">Pendiente</option>
                      <option value="confirmed">Confirmado</option>
                      <option value="cancelled">Cancelado</option>
                    </AdminSelect>
                  </AdminField>
                  <AdminField label="Costo envio">
                    <AdminInput type="number" value={newOrder.shipping} onChange={(event) => setNewOrder((current) => ({ ...current, shipping: Math.max(0, Number(event.target.value) || 0) }))} />
                  </AdminField>
                </div>

                {newOrder.fulfillmentMethod === "delivery" ? (
                  <div className="grid gap-3 amd:grid-cols-2">
                    <div className="amd:col-span-2">
                      <AdminField label="Direccion">
                        <AdminInput
                          value={newOrder.shippingAddress.line1}
                          onChange={(event) =>
                            setNewOrder((current) => ({
                              ...current,
                              shippingAddress: { ...current.shippingAddress, line1: event.target.value },
                            }))
                          }
                        />
                      </AdminField>
                    </div>
                    <AdminField label="Ciudad">
                      <AdminInput
                        value={newOrder.shippingAddress.city}
                        onChange={(event) =>
                          setNewOrder((current) => ({
                            ...current,
                            shippingAddress: { ...current.shippingAddress, city: event.target.value },
                          }))
                        }
                      />
                    </AdminField>
                    <AdminField label="Provincia">
                      <AdminInput
                        value={newOrder.shippingAddress.province}
                        onChange={(event) =>
                          setNewOrder((current) => ({
                            ...current,
                            shippingAddress: { ...current.shippingAddress, province: event.target.value },
                          }))
                        }
                      />
                    </AdminField>
                  </div>
                ) : null}

                <AdminField label="Productos">{renderLinesEditor(
                  newOrder.lines,
                  updateCreateLine,
                  removeCreateLine,
                  () =>
                    setNewOrder((current) => ({
                      ...current,
                      lines: [...current.lines, createDraftLine(products)],
                    })),
                )}</AdminField>

                <AdminField label="Notas">
                  <AdminTextarea value={newOrder.notes} onChange={(event) => setNewOrder((current) => ({ ...current, notes: event.target.value }))} rows={4} />
                </AdminField>

                <AdminField label="Total referencia">
                  <AdminInput value={formatPrice(createPreviewTotal)} disabled />
                </AdminField>
              </div>
            </AdminPanel>
          ) : null}

          {draft ? (
            <AdminPanel editor
              title={draft.requestNumber}
              actions={
                <div className="flex items-center gap-2">
                  <AdminButton tone="danger" onClick={handleDeleteOrder} disabled={saving || deleting}>
                    {deleting ? "Eliminando..." : "Eliminar"}
                  </AdminButton>
                  <AdminButton tone="ghost" onClick={handleResendConfirmation} disabled={resending || saving || deleting}>
                    {resending ? "Enviando..." : "Reenviar"}
                  </AdminButton>
                  <AdminButton tone="save" onClick={handleSave} disabled={saving || deleting}>
                    {saving ? "Guardando..." : "Guardar"}
                  </AdminButton>
                </div>
              }
            >
              <div className="grid gap-4">
                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Nombre">
                    <AdminInput value={draft.customerName} onChange={(event) => setDraft((current) => (current ? { ...current, customerName: event.target.value } : current))} />
                  </AdminField>
                  <AdminField label="Correo">
                    <AdminInput value={draft.customerEmail} onChange={(event) => setDraft((current) => (current ? { ...current, customerEmail: event.target.value } : current))} />
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Telefono">
                    <AdminInput value={draft.customerPhone} onChange={(event) => setDraft((current) => (current ? { ...current, customerPhone: event.target.value } : current))} />
                  </AdminField>
                  <AdminField label="Canal">
                    <AdminSelect value={draft.channel} onChange={(event) => setDraft((current) => (current ? { ...current, channel: event.target.value as AdminInquiryChannel } : current))}>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="formulario">Formulario</option>
                      <option value="instagram">Instagram</option>
                      <option value="email">Email</option>
                    </AdminSelect>
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Entrega">
                    <AdminSelect
                      value={draft.fulfillmentMethod}
                      onChange={(event) =>
                        setDraft((current) =>
                          current
                            ? {
                                ...current,
                                fulfillmentMethod: event.target.value as AdminInquiryRecord["fulfillmentMethod"],
                                shipping: event.target.value === "delivery" ? current.shipping : 0,
                              }
                            : current,
                        )
                      }
                    >
                      <option value="pickup">Recoger</option>
                      <option value="delivery">Delivery</option>
                    </AdminSelect>
                  </AdminField>
                  <AdminField label="Estado">
                    <AdminSelect value={draft.status} onChange={(event) => setDraft((current) => (current ? { ...current, status: event.target.value as AdminInquiryStatus } : current))}>
                      {/* Without this option a pending_contact order showed "Nuevo" and saving it silently became "new". */}
                      <option value="pending_contact">Pendiente de contacto</option>
                      <option value="new">Nuevo</option>
                      <option value="follow_up">Seguimiento</option>
                      <option value="quoted">Cotizada</option>
                      <option value="closed">Cerrada</option>
                      <option value="cancelled">Cancelada</option>
                    </AdminSelect>
                  </AdminField>
                </div>

                <div className="grid gap-3 amd:grid-cols-2">
                  <AdminField label="Pago">
                    <AdminSelect value={draft.paymentStatus} onChange={(event) => setDraft((current) => (current ? { ...current, paymentStatus: event.target.value as AdminInquiryRecord["paymentStatus"] } : current))}>
                      <option value="pending">Pendiente</option>
                      <option value="confirmed">Confirmado</option>
                      <option value="cancelled">Cancelado</option>
                    </AdminSelect>
                  </AdminField>
                  <AdminField label="Costo envio">
                    <AdminInput type="number" value={draft.shipping === 0 ? "" : draft.shipping} onChange={(event) => setDraft((current) => (current ? { ...current, shipping: event.target.value === "" ? 0 : Math.max(0, Number(event.target.value) || 0) } : current))} />
                  </AdminField>
                </div>

                {draft.fulfillmentMethod === "delivery" ? (
                  <div className="grid gap-3 amd:grid-cols-2">
                    <div className="amd:col-span-2">
                      <AdminField label="Direccion">
                        <AdminInput
                          value={draft.shippingAddress.line1}
                          onChange={(event) =>
                            setDraft((current) =>
                              current
                                ? { ...current, shippingAddress: { ...current.shippingAddress, line1: event.target.value } }
                                : current,
                            )
                          }
                        />
                      </AdminField>
                    </div>
                    <AdminField label="Ciudad">
                      <AdminInput
                        value={draft.shippingAddress.city}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, shippingAddress: { ...current.shippingAddress, city: event.target.value } }
                              : current,
                          )
                        }
                      />
                    </AdminField>
                    <AdminField label="Provincia">
                      <AdminInput
                        value={draft.shippingAddress.province}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, shippingAddress: { ...current.shippingAddress, province: event.target.value } }
                              : current,
                          )
                        }
                      />
                    </AdminField>
                  </div>
                ) : null}

                <AdminField label="Productos">{renderLinesEditor(
                  draftLines,
                  updateDraftLine,
                  removeDraftLine,
                  () => setDraftLines((current) => [...current, createDraftLine(products)]),
                )}</AdminField>

                <AdminField label="Notas">
                  <AdminTextarea value={draft.notes} onChange={(event) => setDraft((current) => (current ? { ...current, notes: event.target.value } : current))} rows={4} />
                </AdminField>

                <div className="grid gap-3 amd:grid-cols-3">
                  <AdminField label="Subtotal original">
                    <AdminInput value={formatPrice(draft.subtotal)} disabled />
                  </AdminField>
                  <AdminField label="Descuento aplicado">
                    <AdminInput value={`-${formatPrice(draft.discount)}`} disabled />
                  </AdminField>
                  <AdminField label="Total final">
                    <AdminInput value={formatPrice(draft.total)} disabled />
                  </AdminField>
                </div>
              </div>
            </AdminPanel>
          ) : (
            <AdminPanel title="Editor">
              <AdminEmptyState title="Sin pedido seleccionado" body="Selecciona un pedido de la lista para ver y editar su detalle." />
            </AdminPanel>
          )}
        </div>
      </div>
      <AdminToast message={toastMessage} tone={toastTone} />
    </AdminShell>
  );
}
