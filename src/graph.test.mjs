import { test } from "node:test";
import assert from "node:assert/strict";
import {
  graphEdgePath,
  layoutGraph,
  readGraphVisibility,
  isHiddenGraphSelection,
  branchVisibilityKeys,
  branchColorIndex,
  strandNames,
  remoteBranchName,
  canFastForward,
} from "./graph.ts";

const node = (id, ...parents) => ({ id, parents });

test("linear ancestry stays in one lane and stops at the root", () => {
  const graph = layoutGraph([node("c", "b"), node("b", "a"), node("a")]);
  assert.equal(graph.lanes, 1);
  assert.deepEqual(
    graph.rows.map((row) => row.lane),
    [0, 0, 0],
  );
  assert.deepEqual(
    graph.rows[0].parents.map((parent) => parent.lane),
    [0],
  );
  assert.deepEqual(graph.rows[2].parents, []);
});

test("merge keeps both parents visible then joins shared ancestry", () => {
  const graph = layoutGraph([
    node("merge", "a", "b"),
    node("a", "root"),
    node("b", "root"),
    node("root"),
  ]);
  const mergeLines = graph.rows[0].parents;
  assert.equal(mergeLines.length, 2);
  assert.notEqual(mergeLines[0].lane, mergeLines[1].lane);
  assert.notEqual(graph.rows[1].lane, graph.rows[2].lane);
  const join = graph.rows[2].parents[0];
  assert.equal(join.lane, graph.rows[3].lane);
  assert.equal(graph.rows[3].incoming, true);
});

test("independent tips preserve active lanes and reuse closed ones", () => {
  const graph = layoutGraph([node("a", "root"), node("b"), node("c", "root"), node("root")]);
  assert.equal(graph.rows[1].lane, graph.rows[2].lane);
  assert.equal(graph.rows[1].incoming, false);
  assert.equal(graph.rows[2].incoming, false);
  assert.equal(graph.rows[3].lane, 0);
});

test("octopus merge reserves each distinct parent and continues past page boundary", () => {
  const graph = layoutGraph([node("merge", "a", "b", "c")]);
  assert.equal(graph.lanes, 3);
  assert.equal(new Set(graph.rows[0].parents.map((parent) => parent.lane)).size, 3);
  assert.equal(graph.rows[0].incoming, false);
});

test("WIP attaches to HEAD even when another branch tip is shown before HEAD", () => {
  const graph = layoutGraph([
    node("wip", "head"),
    node("other", "base"),
    node("head", "base"),
    node("base"),
  ]);
  assert.equal(graph.rows[0].lane, graph.rows[2].lane);
  assert.notEqual(graph.rows[1].lane, graph.rows[2].lane);
  assert.equal(graph.rows[0].parents[0].lane, graph.rows[2].lane);
});

test("empty graph has no synthetic commits", () => {
  assert.deepEqual(layoutGraph([]), { rows: [], lanes: 1 });
});

test("2000 independent tips keep edge storage proportional to parent count", () => {
  const nodes = Array.from({ length: 2000 }, (_, index) => node(`tip-${index}`, `parent-${index}`));
  const graph = layoutGraph(nodes);
  assert.equal(graph.lanes, 2000);
  assert.equal(
    graph.rows.reduce((count, row) => count + row.parents.length, 0),
    2000,
  );
});

test("a branch keeps its lane and color until its actual common ancestor", () => {
  const nodes = [
    node("main", "common"),
    node("email", "email-old"),
    node("email-old", "common"),
    node("unrelated"),
    node("common"),
  ];
  const graph = layoutGraph(nodes);
  const edge = graph.rows[2].parents[0];
  assert.equal(edge.via, graph.rows[2].lane);
  assert.equal(edge.color, graph.rows[2].color);
  assert.equal(edge.lane, graph.rows[4].lane);
  assert.notEqual(edge.via, edge.lane);
  assert.notEqual(
    graph.rows[3].lane,
    edge.via,
    "pending branch corridor cannot be reused before the common ancestor",
  );
  assert.equal(graph.rows[4].incoming, true);
});

