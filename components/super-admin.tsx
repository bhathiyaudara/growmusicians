"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Activity, Ban, Check, KeyRound, Play, Plus, RefreshCw, Shield, Trash2, Users, X } from "lucide-react";
import { Button } from "./button";
import { accounts as previewAccounts, formatTime } from "./scheduler";

type AdminTab = "Overview" | "Users" | "Accounts" | "Actions";

type AdminStats = {
  totalUsers: number;
  verifiedUsers: number;
  adminUsers: number;
  suspendedUsers: number;
  totalAccounts: number;
  activeAccounts: number;
  disconnectedAccounts: number;
  totalFollowers: number;
  statusCounts: {
    Planned: number;
    Running: number;
    Completed: number;
    Failed: number;
    Skipped: number;
    Cancelled: number;
  };
  rateLimits: {
    generalUsed: number;
    generalLimit: number;
    generalResetsAt: string | null;
    pausedUntil: string | null;
    reposts24h: number;
    repostLimit24h: number;
    likes24h: number;
    likeLimit24h: number;
  };
};

type AdminUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  pendingCode: string | null;
  hasPassword: boolean;
  firstName: string;
  lastName: string;
  country: string;
  marketingEmails: boolean;
  isAdmin: boolean;
  suspended: boolean;
  accountCount: number;
};

type AdminAccount = {
  id: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  urn: string;
  name: string;
  followers: number;
  avatar: string | null;
  connected: boolean;
  expiresAt: string;
  updatedAt: string;
  actionCount: number;
  owners?: Array<{
    accountId: string;
    ownerId: string;
    ownerEmail: string;
    ownerName: string;
    connected: boolean;
  }>;
};

type AdminAction = {
  id: string;
  accountId: string;
  accountName: string;
  ownerId: string;
  ownerEmail: string;
  track: string;
  url: string;
  kind: string;
  status: string;
  at: string;
  dueAt: string;
  executedAt: string | null;
  error: string | null;
  comment: string | null;
};

type AdminPayload = {
  stats: AdminStats;
  users: AdminUser[];
  accounts: AdminAccount[];
  actions: AdminAction[];
  envConfig?: Record<string, string>;
};

const previewData: AdminPayload = {
  stats: {
    totalUsers: 1,
    verifiedUsers: 1,
    adminUsers: 1,
    suspendedUsers: 0,
    totalAccounts: previewAccounts.length,
    activeAccounts: previewAccounts.length,
    disconnectedAccounts: 0,
    totalFollowers: previewAccounts.reduce((sum, item) => sum + item.followers, 0),
    statusCounts: { Planned: 0, Running: 0, Completed: 0, Failed: 0, Skipped: 0, Cancelled: 0 },
    rateLimits: {
      generalUsed: 0,
      generalLimit: 85,
      generalResetsAt: null,
      pausedUntil: null,
      reposts24h: 0,
      repostLimit24h: 450,
      likes24h: 0,
      likeLimit24h: 450,
    },
  },
  users: [
    {
      id: "preview-admin",
      email: "admin@growmusicians.local",
      emailVerified: true,
      pendingCode: null,
      hasPassword: true,
      firstName: "Super",
      lastName: "Admin",
      country: "Sri Lanka",
      marketingEmails: false,
      isAdmin: true,
      suspended: false,
      accountCount: previewAccounts.length,
    },
  ],
  accounts: previewAccounts.map((account, index) => ({
    id: `preview-${index}`,
    ownerId: "preview-admin",
    ownerEmail: "admin@growmusicians.local",
    ownerName: "Super Admin",
    urn: `soundcloud:users:${index + 1}`,
    name: account.name,
    followers: account.followers,
    avatar: null,
    connected: true,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    updatedAt: new Date().toISOString(),
    actionCount: 0,
  })),
  actions: [],
};

const countries = [
  "Sri Lanka", "United States", "United Kingdom", "Canada", "Australia", "Germany",
  "France", "Netherlands", "India", "Japan", "Singapore", "United Arab Emirates", "Brazil", "South Africa",
];

