// Rust's side of highlight colours (src-tauri/src/highlights.rs), for the fixtures that answer for its store.
type Colored = { id: string; color?: string; anchor: object };
type Request = { action: string; draft?: object; ids?: string[] };

export function colorStore() {
  let last = "yellow", undo: [string, string | undefined, string] | null = null;
  const recolor = <T extends Colored>(records: T[], id: string, color: string, action: string) => {
    const old = records.find(record => record.id === id)!.color;
    if (old === color) return null;
    if (undo?.[0] !== id || action !== "color" || undo[2] !== "color") undo = [id, old, action];
    return records.map(record => record.id === id ? { ...record, color } : record);
  };
  return {
    /** A new record's colour. */
    pick: (draft: object) => last = (draft as { color?: string }).color ?? last,
    /** The records after a colour change or its undo; null when the request is about something else, or changes nothing. */
    apply<T extends Colored>(records: T[], { action, draft, ids }: Request): { records: T[]; undid: "color" | null } | null {
      const color = (draft as { color?: string } | null | undefined)?.color;
      if (action === "undo" && undo) {
        const [id, old] = undo;
        undo = null;
        return { records: records.map(record => record.id === id ? { ...record, color: old } : record), undid: "color" };
      }
      if (action === "delete") undo = null;
      const id = action === "color" ? ids![0]! : action === "add" ? records.find(record => JSON.stringify(record.anchor) === JSON.stringify((draft as Colored).anchor))?.id : undefined;
      if (!id || !color) return null;
      if (action === "add") last = color;
      const next = recolor(records, id, color, action);
      return next && { records: next, undid: null };
    },
  };
}
