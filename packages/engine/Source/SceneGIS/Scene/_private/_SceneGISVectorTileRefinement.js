import Heap from "../../../Core/Heap.js";

function compare(a, b) {
  return b.error - a.error || a.level - b.level || a.y - b.y || a.x - b.x;
}

/** Refine complete visible sibling sets in deterministic request order. @private */
function refine(roots, limit, maximumLevel, childAt, measure) {
  const leaves = new Set();
  const queue = new Heap({ comparator: compare });
  function add(tile) {
    tile.error = measure(tile);
    leaves.add(tile);
    if (tile.level < maximumLevel && tile.error > 2) {
      queue.insert(tile);
    }
  }
  roots.forEach(add);
  const children = [];
  while (queue.length > 0) {
    const tile = queue.pop();
    children.length = 0;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        const child = childAt(tile.x * 2 + x, tile.y * 2 + y, tile.level + 1);
        if (child) {
          children.push(child);
        }
      }
    }
    if (leaves.size - 1 + children.length > limit) {
      continue;
    }
    leaves.delete(tile);
    children.forEach(add);
  }
  return [...leaves].sort(compare);
}
export default refine;
