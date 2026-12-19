"use client";

import Link from "next/link";
import { useState } from "react";

export function CustomerDirectory({ customers }: { customers: { id: string; name: string; runs30d: number; failed14d: number }[] }) {
  const [query, setQuery] = useState("");
  const visible = customers.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="customer-directory">
      <label className="directory-search">Find a customer
        <input type="search" placeholder="Search customers" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <p className="directory-count" aria-live="polite">{visible.length} of {customers.length} customers</p>
      <div className="directory-rows">
        {visible.map(row => <Link key={row.id} href={`/c/${row.id}/feed`}>
          <strong>{row.name}</strong>
          <span>{row.runs30d} runs <small>/ 30d</small></span>
          <span className="directory-failures" data-failed={row.failed14d > 0 || undefined}>
            {row.failed14d ? `${row.failed14d} failed, stalled or unknown / 14d` : "No flagged runs / 14d"}
          </span>
          <span aria-hidden="true">↗</span>
        </Link>)}
      </div>
      {!visible.length ? <div className="directory-empty"><p>No customers match “{query}”.</p><button type="button" onClick={() => setQuery("")}>Clear search</button></div> : null}
    </div>
  );
}
