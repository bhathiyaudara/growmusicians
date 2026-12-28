"use client";

import { useMemo, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGrid from "@fullcalendar/daygrid";
import luxonPlugin from "@fullcalendar/luxon3";
import { DateTime } from "luxon";
import { campaignKey, groupCampaigns } from "./campaign-results";
import type { Action } from "./scheduler";
import { ActionTable, TimeZoneSelect } from "./shared";

type Day = { day: string; key: string; title: string; counts: Partial<Record<Action["kind"], number>>; done: number; total: number; failed: number };

export default function ScheduleCalendar({ actions, timeZone, onChangeTimeZone }: { actions: Action[]; timeZone: string; onChangeTimeZone: (zone: string) => void }) {
  const [campaign, setCampaign] = useState("all");
  const [kind, setKind] = useState<"all" | Action["kind"]>("all");
  const [selected, setSelected] = useState<{ day: string; key: string } | null>(null);
  const campaigns = useMemo(() => groupCampaigns(actions), [actions]);

  // One card per campaign per day, instead of one line per action.
  const { events, dayOf } = useMemo(() => {
    const days = new Map<string, Day>();
    const dayOf = new Map<string, string>();
    for (const item of campaigns) {
      if (campaign !== "all" && item.key !== campaign) continue;
      for (const action of item.items) {
        if (action.status === "Cancelled" || (kind !== "all" && action.kind !== kind)) continue;
        const day = DateTime.fromISO(action.at).setZone(timeZone).toISODate()!;
        dayOf.set(action.id, day);
        const id = `${day}|${item.key}`;
        const entry = days.get(id) ?? { day, key: item.key, title: item.title, counts: {}, done: 0, total: 0, failed: 0 };
        entry.counts[action.kind] = (entry.counts[action.kind] ?? 0) + 1;
        entry.total += 1;
        if (action.status === "Completed") entry.done += 1;
        if (action.status === "Failed") entry.failed += 1;
        days.set(id, entry);
      }
    }
    const events = [...days].map(([id, entry]) => ({ id, title: entry.title, start: entry.day, allDay: true, extendedProps: entry }));
    return { events, dayOf };
  }, [campaigns, campaign, kind, timeZone]);

  const details = selected
    ? actions.filter((action) => campaignKey(action) === selected.key && dayOf.get(action.id) === selected.day).sort((a, b) => a.at.localeCompare(b.at))
    : [];

  return <>
    <div className="calendar-filters">
      <label className="time-zone-select">Campaign<select value={campaign} onChange={(event) => { setCampaign(event.target.value); setSelected(null); }}>
        <option value="all">All campaigns</option>
        {campaigns.map((item) => <option key={item.key} value={item.key}>{item.title}</option>)}
      </select></label>
      <label className="time-zone-select">Action<select value={kind} onChange={(event) => setKind(event.target.value as "all" | Action["kind"])}>
        <option value="all">All actions</option>
        {["Repost", "Like", "Comment", "Follow", "Unrepost"].map((value) => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <TimeZoneSelect value={timeZone} onChange={onChangeTimeZone} />
    </div>
    <FullCalendar
      plugins={[dayGrid, luxonPlugin]}
      initialView="dayGridMonth"
      timeZone={timeZone}
      headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,dayGridWeek" }}
      height="auto"
      dayMaxEvents={3}
      events={events}
      eventClick={({ event }) => setSelected({ day: event.extendedProps.day, key: event.extendedProps.key })}
      eventContent={({ event }) => {
        const entry = event.extendedProps as Day;
        return <div className="day-card">
          <strong>{event.title}</strong>
          <span>{Object.entries(entry.counts).map(([name, count]) => `${count} ${name.toLowerCase()}${count === 1 ? "" : "s"}`).join(", ")}</span>
          <b>{entry.done}/{entry.total} done{entry.failed ? ` · ${entry.failed} failed` : ""}</b>
        </div>;
      }}
    />
    <p>Click a card to see every account and time for that day.</p>
    {selected && details.length > 0 && <section aria-live="polite">
      <h2 style={{ marginTop: 20 }}>{DateTime.fromISO(selected.day).toFormat("cccc, dd LLL")} — {details[0].track}</h2>
      <ActionTable key={`${selected.day}|${selected.key}`} actions={details} timeZone={timeZone} />
    </section>}
  </>;
}
