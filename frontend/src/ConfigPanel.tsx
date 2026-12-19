import { useState } from "react";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer";
import type { Configuration } from "./configuration";
import type { SavedConfiguration } from "./api";
import { validateConfig } from "./validate";
import { ShareBox } from "./ShareBox";

const NUMERIC_TYPES = new Set(["integer", "small-integer", "big-integer", "double", "single"]);

type Props = {
  layer: FeatureLayer | null;
  configs: SavedConfiguration[];
  activeId: string;
  draft: Configuration;
  busy: boolean;
  onSelect: (id: string) => void;
  onDraftChange: (c: Configuration) => void;
  onSave: (name: string) => Promise<void>;
  onTogglePublish: () => Promise<void>;
};

/** Fetches min/max of a field so new stops start with sensible values. Falls back to 0..100. */
async function fieldRange(layer: FeatureLayer, field: string): Promise<[number, number]> {
  try {
    const r = await layer.queryFeatures({
      outStatistics: [
        { statisticType: "min", onStatisticField: field, outStatisticFieldName: "mn" },
        { statisticType: "max", onStatisticField: field, outStatisticFieldName: "mx" },
      ],
    });
    const a = r.features[0]?.attributes;
    if (Number.isFinite(a?.mn) && Number.isFinite(a?.mx) && a.mx > a.mn) return [a.mn, a.mx];
  } catch {
    /* fall through */
  }
  return [0, 100];
}

