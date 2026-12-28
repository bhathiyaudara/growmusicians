"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, ArrowLeft, BarChart3, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "./button";
import { Avatar, Pager, usePaged } from "./lists";
import { formatTime, type Account, type Action } from "./scheduler";

type Props = {
  actions: Action[];
  accounts: Account[];
  timeZone: string;
  onCancel: (action: Action) => void;
  onRetry: (action: Action) => void;
  onRefresh?: () => void;
  busy?: boolean;
};

export type Campaign = {
  key: string;
  title: string;
  url: string;
  items: Action[];
  firstAt: string;
  lastAt: string;
  done: number;
  total: number;
  failed: number;
  skipped: number;
  running: boolean;
};

export const campaignKey = (action: Action) => action.trackUrn || action.url;

export function groupCampaigns(actions: Action[]): Campaign[] {
  const groups = new Map<string, Action[]>();
  for (const action of actions) {
    const key = campaignKey(action);
    const existing = groups.get(key);
    if (existing) existing.push(action);
    else groups.set(key, [action]);
  }
  return [...groups].map(([key, list]) => {
    const items = list.sort((a, b) => a.at.localeCompare(b.at));
    const main = items.find((item) => item.kind !== "Follow") ?? items[0];
    const count = (status: Action["status"]) => items.filter((item) => item.status === status).length;
    return {
      key,
      title: main.track,
      url: main.url,
      items,
      firstAt: items[0].at,
      lastAt: items[items.length - 1].at,
      done: count("Completed"),
      total: items.length - count("Cancelled"),
      failed: count("Failed"),
      skipped: count("Skipped"),
      running: items.some((item) => item.status === "Planned" || item.status === "Running"),
    };
  }).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

const percent = ({ done, total }: { done: number; total: number }) => (total ? Math.round((done / total) * 100) : 0);

function tally(items: Action[], kind: Action["kind"]) {
  const list = items.filter((item) => item.kind === kind && item.status !== "Cancelled");
  return { done: list.filter((item) => item.status === "Completed").length, total: list.length };
}

const rowKinds = [["Repost", "Reposts"], ["Like", "Likes"], ["Comment", "Comments"], ["Follow", "Follows"]] as const;

function Progress({ campaign, breakdown = false }: { campaign: Campaign; breakdown?: boolean }) {
  const pct = percent(campaign);
  return <span>
    <span className="campaign-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ display: "block" }}>
      <span className="campaign-progress-fill" style={{ width: `${pct}%`, display: "block" }} />
    </span>
    {breakdown
      ? <span className="row-counts">
          {rowKinds.map(([kind, label]) => {
            const { done, total } = tally(campaign.items, kind);
            return <small key={kind}>{label} <b>{total ? `${done}/${total}` : "–"}</b></small>;
          })}
        </span>
      : <small>{campaign.done} of {campaign.total} done ({pct}%)</small>}
  </span>;
}

function exportCsv(items: Action[], timeZone: string) {
  const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : "") + value.replaceAll('"', '""') + '"';
  const rows = [
    ["Track / artist", "Account", "Action", "Scheduled UTC", "Executed UTC", "Status", "Detail", "Comment", "Scheduled local", "Executed local", "Time zone"],
    ...items.map(({ track, account, kind, at, status, executedAt, error, comment }) => [
      track, account, kind, at, executedAt ?? "", status, error ?? "", comment ?? "",
      formatTime(at, timeZone), executedAt ? formatTime(executedAt, timeZone) : "", timeZone,
    ]),
  ];
  const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "growmusicians-campaign.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Campaigns({ actions, accounts, timeZone, onCancel, onRetry, onRefresh, busy = false }: Props) {
  const [tab, setTab] = useState<"running" | "completed">("running");
  const [search, setSearch] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const campaigns = useMemo(() => groupCampaigns(actions), [actions]);
  const running = campaigns.filter((campaign) => campaign.running);
  const completed = campaigns.filter((campaign) => !campaign.running);
  const query = search.trim().toLowerCase();
  const list = (tab === "running" ? running : completed).filter((campaign) => !query || `${campaign.title} ${campaign.url}`.toLowerCase().includes(query));
  const paged = usePaged(list);
  const open = campaigns.find((campaign) => campaign.key === openKey);

  // The browser Back button closes an open campaign.
  useEffect(() => {
    const onPop = () => setOpenKey(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function show(key: string) {
    window.history.pushState(null, "", "/campaigns");
    setOpenKey(key);
    window.scrollTo(0, 0);
  }

  if (open) return <Detail campaign={open} accounts={accounts} timeZone={timeZone} onCancel={onCancel} onRetry={onRetry} onRefresh={onRefresh} busy={busy} onBack={() => setOpenKey(null)} />;

  return <section className="panel standalone">
    <div className="section-title" style={{ flexWrap: "wrap" }}>
      <div className="chips" style={{ marginTop: 0 }} role="tablist">
        {([["running", `Running (${running.length})`], ["completed", `Completed (${completed.length})`]] as const).map(([value, label]) =>
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "chip active" : "chip"} onClick={() => { setTab(value); paged.setPage(1); }}>{label}</button>)}
      </div>
      {onRefresh && <Button className="secondary" disabled={busy} onClick={onRefresh}><RefreshCw size={15} /> Refresh</Button>}
    </div>
    <input type="search" className="list-search" placeholder="Search by song or artist" aria-label="Search campaigns" value={search} onChange={(event) => { setSearch(event.target.value); paged.setPage(1); }} />
    <div className="account-list">
      {paged.items.map((campaign) => <button key={campaign.key} type="button" className="campaign-row" onClick={() => show(campaign.key)}>
        <span style={{ minWidth: 0 }}><strong>{campaign.title}</strong><small>{campaign.running ? "Ends" : "Ended"} {formatTime(campaign.lastAt, timeZone)}</small></span>
        <Progress campaign={campaign} breakdown />
        <span className={campaign.failed ? "pill admin-pill-warn" : campaign.running ? "pill" : "pill admin-pill-accent"}>{campaign.failed ? `${campaign.failed} failed` : campaign.running ? "Running" : "Completed"}</span>
      </button>)}
      {!list.length && <div className="empty compact"><BarChart3 size={22} /><strong>{query ? "No campaign matches your search" : `No ${tab} campaigns`}</strong></div>}
    </div>
    <Pager {...paged} />
  </section>;
}

const kinds = ["Repost", "Like", "Comment", "Follow", "Unrepost"] as const;

function Detail({ campaign, accounts, timeZone, onCancel, onRetry, onRefresh, busy, onBack }: Omit<Props, "actions"> & { campaign: Campaign; onBack: () => void }) {
  const [search, setSearch] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const directory = useMemo(() => new Map(accounts.map((account) => [account.id ?? account.name, account])), [accounts]);
  const isProblem = (item: Action) => item.status === "Failed" || item.status === "Skipped";

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; items: Action[] }>();
    for (const item of campaign.items) {
      const key = item.accountId ?? item.account;
      const group = map.get(key) ?? { key, name: item.account, items: [] };
      group.items.push(item);
      map.set(key, group);
    }
    return [...map.values()];
  }, [campaign]);
  const query = search.trim().toLowerCase();
  const visible = groups
    .filter((group) => (!query || group.name.toLowerCase().includes(query)) && (!problemsOnly || group.items.some(isProblem)))
    // Accounts with failures first.
    .sort((a, b) => Number(b.items.some((item) => item.status === "Failed")) - Number(a.items.some((item) => item.status === "Failed")));
  const paged = usePaged(visible);

  return <div className="campaign-stack">
    <div><Button className="secondary" onClick={onBack}><ArrowLeft size={16} /> All campaigns</Button></div>
    <section className="panel standalone campaign-card">
      <div className="campaign-top">
        <div className="campaign-title-block">
          <h3>{campaign.title}</h3>
          <small>{formatTime(campaign.firstAt, timeZone)} → {formatTime(campaign.lastAt, timeZone)}</small>
          {campaign.url.startsWith("https://") && <a className="track-link" href={campaign.url} target="_blank" rel="noopener noreferrer">Open song <ExternalLink size={14} className="campaign-ext-icon" /></a>}
        </div>
        <div className="account-controls">
          {onRefresh && <Button className="secondary" disabled={busy} onClick={onRefresh}><RefreshCw size={15} /> Refresh</Button>}
          <Button className="secondary" onClick={() => exportCsv(campaign.items, timeZone)}><ArrowDownToLine size={15} /> Export CSV</Button>
        </div>
      </div>
      <Progress campaign={campaign} />
      <div className="admin-stats">
        {kinds.map((kind) => {
          const { done, total } = tally(campaign.items, kind);
          if (!total) return null;
          return <div key={kind} className="admin-quota-item"><span>{kind}s done</span><strong>{done} / {total}</strong></div>;
        })}
      </div>
      {(campaign.failed > 0 || campaign.skipped > 0) && <p className="warning">{campaign.failed} failed, {campaign.skipped} skipped.{" "}
        <button type="button" className="text-button" onClick={() => { setProblemsOnly(!problemsOnly); paged.setPage(1); }}>{problemsOnly ? "Show all accounts" : "Show only these"}</button></p>}
    </section>

    <section className="panel standalone">
      <h2>Accounts ({groups.length})</h2>
      <input type="search" className="list-search" placeholder="Search accounts by name" aria-label="Search accounts in this campaign" value={search} onChange={(event) => { setSearch(event.target.value); paged.setPage(1); }} />
      <div className="account-list">
        {paged.items.map((group) => <div key={group.key} className="campaign-account-card">
          <div className="campaign-account-head">
            <div className="admin-channel-cell"><Avatar account={directory.get(group.key)} name={group.name} /><strong>{group.name}</strong></div>
            <span className="pill">{group.items.filter((item) => item.status === "Completed").length} / {group.items.length} done</span>
          </div>
          <div className="table-scroll" style={{ marginTop: 0 }}><table><tbody>
            {group.items.map((item) => <tr key={item.id}>
              <td style={{ width: "22%" }}>{item.kind}{item.comment && <small className="outcome action-comment">{item.comment}</small>}</td>
              <td>{item.executedAt ? `Done ${formatTime(item.executedAt, timeZone)}` : formatTime(item.at, timeZone)}{item.error && <small className="campaign-chip-error" style={{ display: "block" }}>{item.error}</small>}</td>
              <td style={{ width: "18%" }}><span className={`pill ${item.status === "Completed" ? "admin-pill-accent" : item.status === "Failed" ? "admin-pill-warn" : ""}`}>{item.status}</span></td>
              <td style={{ width: "10%" }}>{item.status === "Planned" && <Button className="text-button" disabled={busy} onClick={() => onCancel(item)}>Cancel</Button>}{item.status === "Failed" && <Button className="secondary" disabled={busy} onClick={() => onRetry(item)}><RefreshCw size={14} /> Retry</Button>}</td>
            </tr>)}
          </tbody></table></div>
        </div>)}
        {!visible.length && <p>No account matches.</p>}
      </div>
      <Pager {...paged} />
    </section>
  </div>;
}
