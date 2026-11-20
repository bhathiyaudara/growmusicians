"use client";

import { useEffect, useId, useState } from "react";
import { Activity, ArrowDownToLine, ArrowLeft, ArrowRight, AudioLines, BarChart3, CalendarDays, Check, ChevronRight, ClipboardList, Clock3, Cloud, Headphones, ListChecks, Music2, Plus, RefreshCw, Repeat2, Settings2, Shield, Users, X } from "lucide-react";
import { DateTime } from "luxon";
import dynamic from "next/dynamic";
import { Button } from "./button";
import CampaignResults from "./campaign-results";
import SuperAdminPanel from "./super-admin";
import TrackPicker from "./track-picker";
import { accounts, applyRepostHistory, defaultEngagement, formatTime, getEffectiveTrackSettings, getTrackKey, isTimeZone, localTimeFormat, planSchedule, resolveScheduleStart, scheduleStartOptions, ZONE, type Account, type Action, type Engagement, type Timing, type Track, type TrackScheduleSettings } from "./scheduler";

const Calendar = dynamic(() => import("./schedule-calendar"), { ssr: false });
const steps = [
  { name: "Media", detail: "Add tracks", icon: Music2 },
  { name: "Accounts", detail: "Select channels", icon: Users },
  { name: "Settings", detail: "Timing and actions", icon: Settings2 },
  { name: "Review", detail: "Confirm schedule", icon: ListChecks },
];
export const nav = [
  { name: "Create schedule", path: "/schedule", icon: Plus },
  { name: "Calendar", path: "/calendar", icon: CalendarDays },
  { name: "Campaign results", path: "/campaigns", icon: BarChart3 },
  { name: "Action log", path: "/action-log", icon: ClipboardList },
  { name: "Accounts", path: "/accounts", icon: Users },
  { name: "Account settings", path: "/settings", icon: Settings2 },
  { name: "Super admin", path: "/super-admin", icon: Shield },
] as const;
export type View = typeof nav[number]["name"];

export function viewFromSlug(slug?: string): View | null {
  switch (slug) {
    case "schedule": return "Create schedule";
    case "calendar": return "Calendar";
    case "campaigns":
    case "campaign-results":
      return "Campaign results";
    case "action-log": return "Action log";
    case "accounts": return "Accounts";
    case "settings": return "Account settings";
    case "super-admin":
    case "admin":
      return "Super admin";
    default: return null;
  }
}

export function pathForView(view: View): string {
  return nav.find((item) => item.name === view)?.path ?? "/schedule";
}
type UserProfile = {
  id?: string;
  email: string;
  emailVerified: boolean;
  pendingVerificationCode?: string;
  hasPassword: boolean;
  isAdmin?: boolean;
  firstName: string;
  lastName: string;
  address: string;
  country: string;
  marketingEmails: boolean;
};
const defaultProfile: UserProfile = {
  email: "",
  emailVerified: false,
  hasPassword: false,
  firstName: "",
  lastName: "",
  address: "",
  country: "Sri Lanka",
  marketingEmails: false,
};
const profileStorageKey = "gm-profile-v1";
const countries = ["Sri Lanka", "United States", "United Kingdom", "Canada", "Australia", "Germany", "France", "Netherlands", "India", "Japan", "Singapore", "United Arab Emirates", "Brazil", "South Africa"];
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

