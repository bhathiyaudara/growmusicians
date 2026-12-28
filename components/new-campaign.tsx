"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { DateTime } from "luxon";
import { Button } from "./button";
import { Avatar, filterByName, Pager, usePaged } from "./lists";
import { applyRepostHistory, defaultEngagement, formatTime, getTrackKey, localTimeFormat, planSchedule, resolveScheduleStart, type Account, type Action, type Engagement, type Timing, type Track } from "./scheduler";
import { ActionTable, TimeZoneSelect } from "./shared";
import TrackPicker from "./track-picker";

const startPicks = [["Now", 0], ["In 5 min", 5], ["In 30 min", 30], ["In 1 hour", 60], ["In 6 hours", 360], ["In 12 hours", 720], ["In 1 day", 1440]] as const;
const durations = [["30 min", 30], ["1 hour", 60], ["6 hours", 360], ["1 day", 1440], ["2 days", 2880], ["3 days", 4320], ["7 days", 10080], ["14 days", 20160], ["30 days", 43200]] as const;

// Same limits the scheduler enforces when it runs actions.
const dailyPlatformLimit = 450;
const steps = ["Song", "Accounts", "Settings", "Review"];

/** Largest number of these times that fall inside any 24 hours. */
function busiestDay(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let end = 0, start = 0; end < sorted.length; end += 1) {
    while (sorted[end] - sorted[start] >= 86_400_000) start += 1;
    best = Math.max(best, end - start + 1);
  }
  return best;
}

export type CampaignRequest = { tracks: Track[]; accounts: string[]; timing: Timing; preview: Action[] };

type Props = {
  live: boolean;
  accounts: Account[];
  actions: Action[];
  timeZone: string;
  onChangeTimeZone: (zone: string) => void;
  busy: boolean;
  /** Result or error from the last save, shown beside the button. */
  notice: string;
  /** Resolves true once saved, so the form can reset. */
  onSave: (request: CampaignRequest) => Promise<boolean>;
};

