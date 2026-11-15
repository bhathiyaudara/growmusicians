"use client";

import { useEffect, useId, useState } from "react";
import { Activity, ArrowDownToLine, ArrowLeft, ArrowRight, AudioLines, CalendarDays, Check, ChevronRight, ClipboardList, Clock3, Cloud, Headphones, ListChecks, Music2, Plus, RefreshCw, Repeat2, Settings2, Users, X } from "lucide-react";
import { DateTime } from "luxon";
import dynamic from "next/dynamic";
import { Button } from "./button";
import TrackPicker from "./track-picker";
import { accounts, applyRepostHistory, defaultEngagement, formatTime, isTimeZone, localTimeFormat, planSchedule, resolveScheduleStart, scheduleStartOptions, ZONE, type Action, type Timing, type Track } from "./scheduler";

const Calendar = dynamic(() => import("./schedule-calendar"), { ssr: false });
const steps = [
  { name: "Media", detail: "Add tracks", icon: Music2 },
  { name: "Accounts", detail: "Select channels", icon: Users },
  { name: "Settings", detail: "Timing and actions", icon: Settings2 },
  { name: "Review", detail: "Confirm schedule", icon: ListChecks },
];
const nav = [
  { name: "Create schedule", icon: Plus },
  { name: "Calendar", icon: CalendarDays },
  { name: "Action log", icon: ClipboardList },
  { name: "Accounts", icon: Users },
] as const;
type View = typeof nav[number]["name"];
const timeZoneKey = "gm-time-zone-v1";
const availableTimeZones = Intl.supportedValuesOf?.("timeZone") ?? [
  "Africa/Johannesburg", "America/Chicago", "America/Los_Angeles", "America/New_York", "America/Sao_Paulo",
  "Asia/Colombo", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/Berlin", "Europe/London",
];
const defaults = { start: "", accountGap: 60, trackGap: 60, removeAfter: 0 };

function currentStart(zone: string) {
  const now = DateTime.now().setZone(zone);
  return { timeZone: zone, start: now.toFormat(localTimeFormat), startOffset: now.offset };
}

function getSaved<T,>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; }
  catch { return fallback; }
}

