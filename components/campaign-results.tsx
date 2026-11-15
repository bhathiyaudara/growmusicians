"use client";

import { useMemo, useState } from "react";
import { ArrowDownToLine, BarChart3, CheckCircle2, Clock3, ExternalLink, RefreshCw, Search } from "lucide-react";
import { Button } from "./button";
import { formatTime, type Account, type Action } from "./scheduler";

type CampaignStatusFilter = "all" | "completed" | "in_progress" | "planned" | "issues";
type CampaignSort = "newest" | "oldest" | "most_completed" | "title";
type DetailTab = "accounts" | "actions";

type Props = {
  actions: Action[];
  accounts: Account[];
  timeZone: string;
  onChangeTimeZone: (zone: string) => void;
  availableTimeZones: string[];
  onCancel: (action: Action) => void;
  onRefresh?: () => void;
  busy?: boolean;
};

const actionOrder: Record<Action["kind"], number> = {
  Repost: 0,
  Like: 1,
  Comment: 2,
  Follow: 3,
  Unrepost: 4,
};

type CampaignStatus = "Completed" | "In progress" | "Planned" | "Issues";

function deriveCampaignStatus(items: Action[]): CampaignStatus {
  const completed = items.filter((item) => item.status === "Completed").length;
  const active = items.filter((item) => item.status === "Planned" || item.status === "Running").length;
  const failed = items.filter((item) => item.status === "Failed").length;
  const nonCancelled = items.filter((item) => item.status !== "Cancelled").length;

  if (failed > 0) return "Issues";
  if (completed > 0 && active === 0 && completed === nonCancelled) return "Completed";
  if (completed > 0 && active > 0) return "In progress";
  if (active > 0) return "Planned";
  if (completed > 0) return "Completed";
  return "Issues";
}

function campaignStatusMatch(status: CampaignStatus, filter: CampaignStatusFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "completed": return status === "Completed";
    case "in_progress": return status === "In progress";
    case "planned": return status === "Planned";
    case "issues": return status === "Issues";
  }
}

function statusTone(status: Action["status"]): string {
  switch (status) {
    case "Completed": return "completed";
    case "Planned":
    case "Running": return "planned";
    case "Failed": return "failed";
    case "Skipped": return "skipped";
    case "Cancelled": return "cancelled";
  }
}

function inferArtist(trackUrl: string, items: Action[]): string {
  const follow = items.find((item) => item.kind === "Follow");
  if (follow?.track) return follow.track;
  try {
    return new URL(trackUrl).pathname.split("/").filter(Boolean)[0] ?? "";
  } catch {
    return "";
  }
}

