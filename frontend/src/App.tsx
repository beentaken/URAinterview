import { useCallback, useEffect, useState } from "react";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer";
import "@arcgis/map-components/components/arcgis-map";
import "@arcgis/map-components/components/arcgis-legend";
import "@arcgis/map-components/components/arcgis-feature-table";
import "@arcgis/map-components/components/arcgis-expand";
import type { ArcgisMapCustomEvent } from "@arcgis/map-components";
import { Configuration, configure } from "./configuration";
import { api, type SavedConfiguration } from "./api";
import { ConfigPanel } from "./ConfigPanel";
import { validateConfig } from "./validate";

// This is a REST API - you can open this url on the browser to see the available fields in the layer
const FEATURE_LAYER_URL =
  "https://services.arcgis.com/V6ZHFr6zdgNZuVG0/arcgis/rest/services/Landscape_Trees/FeatureServer/0";

/**
 * Configurations now come from the backend API (see ../../backend). The default one is
 * fetched on start-up and applied; the user can then pick, tweak, save and share others.
 *
 * `draft` is the configuration currently applied to the map/table. Editing the panel changes
 * the draft live; saving persists it as a *new* configuration (updates are out of scope, see README).
 */
export default function App() {
  const [layer, setLayer] = useState<FeatureLayer | null>(null);
  const [table, setTable] = useState<HTMLArcgisFeatureTableElement | null>(null);
  const [configs, setConfigs] = useState<SavedConfiguration[]>([]);
  const [activeId, setActiveId] = useState("default");
  const [draft, setDraft] = useState<Configuration | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [list, def] = await Promise.all([api.list(), api.getDefault()]);
      setConfigs(list);
      setActiveId(def.id);
      setDraft(structuredClone(def.config)); // the default is applied on first load
    } catch (e) {
      setError(`Could not load configurations: ${(e as Error).message}`);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Apply the draft to the map + table (debounced so dragging a colour picker stays smooth).
  useEffect(() => {
    if (!layer || !table || !draft || validateConfig(draft)) return;
    const t = setTimeout(() => configure(layer, table, draft), 150);
    return () => clearTimeout(t);
  }, [layer, table, draft]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  const select = (id: string) => {
    const found = configs.find((c) => c.id === id);
    if (!found) return;
    setActiveId(id);
    setDraft(structuredClone(found.config));
  };

  const save = (name: string) =>
    run(async () => {
      const created = await api.create(name, draft!);
      setConfigs(await api.list());
      setActiveId(created.id);
    });

  const togglePublish = () =>
    run(async () => {
      const cur = configs.find((c) => c.id === activeId)!;
      const updated = cur.visibility === "published" ? await api.unpublish(cur.id) : await api.publish(cur.id);
      setConfigs((all) => all.map((c) => (c.id === updated.id ? updated : c)));
    }).catch((e) => setError((e as Error).message));
  const handleReady = useCallback((event: ArcgisMapCustomEvent<void>) => {
    const view = event.target.view;

    const layer = new FeatureLayer({
      url: FEATURE_LAYER_URL,
      outFields: ["*"],
      popupTemplate: {
        title: "{Cmn_Name} (Tree {Tree_ID})",
        content: [
          {
            type: "fields",
            fieldInfos: [
              { fieldName: "Sci_Name", label: "Scientific name" },
              { fieldName: "Status", label: "Status" },
              { fieldName: "Condition", label: "Condition" },
              { fieldName: "Height", label: "Height (ft)" },
              { fieldName: "Native", label: "Native" },
              { fieldName: "Land_Use", label: "Land use" },
            ],
          },
        ],
      },
    });

    view?.map?.add(layer);
    layer.when(() => {
      if (layer.fullExtent) view?.goTo(layer.fullExtent).catch(() => {});
      setLayer(layer);
    });
  }, []);

  return (
    <div className="app">
      {draft && (
        <ConfigPanel
          layer={layer}
          configs={configs}
          activeId={activeId}
          draft={draft}
          busy={busy}
          onSelect={select}
          onDraftChange={setDraft}
          onSave={save}
          onTogglePublish={togglePublish}
        />
      )}
      <div className="main">
        {error && (
          <div className="banner">
            {error} <button onClick={() => void load()}>Retry</button>
          </div>
        )}
        <arcgis-map
          id="map"
          basemap="topo-vector"
          onarcgisViewReadyChange={handleReady}
          style={{ flex: 1, minHeight: 0 }}
        >
          <arcgis-expand slot="bottom-left" expanded>
            <arcgis-legend />
          </arcgis-expand>
        </arcgis-map>
        {layer && (
          <arcgis-feature-table
            ref={setTable}
            referenceElement="map"
            layer={layer}
            style={{ height: "40vh" }}
          />
        )}
      </div>
    </div>
  );
}
