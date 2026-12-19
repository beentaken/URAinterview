import { useCallback, useEffect, useState } from "react";
import { api, getUserId, type Group, type ShareList, type Zone, type ZoneInfo } from "./api";

/**
 * Share the selected configuration with ONE person (by their user id) or a whole GROUP.
 * Self-contained: it talks to the sharing endpoints directly and keeps its own state.
 * "Your ID" is shown so people can send it to whoever wants to share something with them.
 */
export function ShareBox({ configId }: { configId: string }) {
  const [shares, setShares] = useState<ShareList>({ users: [], zones: [], groups: [] });
  const [zones, setZones] = useState<ZoneInfo[]>([]);
  const [myZone, setMyZone] = useState<Zone | "">("");
  const [zonePick, setZonePick] = useState<Zone | "">("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [userInput, setUserInput] = useState("");
  const [groupId, setGroupId] = useState("");
  const [newName, setNewName] = useState("");
  const [newMembers, setNewMembers] = useState("");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, g, z, mine] = await Promise.all([api.listShares(configId), api.listGroups(), api.listZones(), api.getMyZone()]);
      setShares(s);
      setGroups(g);
      setZones(z);
      setMyZone(mine ?? "");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [configId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const act = async (fn: () => Promise<ShareList | unknown>) => {
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "users" in r) setShares(r as ShareList);
      else await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? id;

  return (
    <details open>
      <summary>Share with specific people</summary>
      <p className="hint">Your ID: <code>{getUserId()}</code></p>

      <label className="row">
        <span>My division</span>
        <select value={myZone} onChange={async (e) => {
          const z = e.target.value as Zone;
          setMyZone(z);
          await act(() => api.setMyZone(z));
        }}>
          <option value="">Not set</option>
          {zones.map((z) => <option key={z.zone} value={z.zone}>{z.zone} ({z.division})</option>)}
        </select>
      </label>

      <div className="save">
        <select value={zonePick} onChange={(e) => setZonePick(e.target.value as Zone | "")} style={{ flex: 1 }}>
          <option value="">Share with a division…</option>
          {zones.map((z) => <option key={z.zone} value={z.zone}>{z.zone} ({z.division})</option>)}
        </select>
        <button disabled={!zonePick} onClick={() => act(() => api.shareWithZone(configId, zonePick as Zone))}>Share</button>
      </div>

      <div className="save">
        <input placeholder="Person's user ID" value={userInput} onChange={(e) => setUserInput(e.target.value.trim())} />
        <button disabled={!userInput} onClick={() => act(async () => { const r = await api.shareWithUser(configId, userInput); setUserInput(""); return r; })}>Share</button>
      </div>

      <div className="save">
        <select value={groupId} onChange={(e) => setGroupId(e.target.value)} style={{ flex: 1 }}>
          <option value="">Choose a group…</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.memberIds.length})</option>)}
        </select>
        <button disabled={!groupId} onClick={() => act(() => api.shareWithGroup(configId, groupId))}>Share</button>
      </div>

      <ul className="cols">
        {shares.users.map((u) => (
          <li key={u}><span className="grow">👤 {u}</span><button onClick={() => act(() => api.unshareUser(configId, u))} aria-label={`Stop sharing with ${u}`}>×</button></li>
        ))}
        {shares.zones.map((z) => (
          <li key={z}><span className="grow">🧯 {z} division</span><button onClick={() => act(() => api.unshareZone(configId, z))} aria-label={`Stop sharing with ${z} division`}>×</button></li>
        ))}
        {shares.groups.map((g) => (
          <li key={g.id}><span className="grow">👥 {groupName(g.id)}</span><button onClick={() => act(() => api.unshareGroup(configId, g.id))} aria-label={`Stop sharing with ${g.name}`}>×</button></li>
        ))}
        {!shares.users.length && !shares.zones.length && !shares.groups.length && <li className="off">Not shared with anyone specific.</li>}
      </ul>

      <details>
        <summary>New group</summary>
        <div className="save">
          <input placeholder="Group name" value={newName} onChange={(e) => setNewName(e.target.value)} />
        </div>
        <div className="save">
          <input placeholder="User IDs, comma separated" value={newMembers} onChange={(e) => setNewMembers(e.target.value)} />
          <button
            disabled={!newName.trim() || !newMembers.trim()}
            onClick={() => act(async () => {
              await api.createGroup(newName.trim(), newMembers.split(",").map((m) => m.trim()).filter(Boolean));
              setNewName(""); setNewMembers("");
            })}
          >Create</button>
        </div>
      </details>

      {error && <p className="error">{error}</p>}
    </details>
  );
}