async function adminRequest<T>(body?: object): Promise<T> {
  const response = await fetch(
    "/api/admin",
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : { cache: "no-store" },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Admin request failed.");
  return result;
}

export default function SuperAdminPanel({
  live,
  timeZone,
  onWorkspaceChange,
}: {
  live: boolean;
  timeZone: string;
  onWorkspaceChange: () => Promise<void>;
}) {
  const [tab, setTab] = useState<AdminTab>("Overview");
  const [data, setData] = useState<AdminPayload | null>(live ? null : previewData);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [accountSearch, setAccountSearch] = useState("");
  const [actionSearch, setActionSearch] = useState("");
  const [actionStatusFilter, setActionStatusFilter] = useState("All");
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserFirst, setNewUserFirst] = useState("");
  const [newUserLast, setNewUserLast] = useState("");
  const [newUserCountry, setNewUserCountry] = useState("Sri Lanka");
  const [newUserAdmin, setNewUserAdmin] = useState(false);
  const [resetTarget, setResetTarget] = useState<{ id: string; label: string } | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState("");
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});
  const [showEnv, setShowEnv] = useState(false);

  const loadAdmin = useCallback(async () => {
    if (!live) {
      setData(previewData);
      return;
    }
    const payload = await adminRequest<AdminPayload>();
    setData(payload);
  }, [live]);

  useEffect(() => {
    void loadAdmin().catch((error) => {
      setMessage(error instanceof Error ? error.message : "Could not load Super Admin data.");
    });
  }, [loadAdmin]);

  async function runAdmin(body: object, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    if (!live) {
      setMessage("Preview mode: admin actions apply to the live database only.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await adminRequest<{ message?: string }>(body);
      await loadAdmin();
      await onWorkspaceChange().catch(() => undefined);
      setMessage(result.message || "Admin operation completed.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Admin operation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateUser(event: FormEvent) {
    event.preventDefault();
    await runAdmin({
      op: "create-user",
      email: newUserEmail,
      password: newUserPassword,
      firstName: newUserFirst,
      lastName: newUserLast,
      country: newUserCountry,
      isAdmin: newUserAdmin,
    });
    setNewUserEmail("");
    setNewUserPassword("");
    setNewUserFirst("");
    setNewUserLast("");
    setNewUserAdmin(false);
    setShowCreateUser(false);
  }

  async function handleResetPassword(event: FormEvent) {
    event.preventDefault();
    if (!resetTarget) return;
    await runAdmin({
      op: "reset-password",
      userId: resetTarget.id,
      password: resetPasswordInput,
    });
    setResetTarget(null);
    setResetPasswordInput("");
  }

  if (!data) {
    return (
      <section className="panel standalone">
        <p>{message || "Loading Super Admin dashboard..."}</p>
      </section>
    );
  }

  const { stats, users, accounts, actions } = data;

  const filteredUsers = users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return [u.email, u.id, u.firstName, u.lastName, u.country].some((v) => v.toLowerCase().includes(q));
  });

  const filteredAccounts = accounts.filter((a) => {
    const q = accountSearch.trim().toLowerCase();
    if (!q) return true;
    const ownerFields = (a.owners ?? []).flatMap((o) => [o.ownerEmail, o.ownerName, o.ownerId]);
    return [a.name, a.urn, a.ownerEmail, a.ownerId, a.ownerName, ...ownerFields].some((v) => v.toLowerCase().includes(q));
  });

  const filteredActions = actions.filter((a) => {
    if (actionStatusFilter !== "All" && a.status !== actionStatusFilter) return false;
    const q = actionSearch.trim().toLowerCase();
    if (!q) return true;
    return [a.track, a.accountName, a.ownerEmail, a.ownerId, a.kind, a.error ?? "", a.comment ?? ""].some((v) =>
      v.toLowerCase().includes(q),
    );
  });

  return (
    <div className="settings-stack">
      <div className="admin-tabs" role="tablist" aria-label="Super Admin Sections">
        {(["Overview", "Users", "Accounts", "Actions"] as const).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={tab === item}
            className={tab === item ? "button primary" : "button secondary"}
            onClick={() => {
              setTab(item);
              setMessage("");
            }}
          >
            {item === "Overview" && <Activity size={15} />}
            {item === "Users" && <Users size={15} />}
            {item === "Accounts" && <Shield size={15} />}
            {item === "Actions" && <Play size={15} />}
            <span>
              {item === "Users" ? `Users (${users.length})` : item === "Accounts" ? `Accounts (${accounts.length})` : item === "Actions" ? `Actions (${actions.length})` : "Overview & System"}
            </span>
          </button>
        ))}
        <Button
          className="secondary admin-refresh-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setMessage("");
            void loadAdmin()
              .then(() => setMessage("Admin data refreshed."))
              .catch((err) => setMessage(err instanceof Error ? err.message : "Could not refresh."))
              .finally(() => setBusy(false));
          }}
        >
          <RefreshCw size={15} /> Refresh
        </Button>
      </div>

      {message && (
        <p className="feedback settings-feedback" role="status">
          {message}
        </p>
      )}

      {tab === "Overview" && (
        <>
          <div className="admin-stats">
            <section className="panel admin-stat-card">
              <small>Platform Users</small>
              <strong>{stats.totalUsers}</strong>
              <span>
                {stats.verifiedUsers} verified · {stats.adminUsers} admin · {stats.suspendedUsers} suspended
              </span>
            </section>
            <section className="panel admin-stat-card">
              <small>SoundCloud Channels</small>
              <strong>{stats.activeAccounts} / {stats.totalAccounts}</strong>
              <span>
                {stats.totalFollowers.toLocaleString()} total followers · {stats.disconnectedAccounts} disconnected
              </span>
            </section>
            <section className="panel admin-stat-card">
              <small>Action Queue</small>
              <strong>{stats.statusCounts.Planned + stats.statusCounts.Running}</strong>
              <span>
                {stats.statusCounts.Planned} planned · {stats.statusCounts.Running} running
              </span>
            </section>
            <section className="panel admin-stat-card">
              <small>Action Outcomes</small>
              <strong>{stats.statusCounts.Completed}</strong>
              <span>
                {stats.statusCounts.Failed} failed · {stats.statusCounts.Skipped} skipped · {stats.statusCounts.Cancelled} cancelled
              </span>
            </section>
          </div>

          <section className="panel standalone">
            <div className="settings-header">
              <div>
                <h2>SoundCloud API Rate Limits &amp; Global Quotas</h2>
                <p>Live platform usage against SoundCloud per-minute and 24-hour budgets.</p>
              </div>
              <span className="pill">{stats.rateLimits.pausedUntil ? "Paused on rate limit" : "Normal operation"}</span>
            </div>
            <div className="admin-stats admin-rate-grid">
              <div className="admin-quota-item">
                <small>1-Minute API Budget</small>
                <strong>{stats.rateLimits.generalUsed} / {stats.rateLimits.generalLimit}</strong>
                <span>{stats.rateLimits.generalResetsAt ? `Resets ${formatTime(stats.rateLimits.generalResetsAt, timeZone)}` : "Idle window"}</span>
              </div>
              <div className="admin-quota-item">
                <small>Global Pause Window</small>
                <strong>{stats.rateLimits.pausedUntil ? "PAUSED" : "Clear"}</strong>
                <span>{stats.rateLimits.pausedUntil ? `Until ${formatTime(stats.rateLimits.pausedUntil, timeZone)}` : "No 429 cooldown active"}</span>
              </div>
              <div className="admin-quota-item">
                <small>Reposts (24h rolling)</small>
                <strong>{stats.rateLimits.reposts24h} / {stats.rateLimits.repostLimit24h}</strong>
                <span>Safe ceiling under SoundCloud&apos;s 500/day cap</span>
              </div>
              <div className="admin-quota-item">
                <small>Likes (24h rolling)</small>
                <strong>{stats.rateLimits.likes24h} / {stats.rateLimits.likeLimit24h}</strong>
                <span>Safe ceiling under SoundCloud&apos;s 500/day cap</span>
              </div>
            </div>
          </section>

          <section className="panel standalone">
            <div className="settings-header">
              <div>
                <h2>Global System Controls</h2>
                <p>Manage platform queues, SoundCloud tokens, and rate-limit cooldowns in one click.</p>
              </div>
            </div>
            <div className="admin-toolbar admin-system-actions">
              <Button className="secondary" disabled={busy} onClick={() => runAdmin({ op: "clear-ratelimit" })}>
                <RefreshCw size={15} /> Clear rate-limit pause
              </Button>
              <Button className="secondary" disabled={busy} onClick={() => runAdmin({ op: "sync-all-accounts" })}>
                <RefreshCw size={15} /> Sync all accounts
              </Button>
              <Button className="primary" disabled={busy} onClick={() => runAdmin({ op: "retry-failed" })}>
                <Play size={15} /> Retry all failed actions ({stats.statusCounts.Failed})
              </Button>
              <Button
                className="secondary"
                disabled={busy}
                onClick={() => runAdmin({ op: "cancel-all-planned" }, "Cancel all planned and running actions across ALL users?")}
              >
                <Ban size={15} /> Cancel all pending actions
              </Button>
              <Button
                className="secondary"
                disabled={busy}
                onClick={() => runAdmin({ op: "prune-actions" }, "Delete all Completed, Failed, Skipped, and Cancelled action logs?")}
              >
                <Trash2 size={15} /> Prune finished action logs
              </Button>
            </div>
          </section>

          {data.envConfig && (
            <section className="panel standalone">
              <div className="settings-header">
                <div>
                  <h2>Deployment Environment Variables (Hostinger / .env)</h2>
                  <p>Copy your active production environment variables to paste directly into Hostinger.</p>
                </div>
                <div className="account-controls">
                  <Button className="secondary" onClick={() => setShowEnv((v) => !v)}>
                    <KeyRound size={15} /> {showEnv ? "Hide values" : "Show values"}
                  </Button>
                  <Button
                    className="primary"
                    onClick={() => {
                      const text = Object.entries(data.envConfig ?? {})
                        .map(([k, v]) => `${k}=${v}`)
                        .join("\n");
                      void navigator.clipboard.writeText(text).then(() => {
                        setMessage("Copied all KEY=value environment variables to clipboard!");
                      });
                    }}
                  >
                    <Check size={15} /> Copy all KEY=value lines
                  </Button>
                </div>
              </div>
              {showEnv && (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Value</th>
                        <th>Copy</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(data.envConfig).map(([key, val]) => (
                        <tr key={key}>
                          <td><strong><code>{key}</code></strong></td>
                          <td style={{ wordBreak: "break-all", fontFamily: "monospace", fontSize: "13px" }}>{val}</td>
                          <td>
                            <Button
                              className="secondary"
                              onClick={() => {
                                void navigator.clipboard.writeText(val).then(() => {
                                  setMessage(`Copied ${key} to clipboard.`);
                                });
                              }}
                            >
                              Copy
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {tab === "Users" && (
        <section className="panel standalone">
          <div className="section-title">
            <div>
              <h2>Users Management</h2>
              <p>Create users, verify emails manually, assign Super Admin role, suspend access, or reset passwords.</p>
            </div>
            <div className="account-controls">
              <Button className="primary" disabled={busy} onClick={() => setShowCreateUser((v) => !v)}>
                <Plus size={15} /> {showCreateUser ? "Close form" : "Create user"}
              </Button>
            </div>
          </div>

          {showCreateUser && (
            <form className="admin-subcard" onSubmit={handleCreateUser}>
              <h3>Create pre-verified user</h3>
              <div className="form-grid">
                <label>
                  Email
                  <input type="email" required value={newUserEmail} onChange={(e) => setNewUserEmail(e.target.value)} placeholder="user@example.com" />
                </label>
                <label>
                  Password (min 8 chars)
                  <input type="password" required minLength={8} value={newUserPassword} onChange={(e) => setNewUserPassword(e.target.value)} placeholder="At least 8 characters" />
                </label>
                <label>
                  First name
                  <input type="text" value={newUserFirst} onChange={(e) => setNewUserFirst(e.target.value)} placeholder="First name" />
                </label>
                <label>
                  Last name
                  <input type="text" value={newUserLast} onChange={(e) => setNewUserLast(e.target.value)} placeholder="Last name" />
                </label>
                <label>
                  Country
                  <select value={newUserCountry} onChange={(e) => setNewUserCountry(e.target.value)}>
                    {countries.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="settings-check">
                <input type="checkbox" checked={newUserAdmin} onChange={(e) => setNewUserAdmin(e.target.checked)} /> Grant Super Admin access
              </label>
              <div className="settings-footer">
                <Button type="submit" className="primary" disabled={busy}>Create verified user</Button>
              </div>
            </form>
          )}

          {resetTarget && (
            <form className="admin-subcard" onSubmit={handleResetPassword}>
              <div className="settings-header">
                <h3>Reset password for {resetTarget.label}</h3>
                <Button className="text-button" onClick={() => setResetTarget(null)}>Cancel</Button>
              </div>
              <div className="verification-row">
                <label>
                  New password (min 8 chars)
                  <input type="password" required minLength={8} maxLength={200} value={resetPasswordInput} onChange={(e) => setResetPasswordInput(e.target.value)} placeholder="Enter new password" />
                </label>
                <Button type="submit" className="primary" disabled={busy}>Save new password</Button>
              </div>
            </form>
          )}

          <div className="admin-toolbar">
            <input
              type="search"
              className="admin-search"
              placeholder="Search users by email, name, ID, or country..."
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
            />
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Email Status</th>
                  <th>Account State</th>
                  <th>Channels</th>
                  <th>Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.email || "(No email set)"}</strong>
                      <small className="outcome">
                        {[u.firstName, u.lastName].filter(Boolean).join(" ") || "Unnamed"} {u.country ? `· ${u.country}` : ""} · <code>{u.id}</code>
                      </small>
                    </td>
                    <td>
                      <span className={u.isAdmin ? "pill admin-pill-accent" : "pill"}>
                        {u.isAdmin ? "Super Admin" : "User"}
                      </span>
                    </td>
                    <td>
                      <span className="pill">{u.emailVerified ? "Verified" : "Unverified"}</span>
                      {!u.emailVerified && u.pendingCode && (
                        <small className="outcome">Code: {u.pendingCode}</small>
                      )}
                    </td>
                    <td>
                      <span className={u.suspended ? "pill admin-pill-warn" : "pill"}>
                        {u.suspended ? "Suspended" : "Active"}
                      </span>
                    </td>
                    <td>{u.accountCount}</td>
                    <td>
                      <div className="admin-inline-actions">
                        <Button className="secondary" disabled={busy || !u.email} onClick={() => runAdmin({ op: "toggle-verify", userId: u.id })}>
                          <Check size={13} /> {u.emailVerified ? "Unverify" : "Verify"}
                        </Button>
                        <Button className="secondary" disabled={busy} onClick={() => runAdmin({ op: "toggle-admin", userId: u.id })}>
                          <Shield size={13} /> {u.isAdmin ? "Remove Admin" : "Make Admin"}
                        </Button>
                        <Button
                          className="secondary"
                          disabled={busy}
                          onClick={() => runAdmin({ op: "toggle-suspend", userId: u.id }, u.suspended ? undefined : `Suspend ${u.email || u.id} and cancel their planned actions?`)}
                        >
                          <Ban size={13} /> {u.suspended ? "Unsuspend" : "Suspend"}
                        </Button>
                        <Button
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            setResetTarget({ id: u.id, label: u.email || u.id });
                            setResetPasswordInput("");
                          }}
                        >
                          <KeyRound size={13} /> Password
                        </Button>
                        <Button
                          className="secondary"
                          disabled={busy}
                          onClick={() => runAdmin({ op: "delete-user", userId: u.id }, `PERMANENTLY delete user ${u.email || u.id} and ALL their connected accounts & actions?`)}
                        >
                          <Trash2 size={13} /> Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filteredUsers.length && (
                  <tr>
                    <td colSpan={6}>No users match your search.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "Accounts" && (
        <section className="panel standalone">
          <div className="section-title">
            <div>
              <h2>Connected SoundCloud Accounts</h2>
              <p>Inspect all SoundCloud channels across users, sync profiles, reassign owners, disconnect, or delete.</p>
            </div>
            <Button className="secondary" disabled={busy || !accounts.length} onClick={() => runAdmin({ op: "sync-all-accounts" })}>
              <RefreshCw size={15} /> Sync all active
            </Button>
          </div>

          <div className="admin-toolbar">
            <input
              type="search"
              className="admin-search"
              placeholder="Search accounts by channel name, URN, or owner email..."
              value={accountSearch}
              onChange={(e) => setAccountSearch(e.target.value)}
            />
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Owner &amp; Transfer</th>
                  <th>Status</th>
                  <th>Followers</th>
                  <th>Actions</th>
                  <th>Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredAccounts.map((a) => {
                  const selectedOwner = transferTargets[a.id] ?? a.ownerId;
                  return (
                    <tr key={a.id}>
                      <td>
                        <div className="admin-channel-cell">
                          <span className="avatar violet">
                            {a.avatar?.startsWith("https://") ? (
                              <img src={a.avatar} alt="" width={37} height={37} />
                            ) : (
                              a.name.slice(0, 2).toUpperCase()
                            )}
                          </span>
                          <div>
                            <strong>{a.name}</strong>
                            <small className="outcome">{a.urn}</small>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{a.ownerEmail || a.ownerName || a.ownerId}</div>
                        {a.owners && a.owners.length > 1 && (
                          <div style={{ marginTop: "4px", marginBottom: "4px" }}>
                            <span className="pill admin-pill-accent">Connected by {a.owners.length} users</span>
                            <small className="outcome">
                              {a.owners.map((o) => `${o.ownerEmail || o.ownerName || o.ownerId}${o.connected ? "" : " (disconnected)"}`).join(", ")}
                            </small>
                          </div>
                        )}
                        <div className="admin-transfer-row">
                          <select
                            aria-label={`Transfer ${a.name} owner`}
                            value={selectedOwner}
                            onChange={(e) => setTransferTargets((prev) => ({ ...prev, [a.id]: e.target.value }))}
                          >
                            {users.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.email || u.id}
                              </option>
                            ))}
                          </select>
                          <Button
                            className="secondary"
                            disabled={busy || selectedOwner === a.ownerId}
                            onClick={() => runAdmin({ op: "transfer-account", accountId: a.id, targetOwnerId: selectedOwner })}
                          >
                            Transfer
                          </Button>
                        </div>
                      </td>
                      <td>
                        <span className={a.connected ? "pill admin-pill-accent" : "pill admin-pill-warn"}>
                          {a.connected ? "Connected" : "Disconnected"}
                        </span>
                        <small className="outcome">Synced {formatTime(a.updatedAt, timeZone)}</small>
                      </td>
                      <td>{a.followers.toLocaleString()}</td>
                      <td>{a.actionCount}</td>
                      <td>
                        <div className="admin-inline-actions">
                          <Button className="secondary" disabled={busy || !a.connected} onClick={() => runAdmin({ op: "sync-account", accountId: a.id })}>
                            <RefreshCw size={13} /> Sync
                          </Button>
                          <Button
                            className="secondary"
                            disabled={busy || !a.connected}
                            onClick={() => runAdmin({ op: "disconnect-account", accountId: a.id }, `Disconnect ${a.name} and cancel its planned actions?`)}
                          >
                            <X size={13} /> Disconnect
                          </Button>
                          <Button
                            className="secondary"
                            disabled={busy}
                            onClick={() => runAdmin({ op: "delete-account", accountId: a.id }, `Delete SoundCloud account ${a.name} and ALL its scheduled action history?`)}
                          >
                            <Trash2 size={13} /> Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!filteredAccounts.length && (
                  <tr>
                    <td colSpan={6}>No SoundCloud accounts match your search.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "Actions" && (
        <section className="panel standalone">
          <div className="section-title">
            <div>
              <h2>Global Actions Queue</h2>
              <p>Latest 300 scheduled actions across all accounts and users.</p>
            </div>
            <div className="account-controls">
              <Button className="primary" disabled={busy} onClick={() => runAdmin({ op: "retry-failed" })}>
                <Play size={15} /> Retry failed ({stats.statusCounts.Failed})
              </Button>
              <Button
                className="secondary"
                disabled={busy}
                onClick={() => runAdmin({ op: "cancel-all-planned" }, "Cancel ALL planned and running actions platform-wide?")}
              >
                <Ban size={15} /> Cancel all pending
              </Button>
            </div>
          </div>

          <div className="admin-toolbar">
            <select
              aria-label="Filter by status"
              className="admin-filter-select"
              value={actionStatusFilter}
              onChange={(e) => setActionStatusFilter(e.target.value)}
            >
              {["All", "Planned", "Running", "Completed", "Failed", "Skipped", "Cancelled"].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <input
              type="search"
              className="admin-search"
              placeholder="Search track, account, owner email, comment, or error..."
              value={actionSearch}
              onChange={(e) => setActionSearch(e.target.value)}
            />
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Track / Artist</th>
                  <th>Channel &amp; Owner</th>
                  <th>Action</th>
                  <th>Scheduled / Executed</th>
                  <th>Status</th>
                  <th>Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredActions.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {a.url.startsWith("https://") ? (
                        <a className="track-link" href={a.url} target="_blank" rel="noopener noreferrer">
                          {a.track}
                        </a>
                      ) : (
                        a.track
                      )}
                    </td>
                    <td>
                      <strong>{a.accountName}</strong>
                      <small className="outcome">{a.ownerEmail || a.ownerId}</small>
                    </td>
                    <td>
                      {a.kind}
                      {a.comment && <small className="outcome action-comment">{a.comment}</small>}
                    </td>
                    <td>
                      <div>{formatTime(a.at, timeZone)}</div>
                      {a.executedAt && <small className="outcome">Ran {formatTime(a.executedAt, timeZone)}</small>}
                    </td>
                    <td>
                      <span className="pill">{a.status}</span>
                      {a.error && <small className="outcome">{a.error}</small>}
                    </td>
                    <td>
                      <div className="admin-inline-actions">
                        <Button className="secondary" disabled={busy} onClick={() => runAdmin({ op: "run-action", actionId: a.id })}>
                          <Play size={13} /> {a.status === "Planned" ? "Run now" : "Retry"}
                        </Button>
                        {(a.status === "Planned" || a.status === "Running") && (
                          <Button className="secondary" disabled={busy} onClick={() => runAdmin({ op: "cancel-action", actionId: a.id })}>
                            <X size={13} /> Cancel
                          </Button>
                        )}
                        <Button
                          className="secondary"
                          disabled={busy}
                          onClick={() => runAdmin({ op: "delete-action", actionId: a.id }, "Delete this action record?")}
                        >
                          <Trash2 size={13} /> Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filteredActions.length && (
                  <tr>
                    <td colSpan={6}>No actions match the selected filters.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
