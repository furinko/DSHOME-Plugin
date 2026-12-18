// Only use loaded navigation excerpts. A missing response gets no bar;
// preview length must not be interpreted as progress or completion.
export function turnPreviews(items, filter, limit) {
  const { rows, more } = turnResults(items, filter, limit);
  return { rows, more };
}

export function turnResults(items, filter, limit) {
  const query = filter.trim().toLowerCase();
  const matches = /^#\d+$/.test(query) ? items.filter(row => row.turn === Number(query.slice(1)))
    : query ? items.filter(row => `${row.turn} ${row.prompt} ${row.response}`.toLowerCase().includes(query)) : items;
  const width = text => text ? Math.min(100, 14 + Math.round(9 * Math.sqrt(text.length))) : 0;
  const rows = matches.slice(-limit).reverse().map(row => ({ row, bars: [width(row.prompt), width(row.response)] }));
  return { rows, more: matches.length > limit, count: matches.length };
}