export default function NewCampaign({ live, accounts, actions, timeZone, onChangeTimeZone, busy, notice, onSave }: Props) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<number | null>(30);
  const [custom, setCustom] = useState("");
  const [duration, setDuration] = useState(1440);
  const [removeAfter, setRemoveAfter] = useState(0);
  const [engagement, setEngagement] = useState<Engagement>(() => ({ ...defaultEngagement, repost: true, like: true, comment: true }));
  const [now, setNow] = useState(() => Date.now());
  const [step, setStep] = useState(0);
  const reviewing = step === 3;
  const [message, setMessage] = useState("");

  // Keep "in 5 minutes" style picks relative to the current time until the review is open.
  useEffect(() => {
    if (reviewing) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [reviewing]);

  const previousZone = useRef(timeZone);
  useEffect(() => {
    const from = previousZone.current;
    previousZone.current = timeZone;
    if (from === timeZone) return;
    setCustom((value) => resolveScheduleStart({ start: value, timeZone: from })?.setZone(timeZone).toFormat(localTimeFormat) ?? value);
  }, [timeZone]);

  const startText = pick === null ? custom : DateTime.fromMillis(now + pick * 60_000, { zone: timeZone }).toFormat(localTimeFormat);
  const byKey = useMemo(() => new Map(accounts.map((account) => [account.id ?? account.name, account])), [accounts]);
  // Accounts that already reposted this song, or are scheduled to, are left out while "Remove duplicates" is on.
  const songKey = tracks[0] ? getTrackKey(tracks[0]) : null;
  const reposted = useMemo(() => new Set(songKey && engagement.repost && engagement.removeDuplicates
    ? actions.filter(({ kind, status, trackUrn }) => kind === "Repost" && trackUrn === songKey && (status === "Completed" || status === "Planned" || status === "Running")).map(({ accountId }) => accountId)
    : []), [actions, songKey, engagement.repost, engagement.removeDuplicates]);
  const eligible = useMemo(() => accounts.filter(({ id, name }) => !reposted.has(id ?? name)), [accounts, reposted]);
  const hiddenCount = accounts.length - eligible.length;
  const targets = useMemo(() => selected.filter((key) => !reposted.has(key)).flatMap((key) => byKey.get(key) ?? []), [selected, byKey, reposted]);
  const timing: Timing = useMemo(
    () => ({ start: startText, timeZone, accountGap: 60, trackGap: 60, duration, removeAfter, engagement }),
    [startText, timeZone, duration, removeAfter, engagement],
  );
  const history = useMemo(
    () => actions.filter(({ kind, status, accountId, trackUrn }) => kind === "Repost" && status === "Completed" && accountId && trackUrn),
    [actions],
  );
  const likeHistory = useMemo(
    () => actions.filter(({ kind, status, accountId, trackUrn }) => kind === "Like" && status === "Completed" && accountId && trackUrn),
    [actions],
  );
  const preview = useMemo(() => {
    const plan = planSchedule(tracks, targets, timing, accounts);
    return applyRepostHistory(plan, engagement.removeDuplicates ? history : [], likeHistory);
  }, [tracks, targets, timing, accounts, engagement.removeDuplicates, history, likeHistory]);
  const planned = preview.filter(({ status }) => status === "Planned");

  const overLimit = (["Repost", "Like"] as const).filter((kind) => {
    if (!planned.some((action) => action.kind === kind)) return false;
    const kinds: Action["kind"][] = kind === "Repost" ? ["Repost", "Unrepost"] : ["Like"];
    const times = [...planned, ...actions.filter(({ status }) => status === "Planned")]
      .filter((action) => kinds.includes(action.kind))
      .map((action) => Date.parse(action.at));
    return busiestDay(times) > dailyPlatformLimit;
  });

  const matches = filterByName(eligible, search);
  const paged = usePaged(matches);

  function change<T>(setter: (value: T) => void) {
    return (value: T) => { setter(value); setMessage(""); };
  }
  const updateEngagement = (update: Partial<Engagement>) => change(setEngagement)({ ...engagement, ...update });
  const toggle = (key: string, on: boolean) => change(setSelected)(on ? [...selected, key] : selected.filter((item) => item !== key));

  function problem(upTo = 2): string | null {
    if (!tracks.length) return "Add a song first.";
    if (upTo === 0) return null;
    if (!targets.length) return "Choose at least one account.";
    if (upTo === 1) return null;
    const start = resolveScheduleStart(timing);
    if (!start || start.toMillis() < Date.now() - 15 * 60_000) return "Choose a start time that is now or later.";
    if (![engagement.repost, engagement.like, engagement.comment, engagement.follow].some(Boolean)) return "Select at least one action.";
    if (engagement.comment) {
      const lines = engagement.sharedComment.split(/\r?\n/).filter((line) => line.trim()).length;
      const max = Math.min(targets.length, engagement.commentLimit ?? targets.length);
      if (!lines) return "Enter at least one comment, or untick Comment.";
      if (engagement.commentLimit && lines !== max) return `Enter ${max} comments, one per line (${lines}/${max} entered).`;
      if (lines > max) return `You can add at most ${max} comments.`;
    }
    if (live && engagement.follow && tracks.some((track) => !track.artistUrn)) return "Add the song again (missing uploader) before scheduling follows.";
    if (!preview.length) return "Nothing to schedule. Check the start time and actions.";
    return null;
  }

  function goTo(next: number) {
    setMessage("");
    if (next === 3) setNow(Date.now());
    setStep(next);
    window.scrollTo(0, 0);
  }

  function next() {
    const issue = problem(step);
    if (issue) return setMessage(issue);
    goTo(step + 1);
  }

  async function save() {
    if (pick !== null && Date.now() - now > 10 * 60_000) {
      setNow(Date.now());
      return setMessage("Times were updated to the current time. Check them and confirm again.");
    }
    const issue = problem();
    if (issue) return setMessage(issue);
    const saved = await onSave({ tracks, accounts: targets.map((account) => account.id ?? account.name), timing, preview });
    if (!saved) return;
    setTracks([]);
    setSelected([]);
    setSearch("");
    setPick(0);
    setStep(0);
    setEngagement((current) => ({ ...current, sharedComment: "" }));
  }

  const times = planned.map(({ at }) => at);
  const start = resolveScheduleStart(timing);

  return <>
    <ol className="stepper">{steps.map((name, index) => <li key={name}>
      <button type="button" className={index === step ? "current" : ""} disabled={index > step} aria-current={index === step ? "step" : undefined} onClick={() => goTo(index)}>
        <span className="step-icon">{index < step ? <Check size={18} /> : index + 1}</span><strong>{name}</strong>
      </button>
    </li>)}</ol>
    <div className="schedule-layout">
    <div className="form-stack">
      {step === 0 && <section className="panel standalone">
        <h2>Choose your song</h2>
        <TrackPicker live={live} tracks={tracks} onChange={change(setTracks)} />
      </section>}

      {step === 1 && <section className="panel standalone">
        <h2>Select accounts</h2>
        <div className="account-select-bar">
          <span>{targets.length} of {eligible.length} selected</span>
          <div className="account-controls">
            <Button className="secondary" disabled={!eligible.length || targets.length === eligible.length} onClick={() => change(setSelected)(eligible.map(({ id, name }) => id ?? name))}>Select all {eligible.length}</Button>
            <Button className="secondary" disabled={!targets.length} onClick={() => change(setSelected)([])}>Clear</Button>
          </div>
        </div>
        {hiddenCount > 0 && <p className="warning">{hiddenCount} {hiddenCount === 1 ? "account is" : "accounts are"} hidden because {hiddenCount === 1 ? "it" : "they"} already reposted this song or {hiddenCount === 1 ? "is" : "are"} scheduled to.</p>}
        <input type="search" className="list-search" placeholder="Search accounts by name" aria-label="Search accounts by name" value={search} onChange={(event) => { setSearch(event.target.value); paged.setPage(1); }} />
        <div className="account-list">
          {paged.items.map((account) => {
            const key = account.id ?? account.name;
            return <label key={key} className="account-row">
              <Avatar account={account} name={account.name} />
              <span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers</small></span>
              <input type="checkbox" checked={selected.includes(key)} onChange={(event) => toggle(key, event.target.checked)} />
            </label>;
          })}
          {!matches.length && <p>{!accounts.length ? "Connect a SoundCloud account first." : !eligible.length ? "Every account has already reposted this song." : "No account matches that name."}</p>}
        </div>
        <Pager {...paged} />
      </section>}

      {step === 2 && <><section className="panel standalone">
        <h2>Start</h2>
        <div className="chips">
          {startPicks.map(([label, minutes]) => <button key={minutes} type="button" aria-pressed={pick === minutes} className={pick === minutes ? "chip active" : "chip"} onClick={() => { setNow(Date.now()); change(setPick)(minutes); }}>{label}</button>)}
          <button type="button" aria-pressed={pick === null} className={pick === null ? "chip active" : "chip"} onClick={() => { setCustom(startText); change(setPick)(null); }}>Pick date &amp; time</button>
        </div>
        {pick === null
          ? <label className="inline-field">Start time <input type="datetime-local" value={custom} onChange={(event) => change(setCustom)(event.target.value)} /></label>
          : start && <p>Starts {start.toFormat("dd MMM, HH:mm")}</p>}
      </section>

      <section className="panel standalone">
        <h2>Finish within</h2>
        <p>All selected accounts act at random, uneven times inside this window.</p>
        <div className="chips">
          {durations.map(([label, minutes]) => <button key={minutes} type="button" aria-pressed={duration === minutes} className={duration === minutes ? "chip active" : "chip"} onClick={() => change(setDuration)(minutes)}>{label}</button>)}
        </div>
        <label className="inline-field">Or choose days
          <select value={duration % 1440 === 0 ? duration / 1440 : ""} onChange={(event) => change(setDuration)(Number(event.target.value) * 1440)}>
            <option value="" disabled>Under 1 day</option>
            {Array.from({ length: 30 }, (_, index) => index + 1).map((day) => <option key={day} value={day}>{day} {day === 1 ? "day" : "days"}</option>)}
          </select>
        </label>
      </section>

      <section className="panel standalone">
        <h2>Actions</h2>
        <EngagementFields engagement={engagement} targets={targets} onChange={updateEngagement} />
        <details className="more">
          <summary>More options</summary>
          <div className="form-grid">
            <TimeZoneSelect value={timeZone} onChange={onChangeTimeZone} />
            <label>Auto-unrepost<select disabled={!engagement.repost} value={removeAfter} onChange={(event) => change(setRemoveAfter)(Number(event.target.value))}><option value={0}>Never</option><option value={12}>After 12 hours</option><option value={24}>After 24 hours</option><option value={48}>After 48 hours</option><option value={168}>After 7 days</option></select></label>
          </div>
        </details>
      </section></>}

      {reviewing && <section className="panel standalone">
        <h2>Review</h2><p>Check the accounts and times, then confirm.</p>
        <ActionTable actions={preview} timeZone={timeZone} />
      </section>}

      {(message || notice) && <p className="warning" role="alert">{message || notice}</p>}
      <div className="step-buttons">
        {step > 0 ? <Button className="secondary" onClick={() => goTo(step - 1)}><ArrowLeft size={16} /> Back</Button> : <span />}
        {reviewing
          ? <Button className="primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Confirm and schedule"} <Check size={16} /></Button>
          : <Button className="primary" onClick={next}>Next: {steps[step + 1]} <ArrowRight size={16} /></Button>}
      </div>
    </div>

    <aside className="panel overview sticky">
      <h2>Summary</h2>
      <dl>
        <div><dt>Song</dt><dd>{tracks[0]?.title ?? "—"}</dd></div>
        <div><dt>Accounts</dt><dd>{targets.length}</dd></div>
        <div><dt>Actions</dt><dd>{planned.length}</dd></div>
      </dl>
      {times.length > 0 && <small>First: {formatTime(times[0], timeZone)}<br />Last: {formatTime(times[times.length - 1], timeZone)}</small>}
      {overLimit.length > 0 && <p className="warning" role="alert">More than {dailyPlatformLimit} {overLimit.join(" and ").toLowerCase()} actions fall within 24 hours. The extra ones will run later than planned. Choose a longer window or fewer accounts.</p>}
    </aside>
  </div>
  </>;
}