export default function Dashboard({ live = false, initialView = "Create schedule" }: { live?: boolean; initialView?: View }) {
  const [view, setView] = useState<View>(initialView);
  const [step, setStep] = useState(0);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [targetNames, setTargetNames] = useState<string[]>([]);
  const [timing, setTiming] = useState<Timing>(defaults);
  const [settingsMode, setSettingsMode] = useState<"all" | "track">("all");
  const [activeTrackIndex, setActiveTrackIndex] = useState(0);
  const [actions, setActions] = useState<Action[]>([]);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(!live);
  const [busy, setBusy] = useState(false);
  const [connectedAccounts, setConnectedAccounts] = useState<typeof accounts>([]);
  const [profile, setProfile] = useState<UserProfile>(defaultProfile);
  const [savedEmail, setSavedEmail] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [verificationCodeInput, setVerificationCodeInput] = useState("");
  const [fallbackCode, setFallbackCode] = useState("");
  const available = live ? connectedAccounts : accounts;

  async function refreshWorkspace() {
    const result = await workspaceRequest<{ accounts: typeof accounts; actions: Action[]; profile?: UserProfile }>();
    setConnectedAccounts(result.accounts.map((account) => ({ ...account, initials: account.name.slice(0, 2).toUpperCase(), color: "violet" })));
    setActions(result.actions);
    if (result.profile) {
      setProfile(result.profile);
      setSavedEmail(result.profile.email);
      setConfirmEmail(result.profile.email);
      if (result.profile.pendingVerificationCode) setFallbackCode(result.profile.pendingVerificationCode);
      else if (result.profile.emailVerified) setFallbackCode("");
    }
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await operation(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Request failed."); }
    finally { setBusy(false); }
  }
  const targets = available.filter(({ id, name }) => targetNames.includes(id ?? name));
  const defaultAccountKeys = targets.map(({ id, name }) => id ?? name);
  const engagement = timing.engagement ?? defaultEngagement;
  const timeZone = timing.timeZone ?? ZONE;
  const startOptions = step === 2 ? scheduleStartOptions(timing.start, timeZone) : [];
  const start = resolveScheduleStart(timing);
  const draftActions = planSchedule(tracks, targets, timing, available);
  const anyRemoveDuplicates = tracks.some((track) => getEffectiveTrackSettings(track, timing, defaultAccountKeys).engagement.removeDuplicates);
  const preview = anyRemoveDuplicates
    ? applyRepostHistory(draftActions, actions.filter(({ kind, status, accountId, trackUrn }) => kind === "Repost" && status === "Completed" && accountId && trackUrn))
    : draftActions;
  const safeActiveTrackIndex = tracks.length ? Math.min(activeTrackIndex, tracks.length - 1) : 0;
  const activeTrack = tracks[safeActiveTrackIndex];
  const customTrackCount = tracks.filter((track) => getEffectiveTrackSettings(track, timing, defaultAccountKeys).custom).length;
  const usedAccountsCount = step >= 2
    ? new Set(tracks.flatMap((track) => getEffectiveTrackSettings(track, timing, defaultAccountKeys).accounts).filter((key) => available.some(({ id, name }) => (id ?? name) === key))).size
    : targets.length;

  function updateEngagement(update: Partial<Engagement>) {
    setTiming((current) => ({ ...current, engagement: { ...defaultEngagement, ...current.engagement, ...update } }));
  }

  function updateTrackSettings(
    track: Track,
    updater: (current: ReturnType<typeof getEffectiveTrackSettings>) => Partial<TrackScheduleSettings>,
  ) {
    const key = getTrackKey(track);
    setTiming((current) => {
      const effective = getEffectiveTrackSettings(track, current, defaultAccountKeys);
      const patch = updater(effective);
      return {
        ...current,
        trackSettings: {
          ...current.trackSettings,
          [key]: {
            start: effective.start,
            startOffset: effective.startOffset,
            accountGap: effective.accountGap,
            removeAfter: effective.removeAfter,
            accounts: effective.accounts,
            engagement: effective.engagement,
            ...patch,
          },
        },
      };
    });
  }

  function resetTrackSettings(track: Track) {
    const key = getTrackKey(track);
    setTiming((current) => {
      if (!current.trackSettings) return current;
      const nextSettings = { ...current.trackSettings };
      delete nextSettings[key];
      delete nextSettings[track.url];
      return { ...current, trackSettings: nextSettings };
    });
    setMessage(`Reset "${track.title}" to default schedule settings.`);
  }

  function applyTrackSettingsToAll(track: Track) {
    const eff = getEffectiveTrackSettings(track, timing, defaultAccountKeys);
    setTargetNames(eff.accounts);
    setTiming((current) => ({
      ...current,
      start: eff.start || current.start,
      startOffset: eff.start ? eff.startOffset : current.startOffset,
      accountGap: eff.accountGap,
      removeAfter: eff.removeAfter,
      engagement: eff.engagement,
      trackSettings: {},
    }));
    setMessage(`Applied settings from "${track.title}" to all tracks.`);
  }

  function navigateView(nextView: View, replace = false) {
    setView(nextView);
    setMessage("");
    const nextPath = pathForView(nextView);
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history[replace ? "replaceState" : "pushState"](null, "", nextPath);
    }
  }

  useEffect(() => {
    setView(initialView);
  }, [initialView]);

  useEffect(() => {
    const onPopState = () => {
      const slug = window.location.pathname.replace(/^\/+|\/+$/g, "");
      setView(slug ? (viewFromSlug(slug) ?? "Create schedule") : "Create schedule");
      setMessage("");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (live) {
      const params = new URLSearchParams(window.location.search);
      const oauth = params.get("oauth");
      const verified = params.get("verified");
      const verify = params.get("verify");
      let targetView = initialView;
      if (oauth) targetView = "Accounts";
      else if (verify === "required" || verified === "invalid") targetView = "Account settings";
      else if (verified === "1") targetView = "Create schedule";
      if (targetView !== initialView) setView(targetView);
      if (oauth || verified || verify) {
        window.history.replaceState(null, "", pathForView(targetView));
      }
      void refreshWorkspace().then(() => {
        if (oauth) setMessage(oauth === "connected" ? "SoundCloud account connected." : "Could not connect the SoundCloud account.");
        else if (verified === "1") setMessage("Email verified! Your Growmusicians Studio account is now unlocked.");
        else if (verified === "invalid") setMessage("Verification link is invalid or expired. Request a new code below.");
        else if (verify === "required") setMessage("Add and verify your email address before connecting additional SoundCloud accounts.");
      }).catch(() => setMessage("Could not load the workspace."))
        .finally(() => setWorkspaceLoaded(true));
    } else {
      setActions(getSaved("gm-actions-v1", []));
      const savedProfile = getSaved<UserProfile>(profileStorageKey, defaultProfile);
      setProfile(savedProfile);
      setSavedEmail(savedProfile.email);
      setConfirmEmail(savedProfile.email);
      setWorkspaceLoaded(true);
    }
    const savedZone = getSaved<string | null>(timeZoneKey, null);
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timeZone = isTimeZone(savedZone) ? savedZone : isTimeZone(browserZone) ? browserZone : ZONE;
    setTiming((current) => ({ ...current, ...currentStart(timeZone) }));
    setReady(true);
  }, [live, initialView]);

  useEffect(() => {
    if (ready && !live) localStorage.setItem("gm-actions-v1", JSON.stringify(actions));
  }, [actions, ready, live]);

  useEffect(() => {
    if (ready && !live) localStorage.setItem(profileStorageKey, JSON.stringify(profile));
  }, [profile, ready, live]);

  function changeTimeZone(zone: string) {
    if (!isTimeZone(zone)) return;
    setTiming((current) => {
      const converted = resolveScheduleStart(current)?.setZone(zone);
      return { ...current, timeZone: zone, start: converted?.toFormat(localTimeFormat) ?? current.start, startOffset: converted?.offset };
    });
    try { localStorage.setItem(timeZoneKey, JSON.stringify(zone)); }
    catch { /* The selection still applies for this session. */ }
  }

  function validateScheduleSettings(): string | null {
    const entries = tracks.map((track, index) => ({
      track,
      index,
      eff: getEffectiveTrackSettings(track, timing, defaultAccountKeys),
    }));
    const needsGlobalStart = entries.some(({ eff }) => !eff.start);
    if (needsGlobalStart) {
      if (!start) return "Choose a start time that exists in the selected time zone.";
      if (start.toMillis() < Date.now() - 15 * 60_000) return "Choose the current time or a future start time and valid spacing.";
    }
    for (const { track, index, eff } of entries) {
      const trackAccounts = available.filter(({ id, name }) => eff.accounts.includes(id ?? name));
      if (!trackAccounts.length) {
        if (settingsMode === "track") setActiveTrackIndex(index);
        return `Choose at least one account for "${track.title}".`;
      }
      if (![eff.engagement.repost, eff.engagement.like, eff.engagement.comment, eff.engagement.follow].some(Boolean)) {
        if (settingsMode === "track") setActiveTrackIndex(index);
        return `Select at least one action for "${track.title}".`;
      }
      if (eff.engagement.comment) {
        const commentLines = eff.engagement.sharedComment.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const maxTrackComments = Math.min(trackAccounts.length, eff.engagement.commentLimit ?? trackAccounts.length);
        if (!commentLines.length) {
          if (settingsMode === "track") setActiveTrackIndex(index);
          return `Enter at least one comment for "${track.title}".`;
        }
        if (eff.engagement.commentLimit && commentLines.length !== maxTrackComments) {
          if (settingsMode === "track") setActiveTrackIndex(index);
          return `Enter ${maxTrackComments} ${maxTrackComments === 1 ? "comment" : "comments"} (one per line) for "${track.title}" (${commentLines.length}/${maxTrackComments} entered).`;
        }
        if (commentLines.length > maxTrackComments) {
          if (settingsMode === "track") setActiveTrackIndex(index);
          return `You can add at most ${maxTrackComments} ${maxTrackComments === 1 ? "comment" : "comments"} for "${track.title}".`;
        }
      }
      if (live && eff.engagement.follow && !track.artistUrn) {
        if (settingsMode === "track") setActiveTrackIndex(index);
        return `Re-import "${track.title}" (missing uploader) before scheduling follows.`;
      }
      if (eff.start) {
        const trackStart = resolveScheduleStart({ start: eff.start, timeZone, startOffset: eff.startOffset });
        if (!trackStart) {
          if (settingsMode === "track") setActiveTrackIndex(index);
          return `Choose a start time for "${track.title}" that exists in the selected time zone.`;
        }
        if (trackStart.toMillis() < Date.now() - 15 * 60_000) {
          if (settingsMode === "track") setActiveTrackIndex(index);
          return `Choose the current time or a future start time for "${track.title}".`;
        }
      }
    }
    if (!preview.length) return "Choose the current time or a future start time and valid spacing.";
    return null;
  }

  async function next() {
    if (step === 0 && tracks.length === 0) return setMessage("Add at least one track to continue.");
    if (step === 1 && targets.length === 0) return setMessage("Choose at least one account to continue.");
    if (step === 1 && (!start || start.toMillis() <= Date.now())) {
      setTiming((current) => ({ ...current, ...currentStart(timeZone) }));
    }
    if (step === 2) {
      const issue = validateScheduleSettings();
      if (issue) return setMessage(issue);
    }
    if (step < 3) {
      setStep(step + 1);
      setMessage("");
      return;
    }
    const issue = validateScheduleSettings();
    if (issue) return setMessage(issue);
    if (live) {
      await run(async () => {
        const activeKeys = new Set(tracks.flatMap((track) => [getTrackKey(track), track.url]));
        const cleanedTrackSettings = Object.fromEntries(
          Object.entries(timing.trackSettings ?? {}).filter(([key]) => activeKeys.has(key)),
        );
        const selectedAccountIds = targets.map(({ id }) => id).filter((id): id is string => Boolean(id));
        const fallbackAccountIds = [...new Set(tracks.flatMap((track) => getEffectiveTrackSettings(track, timing, defaultAccountKeys).accounts))];
        const result = await workspaceRequest<{ count: number; skipped: number }>({
          op: "schedule",
          accounts: selectedAccountIds.length ? selectedAccountIds : fallbackAccountIds,
          tracks,
          timing: {
            ...timing,
            accountGap: Math.min(10080, Math.max(1, Math.trunc(timing.accountGap || 1))),
            trackGap: Math.min(10080, Math.max(1, Math.trunc(timing.trackGap || 1))),
            engagement,
            trackSettings: cleanedTrackSettings,
          },
        });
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
    navigateView("Action log");
    setStep(0);
    setTracks([]);
    setTargetNames([]);
    setSettingsMode("all");
    setActiveTrackIndex(0);
    setTiming((current) => ({ ...current, ...currentStart(current.timeZone ?? ZONE), engagement: { ...defaultEngagement, ...current.engagement, sharedComment: "", accountComments: {} }, trackSettings: {} }));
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

  async function savePersonalDetails() {
    const email = profile.email.trim().toLowerCase();
    const confirmed = confirmEmail.trim().toLowerCase();
    if (live && !email) return setMessage("Enter an email address.");
    if (email && email !== confirmed) return setMessage("Email addresses do not match.");
    if (password) {
      if (password.length < 8) return setMessage("Password must be at least 8 characters.");
      if (password !== confirmPassword) return setMessage("Passwords do not match.");
      if (!email) return setMessage("Enter and confirm an email address before setting a password.");
    } else if (live && !profile.hasPassword) {
      return setMessage("Set a password of at least 8 characters so you can always sign in with your email.");
    }
    if (!live) {
      setProfile((current) => ({ ...current, email, hasPassword: current.hasPassword || Boolean(password) }));
      setPassword("");
      setConfirmPassword("");
      setMessage("Account settings saved in this browser.");
      return;
    }
    await run(async () => {
      const result = await workspaceRequest<{ verificationRequired?: boolean; delivered?: boolean; verificationCode?: string }>({
        op: "save-profile",
        email,
        confirmEmail: confirmed,
        password,
        confirmPassword,
        firstName: profile.firstName,
        lastName: profile.lastName,
        address: profile.address,
        country: profile.country,
        marketingEmails: profile.marketingEmails,
      });
      setFallbackCode(result.verificationCode ?? "");
      await refreshWorkspace();
      setPassword("");
      setConfirmPassword("");
      setMessage(
        result.verificationRequired
          ? result.delivered
            ? "Account saved. Enter the 6-digit verification code sent to your email (or click the link in your email)."
            : "Account saved. Email delivery is not configured yet — use the 6-digit verification code shown above to verify."
          : "Account settings saved.",
      );
    });
  }

  async function resendVerification() {
    if (!live) {
      setProfile((current) => ({ ...current, emailVerified: true }));
      setMessage("Email verified in preview mode.");
      return;
    }
    await run(async () => {
      const result = await workspaceRequest<{ delivered?: boolean; verificationCode?: string; alreadyVerified?: boolean }>({ op: "send-verification" });
      if (result.alreadyVerified) {
        await refreshWorkspace();
        setMessage("Your email address is already verified.");
        return;
      }
      setFallbackCode(result.verificationCode ?? "");
      await refreshWorkspace();
      setMessage(
        result.delivered
          ? "Verification email sent. Check your inbox for the 6-digit code or verification link."
          : "Generated a new verification code. Email delivery is not configured yet — use the code shown above.",
      );
    });
  }

  async function verifyEmailCode() {
    const code = verificationCodeInput.trim();
    if (!/^\d{6}$/.test(code)) return setMessage("Enter the 6-digit verification code.");
    if (!live) {
      setProfile((current) => ({ ...current, emailVerified: true }));
      setVerificationCodeInput("");
      setMessage("Email verified in preview mode.");
      return;
    }
    await run(async () => {
      await workspaceRequest({ op: "verify-email", code });
      setVerificationCodeInput("");
      setFallbackCode("");
      await refreshWorkspace();
      setMessage("Email verified! Your Growmusicians Studio account is now unlocked.");
    });
  }

  const requiresVerification = live && workspaceLoaded && !profile.isAdmin && (!savedEmail || !profile.emailVerified);
  const visibleNav = nav.filter(({ name }) => name !== "Super admin" || !live || profile.isAdmin);
  const activeView: View = requiresVerification ? "Account settings" : view === "Super admin" && live && !profile.isAdmin ? "Create schedule" : view;
  const displayCode = fallbackCode || profile.pendingVerificationCode || "";
  const countryOptions = countries.includes(profile.country) || !profile.country ? countries : [profile.country, ...countries];

  useEffect(() => {
    if (!live || !workspaceLoaded) return;
    if (requiresVerification && window.location.pathname !== "/settings") {
      window.history.replaceState(null, "", "/settings");
    } else if (!profile.isAdmin && view === "Super admin" && window.location.pathname !== "/schedule") {
      window.history.replaceState(null, "", "/schedule");
    }
  }, [live, workspaceLoaded, requiresVerification, profile.isAdmin, view]);

  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><AudioLines size={22} /></div><span>grow<span>musicians</span><small>STUDIO</small></span></div>
      <div className="nav-label">WORKSPACE</div>
      <nav aria-label="Workspace">{visibleNav.map(({ name, path, icon: Icon }) => {
        const locked = requiresVerification && name !== "Account settings";
        if (locked) {
          return <button type="button" key={name} disabled title="Add and verify your email first" className="nav-item"><Icon size={17} /> <span>{name}</span></button>;
        }
        return (
          <a
            key={name}
            href={path}
            className={name === activeView ? "nav-item active" : "nav-item"}
            aria-current={name === activeView ? "page" : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              navigateView(name);
              if (live) void run(refreshWorkspace);
            }}
          >
            <Icon size={17} /> <span>{name}</span>
            {name === activeView && <ChevronRight size={14} className="nav-arrow" />}
          </a>
        );
      })}</nav>
      <button type="button" className="sidebar-bottom" onClick={() => { navigateView("Account settings"); if (live) void run(refreshWorkspace); }}><span className="profile"><Headphones size={17} /></span><div>{profile.firstName || savedEmail || "Personal workspace"}<small>{live ? (profile.isAdmin ? "Super Admin" : profile.emailVerified ? "Verified account" : savedEmail ? "Verification pending" : "Add & verify email") : "Preview workspace"}</small></div></button>
    </aside>

    <div className="main">
      <header className="topbar"><span>Workspace <ChevronRight size={14} /> <strong>{activeView}</strong></span>{live ? <a href="/api/auth/signout" className="mode button">Sign out</a> : <span className="mode"><i /> Preview mode</span>}</header>
      <main className="content">
        <div className="heading"><div><h1>{activeView === "Create schedule" ? "Create a schedule" : activeView}</h1><p>{activeView === "Create schedule" ? "Schedule SoundCloud actions across your accounts." : { Calendar: `See planned actions in ${timeZone}.`, "Campaign results": "Track campaign completion, connected accounts, and action-by-action results.", "Action log": live ? "Review and export planned actions and outcomes." : "Review and export plans saved in this browser.", Accounts: live ? `Connect and refresh your SoundCloud channels (${available.length} ${available.length === 1 ? "account" : "accounts"} added).` : `Sample accounts for previewing the scheduling workflow (${available.length} ${available.length === 1 ? "account" : "accounts"}).`, "Account settings": "Edit your personal details and email login credentials.", "Super admin": "Manage all platform users, SoundCloud accounts, scheduled actions, and API rate limits." }[activeView]}</p></div><div className="platform"><Cloud size={17} /> SoundCloud</div></div>

        {live && !workspaceLoaded && <section className="panel standalone"><p>Loading workspace...</p></section>}

        {(!live || workspaceLoaded) && activeView === "Create schedule" && <>
          <ol className="stepper">{steps.map(({ name, detail, icon: Icon }, index) => <li key={name}><button type="button" className={index === step ? "current" : ""} disabled={index > step} aria-current={index === step ? "step" : undefined} onClick={() => { setStep(index); setMessage(""); }}><span className="step-icon">{index < step ? <Check size={18} /> : <Icon size={18} />}</span><span><strong>{name}</strong><small>{detail}</small></span></button></li>)}</ol>
          <div className="schedule-layout"><section className="panel wizard">
            <div className="panel-body">
              {step === 0 && <>
                <h2>Add your media</h2><p>Find tracks on SoundCloud or paste one link per line.</p>
                <TrackPicker live={live} tracks={tracks} onChange={(nextTracks) => { setTracks(nextTracks); setMessage(""); }} />
              </>}
              {step === 1 && <>
                <h2>Select accounts</h2><p>{live ? "Choose the connected channels to include in this plan." : "Choose the sample channels to include in this plan."}</p>
                <div className="account-select-bar">
                  <span>{targets.length} of {available.length} selected</span>
                  <div className="account-controls">
                    <Button className="secondary" disabled={!available.length || targets.length === available.length} onClick={() => setTargetNames(available.map(({ id, name }) => id ?? name))}>Select all</Button>
                    <Button className="secondary" disabled={!targets.length} onClick={() => setTargetNames([])}>Clear</Button>
                  </div>
                </div>
                <div className="account-list">{available.map((account) => <label key={account.id ?? account.name} className="account-row"><span className={`avatar ${account.color}`}>{account.avatar?.startsWith("https://") ? <img src={account.avatar} alt="" width={37} height={37} /> : account.initials}</span><span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers</small></span><input type="checkbox" checked={targetNames.includes(account.id ?? account.name)} onChange={(event) => setTargetNames((current) => event.target.checked ? [...current, account.id ?? account.name] : current.filter((name) => name !== (account.id ?? account.name)))} /></label>)}</div>
              </>}
              {step === 2 && (() => {
                const activeEff = activeTrack ? getEffectiveTrackSettings(activeTrack, timing, defaultAccountKeys) : null;
                const activeTargets = activeEff
                  ? available.filter(({ id, name }) => activeEff.accounts.includes(id ?? name))
                  : [];
                const trackStartOptions = activeEff?.start ? scheduleStartOptions(activeEff.start, timeZone) : [];
                const trackStartResolved = activeEff?.start
                  ? resolveScheduleStart({ start: activeEff.start, timeZone, startOffset: activeEff.startOffset })
                  : undefined;

                return <>
                  <h2>Schedule settings</h2><p>Set shared defaults or customize settings for each track.</p>
                  <div className="settings-mode-bar" role="tablist" aria-label="Schedule settings scope">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={settingsMode === "all"}
                      className={settingsMode === "all" ? "mode-tab active" : "mode-tab"}
                      onClick={() => { setSettingsMode("all"); setMessage(""); }}
                    >
                      Default settings (all tracks)
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={settingsMode === "track"}
                      className={settingsMode === "track" ? "mode-tab active" : "mode-tab"}
                      onClick={() => { setSettingsMode("track"); setMessage(""); }}
                    >
                      Per-track settings ({tracks.length} {tracks.length === 1 ? "track" : "tracks"})
                      {customTrackCount > 0 && <span className="pill admin-pill-accent">{customTrackCount} custom</span>}
                    </button>
                  </div>

                  {settingsMode === "all" && <>
                    {tracks.length > 1 && <div className="track-settings-callout">
                      <span>Scheduling {tracks.length} tracks — need different timing, accounts, actions, or comments per song?</span>
                      <button type="button" className="text-button" onClick={() => { setSettingsMode("track"); setMessage(""); }}>
                        Customize settings for each song →
                      </button>
                    </div>}
                    <div className="form-grid">
                      <div className="start-time-field"><div className="label-row"><label htmlFor="schedule-start-time">Start time</label><button type="button" className="text-button" onClick={() => setTiming((current) => ({ ...current, ...currentStart(timeZone) }))}>Use current time</button></div><input id="schedule-start-time" type="datetime-local" value={timing.start} onChange={(event) => setTiming({ ...timing, start: event.target.value, startOffset: undefined })} /></div>
                      <TimeZoneSelect value={timeZone} onChange={changeTimeZone} />
                      {startOptions.length > 1 && <div className="offset-choice time-zone-select"><label htmlFor="schedule-start-offset">Clock time occurs twice on this date</label><select id="schedule-start-offset" value={start?.offset ?? startOptions[0].offset} onChange={(event) => setTiming({ ...timing, startOffset: Number(event.target.value) })}>
                        {startOptions.map((option, index) => <option key={option.offset} value={option.offset}>{index === 0 ? "First occurrence" : "Second occurrence"} · UTC{option.toFormat("ZZ")}</option>)}
                      </select></div>}
                      <label>Minutes between accounts<input type="number" min={1} max={10080} value={timing.accountGap} onChange={(event) => setTiming({ ...timing, accountGap: Math.min(10080, Math.max(1, Math.trunc(event.target.valueAsNumber || 1))) })} /></label>
                      <label>Minutes between track batches<input type="number" min={1} max={10080} value={timing.trackGap} onChange={(event) => setTiming({ ...timing, trackGap: Math.min(10080, Math.max(1, Math.trunc(event.target.valueAsNumber || 1))) })} /></label>
                      <label>Auto-unrepost<select disabled={!engagement.repost} value={timing.removeAfter} onChange={(event) => setTiming({ ...timing, removeAfter: Number(event.target.value) })}><option value={0}>Never</option><option value={12}>After 12 hours</option><option value={24}>After 24 hours</option><option value={48}>After 48 hours</option><option value={168}>After 7 days</option></select></label>
                    </div>
                    <EngagementFields engagement={engagement} targets={targets} onChange={updateEngagement} />
                  </>}

                  {settingsMode === "track" && activeTrack && activeEff && <>
                    <div className="track-settings-list" role="listbox" aria-label="Tracks in schedule">
                      {tracks.map((track, index) => {
                        const eff = getEffectiveTrackSettings(track, timing, defaultAccountKeys);
                        const selected = index === safeActiveTrackIndex;
                        return (
                          <button
                            key={getTrackKey(track)}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={selected ? "track-settings-item active" : "track-settings-item"}
                            onClick={() => { setActiveTrackIndex(index); setMessage(""); }}
                          >
                            <span className="track-order">{index + 1}</span>
                            <span className="track-settings-meta">
                              <strong>{track.title}</strong>
                              <small>{formatTrackSettingsSummary(eff, available, timeZone)}</small>
                            </span>
                            <span className={eff.custom ? "pill admin-pill-accent" : "pill"}>{eff.custom ? "Custom" : "Default"}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="track-editor-card">
                      <div className="track-editor-header">
                        <div>
                          <div className="track-editor-badges">
                            <span className="pill">Track {safeActiveTrackIndex + 1} of {tracks.length}</span>
                            <span className={activeEff.custom ? "pill admin-pill-accent" : "pill"}>{activeEff.custom ? "Custom settings" : "Using default settings"}</span>
                          </div>
                          <h3>{activeTrack.title}</h3>
                          {activeTrack.artist && <small>{activeTrack.artist}</small>}
                        </div>
                        <div className="account-controls">
                          <Button className="secondary" disabled={safeActiveTrackIndex === 0} onClick={() => { setActiveTrackIndex(safeActiveTrackIndex - 1); setMessage(""); }}>Prev track</Button>
                          <Button className="secondary" disabled={safeActiveTrackIndex >= tracks.length - 1} onClick={() => { setActiveTrackIndex(safeActiveTrackIndex + 1); setMessage(""); }}>Next track</Button>
                          {activeEff.custom && <Button className="secondary" onClick={() => resetTrackSettings(activeTrack)}>Reset to default</Button>}
                          <Button className="secondary" onClick={() => applyTrackSettingsToAll(activeTrack)}>Apply to all tracks</Button>
                        </div>
                      </div>

                      <div className="track-start-box">
                        <div className="label-row">
                          <strong>Start time for this track ({timeZone.replaceAll("_", " ")})</strong>
                          <div className="track-start-mode">
                            <button
                              type="button"
                              className={!activeEff.start ? "mode-chip active" : "mode-chip"}
                              onClick={() => updateTrackSettings(activeTrack, () => ({ start: "", startOffset: undefined }))}
                            >
                              Auto-sequence in batch order
                            </button>
                            <button
                              type="button"
                              className={activeEff.start ? "mode-chip active" : "mode-chip"}
                              onClick={() => updateTrackSettings(activeTrack, () => ({
                                start: activeEff.start || (start ? start.toFormat(localTimeFormat) : currentStart(timeZone).start),
                                startOffset: activeEff.start ? activeEff.startOffset : timing.startOffset,
                              }))}
                            >
                              Custom start date &amp; time
                            </button>
                          </div>
                        </div>
                        {activeEff.start ? (
                          <div className="form-grid track-start-grid">
                            <div className="start-time-field">
                              <div className="label-row">
                                <label htmlFor="track-start-time">Track start time</label>
                                <div className="track-start-links">
                                  <button type="button" className="text-button" onClick={() => { const nowStart = currentStart(timeZone); updateTrackSettings(activeTrack, () => ({ start: nowStart.start, startOffset: nowStart.startOffset })); }}>Use current time</button>
                                  <button type="button" className="text-button" onClick={() => updateTrackSettings(activeTrack, () => ({ start: "", startOffset: undefined }))}>Auto-sequence</button>
                                </div>
                              </div>
                              <input
                                id="track-start-time"
                                type="datetime-local"
                                value={activeEff.start}
                                onChange={(event) => updateTrackSettings(activeTrack, () => ({ start: event.target.value, startOffset: undefined }))}
                              />
                            </div>
                            {trackStartOptions.length > 1 && (
                              <div className="time-zone-select">
                                <label htmlFor="track-start-offset">Clock time occurs twice on this date</label>
                                <select
                                  id="track-start-offset"
                                  value={trackStartResolved?.offset ?? trackStartOptions[0].offset}
                                  onChange={(event) => updateTrackSettings(activeTrack, () => ({ startOffset: Number(event.target.value) }))}
                                >
                                  {trackStartOptions.map((option, index) => (
                                    <option key={option.offset} value={option.offset}>
                                      {index === 0 ? "First occurrence" : "Second occurrence"} · UTC{option.toFormat("ZZ")}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>
                        ) : (
                          <small className="outcome">Runs automatically in batch order ({timing.trackGap} min after the previous track finishes).</small>
                        )}
                      </div>

                      <div className="form-grid">
                        <label>Minutes between accounts<input type="number" min={1} max={10080} value={activeEff.accountGap} onChange={(event) => updateTrackSettings(activeTrack, () => ({ accountGap: Math.min(10080, Math.max(1, Math.trunc(event.target.valueAsNumber || 1))) }))} /></label>
                        <label>Auto-unrepost<select disabled={!activeEff.engagement.repost} value={activeEff.removeAfter} onChange={(event) => updateTrackSettings(activeTrack, () => ({ removeAfter: Number(event.target.value) }))}><option value={0}>Never</option><option value={12}>After 12 hours</option><option value={24}>After 24 hours</option><option value={48}>After 48 hours</option><option value={168}>After 7 days</option></select></label>
                      </div>

                      <fieldset className="action-options">
                        <legend>Accounts for this track ({activeTargets.length} selected)</legend>
                        <div className="account-select-bar track-account-bar">
                          <span>{activeTargets.length} of {available.length} accounts enabled</span>
                          <div className="account-controls">
                            <Button className="secondary" disabled={!available.length || activeTargets.length === available.length} onClick={() => updateTrackSettings(activeTrack, () => ({ accounts: available.map(({ id, name }) => id ?? name) }))}>Select all</Button>
                            <Button className="secondary" disabled={!activeTargets.length} onClick={() => updateTrackSettings(activeTrack, () => ({ accounts: [] }))}>Clear</Button>
                          </div>
                        </div>
                        <div className="option-items">
                          {available.map((account) => {
                            const accountKey = account.id ?? account.name;
                            const checked = activeEff.accounts.includes(accountKey);
                            return (
                              <label key={accountKey}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(event) => {
                                    const nextSet = new Set(activeEff.accounts);
                                    if (event.target.checked) nextSet.add(accountKey);
                                    else nextSet.delete(accountKey);
                                    const ordered = available.map((item) => item.id ?? item.name).filter((itemKey) => nextSet.has(itemKey));
                                    updateTrackSettings(activeTrack, () => ({ accounts: ordered }));
                                  }}
                                />
                                {account.name}
                              </label>
                            );
                          })}
                        </div>
                      </fieldset>

                      <EngagementFields
                        engagement={activeEff.engagement}
                        targets={activeTargets}
                        scopeLabel={activeTrack.title}
                        onChange={(patch) => updateTrackSettings(activeTrack, (current) => ({ engagement: { ...current.engagement, ...patch } }))}
                      />
                    </div>
                  </>}
                </>;
              })()}
              {step === 3 && <><h2>Review your schedule</h2><p>Review the account, target, action, time, and exact comment before saving.</p><ActionTable actions={preview} timeZone={timeZone} /></>}
              {message && <p className="feedback" role="status">{message}</p>}
            </div>
            <footer className="wizard-footer">{step > 0 ? <Button className="secondary" onClick={() => { setStep(step - 1); setMessage(""); }}><ArrowLeft size={16} /> Back</Button> : <span>Step 1 of 4</span>}<Button className="primary" disabled={busy} onClick={next}>{step === 3 ? "Save schedule" : `Continue to ${steps[step + 1].name.toLowerCase()}`} {step === 3 ? <Check size={16} /> : <ArrowRight size={16} />}</Button></footer>
          </section>
          <aside className="panel overview"><div className="overview-title"><span className="overview-icon"><Activity size={17} /></span><div><h2>Schedule overview</h2><small>Updates as you build</small></div></div>
            <dl><div><dt><Music2 size={16} /> Tracks</dt><dd>{tracks.length}</dd></div><div><dt><Users size={16} /> Accounts</dt><dd>{usedAccountsCount}</dd></div><div><dt><Repeat2 size={16} /> Planned actions</dt><dd>{preview.filter(({ status }) => status === "Planned").length}</dd></div></dl>
            <div className="timezone"><Clock3 size={16} /><div><strong>Schedule time zone</strong><small>{timeZone.replaceAll("_", " ")}{start ? ` · UTC${start.toFormat("ZZ")}` : ""}</small></div></div>
          </aside></div>
        </>}

        {(!live || workspaceLoaded) && activeView === "Calendar" && <section className="panel standalone"><div className="calendar-zone"><TimeZoneSelect value={timeZone} onChange={changeTimeZone} /></div><Calendar actions={actions} timeZone={timeZone} /></section>}
        {(!live || workspaceLoaded) && activeView === "Campaign results" && <>
          {message && <p className="feedback" role="status">{message}</p>}
          <CampaignResults
            actions={actions}
            accounts={available}
            timeZone={timeZone}
            onChangeTimeZone={changeTimeZone}
            availableTimeZones={availableTimeZones}
            onCancel={cancel}
            onRefresh={live ? () => { void run(refreshWorkspace); } : undefined}
            busy={busy}
          />
        </>}
        {(!live || workspaceLoaded) && activeView === "Action log" && <section className="panel standalone"><div className="section-title"><h2>Schedule proof</h2><div className="log-controls"><TimeZoneSelect value={timeZone} onChange={changeTimeZone} /><Button className="secondary" disabled={!actions.length} onClick={exportCsv}><ArrowDownToLine size={16} /> Export CSV</Button></div></div>
          {message && <p className="feedback" role="status">{message}</p>}
          <ActionTable actions={actions} timeZone={timeZone} onCancel={cancel} busy={busy} />
        </section>}
        {(!live || workspaceLoaded) && activeView === "Accounts" && (
          <div className="campaign-stack">
            <div className="admin-stats">
              <div className="admin-stat-card">
                <span>Added accounts</span>
                <strong>{available.length}</strong>
                <small>{live ? "Connected SoundCloud channels" : "Sample channels"}</small>
              </div>
              <div className="admin-stat-card">
                <span>Total followers</span>
                <strong>{available.reduce((sum, acc) => sum + acc.followers, 0).toLocaleString()}</strong>
                <small>Combined reach across added accounts</small>
              </div>
            </div>
            <section className="panel standalone"><div className="section-title"><div className="label-row"><h2>{live ? "Connected accounts" : "Preview accounts"}</h2><span className="pill admin-pill-accent">{available.length} {available.length === 1 ? "account" : "accounts"} added</span></div><div className="account-controls"><Button className="secondary" disabled={busy || !available.length} onClick={syncAllAccounts}><RefreshCw size={15} /> Sync accounts</Button>{live && <a className="button primary" href="/auth/soundcloud/connect"><Plus size={16} /> Connect SoundCloud</a>}</div></div>{message && <p className="feedback" role="status">{message}</p>}{!available.length && <p>Connect an account to import tracks and schedule reposts.</p>}<div className="account-list">{available.map((account) => <div key={account.id ?? account.name} className="account-row"><span className={`avatar ${account.color}`}>{account.avatar?.startsWith("https://") ? <img src={account.avatar} alt="" width={37} height={37} /> : account.initials}</span><span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers · Active</small></span>{live ? <div className="account-controls"><Button className="secondary" disabled={busy} onClick={() => manageAccount("refresh", account.id)}><RefreshCw size={14} /> Sync</Button><Button className="secondary" disabled={busy} onClick={() => manageAccount("disconnect", account.id)}>Disconnect</Button></div> : <span className="pill">Sample</span>}</div>)}</div></section>
          </div>
        )}
        {(!live || workspaceLoaded) && activeView === "Account settings" && <div className="settings-stack">
          {message && <p className="feedback" role="status">{message}</p>}
          {live && !profile.emailVerified && <section className="panel standalone verification-banner" role="alert">
            <div className="settings-header">
              <div>
                <h2>{savedEmail ? "Verify your email address to unlock Studio" : "Complete your account setup"}</h2>
                <p>{savedEmail ? `Enter the 6-digit code sent to ${savedEmail} (or open the verification link in your email) before using the platform.` : "Add and verify your email address and password below before using Growmusicians Studio."}</p>
              </div>
              <span className="pill">{savedEmail ? "Verification required" : "Setup required"}</span>
            </div>
            {savedEmail && <div className="verification-box">
              {displayCode && <p className="verification-code-notice">Verification code (email delivery not configured): <strong>{displayCode}</strong></p>}
              <div className="verification-row">
                <label>6-digit verification code<input type="text" inputMode="numeric" pattern="\d{6}" maxLength={6} placeholder="123456" value={verificationCodeInput} onChange={(event) => setVerificationCodeInput(event.target.value)} /></label>
                <div className="account-controls">
                  <Button className="primary" disabled={busy} onClick={verifyEmailCode}>Verify email</Button>
                  <Button className="secondary" disabled={busy} onClick={resendVerification}>Resend verification email</Button>
                </div>
              </div>
            </div>}
          </section>}

          <section className="panel standalone">
            <div className="settings-header">
              <div>
                <h2>Personal details &amp; Email login</h2>
                <p>Save and verify your email and password so you can always access your account even if a SoundCloud account is disconnected or removed.</p>
              </div>
              <span className="pill">{profile.emailVerified ? "Email verified" : savedEmail ? "Pending verification" : "Email required"}</span>
            </div>
            <div className="form-grid">
              <label>Email address<input type="email" maxLength={200} placeholder="you@example.com" value={profile.email} onChange={(event) => setProfile({ ...profile, email: event.target.value })} /></label>
              <label>Confirm email address<input type="email" maxLength={200} placeholder="user@me.com" value={confirmEmail} onChange={(event) => setConfirmEmail(event.target.value)} /></label>
              <label>First name<input type="text" maxLength={100} placeholder="First name" value={profile.firstName} onChange={(event) => setProfile({ ...profile, firstName: event.target.value })} /></label>
              <label>Last name<input type="text" maxLength={100} placeholder="Last name" value={profile.lastName} onChange={(event) => setProfile({ ...profile, lastName: event.target.value })} /></label>
              <label>Address<input type="text" maxLength={300} placeholder="Sample Address, Sample City, CA 12345" value={profile.address} onChange={(event) => setProfile({ ...profile, address: event.target.value })} /></label>
              <label>Country<select value={profile.country} onChange={(event) => setProfile({ ...profile, country: event.target.value })}>{countryOptions.map((country) => <option key={country} value={country}>{country}</option>)}</select></label>
              <label>{profile.hasPassword ? "Change password (optional)" : "Password"}<input type="password" minLength={8} maxLength={200} placeholder={profile.hasPassword ? "Leave blank to keep current password" : "At least 8 characters"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" /></label>
              <label>Confirm password<input type="password" minLength={8} maxLength={200} placeholder="Re-enter password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" /></label>
            </div>
            <label className="settings-check"><input type="checkbox" checked={profile.marketingEmails} onChange={(event) => setProfile({ ...profile, marketingEmails: event.target.checked })} /> Receive marketing emails and important account updates</label>
            <div className="settings-footer"><Button className="primary" disabled={busy} onClick={savePersonalDetails}>{live && !profile.emailVerified ? "Save & send verification email" : "Save"}</Button></div>
          </section>
        </div>}
        {(!live || workspaceLoaded) && activeView === "Super admin" && (!live || profile.isAdmin) && <SuperAdminPanel live={live} timeZone={timeZone} onWorkspaceChange={refreshWorkspace} />}
        <div className="footer-note"><AudioLines size={15} /> Growmusicians Studio</div>
      </main>
    </div>
  </div>;
}

function formatTrackSettingsSummary(
  eff: ReturnType<typeof getEffectiveTrackSettings>,
  allAccounts: Account[],
  timeZone: string,
) {
  const formatAction = (label: string, limit?: number | null) => (limit ? `${label} (${limit})` : label);
  const names: string[] = [];
  if (eff.engagement.repost) names.push(formatAction("Repost", eff.engagement.repostLimit));
  if (eff.engagement.like) names.push(formatAction("Like", eff.engagement.likeLimit));
  if (eff.engagement.comment) names.push(formatAction("Comment", eff.engagement.commentLimit));
  if (eff.engagement.follow) names.push(formatAction("Follow", eff.engagement.followLimit));
  const actionLabel = names.length ? names.join(", ") : "No actions";
  const count = eff.accounts.filter((key) => allAccounts.some(({ id, name }) => (id ?? name) === key)).length;
  const startDt = eff.start ? resolveScheduleStart({ start: eff.start, timeZone, startOffset: eff.startOffset }) : undefined;
  const startLabel = startDt ? startDt.setZone(timeZone).toFormat("dd MMM HH:mm") : "Auto-sequence";
  const parts = [startLabel, `${count} ${count === 1 ? "account" : "accounts"}`, actionLabel, `${eff.accountGap}m gap`];
  if (eff.engagement.repost && eff.removeAfter > 0) parts.push(`Unrepost ${eff.removeAfter}h`);
  return parts.join(" · ");
}

const actionConfigs = [
  { key: "repost", limitKey: "repostLimit", label: "Repost", unit: "reposts" },
  { key: "like", limitKey: "likeLimit", label: "Like tracks", unit: "likes" },
  { key: "comment", limitKey: "commentLimit", label: "Comment", unit: "comments" },
  { key: "follow", limitKey: "followLimit", label: "Follow track uploaders", unit: "follows" },
] as const;

function EngagementFields({
  engagement,
  targets,
  onChange,
  scopeLabel,
}: {
  engagement: Engagement;
  targets: Account[];
  onChange: (update: Partial<Engagement>) => void;
  scopeLabel?: string;
}) {
  const helpId = useId();
  const commentBoxId = useId();
  const maxAccounts = Math.max(1, targets.length);
  const maxComments = Math.min(maxAccounts, engagement.commentLimit ?? maxAccounts);
  const commentLines = engagement.sharedComment.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return (
    <fieldset className="action-options">
      <legend>{scopeLabel ? `Actions for ${scopeLabel}` : "Actions & quantities"}</legend>
      <div className="option-items">
        {actionConfigs.map(({ key, limitKey, label, unit }) => {
          const enabled = engagement[key];
          const limit = engagement[limitKey] ?? null;
          return (
            <div key={key} className={enabled ? "action-limit-card active" : "action-limit-card"}>
              <label>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => onChange({ [key]: event.target.checked })}
                />
                {label}
              </label>
              {enabled && (
                <div className="action-limit-input">
                  <span>How many {unit}</span>
                  <div>
                    <input
                      type="number"
                      min={1}
                      max={maxAccounts}
                      placeholder={`All (${targets.length})`}
                      aria-label={`How many ${unit}`}
                      value={limit ?? ""}
                      onChange={(event) => {
                        const raw = event.target.value;
                        if (raw === "") {
                          onChange({ [limitKey]: null });
                          return;
                        }
                        const parsed = Math.trunc(event.target.valueAsNumber || 1);
                        const clamped = Math.max(1, Math.min(maxAccounts, parsed));
                        if (limitKey === "commentLimit") {
                          const currentNonEmpty = engagement.sharedComment.split(/\r?\n/).filter((line) => line.trim());
                          if (currentNonEmpty.length > clamped) {
                            onChange({ commentLimit: clamped, sharedComment: currentNonEmpty.slice(0, clamped).join("\n") });
                            return;
                          }
                        }
                        onChange({ [limitKey]: clamped });
                      }}
                    />
                    {limit !== null && (
                      <button type="button" className="text-button" onClick={() => onChange({ [limitKey]: null })}>
                        All
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {engagement.comment && <div className="comment-options">
        <div className="label-row">
          <label htmlFor={commentBoxId}>{scopeLabel ? "Comments for this track (one per line)" : "Comments (one per line)"}</label>
          <span className="comment-count">{commentLines.length} / {maxComments} {maxComments === 1 ? "comment" : "comments"}</span>
        </div>
        <textarea
          id={commentBoxId}
          rows={Math.min(8, Math.max(2, maxComments))}
          maxLength={50000}
          placeholder={"Fire track!\nClean mix and heavy bass!\nBig tune!"}
          value={engagement.sharedComment}
          onChange={(event) => {
            const rawLines = event.target.value.split(/\r?\n/);
            const filled = rawLines.filter((line) => line.trim());
            const nextValue = filled.length > maxComments
              ? filled.slice(0, maxComments).join("\n")
              : rawLines.length > maxComments
                ? rawLines.slice(0, maxComments).join("\n")
                : event.target.value;
            onChange({ sharedComment: nextValue });
          }}
        />
        <small className="comment-pool-hint">
          Each line is posted by 1 SoundCloud account (up to {maxComments} {maxComments === 1 ? "comment" : "comments"}).
        </small>
      </div>}
      <label className="dedupe-option"><input type="checkbox" disabled={!engagement.repost} checked={engagement.removeDuplicates} aria-describedby={helpId} onChange={(event) => onChange({ removeDuplicates: event.target.checked })} /> Remove duplicates</label>
      <small id={helpId}>Skip a repost if this account already reposted the track in a previous schedule, even if it was later removed.</small>
    </fieldset>
  );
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