export function ConfigPanel(p: Props) {
  const [name, setName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const active = p.configs.find((c) => c.id === p.activeId);
  const problem = validateConfig(p.draft);
  const dirty = active ? JSON.stringify(active.config) !== JSON.stringify(p.draft) : false;

  const fields = p.layer?.fields ?? [];
  const numericFields = fields.filter((f) => NUMERIC_TYPES.has(f.type));
  const { symbolConfig, tableConfig } = p.draft;

  const setSymbol = (patch: Partial<Configuration["symbolConfig"]>) =>
    p.onDraftChange({ ...p.draft, symbolConfig: { ...symbolConfig, ...patch } });
  const setColumns = (columns: string[]) => p.onDraftChange({ ...p.draft, tableConfig: { columns } });

  const enableChannel = async (kind: "color" | "size", field: string) => {
    const [lo, hi] = p.layer ? await fieldRange(p.layer, field) : [0, 100];
    setSymbol(
      kind === "color"
        ? { color: { field, stops: [{ value: lo, color: "#ffffff" }, { value: hi, color: "#d7191c" }] } }
        : { size: { field, stops: [{ value: lo, size: 5 }, { value: hi, size: 30 }] } },
    );
  };

  const move = (i: number, d: -1 | 1) => {
    const cols = [...tableConfig.columns];
    [cols[i], cols[i + d]] = [cols[i + d], cols[i]];
    setColumns(cols);
  };
  const hiddenFields = fields.map((f) => f.name).filter((n) => !tableConfig.columns.includes(n));

  const submitSave = async () => {
    setSaveError(null);
    try {
      await p.onSave(name.trim());
      setName("");
    } catch (e) {
      setSaveError((e as Error).message);
    }
  };

  return (
    <aside className="panel">
      <h2>Map configuration</h2>

      <label className="row">
        <span>Apply configuration</span>
        <select value={p.activeId} onChange={(e) => p.onSelect(e.target.value)} disabled={p.busy}>
          <optgroup label="Standard">
            {p.configs.filter((c) => c.isDefault).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </optgroup>
          <optgroup label="My configurations">
            {p.configs.filter((c) => c.ownedByMe).map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.visibility === "published" ? " (shared)" : ""}</option>
            ))}
          </optgroup>
          <optgroup label="Shared by others">
            {p.configs.filter((c) => !c.isDefault && !c.ownedByMe).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </optgroup>
        </select>
      </label>
      {dirty && <p className="hint">Unsaved changes. Save them as a new configuration below.</p>}

      <details open>
        <summary>Colour</summary>
        <Channel
          label="Colour by"
          fields={numericFields.map((f) => f.name)}
          value={symbolConfig.color?.field}
          onField={(f) => (f ? enableChannel("color", f) : setSymbol({ color: undefined }))}
        >
          {symbolConfig.color?.stops.map((s, i, all) => (
            <StopRow key={i} value={s.value} onValue={(v) => setSymbol({ color: { ...symbolConfig.color!, stops: all.map((x, j) => (j === i ? { ...x, value: v } : x)) } })}>
              <input type="color" value={s.color} onChange={(e) => setSymbol({ color: { ...symbolConfig.color!, stops: all.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)) } })} />
            </StopRow>
          ))}
        </Channel>
      </details>

      <details open>
        <summary>Size</summary>
        <Channel
          label="Size by"
          fields={numericFields.map((f) => f.name)}
          value={symbolConfig.size?.field}
          onField={(f) => (f ? enableChannel("size", f) : setSymbol({ size: undefined }))}
        >
          {symbolConfig.size?.stops.map((s, i, all) => (
            <StopRow key={i} value={s.value} onValue={(v) => setSymbol({ size: { ...symbolConfig.size!, stops: all.map((x, j) => (j === i ? { ...x, value: v } : x)) } })}>
              <input type="number" min={1} max={100} value={s.size} title="Symbol size (px)" onChange={(e) => setSymbol({ size: { ...symbolConfig.size!, stops: all.map((x, j) => (j === i ? { ...x, size: Number(e.target.value) } : x)) } })} />
              <span>px</span>
            </StopRow>
          ))}
        </Channel>
      </details>

      <details open>
        <summary>Table columns</summary>
        <ul className="cols">
          {tableConfig.columns.map((c, i) => (
            <li key={c}>
              <input type="checkbox" checked onChange={() => setColumns(tableConfig.columns.filter((x) => x !== c))} title="Hide" />
              <span className="grow">{c}</span>
              <button disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${c} up`}>↑</button>
              <button disabled={i === tableConfig.columns.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${c} down`}>↓</button>
            </li>
          ))}
          {hiddenFields.map((c) => (
            <li key={c} className="off">
              <input type="checkbox" checked={false} onChange={() => setColumns([...tableConfig.columns, c])} title="Show" />
              <span className="grow">{c}</span>
            </li>
          ))}
        </ul>
      </details>

      {problem && <p className="error">{problem}</p>}

      <div className="save">
        <input placeholder="Name for a new configuration" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <button disabled={p.busy || !name.trim() || !!problem} onClick={submitSave}>Save</button>
      </div>
      {saveError && <p className="error">{saveError}</p>}

      {active?.ownedByMe && !dirty && <ShareBox configId={active.id} />}

      {active?.ownedByMe && (
        <button className="wide" disabled={p.busy || dirty} onClick={p.onTogglePublish}
          title={dirty ? "Save your changes first" : undefined}>
          {active.visibility === "published" ? "Stop sharing" : "Share with everyone"}
        </button>
      )}
    </aside>
  );
}

function Channel(props: { label: string; fields: string[]; value?: string; onField: (f: string) => void; children: React.ReactNode }) {
  return (
    <div className="channel">
      <label className="row">
        <span>{props.label}</span>
        <select value={props.value ?? ""} onChange={(e) => props.onField(e.target.value)}>
          <option value="">(none)</option>
          {props.fields.map((f) => <option key={f}>{f}</option>)}
        </select>
      </label>
      {props.children}
    </div>
  );
}

function StopRow(props: { value: number; onValue: (v: number) => void; children: React.ReactNode }) {
  return (
    <div className="stop">
      <span>at</span>
      <input type="number" value={props.value} onChange={(e) => props.onValue(Number(e.target.value))} />
      {props.children}
    </div>
  );
}