test("off-page common ancestors keep separate branch continuations until loaded", () => {
  const nodes = [node("main", "common"), node("email", "common")];
  const partial = layoutGraph(nodes),
    complete = layoutGraph([...nodes, node("common")]);
  assert.notEqual(partial.rows[0].parents[0].via, partial.rows[1].parents[0].via);
  assert.equal(partial.rows[1].parents[0].lane, partial.rows[1].parents[0].via);
  assert.equal(complete.rows[1].parents[0].lane, complete.rows[2].lane);
  assert.equal(complete.rows[1].parents[0].via, partial.rows[1].parents[0].via);
});

test("SVG joins bend at the parent and terminate at its actual node coordinates", () => {
  assert.equal(
    graphEdgePath({ x: 52, y: 51 }, 52, { x: 24, y: 153 }, 17),
    "M 52 51 V 136 Q 52 153, 35 153 H 24",
  );
  assert.equal(
    graphEdgePath({ x: 24, y: 17 }, 52, { x: 52, y: 51 }, 17),
    "M 24 17 H 35 Q 52 17, 52 34 V 51",
  );
  assert.equal(graphEdgePath({ x: 24, y: 17 }, 24, { x: 24, y: 153 }, 17), "M 24 17 V 153");
});

test("graph visibility defaults safely and restores saved independent choices", () => {
  for (const raw of [null, "", "{broken", "null", "42", '"false"'])
    assert.deepEqual(readGraphVisibility(raw), { tags: true, stashes: true });
  assert.deepEqual(readGraphVisibility('{"tags":false,"stashes":true}'), {
    tags: false,
    stashes: true,
  });
  assert.deepEqual(readGraphVisibility('{"tags":true,"stashes":false}'), {
    tags: true,
    stashes: false,
  });
  assert.deepEqual(readGraphVisibility('{"tags":false,"stashes":false}'), {
    tags: false,
    stashes: false,
  });
  assert.deepEqual(readGraphVisibility('{"tags":"false"}'), { tags: true, stashes: true });
});

test("visibility filters retain search selections outside the loaded graph and branch-backed tags", () => {
  const hidden = { tags: false, stashes: false };
  assert.equal(isHiddenGraphSelection("search-result", [], hidden), false);
  assert.equal(isHiddenGraphSelection("stash", [{ target: "stash", kind: "stash" }], hidden), true);
  assert.equal(isHiddenGraphSelection("tag", [{ target: "tag", kind: "tag" }], hidden), true);
  assert.equal(
    isHiddenGraphSelection(
      "tag",
      [
        { target: "tag", kind: "tag" },
        { target: "tag", kind: "local" },
      ],
      hidden,
    ),
    false,
  );
  assert.equal(
    isHiddenGraphSelection("stash", [{ target: "stash", kind: "stash" }], {
      tags: true,
      stashes: true,
    }),
    false,
  );
});

test("commit selection toggles, selects ranges and replaces the selection on a plain click", async () => {
  const { selectCommits } = await import("./graph.ts");
  const order = ["newest", "middle", "oldest"];
  let selection = selectCommits(null, "oldest", order, false, false);
  selection = selectCommits(selection, "newest", order, true, false);
  assert.deepEqual(selection.ids, ["oldest", "newest"]);
  selection = selectCommits(selection, "oldest", order, true, false);
  assert.deepEqual(selection.ids, ["newest"]);
  selection = selectCommits({ ids: ["newest"], anchor: "newest" }, "oldest", order, false, true);
  assert.deepEqual(selection.ids, ["newest", "middle", "oldest"]);
  assert.equal(selection.anchor, "newest");
  assert.deepEqual(selectCommits(selection, "middle", order, false, false).ids, ["middle"]);
  assert.deepEqual(
    selectCommits({ ids: ["newest"], anchor: "newest" }, "newest", order, true, false).ids,
    ["newest"],
  );
});

