"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Music2, Plus, Search, X } from "lucide-react";
import { Button } from "./button";
import { examples, normalizeTrackLink, parseTrack, type Track } from "./scheduler";

const maximumTracks = 15;
const urlPrefix = /^(?:https?:\/\/|(?:www\.|on\.)?soundcloud\.com(?:\/|$))/i;

type Lookup = { op: "import"; urls: string[] } | { op: "search-tracks"; query: string };
type Result = { query: string; tracks?: Track[]; error?: string };

function parseLookup(query: string): Lookup | string | null {
  if (!query) return null;
  const parts = query.split(/[\s,]+/).filter(Boolean);
  if (parts.some((part) => urlPrefix.test(part))) {
    const urls = parts.map(normalizeTrackLink);
    if (urls.some((url) => url === null)) return "Enter a public SoundCloud track link or paste one link per line.";
    const unique = [...new Set(urls.filter((url) => url !== null))];
    return unique.length <= maximumTracks ? { op: "import", urls: unique } : "Look up to 15 tracks at a time.";
  }
  if (query.length < 3) return "Type at least 3 characters to search.";
  return query.length <= 160 ? { op: "search-tracks", query } : "Use up to 160 characters for a search.";
}

async function lookupTracks(lookup: Lookup, live: boolean, signal: AbortSignal): Promise<Track[]> {
  if (!live) {
    if (lookup.op === "import") return lookup.urls.map(parseTrack).filter((track) => track !== null);
    const query = lookup.query.toLowerCase();
    return examples.filter((track) => `${track.title} ${track.artist ?? ""}`.toLowerCase().includes(query));
  }
  const response = await fetch("/api/workspace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(lookup),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Track lookup failed. Try again.");
  return result.tracks;
}

function TrackIdentity({ track }: { track: Track }) {
  const minutes = Math.floor((track.duration ?? 0) / 60000);
  const seconds = Math.floor((track.duration ?? 0) / 1000) % 60;
  return <>
    <span className="cover">{track.artwork?.startsWith("https://") ? <img src={track.artwork} alt="" width={37} height={37} /> : <Music2 size={19} />}</span>
    <span className="track-identity"><strong>{track.title}</strong><small>{track.artist ?? new URL(track.url).pathname.split("/")[1]}{track.duration ? ` · ${minutes}:${String(seconds).padStart(2, "0")}` : ""}</small></span>
  </>;
}

export default function TrackPicker({ live, tracks, onChange }: { live: boolean; tracks: Track[]; onChange: (tracks: Track[]) => void }) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [retry, setRetry] = useState(0);
  const query = input.trim();
  const lookup = parseLookup(query);
  const current = result?.query === query ? result : null;
  const pending = Boolean(lookup && typeof lookup !== "string" && !current);
  const results = current?.tracks ?? [];
  const selected = new Set(tracks.map((track) => track.urn ?? track.url));
  const unselected = results.filter((track) => !selected.has(track.urn ?? track.url));
  const remaining = maximumTracks - tracks.length;

  useEffect(() => {
    const nextLookup = parseLookup(query);
    if (!nextLookup || typeof nextLookup === "string") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void lookupTracks(nextLookup, live, controller.signal)
        .then((tracks) => { if (!controller.signal.aborted) setResult({ query, tracks }); })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setResult({ query, error: error instanceof Error ? error.message : "Track lookup failed." });
        });
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, live, retry]);

  function add(items: Track[]) {
    const unique = [...new Map([...tracks, ...items].map((track) => [track.urn ?? track.url, track])).values()];
    if (unique.length > maximumTracks) return;
    onChange(unique);
    if (typeof lookup === "object" && lookup?.op === "import" && unselected.every((track) => items.includes(track))) {
      setInput("");
      setResult(null);
    }
  }

  return <>
    <label htmlFor="media-url" className="field-label">SoundCloud link or search</label>
    <div className="input-wrap">
      <Search size={18} aria-hidden="true" />
      <textarea id="media-url" placeholder="Paste a link or search by track or artist" value={input} rows={2} maxLength={8000} onChange={(event) => { const value = event.target.value; setInput(value); if (value.trim() !== query) setResult(null); }} />
    </div>
    {typeof lookup === "string" && <p className="track-lookup-note" role="status">{lookup}</p>}
    {pending && <p className="track-lookup-note" role="status">Searching tracks…</p>}
    {current?.error && <p className="track-lookup-note" role="status">{current.error} <Button className="text-button" onClick={() => { setResult(null); setRetry((value) => value + 1); }}>Retry</Button></p>}
    {current?.tracks && !results.length && <p className="track-lookup-note" role="status">{live ? "No public tracks found." : "No matching sample tracks. Live search uses your connected SoundCloud account."}</p>}
    {results.length > 0 && <section className="track-results" aria-label="Track results">
      <div className="track-label"><strong>{typeof lookup === "object" && lookup?.op === "import" ? "Link preview" : "Search results"}</strong>
        {typeof lookup === "object" && lookup?.op === "import" && unselected.length > 1 && unselected.length <= remaining && <Button className="secondary" onClick={() => add(unselected)}><Plus size={14} /> Add all tracks</Button>}
      </div>
      <ul className="track-list">{results.map((track) => {
        const key = track.urn ?? track.url;
        const added = selected.has(key);
        return <li key={key}><TrackIdentity track={track} /><Button className="secondary" aria-label={added ? `${track.title} added` : `Add ${track.title}`} disabled={added || remaining <= 0} onClick={() => add([track])}>{added ? "Added" : "Add"}</Button></li>;
      })}</ul>
    </section>}
    <div className="track-label"><strong>Track list</strong><span>{tracks.length} / {maximumTracks} tracks</span></div>
    {tracks.length ? <ul className="track-list">{tracks.map((track) => <li key={track.urn ?? track.url}>
      <TrackIdentity track={track} /><Button className="icon-button" aria-label={`Remove ${track.title}`} onClick={() => onChange(tracks.filter((item) => item !== track))}><X size={16} /></Button>
    </li>)}</ul> : <div className="empty">
      <span className="empty-icon"><Music2 size={22} /></span><strong>No tracks added yet</strong>
      <span>{live ? "Select tracks from the results to add them to your schedule." : "Add a link above or try the workflow with a sample."}</span>
      {!live && <Button className="text-button" onClick={() => onChange(examples)}>Use sample track <ArrowRight size={14} /></Button>}
    </div>}
  </>;
}
