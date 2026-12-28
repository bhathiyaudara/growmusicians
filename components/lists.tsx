"use client";

import { useState } from "react";
import type { Account } from "./scheduler";

export const PAGE_SIZE = 10;

export function usePaged<T>(items: T[], size = PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(page, pages);
  return { page: current, pages, setPage, items: items.slice((current - 1) * size, current * size) };
}

export function Pager({ page, pages, setPage }: { page: number; pages: number; setPage: (page: number) => void }) {
  if (pages <= 1) return null;
  const shown = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return <nav className="pager" aria-label="Pages">
    <button type="button" aria-label="Previous page" disabled={page === 1} onClick={() => setPage(page - 1)}>‹</button>
    {shown.map((n, index) => <span key={n}>
      {index > 0 && n - shown[index - 1] > 1 && "… "}
      <button type="button" aria-current={n === page ? "page" : undefined} onClick={() => setPage(n)}>{n}</button>
    </span>)}
    <button type="button" aria-label="Next page" disabled={page === pages} onClick={() => setPage(page + 1)}>›</button>
  </nav>;
}

export function Avatar({ account, name }: { account?: Account; name: string }) {
  return <span className={`avatar ${account?.color ?? "violet"}`}>
    {account?.avatar?.startsWith("https://")
      ? <img src={account.avatar} alt="" width={37} height={37} loading="lazy" decoding="async" />
      : (account?.initials ?? name.slice(0, 2).toUpperCase())}
  </span>;
}

export function filterByName<T extends { name: string }>(items: T[], search: string) {
  const query = search.trim().toLowerCase();
  return query ? items.filter((item) => item.name.toLowerCase().includes(query)) : items;
}
