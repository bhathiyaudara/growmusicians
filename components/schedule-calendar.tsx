"use client";

import FullCalendar from "@fullcalendar/react";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import luxonPlugin from "@fullcalendar/luxon3";
import type { Action } from "./scheduler";

export default function ScheduleCalendar({ actions, timeZone }: { actions: Action[]; timeZone: string }) {
  return <FullCalendar
    plugins={[dayGrid, timeGrid, luxonPlugin]}
    initialView="dayGridMonth"
    timeZone={timeZone}
    headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,timeGridWeek" }}
    height="auto"
    events={actions.filter(({ status }) => status === "Planned").map(({ id, kind, track, account, at }) => ({ id, title: `${kind} · ${track} · ${account}`, start: at }))}
  />;
}