async function workspaceRequest<T>(body?: object): Promise<T> {
  const response = await fetch("/api/workspace", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not complete the request.");
  return result;
}

export default function Dashboard({ live = false }: { live?: boolean }) {
  const [view, setView] = useState<View>("Create schedule");
  const [step, setStep] = useState(0);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [targetNames, setTargetNames] = useState<string[]>([]);
  const [timing, setTiming] = useState<Timing>(defaults);
  const [actions, setActions] = useState<Action[]>([]);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connectedAccounts, setConnectedAccounts] = useState<typeof accounts>([]);
  const available = live ? connectedAccounts : accounts;

  async function refreshWorkspace() {
    const result = await workspaceRequest<{ accounts: typeof accounts; actions: Action[] }>();
    setConnectedAccounts(result.accounts.map((account) => ({ ...account, initials: account.name.slice(0, 2).toUpperCase(), color: "violet" })));
    setActions(result.actions);
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await operation(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Request failed."); }
    finally { setBusy(false); }
  }
  const targets = available.filter(({ id, name }) => targetNames.includes(id ?? name));
  const engagement = timing.engagement ?? defaultEngagement;
  const timeZone = timing.timeZone ?? ZONE;
  const startOptions = step === 2 ? scheduleStartOptions(timing.start, timeZone) : [];
  const start = resolveScheduleStart(timing);
  const draftActions = planSchedule(tracks, targets, timing);
  const preview = engagement.removeDuplicates
    ? applyRepostHistory(draftActions, actions.filter(({ kind, status, accountId, trackUrn }) => kind === "Repost" && status === "Completed" && accountId && trackUrn))
    : draftActions;

  function updateEngagement(update: Partial<NonNullable<Timing["engagement"]>>) {
    setTiming((current) => ({ ...current, engagement: { ...defaultEngagement, ...current.engagement, ...update } }));
  }

  useEffect(() => {
    if (live) {
      const oauth = new URLSearchParams(window.location.search).get("oauth");
      if (oauth) {
        setView("Accounts");
        window.history.replaceState(null, "", "/");
      }
      void refreshWorkspace().then(() => {
        if (oauth) setMessage(oauth === "connected" ? "SoundCloud account connected." : "Could not connect the SoundCloud account.");
      }).catch(() => setMessage("Could not load the workspace."));
    } else {
      setActions(getSaved("gm-actions-v1", []));
    }
    const savedZone = getSaved<string | null>(timeZoneKey, null);
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timeZone = isTimeZone(savedZone) ? savedZone : isTimeZone(browserZone) ? browserZone : ZONE;
    setTiming((current) => ({ ...current, ...currentStart(timeZone) }));
    setReady(true);
  }, [live]);

  useEffect(() => {
    if (ready && !live) localStorage.setItem("gm-actions-v1", JSON.stringify(actions));
  }, [actions, ready, live]);

  function changeTimeZone(zone: string) {
    if (!isTimeZone(zone)) return;
    setTiming((current) => {
      const converted = resolveScheduleStart(current)?.setZone(zone);
      return { ...current, timeZone: zone, start: converted?.toFormat(localTimeFormat) ?? current.start, startOffset: converted?.offset };
    });
    try { localStorage.setItem(timeZoneKey, JSON.stringify(zone)); }
    catch { /* The selection still applies for this session. */ }
  }

  async function next() {
    if (step === 0 && tracks.length === 0) return setMessage("Add at least one track to continue.");
    if (step === 1 && targets.length === 0) return setMessage("Choose at least one account to continue.");
    if (step === 1 && (!start || start.toMillis() <= Date.now())) {
      setTiming((current) => ({ ...current, ...currentStart(timeZone) }));
    }
    if (step === 2) {
      if (![engagement.repost, engagement.like, engagement.comment, engagement.follow].some(Boolean)) return setMessage("Select at least one action.");
      if (engagement.comment && targets.some(({ id, name }) => !engagement.sharedComment.trim() && !engagement.accountComments[id ?? name]?.trim())) {
        return setMessage("Enter a shared comment or fill in a comment for each selected account.");
      }
      if (live && engagement.follow && tracks.some(({ artistUrn }) => !artistUrn)) return setMessage("Re-import tracks with a missing uploader before scheduling follows.");
      if (!start) return setMessage("Choose a start time that exists in the selected time zone.");
      if (!preview.length || start.toMillis() < Date.now() - 15 * 60_000) return setMessage("Choose the current time or a future start time and valid spacing.");
    }
    if (step < 3) {
      setStep(step + 1);
      setMessage("");
      return;
    }
    if (!preview.length || !start || start.toMillis() < Date.now() - 15 * 60_000) return setMessage("Choose the current time or a future start time in Settings.");
    if (live) {
      await run(async () => {
        const result = await workspaceRequest<{ count: number; skipped: number }>({ op: "schedule", accounts: targets.map(({ id }) => id), tracks, timing: { ...timing, engagement } });
        if (!result.count && !result.skipped) throw new Error("These actions are already in your schedule.");
        await refreshWorkspace();
        finishSchedule(result.count, result.skipped);
      });
      return;
    }
    const batchId = crypto.randomUUID();
    const pending = new Set(actions.filter((action) => action.status === "Planned").map(actionKey));
    const added = preview.filter((action) => !pending.has(actionKey(action)));
    if (!added.length) return setMessage("These actions are already in your schedule.");
    setActions((current) => [...added.map((action) => ({ ...action, id: `${batchId}-${action.id}` })), ...current]);
    const skipped = added.filter(({ status }) => status === "Skipped").length;
    finishSchedule(added.length - skipped, skipped);
  }

  function finishSchedule(count: number, skipped: number) {
    setView("Action log");
    setStep(0);
    setTracks([]);
    setTargetNames([]);
    setTiming((current) => ({ ...current, ...currentStart(current.timeZone ?? ZONE), engagement: { ...defaultEngagement, ...current.engagement, sharedComment: "", accountComments: {} } }));
    setMessage(`${count} planned actions saved.${live && count ? " Due actions run automatically." : ""}${skipped ? ` ${skipped} previous reposts skipped.` : ""}`);
  }

  function actionKey(action: Action) {
    return JSON.stringify([action.url, action.account, action.kind, action.at]);
  }

  function exportCsv() {
    const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : "") + value.replaceAll('"', '""') + '"';
    const rows = [["Track / artist", "Account", "Action", "Scheduled UTC", "Executed UTC", "Status", "Detail", "Comment", "Scheduled local", "Executed local", "Time zone"], ...actions.map(({ track, account, kind, at, status, executedAt, error, comment }) => [track, account, kind, at, executedAt ?? "", status, error ?? "", comment ?? "", formatTime(at, timeZone), executedAt ? formatTime(executedAt, timeZone) : "", timeZone])];
    const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "growmusicians-schedule.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function cancel(action: Action) {
    if (live) {
      await run(async () => {
        await workspaceRequest({ op: "cancel", id: action.id });
        await refreshWorkspace();
      });
      return;
    }
    const relatedId = action.kind === "Repost" ? action.id.replace(/repost$/, "unrepost") : "";
    setActions((current) => current.map((item) => [action.id, relatedId].includes(item.id) ? { ...item, status: "Cancelled" } : item));
  }

  async function manageAccount(op: "refresh" | "disconnect", id?: string) {
    if (!id || (op === "disconnect" && !window.confirm("Disconnect this account and cancel its pending actions?"))) return;
    await run(async () => {
      await workspaceRequest({ op, id });
      if (op === "disconnect") setTargetNames((current) => current.filter((value) => value !== id));
      await refreshWorkspace();
      setMessage(op === "refresh" ? "Account data synced." : "Account disconnected.");
    });
  }

  async function syncAllAccounts() {
    if (!live) {
      setMessage("Sample accounts synced.");
      return;
    }
    await run(async () => {
      const result = await workspaceRequest<{ synced: number }>({ op: "sync-accounts" });
      await refreshWorkspace();
      setMessage(`Synced ${result.synced} connected ${result.synced === 1 ? "account" : "accounts"}.`);
    });
  }

  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><AudioLines size={22} /></div><span>grow<span>musicians</span><small>STUDIO</small></span></div>
      <div className="nav-label">WORKSPACE</div>
      <nav aria-label="Workspace">{nav.map(({ name, icon: Icon }) => <button type="button" key={name} className={name === view ? "nav-item active" : "nav-item"} aria-current={name === view ? "page" : undefined} onClick={() => { setView(name); setMessage(""); if (live) void run(refreshWorkspace); }}><Icon size={17} /> <span>{name}</span>{name === view && <ChevronRight size={14} className="nav-arrow" />}</button>)}</nav>
      <div className="sidebar-bottom"><span className="profile"><Headphones size={17} /></span><div>Personal workspace<small>SoundCloud scheduler</small></div></div>
    </aside>

    <div className="main">
      <header className="topbar"><span>Workspace <ChevronRight size={14} /> <strong>{view}</strong></span>{live ? <a href="/api/auth/signout" className="mode button">Sign out</a> : <span className="mode"><i /> Preview mode</span>}</header>
      <main className="content">
        <div className="heading"><div><h1>{view === "Create schedule" ? "Create a schedule" : view}</h1><p>{view === "Create schedule" ? "Schedule SoundCloud actions across your accounts." : { Calendar: `See planned actions in ${timeZone}.`, "Action log": live ? "Review and export planned actions and outcomes." : "Review and export plans saved in this browser.", Accounts: live ? "Connect and refresh your SoundCloud channels." : "Sample accounts for previewing the scheduling workflow." }[view]}</p></div><div className="platform"><Cloud size={17} /> SoundCloud</div></div>

        {view === "Create schedule" && <>
          <ol className="stepper">{steps.map(({ name, detail, icon: Icon }, index) => <li key={name}><button type="button" className={index === step ? "current" : ""} disabled={index > step} aria-current={index === step ? "step" : undefined} onClick={() => { setStep(index); setMessage(""); }}><span className="step-icon">{index < step ? <Check size={18} /> : <Icon size={18} />}</span><span><strong>{name}</strong><small>{detail}</small></span></button></li>)}</ol>
          <div className="schedule-layout"><section className="panel wizard">
            <div className="panel-body">
              {step === 0 && <>
                <h2>Add your media</h2><p>Find tracks on SoundCloud or paste one link per line.</p>
                <TrackPicker live={live} tracks={tracks} onChange={(nextTracks) => { setTracks(nextTracks); setMessage(""); }} />
              </>}
              {step === 1 && <>
                <h2>Select accounts</h2><p>{live ? "Choose the connected channels to include in this plan." : "Choose the sample channels to include in this plan."}</p>
                <div className="account-list">{available.map((account) => <label key={account.id ?? account.name} className="account-row"><span className={`avatar ${account.color}`}>{account.avatar?.startsWith("https://") ? <img src={account.avatar} alt="" width={37} height={37} /> : account.initials}</span><span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers</small></span><input type="checkbox" checked={targetNames.includes(account.id ?? account.name)} onChange={(event) => setTargetNames((current) => event.target.checked ? [...current, account.id ?? account.name] : current.filter((name) => name !== (account.id ?? account.name)))} /></label>)}</div>
              </>}
              {step === 2 && <>
                <h2>Schedule settings</h2><p>Set a start time, time zone, and actions.</p>
                <div className="form-grid">
                  <div className="start-time-field"><div className="label-row"><label htmlFor="schedule-start-time">Start time</label><button type="button" className="text-button" onClick={() => setTiming((current) => ({ ...current, ...currentStart(timeZone) }))}>Use current time</button></div><input id="schedule-start-time" type="datetime-local" value={timing.start} onChange={(event) => setTiming({ ...timing, start: event.target.value, startOffset: undefined })} /></div>
                  <TimeZoneSelect value={timeZone} onChange={changeTimeZone} />
                  {startOptions.length > 1 && <div className="offset-choice time-zone-select"><label htmlFor="schedule-start-offset">Clock time occurs twice on this date</label><select id="schedule-start-offset" value={start?.offset ?? startOptions[0].offset} onChange={(event) => setTiming({ ...timing, startOffset: Number(event.target.value) })}>
                    {startOptions.map((option, index) => <option key={option.offset} value={option.offset}>{index === 0 ? "First occurrence" : "Second occurrence"} · UTC{option.toFormat("ZZ")}</option>)}
                  </select></div>}
                  <label>Minutes between accounts<input type="number" min={1} max={10080} value={timing.accountGap} onChange={(event) => setTiming({ ...timing, accountGap: Math.max(1, event.target.valueAsNumber || 1) })} /></label>
                  <label>Minutes between track batches<input type="number" min={1} max={10080} value={timing.trackGap} onChange={(event) => setTiming({ ...timing, trackGap: Math.max(1, event.target.valueAsNumber || 1) })} /></label>
                  <label>Auto-unrepost<select disabled={!engagement.repost} value={timing.removeAfter} onChange={(event) => setTiming({ ...timing, removeAfter: Number(event.target.value) })}><option value={0}>Never</option><option value={12}>After 12 hours</option><option value={24}>After 24 hours</option><option value={48}>After 48 hours</option><option value={168}>After 7 days</option></select></label>
                </div>
                <fieldset className="action-options">
                  <legend>Actions</legend>
                  <div className="option-items">
                    <label><input type="checkbox" checked={engagement.repost} onChange={(event) => updateEngagement({ repost: event.target.checked })} /> Repost</label>
                    <label><input type="checkbox" checked={engagement.like} onChange={(event) => updateEngagement({ like: event.target.checked })} /> Like tracks</label>
                    <label><input type="checkbox" checked={engagement.comment} onChange={(event) => updateEngagement({ comment: event.target.checked })} /> Comment</label>
                    <label><input type="checkbox" checked={engagement.follow} onChange={(event) => updateEngagement({ follow: event.target.checked })} /> Follow track uploaders</label>
                  </div>
                  {engagement.comment && <div className="comment-options">
                    <label>Shared comment<textarea rows={2} maxLength={1000} value={engagement.sharedComment} onChange={(event) => updateEngagement({ sharedComment: event.target.value })} /></label>
                    <details><summary>Override the comment per account</summary>
                      {targets.map(({ id, name }) => <label key={id ?? name}>Comment for {name}<textarea maxLength={1000} rows={2} value={engagement.accountComments[id ?? name] ?? ""} onChange={(event) => updateEngagement({ accountComments: { ...engagement.accountComments, [id ?? name]: event.target.value } })} /></label>)}
                    </details>
                  </div>}
                  <label className="dedupe-option"><input type="checkbox" disabled={!engagement.repost} checked={engagement.removeDuplicates} aria-describedby="duplicate-help" onChange={(event) => updateEngagement({ removeDuplicates: event.target.checked })} /> Remove duplicates</label>
                  <small id="duplicate-help">Skip a repost if this account already reposted the track in a previous schedule, even if it was later removed.</small>
                </fieldset>
              </>}
              {step === 3 && <><h2>Review your schedule</h2><p>Review the account, target, action, time, and exact comment before saving.</p><ActionTable actions={preview} timeZone={timeZone} /></>}
              {message && <p className="feedback" role="status">{message}</p>}
            </div>
            <footer className="wizard-footer">{step > 0 ? <Button className="secondary" onClick={() => { setStep(step - 1); setMessage(""); }}><ArrowLeft size={16} /> Back</Button> : <span>Step 1 of 4</span>}<Button className="primary" disabled={busy} onClick={next}>{step === 3 ? "Save schedule" : `Continue to ${steps[step + 1].name.toLowerCase()}`} {step === 3 ? <Check size={16} /> : <ArrowRight size={16} />}</Button></footer>
          </section>
          <aside className="panel overview"><div className="overview-title"><span className="overview-icon"><Activity size={17} /></span><div><h2>Schedule overview</h2><small>Updates as you build</small></div></div>
            <dl><div><dt><Music2 size={16} /> Tracks</dt><dd>{tracks.length}</dd></div><div><dt><Users size={16} /> Accounts</dt><dd>{targets.length}</dd></div><div><dt><Repeat2 size={16} /> Planned actions</dt><dd>{preview.filter(({ status }) => status === "Planned").length}</dd></div></dl>
            <div className="timezone"><Clock3 size={16} /><div><strong>Schedule time zone</strong><small>{timeZone.replaceAll("_", " ")}{start ? ` · UTC${start.toFormat("ZZ")}` : ""}</small></div></div>
          </aside></div>
        </>}

        {view === "Calendar" && <section className="panel standalone"><div className="calendar-zone"><TimeZoneSelect value={timeZone} onChange={changeTimeZone} /></div><Calendar actions={actions} timeZone={timeZone} /></section>}
        {view === "Action log" && <section className="panel standalone"><div className="section-title"><h2>Schedule proof</h2><div className="log-controls"><TimeZoneSelect value={timeZone} onChange={changeTimeZone} /><Button className="secondary" disabled={!actions.length} onClick={exportCsv}><ArrowDownToLine size={16} /> Export CSV</Button></div></div>
          {message && <p className="feedback" role="status">{message}</p>}
          <ActionTable actions={actions} timeZone={timeZone} onCancel={cancel} busy={busy} />
        </section>}
        {view === "Accounts" && <section className="panel standalone"><div className="section-title"><h2>{live ? "Connected accounts" : "Preview accounts"}</h2><div className="account-controls"><Button className="secondary" disabled={busy || !available.length} onClick={syncAllAccounts}><RefreshCw size={15} /> Sync accounts</Button>{live && <a className="button primary" href="/auth/soundcloud/connect"><Plus size={16} /> Connect SoundCloud</a>}</div></div>{message && <p className="feedback" role="status">{message}</p>}{!available.length && <p>Connect an account to import tracks and schedule reposts.</p>}<div className="account-list">{available.map((account) => <div key={account.id ?? account.name} className="account-row"><span className={`avatar ${account.color}`}>{account.avatar?.startsWith("https://") ? <img src={account.avatar} alt="" width={37} height={37} /> : account.initials}</span><span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers · Active</small></span>{live ? <div className="account-controls"><Button className="secondary" disabled={busy} onClick={() => manageAccount("refresh", account.id)}><RefreshCw size={14} /> Sync</Button><Button className="secondary" disabled={busy} onClick={() => manageAccount("disconnect", account.id)}>Disconnect</Button></div> : <span className="pill">Sample</span>}</div>)}</div></section>}
        <div className="footer-note"><AudioLines size={15} /> Growmusicians Studio</div>
      </main>
    </div>
  </div>;
}

function TimeZoneSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
  const zones = [...new Set([value, ZONE, ...availableTimeZones])].filter((zone) => zone !== "UTC").sort();
  return <div className="time-zone-select"><label htmlFor={id}>Time zone</label>
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      {["UTC", ...zones].map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </select>
  </div>;
}

function ActionTable({ actions, timeZone, onCancel, busy }: { actions: Action[]; timeZone: string; onCancel?: (action: Action) => void; busy?: boolean }) {
  if (!actions.length) return <div className="empty compact"><CalendarDays size={22} /><strong>No actions on this schedule yet</strong></div>;
  return <div className="table-scroll"><table><thead><tr><th>Track / artist</th><th>Account</th><th>Action</th><th>Scheduled time</th><th>Status</th>{onCancel && <th><span className="sr-only">Controls</span></th>}</tr></thead>
    <tbody>{actions.map((action) => <tr key={action.id}><td>{action.url.startsWith("https://") ? <a className="track-link" href={action.url} target="_blank" rel="noopener noreferrer">{action.track}</a> : action.track}</td><td>{action.account}</td><td>{action.kind}{action.comment && <small className="outcome action-comment">{action.comment}</small>}</td><td>{formatTime(action.at, timeZone)}</td><td><span className="pill">{action.status}</span>{action.error && <small className="outcome">{action.error}</small>}{action.executedAt && <small className="outcome">{formatTime(action.executedAt, timeZone)}</small>}</td>{onCancel && <td>{action.status === "Planned" && <Button className="text-button" disabled={busy} onClick={() => onCancel(action)}>Cancel</Button>}</td>}</tr>)}</tbody></table></div>;
}
