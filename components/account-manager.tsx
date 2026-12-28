"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "./button";
import { Avatar, filterByName, Pager, usePaged } from "./lists";
import type { Account } from "./scheduler";

type Props = { accounts: Account[]; live: boolean; busy: boolean; onManage: (op: "refresh" | "disconnect", id?: string) => void };

export default function AccountManager({ accounts, live, busy, onManage }: Props) {
  const [search, setSearch] = useState("");
  const paged = usePaged(filterByName(accounts, search));
  return <>
    <input type="search" className="list-search" placeholder="Search accounts by name" aria-label="Search accounts by name" value={search} onChange={(event) => { setSearch(event.target.value); paged.setPage(1); }} />
    <div className="account-list">{paged.items.map((account) => <div key={account.id ?? account.name} className="account-row">
      <Avatar account={account} name={account.name} />
      <span><strong>{account.name}</strong><small>{account.followers.toLocaleString()} followers · Active</small></span>
      {live
        ? <div className="account-controls"><Button className="secondary" disabled={busy} onClick={() => onManage("refresh", account.id)}><RefreshCw size={14} /> Sync</Button><Button className="secondary" disabled={busy} onClick={() => onManage("disconnect", account.id)}>Disconnect</Button></div>
        : <span className="pill">Sample</span>}
    </div>)}</div>
    <Pager {...paged} />
  </>;
}