test("current branch emphasis follows first parents through merges without including merged side branches", async () => {
  const { firstParentIds } = await import("./graph.ts");
  const nodes = [
    { id: "head", parents: ["base", "side"] },
    { id: "side", parents: ["base"] },
    { id: "base", parents: ["outside-page"] },
  ];
  assert.deepEqual([...firstParentIds(nodes, "head")], ["head", "base"]);
  assert.deepEqual([...firstParentIds(nodes, "side")], ["side", "base"]);
  assert.equal(firstParentIds(nodes, null).size, 0);
  assert.equal(firstParentIds(nodes, "unloaded-tip").size, 0);
  assert.deepEqual([...firstParentIds([{ id: "cycle", parents: ["cycle"] }], "cycle")], ["cycle"]);
});

test("saved hidden branches validate keys, distinguish remotes and remove duplicates", () => {
  assert.deepEqual(
    readGraphVisibility(
      '{"hiddenBranches":["local:main","remote:origin/main","local:main",42,null,"tag:v1","local:"]}',
    ),
    { tags: true, stashes: true, hiddenBranches: ["local:main", "remote:origin/main"] },
  );
  assert.deepEqual(readGraphVisibility('{"hiddenBranches":"invalid"}'), {
    tags: true,
    stashes: true,
  });
});

test("pinned first parents of HEAD stay in lane 0 even below a newer branch tip", () => {
  const nodes = [
    node("feature", "base"),
    node("head", "base", "side"),
    node("base", "root"),
    node("side", "root"),
    node("root"),
  ];
  const graph = layoutGraph(nodes, new Set(["head", "base", "root"]));
  assert.deepEqual(
    graph.rows.map((row) => row.lane),
    [1, 0, 0, 2, 0],
  );
  assert.equal(graph.rows[1].color, graph.rows[2].color);
  assert.equal(graph.rows[2].color, graph.rows[4].color);
  assert.notEqual(graph.rows[0].color, graph.rows[2].color);
  assert.equal(graph.rows[0].parents[0].lane, 0);
  assert.equal(graph.rows[0].parents[0].via, 1);
});

test("branch colors follow names and strands are named after their first branch label", () => {
  assert.equal(branchColorIndex("main"), 0);
  assert.equal(branchColorIndex("master"), 0);
  assert.equal(branchColorIndex("feature/login"), branchColorIndex("feature/login"));
  assert(branchColorIndex("feature/login") > 0 && branchColorIndex("feature/login") < 7);
  const nodes = [node("tip", "base"), node("base")];
  const graph = layoutGraph(nodes);
  const names = strandNames(
    nodes,
    graph.rows,
    new Map([["tip", [{ name: "origin/feature/x", kind: "remote" }]]]),
    ["origin"],
  );
  assert.equal(names.get(graph.rows[0].color), "feature/x");
  assert.equal(remoteBranchName("upstream/fix/a", ["origin", "upstream"]), "fix/a");
});

test("fast-forward is possible only when HEAD is an ancestor of the source tip", () => {
  const nodes = [node("f2", "f1"), node("m2", "m1"), node("f1", "m1"), node("m1")];
  assert.equal(canFastForward(nodes, "m1", "f2"), true);
  assert.equal(canFastForward(nodes, "m2", "f2"), false);
  assert.equal(canFastForward(nodes, "f2", "f2"), false);
  assert.equal(canFastForward(nodes, "f2", "m1"), false);
});

test("hiding a local branch also hides its remote copies so its line leaves the graph", () => {
  const refs = [
    { name: "main", kind: "local" },
    { name: "fix/a", kind: "local" },
    { name: "origin/main", kind: "remote" },
    { name: "origin/HEAD", kind: "remote" },
    { name: "upstream/main", kind: "remote" },
    { name: "origin/fix/a", kind: "remote" },
    { name: "origin/other", kind: "remote" },
  ];
  assert.deepEqual(branchVisibilityKeys("local", ["main"], refs), [
    "local:main",
    "remote:origin/main",
    "remote:upstream/main",
  ]);
  assert.deepEqual(branchVisibilityKeys("local", ["fix/a"], refs), [
    "local:fix/a",
    "remote:origin/fix/a",
  ]);
  assert.deepEqual(branchVisibilityKeys("remote", ["origin/main"], refs), ["remote:origin/main"]);
});
