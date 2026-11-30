"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, ExternalLink, Globe, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  getOnlineCatalogueStatusAction,
  publishOnlineCatalogueAction,
  unpublishOnlineCatalogueAction,
} from "@/actions/online-catalogue";
import { toggleProductWebFlagsAction } from "@/actions/storefront";
import { PricePicker } from "@/components/storefront/price-picker";
import { DataTable, type ColumnDef } from "@/components/ui/data-table";
import { Alert, Button, Input, Label, Switch } from "@/components/ui/primitives";
import { WhatsAppPhoneInput } from "@/components/ui/whatsapp-phone-input";
import { onlinePriceKinds, type CataloguePriceKind } from "@/lib/catalog/prices";
import type { OnlineCatalogueStatus } from "@/lib/online-catalogue/protocol";
import type { loadShowcaseProducts } from "@/lib/storefront/showcase-products";
import type { TenantRow } from "@/types/database";

type Product = Awaited<ReturnType<typeof loadShowcaseProducts>>[number];

const online = (count: number) => (count === 1 ? "1 product is online" : `${count} products are online`);

/** Windows app: choose products and publish a small catalogue on the website. */
export function OnlineCataloguePanel({ tenant, products }: { tenant: TenantRow; products: Product[] }) {
  const router = useRouter();
  const cfg = tenant.storefront_config;
  const [status, setStatus] = useState<OnlineCatalogueStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState<"check" | "publish" | "remove" | null>("check");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [title, setTitle] = useState(cfg?.online_title ?? `${tenant.name} — Catalogue`);
  const [whatsapp, setWhatsapp] = useState(cfg?.whatsapp_number ?? "");
  const [prices, setPrices] = useState<CataloguePriceKind[]>(() => onlinePriceKinds(cfg));
  const [showDescription, setShowDescription] = useState(cfg?.show_description ?? true);

  const chosen = products.filter((p) => p.is_published_web).length;
  const limit = status?.limit ?? null;

  const applyStatus = useCallback((res: Awaited<ReturnType<typeof getOnlineCatalogueStatusAction>>) => {
    if (res.ok) {
      setStatus(res.status);
      setProblem("");
    } else {
      setProblem(res.error);
    }
    setBusy(null);
  }, []);

  const check = useCallback(() => {
    setBusy("check");
    getOnlineCatalogueStatusAction()
      .then(applyStatus)
      .catch(() => applyStatus({ ok: false, error: "Could not check with the website." }));
  }, [applyStatus]);

  useEffect(() => {
    getOnlineCatalogueStatusAction()
      .then(applyStatus)
      .catch(() => applyStatus({ ok: false, error: "Could not check with the website." }));
  }, [applyStatus]);

  const publish = async () => {
    setBusy("publish");
    try {
      const res = await publishOnlineCatalogueAction({ title, whatsapp, prices, showDescription });
      if (!res.ok) {
        toast.error(res.error, { duration: 10000 });
        setBusy(null);
        return;
      }
      const missing = res.withoutPhoto === 1 ? "1 has no photo." : `${res.withoutPhoto} have no photo.`;
      toast.success(`${online(res.count)}.${res.withoutPhoto ? ` ${missing}` : ""}`);
      check();
    } catch {
      toast.error("Publishing did not finish. Check the internet and try again.");
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove your catalogue from the internet? The link will stop working.")) return;
    setBusy("remove");
    try {
      const res = await unpublishOnlineCatalogueAction();
      if (!res.ok) {
        toast.error(res.error);
        setBusy(null);
        return;
      }
      toast.success("Removed from the internet.");
      check();
    } catch {
      toast.error("Could not remove it. Check the internet and try again.");
      setBusy(null);
    }
  };

  const toggle = async (id: string, flags: { is_published_web?: boolean; is_new_arrival?: boolean }) => {
    setSavingId(id);
    try {
      await toggleProductWebFlagsAction(id, flags);
      router.refresh();
    } catch {
      toast.error("Could not save this product.");
    } finally {
      setSavingId(null);
    }
  };

  const columns: ColumnDef<Product>[] = [
    {
      key: "product",
      header: "Product",
      mobilePrimary: true,
      sortValue: (p) => p.name.toLowerCase(),
      render: (p) => (
        <div className="flex items-center gap-3">
          {p.gallery_urls[0]?.thumbUrl ? (
            <img src={p.gallery_urls[0].thumbUrl} alt="" className="h-10 w-10 rounded-lg object-cover" />
          ) : (
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#f4f4f5] text-[9px] text-[#77777d]">
              No photo
            </div>
          )}
          <div>
            <p className="font-semibold text-[#171717]">{p.name}</p>
            <p className="font-mono text-[11px] text-[#77777d]">{p.model_code}</p>
          </div>
        </div>
      ),
    },
    {
      key: "online",
      header: "Show Online",
      render: (p) => (
        <Switch
          checked={p.is_published_web}
          // Switching off is always allowed; switching on stops at the cap.
          disabled={savingId === p.id || (!p.is_published_web && limit !== null && chosen >= limit)}
          onCheckedChange={(on) => void toggle(p.id, { is_published_web: on })}
        />
      ),
    },
    {
      key: "new",
      header: "New Arrival",
      render: (p) => (
        <Switch
          checked={p.is_new_arrival}
          disabled={savingId === p.id}
          onCheckedChange={(on) => void toggle(p.id, { is_new_arrival: on })}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {problem ? (
        <Alert variant="warning" title="Not connected to the website">
          {problem}
        </Alert>
      ) : null}
      {status && !status.allowed ? (
        <Alert variant="warning" title="Online catalogue is not available">
          {status.reason}
        </Alert>
      ) : null}

      <div className="ui-tray">
        <div className="ui-surface space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-xs text-[#55555b]">
              {status?.published ? (
                <>
                  <p className="text-[13px] font-semibold text-[#171717]">
                    {status.allowed ? online(status.published.count) : "Your catalogue is hidden"}
                  </p>
                  <p suppressHydrationWarning>
                    Last published {new Date(status.published.publishedAt).toLocaleString("en-IN")}
                  </p>
                  <p className="break-all font-mono">{status.url}</p>
                </>
              ) : (
                <p className="text-[13px] font-semibold text-[#171717]">
                  {busy === "check" ? "Checking with the website..." : "Nothing is online yet"}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {status?.published && status.allowed ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      navigator.clipboard.writeText(status.url).then(
                        () => toast.success("Link copied."),
                        () => toast.error("Could not copy the link.")
                      )
                    }
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy Link
                  </Button>
                  <a
                    href={status.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-[#e5e5e7] bg-white px-3 text-xs font-medium text-[#171717] hover:bg-[#fafafa]"
                  >
                    Open <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </>
              ) : null}
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={check}>
                <RefreshCw className={`h-3.5 w-3.5 ${busy === "check" ? "animate-spin" : ""}`} /> Check Again
              </Button>
              {status?.published ? (
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void remove()}>
                  Remove from Internet
                </Button>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-[#ececee] pt-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="oc-title">Catalogue Title</Label>
              <Input id="oc-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <Label>WhatsApp Number for Buyers</Label>
              <WhatsAppPhoneInput value={whatsapp} onChange={setWhatsapp} />
            </div>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-3">
            <PricePicker label="Prices shown online" value={prices} onChange={setPrices} />
            <div className="pt-5">
              <Switch checked={showDescription} onCheckedChange={setShowDescription} label="Show descriptions" />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[#55555b]">
              {limit === null ? `${chosen} products chosen` : `${chosen} of ${limit} products chosen`}.{" "}
              {limit !== null && chosen > limit
                ? `Switch off ${chosen - limit} to publish.`
                : "Changes reach the internet only when you publish."}
            </p>
            <Button
              disabled={busy !== null || !status?.allowed || chosen === 0 || (limit !== null && chosen > limit)}
              onClick={() => void publish()}
            >
              {busy === "publish" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}
              {busy === "publish" ? "Publishing..." : status?.published ? "Update Online Catalogue" : "Publish Online"}
            </Button>
          </div>
        </div>
      </div>

      <DataTable
        data={products}
        columns={columns}
        rowKey={(p) => p.id}
        searchPlaceholder="Search products..."
        searchFilter={(p, q) => p.name.toLowerCase().includes(q) || p.model_code.toLowerCase().includes(q)}
        emptyMessage="Add products in Stock & Products first."
      />
    </div>
  );
}