export default function CampaignResults({
  actions,
  accounts,
  timeZone,
  onChangeTimeZone,
  availableTimeZones,
  onCancel,
  onRefresh,
  busy = false,
}: Props) {
  const [search, setSearch] = useState("");
  const [campaignStatus, setCampaignStatus] = useState<CampaignStatusFilter>("all");
  const [actionStatus, setActionStatus] = useState<"all" | Action["status"]>("all");
  const [actionKind, setActionKind] = useState<"all" | Action["kind"]>("all");
  const [accountFilter, setAccountFilter] = useState("all");
  const [sortBy, setSortBy] = useState<CampaignSort>("newest");
  const [defaultDetailTab, setDefaultDetailTab] = useState<DetailTab>("accounts");
  const [cardTabs, setCardTabs] = useState<Record<string, DetailTab>>({});

  const accountDirectory = useMemo(() => {
    const map = new Map<string, Account>();
    for (const acc of accounts) {
      if (acc.id) map.set(acc.id, acc);
      map.set(acc.name, acc);
    }
    return map;
  }, [accounts]);

  const accountFilterOptions = useMemo(() => {
    const entries = new Map<string, string>();
    for (const acc of accounts) {
      entries.set(acc.id ?? acc.name, acc.name);
    }
    for (const action of actions) {
      const key = action.accountId ?? action.account;
      if (!entries.has(key)) entries.set(key, action.account);
    }
    return [...entries.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [accounts, actions]);

  const groupedCampaigns = useMemo(() => {
    const groups = new Map<string, Action[]>();
    for (const action of actions) {
      const key = action.trackUrn || action.url;
      const existing = groups.get(key);
      if (existing) existing.push(action);
      else groups.set(key, [action]);
    }

    return [...groups.entries()].map(([key, items]) => {
      const sorted = [...items].sort((a, b) => a.at.localeCompare(b.at));
      const representative = sorted.find((item) => item.kind !== "Follow") ?? sorted[0];
      const title = representative?.track ?? key;
      const trackUrl = representative?.url ?? "";
      const artist = inferArtist(trackUrl, sorted);
      const overallStatus = deriveCampaignStatus(sorted);
      const firstAt = sorted[0]?.at ?? "";
      const lastAt = sorted[sorted.length - 1]?.at ?? "";
      return { key, items: sorted, title, trackUrl, artist, overallStatus, firstAt, lastAt };
    });
  }, [actions]);

  const filteredCampaigns = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = groupedCampaigns.flatMap((campaign) => {
      if (!campaignStatusMatch(campaign.overallStatus, campaignStatus)) return [];

      const trackMatchesSearch = !query || [campaign.title, campaign.artist, campaign.trackUrl].some((value) =>
        value.toLowerCase().includes(query),
      );

      const filteredItems = campaign.items.filter((item) => {
        if (actionKind !== "all" && item.kind !== actionKind) return false;
        if (actionStatus !== "all" && item.status !== actionStatus) return false;
        if (accountFilter !== "all" && (item.accountId ?? item.account) !== accountFilter && item.account !== accountFilter) {
          return false;
        }
        if (query && !trackMatchesSearch) {
          const haystack = [item.track, item.account, item.kind, item.comment ?? "", item.error ?? "", item.status]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      });

      if (!filteredItems.length) return [];

      const byKind = {
        Repost: { total: 0, completed: 0 },
        Like: { total: 0, completed: 0 },
        Comment: { total: 0, completed: 0 },
        Follow: { total: 0, completed: 0 },
        Unrepost: { total: 0, completed: 0 },
      };
      const byStatus = {
        Completed: 0,
        Planned: 0,
        Running: 0,
        Skipped: 0,
        Failed: 0,
        Cancelled: 0,
      };
      const byAccountMap = new Map<string, { key: string; name: string; items: Action[]; completed: number }>();

      for (const item of filteredItems) {
        byKind[item.kind].total += 1;
        byStatus[item.status] += 1;
        if (item.status === "Completed") byKind[item.kind].completed += 1;

        const accKey = item.accountId ?? item.account;
        const entry = byAccountMap.get(accKey) ?? { key: accKey, name: item.account, items: [], completed: 0 };
        entry.items.push(item);
        if (item.status === "Completed") entry.completed += 1;
        byAccountMap.set(accKey, entry);
      }

      const accountGroups = [...byAccountMap.values()].map((group) => ({
        ...group,
        items: [...group.items].sort((a, b) => a.at.localeCompare(b.at) || actionOrder[a.kind] - actionOrder[b.kind]),
      }));

      return [{
        ...campaign,
        filteredItems,
        completedCount: byStatus.Completed,
        totalCount: filteredItems.length,
        byKind,
        byStatus,
        accountGroups,
        completedAccountCount: accountGroups.filter((group) => group.completed > 0).length,
      }];
    });

    list.sort((a, b) => {
      switch (sortBy) {
        case "oldest": return a.firstAt.localeCompare(b.firstAt);
        case "most_completed": return b.completedCount - a.completedCount || b.firstAt.localeCompare(a.firstAt);
        case "title": return a.title.localeCompare(b.title);
        case "newest":
        default: return b.lastAt.localeCompare(a.lastAt);
      }
    });

    return list;
  }, [groupedCampaigns, search, campaignStatus, actionStatus, actionKind, accountFilter, sortBy]);

  const summary = useMemo(() => {
    let totalActions = 0;
    let completedActions = 0;
    let completedCampaigns = 0;
    const completedAccounts = new Set<string>();
    const involvedAccounts = new Set<string>();
    const kindTotals: Record<Action["kind"], { completed: number; total: number }> = {
      Repost: { completed: 0, total: 0 },
      Like: { completed: 0, total: 0 },
      Comment: { completed: 0, total: 0 },
      Follow: { completed: 0, total: 0 },
      Unrepost: { completed: 0, total: 0 },
    };

    for (const campaign of filteredCampaigns) {
      if (campaign.overallStatus === "Completed") completedCampaigns += 1;
      for (const item of campaign.filteredItems) {
        totalActions += 1;
        kindTotals[item.kind].total += 1;
        const accKey = item.accountId ?? item.account;
        involvedAccounts.add(accKey);
        if (item.status === "Completed") {
          completedActions += 1;
          kindTotals[item.kind].completed += 1;
          completedAccounts.add(accKey);
        }
      }
    }

    return {
      totalCampaigns: filteredCampaigns.length,
      completedCampaigns,
      totalActions,
      completedActions,
      completionPct: totalActions ? Math.round((completedActions / totalActions) * 100) : 0,
      completedAccountsCount: completedAccounts.size,
      involvedAccountsCount: involvedAccounts.size,
      kindTotals,
    };
  }, [filteredCampaigns]);

  const hasFilters = Boolean(search.trim() || campaignStatus !== "all" || actionStatus !== "all" || actionKind !== "all" || accountFilter !== "all");

  function clearFilters() {
    setSearch("");
    setCampaignStatus("all");
    setActionStatus("all");
    setActionKind("all");
    setAccountFilter("all");
  }

  function exportFilteredCsv() {
    const flatActions = filteredCampaigns.flatMap((campaign) => campaign.filteredItems);
    const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : "") + value.replaceAll('"', '""') + '"';
    const rows = [
      ["Track / artist", "Account", "Action", "Scheduled UTC", "Executed UTC", "Status", "Detail", "Comment", "Scheduled local", "Executed local", "Time zone"],
      ...flatActions.map(({ track, account, kind, at, status, executedAt, error, comment }) => [
        track, account, kind, at, executedAt ?? "", status, error ?? "", comment ?? "",
        formatTime(at, timeZone), executedAt ? formatTime(executedAt, timeZone) : "", timeZone,
      ]),
    ];
    const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "growmusicians-campaign-results.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="campaign-stack">
      <div className="admin-stats">
        <section className="panel admin-stat-card">
          <small>Scheduled track campaigns</small>
          <strong>{summary.totalCampaigns}</strong>
          <span>{summary.completedCampaigns} fully completed</span>
        </section>
        <section className="panel admin-stat-card">
          <small>Actions completed</small>
          <strong>{summary.completedActions} / {summary.totalActions}</strong>
          <span>{summary.completionPct}% completed in current view</span>
        </section>
        <section className="panel admin-stat-card">
          <small>Action breakdown</small>
          <strong className="campaign-stat-breakdown">
            {summary.kindTotals.Repost.completed}/{summary.kindTotals.Repost.total} Reposts · {summary.kindTotals.Like.completed}/{summary.kindTotals.Like.total} Likes
          </strong>
          <span>
            {summary.kindTotals.Comment.completed}/{summary.kindTotals.Comment.total} Comments · {summary.kindTotals.Follow.completed}/{summary.kindTotals.Follow.total} Follows
            {summary.kindTotals.Unrepost.total > 0 ? ` · ${summary.kindTotals.Unrepost.completed}/${summary.kindTotals.Unrepost.total} Unreposts` : ""}
          </span>
        </section>
        <section className="panel admin-stat-card">
          <small>Connected accounts completed</small>
          <strong>{summary.completedAccountsCount}</strong>
          <span>out of {summary.involvedAccountsCount} accounts involved</span>
        </section>
      </div>

      <section className="panel standalone">
        <div className="section-title">
          <div>
            <h2>Filter &amp; search campaigns</h2>
            <p>Search any track, account, or comment, and filter by campaign stage, action status, or action type.</p>
          </div>
          <div className="log-controls">
            <select
              className="admin-filter-select"
              aria-label="Time zone"
              value={timeZone}
              onChange={(event) => onChangeTimeZone(event.target.value)}
            >
              {["UTC", ...[...new Set([timeZone, ...availableTimeZones])].filter((zone) => zone !== "UTC").sort()].map((zone) => (
                <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>
              ))}
            </select>
            {onRefresh && (
              <Button className="secondary" disabled={busy} onClick={onRefresh}>
                <RefreshCw size={15} /> Refresh
              </Button>
            )}
            <Button className="secondary" disabled={!filteredCampaigns.length} onClick={exportFilteredCsv}>
              <ArrowDownToLine size={15} /> Export CSV
            </Button>
          </div>
        </div>

        <div className="campaign-filter-grid">
          <label className="campaign-search-field">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search track title, artist, URL, account, or comment..."
              aria-label="Search tracks, accounts, or comments"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>

          <select
            className="admin-filter-select"
            aria-label="Filter by campaign status"
            value={campaignStatus}
            onChange={(event) => setCampaignStatus(event.target.value as CampaignStatusFilter)}
          >
            <option value="all">All campaigns</option>
            <option value="completed">Completed campaigns</option>
            <option value="in_progress">In progress</option>
            <option value="planned">Planned (not started)</option>
            <option value="issues">Has failed / skipped</option>
          </select>

          <select
            className="admin-filter-select"
            aria-label="Filter by action status"
            value={actionStatus}
            onChange={(event) => setActionStatus(event.target.value as "all" | Action["status"])}
          >
            <option value="all">All action statuses</option>
            <option value="Completed">Completed</option>
            <option value="Planned">Planned</option>
            <option value="Running">Running</option>
            <option value="Failed">Failed</option>
            <option value="Skipped">Skipped</option>
            <option value="Cancelled">Cancelled</option>
          </select>

          <select
            className="admin-filter-select"
            aria-label="Filter by action type"
            value={actionKind}
            onChange={(event) => setActionKind(event.target.value as "all" | Action["kind"])}
          >
            <option value="all">All action types</option>
            <option value="Repost">Repost</option>
            <option value="Like">Like</option>
            <option value="Comment">Comment</option>
            <option value="Follow">Follow</option>
            <option value="Unrepost">Unrepost</option>
          </select>

          <select
            className="admin-filter-select"
            aria-label="Filter by connected account"
            value={accountFilter}
            onChange={(event) => setAccountFilter(event.target.value)}
          >
            <option value="all">All connected accounts</option>
            {accountFilterOptions.map(([key, name]) => (
              <option key={key} value={key}>{name}</option>
            ))}
          </select>

          <select
            className="admin-filter-select"
            aria-label="Sort campaigns"
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value as CampaignSort)}
          >
            <option value="newest">Sort: Newest</option>
            <option value="oldest">Sort: Oldest</option>
            <option value="most_completed">Sort: Most completed</option>
            <option value="title">Sort: Track title (A-Z)</option>
          </select>
        </div>

        <div className="campaign-filter-footer">
          <div className="track-start-mode">
            <button
              type="button"
              className={defaultDetailTab === "accounts" ? "mode-chip active" : "mode-chip"}
              onClick={() => { setDefaultDetailTab("accounts"); setCardTabs({}); }}
            >
              Group by connected account
            </button>
            <button
              type="button"
              className={defaultDetailTab === "actions" ? "mode-chip active" : "mode-chip"}
              onClick={() => { setDefaultDetailTab("actions"); setCardTabs({}); }}
            >
              Show separate action rows
            </button>
          </div>
          {hasFilters && (
            <Button className="text-button" onClick={clearFilters}>Reset all filters</Button>
          )}
        </div>
      </section>

      {!actions.length ? (
        <section className="panel standalone">
          <div className="empty compact">
            <BarChart3 size={22} />
            <strong>No scheduled campaigns yet</strong>
            <span>Create a schedule to track action completion and account results here.</span>
          </div>
        </section>
      ) : !filteredCampaigns.length ? (
        <section className="panel standalone">
          <div className="empty compact">
            <Search size={22} />
            <strong>No campaigns match your search or filters</strong>
            {hasFilters && <Button className="text-button" onClick={clearFilters}>Clear filters</Button>}
          </div>
        </section>
      ) : (
        filteredCampaigns.map((campaign) => {
          const pct = campaign.totalCount ? Math.round((campaign.completedCount / campaign.totalCount) * 100) : 0;
          const activeTab = cardTabs[campaign.key] ?? defaultDetailTab;

          return (
            <section key={campaign.key} className="panel standalone campaign-card">
              <div className="campaign-top">
                <div className="campaign-title-block">
                  <div className="track-editor-badges">
                    <span className={`pill ${campaign.overallStatus === "Completed" ? "admin-pill-accent" : campaign.overallStatus === "Issues" ? "admin-pill-warn" : ""}`}>
                      {campaign.overallStatus}
                    </span>
                    <span className="pill">{campaign.completedCount} / {campaign.totalCount} actions completed ({pct}%)</span>
                    <span className="pill">{campaign.completedAccountCount} / {campaign.accountGroups.length} accounts completed</span>
                  </div>
                  <h3>
                    {campaign.trackUrl.startsWith("https://") ? (
                      <a className="track-link" href={campaign.trackUrl} target="_blank" rel="noopener noreferrer">
                        {campaign.title} <ExternalLink size={14} className="campaign-ext-icon" />
                      </a>
                    ) : campaign.title}
                  </h3>
                  <small>
                    {campaign.artist ? `${campaign.artist} · ` : ""}
                    {formatTime(campaign.firstAt, timeZone)}
                    {campaign.lastAt !== campaign.firstAt ? ` → ${formatTime(campaign.lastAt, timeZone)}` : ""}
                  </small>
                </div>

                <div className="track-start-mode">
                  <button
                    type="button"
                    className={activeTab === "accounts" ? "mode-chip active" : "mode-chip"}
                    onClick={() => setCardTabs((current) => ({ ...current, [campaign.key]: "accounts" }))}
                  >
                    Connected accounts ({campaign.accountGroups.length})
                  </button>
                  <button
                    type="button"
                    className={activeTab === "actions" ? "mode-chip active" : "mode-chip"}
                    onClick={() => setCardTabs((current) => ({ ...current, [campaign.key]: "actions" }))}
                  >
                    All actions ({campaign.totalCount})
                  </button>
                </div>
              </div>

              <div className="campaign-progress-track" aria-label={`${pct}% completed`}>
                <div className="campaign-progress-fill" style={{ width: `${pct}%` }} />
              </div>

              <div className="campaign-type-pills">
                {(["Repost", "Like", "Comment", "Follow", "Unrepost"] as const).map((kind) => {
                  const counts = campaign.byKind[kind];
                  if (!counts.total) return null;
                  return (
                    <span key={kind} className={counts.completed === counts.total ? "pill admin-pill-accent" : "pill"}>
                      {kind}: {counts.completed}/{counts.total}
                    </span>
                  );
                })}
                {campaign.byStatus.Planned + campaign.byStatus.Running > 0 && (
                  <span className="pill">Pending: {campaign.byStatus.Planned + campaign.byStatus.Running}</span>
                )}
                {campaign.byStatus.Skipped > 0 && (
                  <span className="pill">Skipped: {campaign.byStatus.Skipped}</span>
                )}
                {campaign.byStatus.Failed > 0 && (
                  <span className="pill admin-pill-warn">Failed: {campaign.byStatus.Failed}</span>
                )}
                {campaign.byStatus.Cancelled > 0 && (
                  <span className="pill">Cancelled: {campaign.byStatus.Cancelled}</span>
                )}
              </div>

              {activeTab === "accounts" ? (
                <div className="campaign-account-list">
                  {campaign.accountGroups.map((group) => {
                    const dirAccount = accountDirectory.get(group.key) ?? accountDirectory.get(group.name);
                    const allDone = group.completed === group.items.length && group.completed > 0;
                    return (
                      <div key={group.key} className="campaign-account-card">
                        <div className="campaign-account-head">
                          <div className="admin-channel-cell">
                            <span className={`avatar ${dirAccount?.color ?? "violet"}`}>
                              {dirAccount?.avatar?.startsWith("https://")
                                ? <img src={dirAccount.avatar} alt="" width={32} height={32} />
                                : (dirAccount?.initials ?? group.name.slice(0, 2).toUpperCase())}
                            </span>
                            <div>
                              <strong>{group.name}</strong>
                              <small>{dirAccount ? `${dirAccount.followers.toLocaleString()} followers` : "Connected channel"}</small>
                            </div>
                          </div>
                          <span className={allDone ? "pill admin-pill-accent" : "pill"}>
                            {group.completed} / {group.items.length} completed
                          </span>
                        </div>

                        <div className="campaign-action-chips">
                          {group.items.map((item) => (
                            <div key={item.id} className={`campaign-chip ${statusTone(item.status)}`}>
                              <div className="campaign-chip-row">
                                <strong>
                                  {item.status === "Completed" ? <CheckCircle2 size={13} /> : <Clock3 size={13} />}
                                  {" "}{item.kind}
                                </strong>
                                <span className="pill">{item.status}</span>
                              </div>
                              <small>
                                {item.executedAt
                                  ? `Done ${formatTime(item.executedAt, timeZone)}`
                                  : `Scheduled ${formatTime(item.at, timeZone)}`}
                              </small>
                              {item.comment && <small className="campaign-chip-comment">&ldquo;{item.comment}&rdquo;</small>}
                              {item.error && <small className="campaign-chip-error">{item.error}</small>}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Connected account</th>
                        <th>Action</th>
                        <th>Detail / comment</th>
                        <th>Scheduled</th>
                        <th>Completed</th>
                        <th>Status</th>
                        <th><span className="sr-only">Controls</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {campaign.filteredItems.map((item) => (
                        <tr key={item.id}>
                          <td>{item.account}</td>
                          <td>{item.kind}</td>
                          <td>
                            {item.comment ? <small className="action-comment">{item.comment}</small> : <small className="outcome">—</small>}
                            {item.error && <small className="outcome">{item.error}</small>}
                          </td>
                          <td>{formatTime(item.at, timeZone)}</td>
                          <td>{item.executedAt ? formatTime(item.executedAt, timeZone) : "—"}</td>
                          <td><span className={`pill ${item.status === "Completed" ? "admin-pill-accent" : item.status === "Failed" ? "admin-pill-warn" : ""}`}>{item.status}</span></td>
                          <td>
                            {item.status === "Planned" && (
                              <Button className="text-button" disabled={busy} onClick={() => onCancel(item)}>Cancel</Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
