"use client";

import { useId } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "./button";
import { Pager, usePaged } from "./lists";
import { formatTime, ZONE, type Action } from "./scheduler";

export const availableTimeZones: string[] = Intl.supportedValuesOf?.("timeZone") ?? [
  "Africa/Johannesburg", "America/Chicago", "America/Los_Angeles", "America/New_York", "America/Sao_Paulo",
  "Asia/Colombo", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/Berlin", "Europe/London",
];

export function TimeZoneSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
  const zones = [...new Set([value, ZONE, ...availableTimeZones])].filter((zone) => zone !== "UTC").sort();
  return <div className="time-zone-select"><label htmlFor={id}>Time zone</label>
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      {["UTC", ...zones].map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </select>
  </div>;
}

export function ActionTable({ actions, timeZone, onCancel, busy }: { actions: Action[]; timeZone: string; onCancel?: (action: Action) => void; busy?: boolean }) {
  const paged = usePaged(actions, 25);
  if (!actions.length) return <div className="empty compact"><CalendarDays size={22} /><strong>No actions on this schedule yet</strong></div>;
  return <><div className="table-scroll"><table><thead><tr><th>Track / artist</th><th>Account</th><th>Action</th><th>Scheduled time</th><th>Status</th>{onCancel && <th><span className="sr-only">Controls</span></th>}</tr></thead>
    <tbody>{paged.items.map((action) => <tr key={action.id}><td>{action.url.startsWith("https://") ? <a className="track-link" href={action.url} target="_blank" rel="noopener noreferrer">{action.track}</a> : action.track}</td><td>{action.account}</td><td>{action.kind}{action.comment && <small className="outcome action-comment">{action.comment}</small>}</td><td>{formatTime(action.at, timeZone)}</td><td><span className={`pill ${action.status === "Completed" ? "admin-pill-accent" : action.status === "Failed" ? "admin-pill-warn" : ""}`}>{action.status}</span>{action.error && <small className="outcome">{action.error}</small>}{action.executedAt && <small className="outcome">{formatTime(action.executedAt, timeZone)}</small>}</td>{onCancel && <td>{action.status === "Planned" && <Button className="text-button" disabled={busy} onClick={() => onCancel(action)}>Cancel</Button>}</td>}</tr>)}</tbody></table></div>
    <Pager {...paged} /></>;
}