const actionConfigs = [
  { key: "repost", limitKey: "repostLimit", label: "Repost", unit: "reposts" },
  { key: "like", limitKey: "likeLimit", label: "Like tracks", unit: "likes" },
  { key: "comment", limitKey: "commentLimit", label: "Comment", unit: "comments" },
  { key: "follow", limitKey: "followLimit", label: "Follow track uploaders", unit: "follows" },
] as const;

function EngagementFields({ engagement, targets, onChange }: { engagement: Engagement; targets: Account[]; onChange: (update: Partial<Engagement>) => void }) {
  const helpId = useId();
  const commentBoxId = useId();
  const maxAccounts = Math.max(1, targets.length);
  const maxComments = maxAccounts;
  const commentLines = engagement.sharedComment.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return (
    <fieldset className="action-options">
      <legend>What should the accounts do?</legend>
      <div className="option-items">
        {actionConfigs.map(({ key, limitKey, label, unit }) => {
          const enabled = engagement[key];
          const limit = engagement[limitKey] ?? null;
          return (
            <div key={key} className={enabled ? "action-limit-card active" : "action-limit-card"}>
              <label><input type="checkbox" checked={enabled} onChange={(event) => onChange({ [key]: event.target.checked })} />{label}</label>
              {enabled && key === "comment" && (
                <div className="action-limit-input">
                  <span>How many {unit}</span>
                  <div><input type="number" readOnly placeholder="Counts your lines" aria-label={`How many ${unit}`} value={commentLines.length || ""} /></div>
                </div>
              )}
              {enabled && key !== "comment" && (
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
                        if (event.target.value === "") return onChange({ [limitKey]: null });
                        const clamped = Math.max(1, Math.min(maxAccounts, Math.trunc(event.target.valueAsNumber || 1)));
                        onChange({ [limitKey]: clamped });
                      }}
                    />
                    {limit !== null && <button type="button" className="text-button" onClick={() => onChange({ [limitKey]: null })}>All</button>}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {engagement.comment && <div className="comment-options">
        <div className="label-row">
          <label htmlFor={commentBoxId}>Comments (one per line)</label>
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
            onChange({
              sharedComment: filled.length > maxComments
                ? filled.slice(0, maxComments).join("\n")
                : rawLines.length > maxComments ? rawLines.slice(0, maxComments).join("\n") : event.target.value,
            });
          }}
        />
        <small className="comment-pool-hint">Each line is posted by 1 SoundCloud account (up to {maxComments}), at the same time as that account&apos;s repost and like.</small>
      </div>}
      <label className="dedupe-option"><input type="checkbox" disabled={!engagement.repost} checked={engagement.removeDuplicates} aria-describedby={helpId} onChange={(event) => onChange({ removeDuplicates: event.target.checked })} /> Remove duplicates</label>
      <small id={helpId}>Skip a repost if this account already reposted the track in a previous schedule, even if it was later removed.</small>
    </fieldset>
  );
}
