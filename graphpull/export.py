"""Turn the live release graph into one JSON file of things and links, for the graph picture.

    python graphpull/export.py GRAPH_DIR OUT.json

GRAPH_DIR is what rockygpt_brain.retrieval.graph_sync downloaded (active.json + release-*.lbug).
Reads only; prints counts, never names or facts.
"""

import json
import sys
from collections import Counter
from pathlib import Path

import ladybug as lb

from rockygpt_brain.retrieval.graph_browse import _record_owners, _relationships, _targets
from rockygpt_brain.retrieval.graph_store import _loads, read_pointer

SKIP = {"links", "relationships"}


def trim(value, size=300):
    if isinstance(value, str):
        return value if len(value) <= size else value[:size].rstrip() + "…"
    if isinstance(value, list):
        return [trim(v, 120) for v in value[:12]]
    if isinstance(value, dict):
        return {k: trim(v, 120) for k, v in list(value.items())[:12]}
    return value


def main(folder: Path, out: Path) -> None:
    pointer = read_pointer(folder) or {}
    graphs = sorted(folder.glob("release-*.lbug"))
    path = next((g for g in graphs if g.name == pointer.get("file")), graphs[-1])
    db = lb.Database(str(path), read_only=True)
    con = lb.Connection(db)
    def rows(q):
        result = con.execute(q)
        while result.has_next():
            yield result.get_next()
    entities = [_loads(doc) for (doc,) in rows("MATCH (e:Entity) RETURN e.doc ORDER BY e.ord")]
    counts, first = {}, {}
    for eid, coll, ord_, doc in rows("MATCH (e:Entity)-[h:HAS_RECORD]->(r:Record) "
                                     "RETURN e.id, h.collection, h.ord, r.doc"):
        counts.setdefault(eid, {})[coll] = counts.get(eid, {}).get(coll, 0) + 1
        held = first.setdefault(eid, {})
        if coll not in held or ord_ < held[coll][0]:
            held[coll] = (ord_, doc)
    owners = _record_owners(entities)
    nodes, edges, records = [], [], {}
    for e in entities:
        doc = {k: trim(v) for k, v in e.items() if k not in SKIP and k not in ("id", "kind", "name")
               and v not in (None, "", [], {})}
        sample = {}
        for coll, (_, raw) in first.get(e["id"], {}).items():
            row = _loads(raw)
            if isinstance(row, dict):
                sample[coll] = {k: trim(v, 160) for k, v in list(row.items())[:14]
                                if v not in (None, "", [], {}) and not isinstance(v, (dict, list))}
        nodes.append({"id": e["id"], "k": e["kind"], "n": e["name"], "a": doc,
                      "rc": counts.get(e["id"], {}), "r1": sample})
        for rel in _relationships(e):
            targets, record = _targets(rel, owners)
            if record is not None:
                rid = f"record:{record.get('collection', '')}:{record.get('source_record_key', '')}"
                records[rid] = {"id": rid, "k": "record:" + str(record.get("collection", "")),
                                "n": str(record.get("source_record_key", "")), "a": {}, "rc": {}}
                targets = [rid]
            for t in targets:
                edges.append([e["id"], rel["type"], t, {k: v for k, v in rel.items() if k != "type"}])
    nodes += list(records.values())
    meta = {k: v for k, v in rows("MATCH (m:Meta) RETURN m.key, m.value")}
    meta = {k: trim(v, 200) for k, v in meta.items()}
    json.dump({"pointer": pointer, "graph_file": path.name, "meta": meta, "nodes": nodes, "edges": edges},
              out.open("w"), ensure_ascii=False, separators=(",", ":"), default=str)
    print("things", len(entities), "record targets", len(records), "links", len(edges))
    print("kinds", dict(Counter(n["k"] for n in nodes).most_common()))
    print("link types", dict(Counter(e[1] for e in edges).most_common()))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
