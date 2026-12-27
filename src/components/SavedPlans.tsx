import { useEffect, useMemo, useRef, useState } from "react";
import {
  Save,
  FolderOpen,
  X,
  Loader2,
  Trash2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Check,
  Search,
  Pencil,
  Star,
  AlertTriangle,
} from "lucide-react";
import {
  createSavedPlan,
  deleteSavedPlan,
  listSavedPlans,
  getSavedPlanUpdatedAt,
  loadSavedPlan,
  renameSavedPlan,
  setSampleSavedPlan,
  updateSavedPlan,
  type SavedPlanMeta,
} from "@/lib/saved-plans";
import { useZoomCounterScale } from "@/hooks/use-zoom-counter-scale";
import { deleteDraft, listDrafts, putDraft, type Draft } from "@/lib/draft-store";

type Props = {
  /** Current editable state of the whole page. */
  getSnapshot: () => unknown;
  /** Apply a previously saved snapshot back into the page. */
  restore: (data: any) => void;
  patientName: string;
};

/** Marker: "the cloud copy is not known to match what is on screen". */
const UNSAVED = "\u0000unsaved";

/** Lowercase + strip diacritics so searching "an" also finds "Ẩn", "Ăn", etc. */
function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .trim();
}

export function SavedPlansBar({ getSnapshot, restore, patientName }: Props) {

  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState<SavedPlanMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [currentName, setCurrentName] = useState<string>("");
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "sample">("all");
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [autoSaving, setAutoSaving] = useState(false);
  const [recover, setRecover] = useState<Draft | null>(null);

  const lastJsonRef = useRef<string>("");
  const savedJsonRef = useRef<string>("");
  const initialJsonRef = useRef<string>("");
  const cloudTimer = useRef<number | null>(null);
  const cloudTimerSince = useRef(0);
  const failCount = useRef(0);
  const inFlight = useRef(false);
  const sessionRef = useRef<string>(`s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`);
  const pendingDeleteRef = useRef<string | null>(null);
  const [saveError, setSaveError] = useState("");
  const [localOk, setLocalOk] = useState(true);

  // Always-fresh copies of the values that timers / event handlers read.
  // A timer created inside an effect keeps using whatever the render that
  // created it saw — which previously made autosave write an OLD snapshot of
  // the page over newer work. Everything async below reads these refs instead.
  const snapRef = useRef(getSnapshot);
  snapRef.current = getSnapshot;
  // Bumped on every render, so the watcher below can skip serialising the whole plan
  // (which can hold large base64 photos) when nothing was re-rendered since its last look.
  const renderId = useRef(0);
  renderId.current += 1;
  const seenRender = useRef(-1);
  const draftTimer = useRef<number | null>(null);
  const lastDraftAt = useRef(0);
  const pendingDraft = useRef<string | null>(null);
  const idRef = useRef(currentId);
  idRef.current = currentId;
  const nameRef = useRef(currentName);
  nameRef.current = currentName;
  const patientRef = useRef(patientName);
  patientRef.current = patientName;

  /** Offer to recover local work from a previous session. */
  useEffect(() => {
    let alive = true;
    void listDrafts().then((all) => {
      const d = all.find((x) => x.session !== sessionRef.current);
      if (alive && d) setRecover(d);
    });
    return () => {
      alive = false;
    };
  }, []);

  const writeDraft = async (json: string) => {
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      return;
    }
    const ok = await putDraft({
      session: sessionRef.current,
      data,
      at: Date.now(),
      id: idRef.current,
      name: nameRef.current,
    });
    setLocalOk(ok);
    if (ok && pendingDeleteRef.current) {
      const old = pendingDeleteRef.current;
      pendingDeleteRef.current = null;
      void deleteDraft(old);
    }
  };

  /** Local backups are throttled (at most one every ~4 s) — structured-cloning a plan with photos isn't free. */
  const scheduleDraft = (json: string) => {
    pendingDraft.current = json;
    if (draftTimer.current) return;
    const wait = Math.max(0, 4000 - (Date.now() - lastDraftAt.current));
    draftTimer.current = window.setTimeout(() => {
      draftTimer.current = null;
      const j = pendingDraft.current;
      pendingDraft.current = null;
      if (j) {
        lastDraftAt.current = Date.now();
        void writeDraft(j);
      }
    }, wait);
  };

  const scheduleCloud = (delay: number, keepIfOld = false) => {
    const now = Date.now();
    if (cloudTimer.current) {
      // While someone types non-stop, don't keep postponing forever.
      if (keepIfOld && now - cloudTimerSince.current > 15000) return;
      window.clearTimeout(cloudTimer.current);
    } else {
      cloudTimerSince.current = now;
    }
    cloudTimer.current = window.setTimeout(() => {
      cloudTimer.current = null;
      void autoSaveCloud();
    }, delay);
  };

  const autoSaveCloud = async () => {
    const id = idRef.current;
    if (!id) return;
    if (inFlight.current) {
      scheduleCloud(1500);
      return;
    }
    inFlight.current = true;
    setAutoSaving(true);
    try {
      const snapshot = snapRef.current();
      const json = JSON.stringify(snapshot);
      await updateSavedPlan(id, nameRef.current || patientRef.current || "Untitled plan", patientRef.current, snapshot);
      if (idRef.current !== id) return; // user switched plans meanwhile
      failCount.current = 0;
      setSaveError("");
      savedJsonRef.current = json;
      setLastSavedAt(Date.now());
      // Anything typed while the request was in flight is still pending.
      let latest = json;
      try {
        latest = JSON.stringify(snapRef.current());
      } catch {
        /* ignore */
      }
      setDirty(latest !== json);
    } catch (e) {
      failCount.current += 1;
      setSaveError(e instanceof Error ? e.message : "Could not reach the server");
      // The on-device backup keeps the work safe; keep retrying with backoff.
      scheduleCloud(Math.min(30000, 4000 * 2 ** failCount.current));
    } finally {
      inFlight.current = false;
      setAutoSaving(false);
    }
  };

  /** Watch for changes → local backup right away, cloud autosave debounced. */
  useEffect(() => {
    const tick = () => {
      if (renderId.current === seenRender.current) return; // nothing re-rendered since last look
      seenRender.current = renderId.current;
      let json = "";
      try {
        json = JSON.stringify(snapRef.current());
      } catch {
        return;
      }
      if (json === lastJsonRef.current) return;
      lastJsonRef.current = json;
      if (!initialJsonRef.current) initialJsonRef.current = json;
      if (!savedJsonRef.current) savedJsonRef.current = json;

      const isDirty = json !== savedJsonRef.current;
      setDirty(isDirty);

      // Local backup — only once the page differs from the blank starting
      // state, so just opening the app can never overwrite an earlier backup.
      if (json !== initialJsonRef.current) scheduleDraft(json);

      if (isDirty && idRef.current) scheduleCloud(4000, true);
    };
    const t = window.setInterval(tick, 1500);
    return () => {
      window.clearInterval(t);
      if (cloudTimer.current) window.clearTimeout(cloudTimer.current);
      if (draftTimer.current) window.clearTimeout(draftTimer.current);
    };
  }, []);

  /** Whether the page differs from what is stored in the cloud right now. */
  const liveDirty = () => {
    try {
      return !!savedJsonRef.current && JSON.stringify(snapRef.current()) !== savedJsonRef.current;
    } catch {
      return false;
    }
  };

  /** Push everything out as soon as the tab is hidden / being closed. */
  useEffect(() => {
    const flush = () => {
      let json = "";
      try {
        json = JSON.stringify(snapRef.current());
      } catch {
        return;
      }
      if (initialJsonRef.current && json !== initialJsonRef.current) {
        pendingDraft.current = null;
        lastDraftAt.current = Date.now();
        void writeDraft(json);
      }
      if (idRef.current && savedJsonRef.current && json !== savedJsonRef.current) {
        if (cloudTimer.current) {
          window.clearTimeout(cloudTimer.current);
          cloudTimer.current = null;
        }
        void autoSaveCloud();
      }
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  /** Warn before leaving with unsaved changes (checked live, not from a stale flag). */
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (!liveDirty()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  /** Before replacing the page with another plan: don't silently drop edits. */
  const confirmLeave = async (): Promise<boolean> => {
    if (!liveDirty()) return true;
    if (idRef.current) {
      if (cloudTimer.current) {
        window.clearTimeout(cloudTimer.current);
        cloudTimer.current = null;
      }
      await autoSaveCloud();
      if (!liveDirty()) return true;
    }
    return window.confirm(
      "The plan on this page has changes that are not saved to “Saved plans”.\n\nOpen another plan anyway? (A backup stays on this device.)",
    );
  };

  const refresh = async () => {
    setLoading(true);
    try {
      setPlans(await listSavedPlans());
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not load saved plans.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void refresh();
  }, [open]);

  // Reset the search box each time the panel is opened fresh.
  useEffect(() => {
    if (open) {
      setQuery("");
      setTab("all");
    }
  }, [open]);

  const samples = useMemo(() => plans.filter((p) => p.is_sample === "true"), [plans]);
  const tabPlans = useMemo(
    () => (tab === "sample" ? samples : plans.filter((p) => p.is_sample !== "true")),
    [plans, samples, tab],
  );
  const filteredPlans = useMemo(() => {
    const q = normalize(query);
    if (!q) return tabPlans;
    return tabPlans.filter((p) => normalize(p.name).includes(q) || normalize(p.patient_name || "").includes(q));
  }, [tabPlans, query]);

  const save = async (asNew: boolean) => {
    const suggested = currentName || patientName || "Untitled plan";
    const name =
      asNew || !currentId
        ? (window.prompt("Save this plan as:", suggested) ?? "").trim()
        : currentName;
    if (!name) return;
    setSaving(true);
    setStatus("");
    try {
      const snapshot = getSnapshot();
      if (!asNew && currentId) {
        await updateSavedPlan(currentId, name, patientName, snapshot);
      } else {
        const id = await createSavedPlan(name, patientName, snapshot);
        setCurrentId(id);
      }
      setCurrentName(name);
      savedJsonRef.current = JSON.stringify(snapshot);
      failCount.current = 0;
      setSaveError("");
      setDirty(false);
      setLastSavedAt(Date.now());
      setStatus(`Saved “${name}” · autosave is on`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not save the plan.");
    } finally {
      setSaving(false);
      setTimeout(() => setStatus(""), 4000);
    }
  };

  const open_ = async (id: string) => {
    setLoading(true);
    try {
      if (id !== idRef.current && !(await confirmLeave())) return;
      const plan = await loadSavedPlan(id);
      restore(plan.data);
      // A sample opens as a fresh copy: no autosave back into the sample itself.
      const isSample = (plan.data as { isSample?: boolean } | null)?.isSample === true;
      setCurrentId(isSample ? null : plan.id);
      setCurrentName(isSample ? "" : plan.name);
      idRef.current = isSample ? null : plan.id;
      if (isSample) {
        setStatus("Đã mở kế hoạch mẫu (bản sao). Bấm Save để lưu thành kế hoạch mới.");
        setTimeout(() => setStatus(""), 8000);
      }
      // Re-baseline from the page itself on the next tick (the database
      // re-orders JSON keys, so comparing against plan.data would look "dirty").
      savedJsonRef.current = "";
      lastJsonRef.current = "";
      failCount.current = 0;
      setSaveError("");
      setDirty(false);
      setLastSavedAt(isSample ? null : Date.now());
      setOpen(false);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not open this plan.");
    } finally {
      setLoading(false);
    }
  };


  // Keep the popover at its normal on-screen size even when the whole page is
  // zoomed way out (e.g. to see the full treatment plan at once), so its rows
  // stay readable and clickable — same counter-scale the service-search
  // dropdown uses. Only the anchored popover, not the full-screen view.
  const zoomCounterScale = useZoomCounterScale(open && !expanded);

  // Close the popover when clicking outside it. The full-screen "expanded"
  // view is closed only via its own close button.
  const anchorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || expanded) return;
    const onDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, expanded]);

  const remove = async (p: SavedPlanMeta) => {
    if (!window.confirm(`Delete “${p.name}”? This cannot be undone.`)) return;
    setDeletingId(p.id);
    try {
      await deleteSavedPlan(p.id);
      setPlans((prev) => prev.filter((x) => x.id !== p.id));
      if (currentId === p.id) {
        setCurrentId(null);
        setCurrentName("");
      }
      setStatus(`Deleted “${p.name}”`);
      setTimeout(() => setStatus(""), 3000);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not delete this plan.");
    } finally {
      setDeletingId(null);
    }
  };

  const rename = async (p: SavedPlanMeta) => {
    const name = (window.prompt("Rename this plan:", p.name) ?? "").trim();
    if (!name || name === p.name) return;
    setRenamingId(p.id);
    // If this is the plan open on the page, switch the name autosave uses first,
    // so a pending autosave can't write the old name back.
    const isCurrent = idRef.current === p.id;
    const previous = nameRef.current;
    if (isCurrent) nameRef.current = name;
    try {
      await renameSavedPlan(p.id, name);
      if (isCurrent) setCurrentName(name);
      await refresh();
      setStatus(`Renamed to “${name}”`);
    } catch (e) {
      if (isCurrent) nameRef.current = previous;
      setStatus(e instanceof Error ? e.message : "Could not rename this plan.");
    } finally {
      setRenamingId(null);
      setTimeout(() => setStatus(""), 3000);
    }
  };

  const toggleSample = async (p: SavedPlanMeta) => {
    const next = p.is_sample !== "true";
    setMarkingId(p.id);
    try {
      // The plan open on the page stops autosaving once it becomes a sample.
      if (next && idRef.current === p.id) {
        if (liveDirty()) await autoSaveCloud();
        if (liveDirty()) throw new Error("Chưa lưu được thay đổi mới nhất, vui lòng thử lại.");
        idRef.current = null;
        setCurrentId(null);
        setCurrentName("");
      }
      await setSampleSavedPlan(p.id, next);
      await refresh();
      setStatus(next ? `Đã đưa “${p.name}” vào Kế hoạch mẫu` : `Đã bỏ “${p.name}” khỏi Kế hoạch mẫu`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Không đổi được kế hoạch mẫu.");
    } finally {
      setMarkingId(null);
      setTimeout(() => setStatus(""), 4000);
    }
  };

  const tabs = (
    <div className="flex gap-2 px-5 pt-3 shrink-0">
      {(
        [
          ["all", "Kế hoạch", plans.length - samples.length],
          ["sample", "Kế hoạch mẫu", samples.length],
        ] as const
      ).map(([key, label, count]) => (
        <button
          key={key}
          onClick={() => setTab(key)}
          className={`rounded-full border px-4 py-1.5 text-sm font-semibold transition ${
            tab === key
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border hover:border-primary hover:text-primary"
          }`}
        >
          {label} ({count})
        </button>
      ))}
    </div>
  );

  const sampleButton = (p: SavedPlanMeta) => (
    <button
      onClick={() => void toggleSample(p)}
      disabled={markingId === p.id}
      className="shrink-0 p-1.5 rounded-full text-primary hover:bg-primary/10 transition disabled:opacity-50"
      title={p.is_sample === "true" ? "Bỏ khỏi Kế hoạch mẫu" : "Đưa vào Kế hoạch mẫu"}
      aria-label={`${p.is_sample === "true" ? "Bỏ mẫu" : "Làm mẫu"} “${p.name}”`}
    >
      {markingId === p.id ? (
        <Loader2 size={14} className="animate-spin" />
      ) : (
        <Star size={14} fill={p.is_sample === "true" ? "currentColor" : "none"} />
      )}
    </button>
  );

  return (
    <>
      <div className="no-print print:hidden flex items-center gap-2.5">
        {currentId && (
          <button
            onClick={() => void save(false)}
            disabled={saving}
            className="px-4 py-2 rounded-full bg-primary/10 text-primary font-semibold text-base hover:bg-primary/20 transition disabled:opacity-50"
            title="Update the plan you are working on"
          >
            {saving ? <Loader2 size={16} className="animate-spin" /> : "Update"}
          </button>
        )}
        <button
          onClick={() => void save(true)}
          disabled={saving}
          className="px-4 py-2 rounded-full bg-primary text-primary-foreground font-semibold text-base shadow-md shadow-primary/20 hover:brightness-110 transition disabled:opacity-50 flex items-center gap-1.5"
        >
          <Save size={16} /> Save
        </button>
        {/* Anchored so the list opens right below this button, in front of
            whatever is on the page (e.g. the hero photo), instead of a
            full-screen dimmed dialog. */}
        <div className="relative" ref={anchorRef}>
          <button
            onClick={() => setOpen((v) => !v)}
            className="px-4 py-2 rounded-full border border-border text-base font-semibold hover:bg-muted transition flex items-center gap-1.5"
          >
            <FolderOpen size={16} /> Saved plans
          </button>

          {open && !expanded && (
            <div
              className="no-print print:hidden absolute z-50 left-0 top-full mt-3 w-[26rem] max-w-[92vw] rounded-2xl border border-border bg-card shadow-2xl flex flex-col max-h-[75vh] overflow-hidden"
              style={
                zoomCounterScale > 1
                  ? { transform: `scale(${zoomCounterScale})`, transformOrigin: "top left" }
                  : undefined
              }
            >
              {/* Speech-bubble tail pointing back up at the button. */}
              <span
                className="absolute -top-[7px] left-6 w-3.5 h-3.5 bg-card border-l border-t border-border rotate-45"
                aria-hidden
              />
              <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0">
                <div>
                  <h2 className="font-bold text-primary">Saved treatment plans</h2>
                  <p className="text-xs text-muted-foreground">
                    Everyone with this link can open these plans. Kept indefinitely.
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setExpanded(true)}
                    className="p-1.5 rounded-full hover:bg-muted"
                    title="Expand to full screen — see many patients at once"
                  >
                    <Maximize2 size={16} />
                  </button>
                  <button onClick={() => setOpen(false)} className="p-1.5 rounded-full hover:bg-muted">
                    <X size={16} />
                  </button>
                </div>
              </div>


              {tabs}

              <div className="px-5 py-3 border-b border-border shrink-0">
                <div className="relative">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search by patient or plan name…"
                    className="w-full rounded-full border border-border bg-background pl-9 pr-9 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  {query && (
                    <button
                      onClick={() => setQuery("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-muted"
                      title="Clear search"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                {!loading && (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {filteredPlans.length} of {tabPlans.length} plan{tabPlans.length === 1 ? "" : "s"}
                  </p>
                )}
              </div>

              <div className="overflow-auto flex-1 max-h-[55vh]">
                {loading && (
                  <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading…
                  </div>
                )}
                {!loading && tabPlans.length === 0 && (
                  <div className="p-6 text-sm text-muted-foreground">{tab === "sample" ? "Chưa có kế hoạch mẫu. Bấm ngôi sao ở một kế hoạch để đưa vào đây." : "No saved plans yet."}</div>
                )}
                {!loading && tabPlans.length > 0 && filteredPlans.length === 0 && (
                  <div className="p-6 text-sm text-muted-foreground">No plans match “{query}”.</div>
                )}

                {!loading && filteredPlans.length > 0 && (
                  <div className="divide-y divide-border">
                    {filteredPlans.map((p) => (
                      <div
                        key={p.id}
                        className="w-full px-5 py-3 hover:bg-muted transition flex items-center justify-between gap-3"
                      >
                        <button
                          onClick={() => void open_(p.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block font-semibold truncate">{p.name}</span>
                          <span className="block text-xs text-muted-foreground truncate">
                            {p.patient_name ? `${p.patient_name} · ` : ""}
                            {new Date(p.updated_at).toLocaleString()}
                          </span>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {sampleButton(p)}
                          <button
                            onClick={() => void rename(p)}
                            disabled={renamingId === p.id}
                            className="shrink-0 p-1.5 rounded-full text-primary hover:bg-primary/10 transition disabled:opacity-50"
                            title="Rename this plan"
                            aria-label={`Rename “${p.name}”`}
                          >
                            {renamingId === p.id ? <Loader2 size={14} className="animate-spin" /> : <Pencil size={14} />}
                          </button>
                          <button
                            onClick={() => void remove(p)}
                            disabled={deletingId === p.id}
                            className="shrink-0 p-1.5 rounded-full text-destructive hover:bg-destructive/10 transition disabled:opacity-50"
                            title="Delete this plan"
                          >
                            {deletingId === p.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Trash2 size={14} />
                            )}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <span className="text-sm text-muted-foreground flex items-center gap-1 min-w-[100px]">
          {autoSaving || saving ? (
            <>
              <Loader2 size={13} className="animate-spin" /> Saving…
            </>
          ) : saveError ? (
            <span className="flex items-center gap-1 text-destructive font-semibold" title={saveError}>
              <AlertTriangle size={13} /> Not saved to cloud — retrying
            </span>
          ) : dirty ? (
            !localOk ? (
              <span className="flex items-center gap-1 text-destructive font-semibold">
                <AlertTriangle size={13} /> Not backed up — press Save
              </span>
            ) : currentId ? (
              "Unsaved changes"
            ) : (
              "Backed up on this device"
            )
          ) : lastSavedAt ? (
            <>
              <Check size={13} className="text-accent" /> Saved{" "}
              {new Date(lastSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </>
          ) : null}
        </span>
      </div>

      {recover && (
        <div className="no-print print:hidden fixed bottom-5 left-5 z-50 max-w-sm rounded-xl bg-card border border-border shadow-2xl px-4 py-3 text-sm">
          <p className="font-semibold text-primary flex items-center gap-1.5">
            <RotateCcw size={14} /> Recover unsaved work?
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            A local backup from {new Date(recover.at).toLocaleString()} was found on this device.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              onClick={async () => {
                const d = recover;
                restore(d.data);
                let id = d.id;
                if (id) {
                  // Don't overwrite a cloud copy that is newer than this backup.
                  try {
                    const cloudAt = await getSavedPlanUpdatedAt(id);
                    if (cloudAt === null || cloudAt > d.at + 5000) id = null;
                  } catch {
                    id = null;
                  }
                }
                setCurrentId(id);
                setCurrentName(d.name || "");
                lastJsonRef.current = "";
                savedJsonRef.current = UNSAVED;
                pendingDeleteRef.current = d.session;
                setDirty(true);
                setRecover(null);
                if (d.id && !id) {
                  setStatus("Recovered. The saved copy in the cloud is newer, so press Save to keep this as a new plan.");
                  setTimeout(() => setStatus(""), 8000);
                }
              }}
              className="px-3 py-1 rounded-full bg-primary text-primary-foreground text-xs font-semibold"
            >
              Restore
            </button>
            <button
              onClick={() => {
                void deleteDraft(recover.session);
                setRecover(null);
              }}
              className="px-3 py-1 rounded-full border border-border text-xs font-semibold"
            >
              Discard
            </button>
          </div>
        </div>
      )}





      {status && (
        <div className="no-print print:hidden fixed bottom-5 right-5 z-50 rounded-lg bg-card border border-border shadow-xl px-4 py-2 text-sm">
          {status}
        </div>
      )}

      {/* Full-screen mode (via the expand button) still uses a dimmed overlay,
          since its whole point is scanning many patients at once. */}
      {open && expanded && (
        <div className="no-print print:hidden fixed inset-0 z-50 flex items-stretch justify-stretch bg-black/60 backdrop-blur-sm overflow-auto p-0">
          <div className="w-full h-full bg-card border border-border shadow-2xl flex flex-col rounded-none">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0">
              <div>
                <h2 className="font-bold text-primary">Saved treatment plans</h2>
                <p className="text-xs text-muted-foreground">
                  Everyone with this link can open these plans. Kept indefinitely.
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setExpanded(false)}
                  className="p-1.5 rounded-full hover:bg-muted"
                  title="Shrink"
                >
                  <Minimize2 size={16} />
                </button>
                <button
                  onClick={() => {
                    setOpen(false);
                    setExpanded(false);
                  }}
                  className="p-1.5 rounded-full hover:bg-muted"
                >
                  <X size={16} />
                </button>
              </div>
            </div>


            {tabs}

            <div className="px-5 py-3 border-b border-border shrink-0">
              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by patient or plan name…"
                  className="w-full rounded-full border border-border bg-background pl-9 pr-9 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                {query && (
                  <button
                    onClick={() => setQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-muted"
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {!loading && (
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {filteredPlans.length} of {tabPlans.length} plan{tabPlans.length === 1 ? "" : "s"}
                </p>
              )}
            </div>

            <div className="overflow-auto flex-1 max-h-none">
              {loading && (
                <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin" /> Loading…
                </div>
              )}
              {!loading && tabPlans.length === 0 && (
                <div className="p-6 text-sm text-muted-foreground">{tab === "sample" ? "Chưa có kế hoạch mẫu. Bấm ngôi sao ở một kế hoạch để đưa vào đây." : "No saved plans yet."}</div>
              )}
              {!loading && tabPlans.length > 0 && filteredPlans.length === 0 && (
                <div className="p-6 text-sm text-muted-foreground">
                  No plans match “{query}”.
                </div>
              )}

              {/* A grid so many patients are visible on screen at once, instead
                  of scrolling through them one row at a time. */}
              {!loading && filteredPlans.length > 0 && (
                <div className="p-5 grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {filteredPlans.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-border bg-background p-4 hover:border-primary/40 hover:shadow-md transition flex flex-col gap-2"
                    >
                      <div className="flex items-start gap-2">
                        <button
                          onClick={() => void open_(p.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block font-semibold truncate">{p.name}</span>
                          <span className="block text-xs text-muted-foreground truncate mt-0.5">
                            {p.patient_name || "—"}
                          </span>
                          <span className="block text-[11px] text-muted-foreground truncate mt-1">
                            {new Date(p.updated_at).toLocaleString()}
                          </span>
                        </button>
                      </div>
                      <div className="flex items-center justify-end gap-1 mt-1">
                        {sampleButton(p)}
                        <button
                          onClick={() => void rename(p)}
                          disabled={renamingId === p.id}
                          className="shrink-0 p-1.5 rounded-full text-primary hover:bg-primary/10 transition disabled:opacity-50"
                          title="Rename this plan"
                          aria-label={`Rename “${p.name}”`}
                        >
                          {renamingId === p.id ? <Loader2 size={14} className="animate-spin" /> : <Pencil size={14} />}
                        </button>
                          <button
                            onClick={() => void remove(p)}
                            disabled={deletingId === p.id}
                            className="shrink-0 p-1.5 rounded-full text-destructive hover:bg-destructive/10 transition disabled:opacity-50"
                            title="Delete this plan"
                          >
                            {deletingId === p.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Trash2 size={14} />
                            )}
                          </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
