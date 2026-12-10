"""Build a self-contained paged asset from breadth-first pairs in bounded partitions."""

import gzip
import itertools
import json
import struct

import numpy as np
from morton import morton_codes

LEAF = 0xFFFFFFFF
GAIN = 2.0 ** (np.arange(256) / 7.5 - 32)


def attributes(rows):
    xyz = rows.view("<f4")[:, :3].astype("d")
    scale = np.exp(rows.view("<f2")[:, 8:11].astype("d"))
    bits = rows[:, 3]
    missing = bits >> 30
    stored = np.stack(
        [(((bits >> k) & 1023) / 1023 - 0.5) * np.sqrt(2) for k in (0, 10, 20)], axis=1
    )
    largest = np.sqrt(np.maximum(0, 1 - (stored * stored).sum(axis=1)))
    q = np.empty((len(bits), 4))
    for axis in range(4):
        q[:, axis] = np.where(
            missing == axis,
            largest,
            stored[
                np.arange(len(bits)), np.clip(axis - (missing < axis).astype(int), 0, 2)
            ],
        )
    x, y, z, w = q.T
    axes = (
        (1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)),
        (2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)),
        (2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)),
    )
    v = scale * scale
    variance = np.column_stack(
        [sum(row[k] ** 2 * v[:, k] for k in range(3)) for row in axes]
    )
    a, b, c = scale.T
    loss = GAIN[rows[:, 5] >> 24] * np.sqrt(
        ((a * b) ** 2 + (b * c) ** 2 + (c * a) ** 2) / 3
    )
    return xyz, variance, loss


def disk_order(count, loss, xyz):
    """Pack terminal, other hull, then off-hull cuts by Morton neighbourhood and slope."""
    ids = np.flatnonzero(count.ravel())
    ids = ids[ids % count.shape[1] != 0]
    xyz = xyz - xyz.min(axis=0)
    extent = xyz.max()
    coords = (xyz * ((2**21 - 1) / extent if extent else 0)).astype(np.uint64)
    code = morton_codes(coords)
    rank = np.empty(len(code), np.int64)
    rank[np.argsort(code, kind="stable")] = np.arange(len(code))
    root, level = np.divmod(ids, count.shape[1])
    pos = rank[root]
    gain = np.where(loss > 0, np.exp2(loss.astype(float) / 512.0 - 100), 0)
    value = np.pad(np.cumsum(gain, axis=1), ((0, 0), (1, 0)))
    categories = np.full_like(count, 2)
    bands = np.zeros_like(count)
    for r, (x, y) in enumerate(zip(count.tolist(), value.tolist())):
        hull = []
        for l, points in enumerate(x):
            if points == 0:
                break
            while len(hull) > 1:
                a, b = hull[-2:]
                if (y[b] - y[a]) * (points - x[b]) >= (y[l] - y[b]) * (x[b] - x[a]):
                    break
                hull.pop()
            hull.append(l)
        slopes = [
            np.log2(max(1e-100, (y[b] - y[a]) / max(1, x[b] - x[a])))
            for a, b in itertools.pairwise(hull)
        ]
        for k, l in enumerate(hull[1:]):
            last = k == len(slopes) - 1
            categories[r, l] = 0 if last else 1
            bands[r, l] = np.floor(
                slopes[k] if last else 0.5 * (slopes[k] + slopes[k + 1])
            )
    keys = (pos, bands[root, level], pos // 256, categories[root, level])
    return ids[np.lexsort(keys)]


def group_layers(group, nodes):
    owners = np.arange(len(group))
    while True:
        yield group, owners
        internal = group[:, 7] != LEAF
        if not internal.any():
            return
        first = int(group[internal, 7][0])
        owners = np.repeat(owners[internal], 2)
        group = nodes[first : first + len(owners)]


def describe(group, nodes):
    """Count each cut and accumulate split loss and its residual support per root."""
    nr = len(group)
    origin = group.view("<f4")[:, :3].astype("d")
    radius = 2 ** ((group[:, 6] >> 24).astype("d") / 6 - 18)
    counts, losses, ranges = [], [], []
    for row, owners in group_layers(group, nodes):
        internal = row[:, 7] != LEAF
        count = np.bincount(owners, minlength=nr)
        leaves = np.bincount(owners[~internal], minlength=nr)
        counts.append((count << 16) + leaves)
        if not internal.any():
            break
        ids = owners[internal]
        parent = row[internal]
        first = int(parent[0, 7])
        xyz, var, weights = attributes(parent)
        children, child_var, _ = attributes(nodes[first : first + 2 * len(parent)])
        offsets = xyz - origin[ids]
        children = children.reshape(-1, 2, 3) - origin[ids, None, :]
        mean = 0.5 * offsets + 0.25 * children.sum(axis=1)
        second = 0.5 * (var + offsets * offsets) + 0.25 * (
            child_var.reshape(-1, 2, 3) + children * children
        ).sum(axis=1)
        mass = np.bincount(ids, weights=weights, minlength=nr)
        losses.append(
            np.where(
                mass > 0,
                np.clip(
                    np.rint((np.log2(np.maximum(mass, 1e-36)) + 100) * 512), 1, 65535
                ),
                0,
            )
        )
        valid = mass > 0
        bounds = np.zeros((nr, 6), "u1")
        for axis in range(3):
            center = (
                np.bincount(ids, weights=weights * mean[:, axis], minlength=nr)[valid]
                / mass[valid]
            )
            moment = (
                np.bincount(ids, weights=weights * second[:, axis], minlength=nr)[valid]
                / mass[valid]
            )
            width = 2 * np.sqrt(np.maximum(0, moment - center**2))
            bounds[valid, axis] = 128 + np.clip(
                np.rint(127 * center / radius[valid]), -127, 127
            )
            rel = np.maximum(width / (2 * radius[valid]), 2**-16)
            bounds[valid, axis + 3] = np.clip(np.ceil(255 + 16 * np.log2(rel)), 0, 255)
        ranges.append(bounds)
    return counts, losses, ranges


def write_cuts(group, nodes, offsets, output):
    # Carry leaves in depth order, followed by the active layer in forest order.
    carried = [[] for _ in group]
    for level, (row, owners) in enumerate(group_layers(group, nodes)):
        bounds = np.searchsorted(owners, np.arange(len(group) + 1))
        for root, (left, right) in enumerate(itertools.pairwise(bounds)):
            if left == right:
                continue
            active = row[left:right]
            if level:
                start = int(offsets[root, level])
                for part in (*carried[root], active):
                    output[start : start + len(part)] = part
                    start += len(part)
            leaves = active[active[:, 7] == LEAF]
            if len(leaves):
                carried[root].append(leaves)


def write_grid(out, roots, table, loss, xyz, radii):
    tiers = np.maximum(1, np.ceil(np.log2(2 * radii))).astype(int)
    grids = []
    position = 0
    with (
        (out / "addresses.bin").open("wb") as addr,
        (out / "blocks.bin").open("wb") as blocks,
    ):
        for tier in np.unique(tiers):
            width = 2 ** (int(tier) + 1)
            ids = np.flatnonzero(tiers == tier)
            keys = np.floor(xyz[ids] / width).astype("i8")
            low, high = keys.min(0), keys.max(0)
            dims = high - low + 1
            local = keys - low
            key = local[:, 0] + dims[0] * (local[:, 1] + dims[1] * local[:, 2])
            order = np.argsort(key, kind="stable")
            sorted_keys = key[order]
            edges = np.r_[0, np.flatnonzero(np.diff(sorted_keys)) + 1, len(ids)]
            grids.append(
                {
                    "width": width,
                    "low": low.tolist(),
                    "high": high.tolist(),
                    "base": position,
                }
            )
            slots = int(np.prod(dims))
            addr.truncate((position + slots) * 8)
            for a, b in itertools.pairwise(edges):
                group = ids[order[a:b]]
                directional = roots.shape[1] > 8
                body = struct.pack("<4I", int(directional), int(group[0]), len(group), table.shape[1])
                body += (
                    roots[group, :8].tobytes()
                    + table[group].tobytes()
                    + loss[group].tobytes()
                )
                body += b"\0" * (-len(body) % 4) + group.astype("<u4").tobytes()
                if directional:
                    body += roots[group, 8:].tobytes()
                payload = gzip.compress(body, compresslevel=3, mtime=0)
                addr.seek(8 * int(position + sorted_keys[a]))
                addr.write(struct.pack("<II", blocks.tell(), len(payload) + 4))
                blocks.write(struct.pack("<I", len(payload)))
                blocks.write(payload)
            position += slots
    return grids


def write_compact_points(path, cuts):
    # The drawable cut needs the leaf predicate for near-plane clipping, never a child address.
    with path.open("wb") as stream:
        for start in range(0, len(cuts), 262144):
            rows = cuts[start : start + 262144]
            words = np.empty((len(rows), rows.shape[1] - 1), "<u4")
            words[:, :7] = rows[:, :7]
            words[:, 5] = (rows[:, 5] & 0xFFFFFF) | (
                (rows[:, 7] == LEAF).astype("<u4") << 31
            )
            words[:, 7:] = rows[:, 8:]
            words.tofile(stream)


def pack_asset(forest, output, local_to_fixed=None):
    meta = json.loads((forest / "scene.json").read_text())
    degree = meta.get("shDegree", 0)
    words = meta["recordBytes"] // 4 if degree else 8
    roots = np.fromfile(forest / "roots.bin", "<u4").reshape(-1, words)
    nodes = (
        np.memmap(forest / "nodes.bin", "<u4", "r").reshape(-1, words)
        if meta["detailNodes"]
        else np.empty((0, words), "<u4")
    )
    partitions = np.split(roots, np.cumsum(meta["groupRoots"])[:-1])
    descriptions = [describe(group, nodes) for group in partitions]
    height = max(len(counts) for counts, _, _ in descriptions)
    table = np.zeros((len(roots), height, 3), "<u4")
    loss = np.zeros((len(roots), height - 1), "<u2")
    ranges = np.zeros((len(roots), height - 1, 6), "u1")
    cursor = 0
    for group, (counts, losses, bounds) in zip(partitions, descriptions):
        sl = slice(cursor, cursor + len(group))
        cursor += len(group)
        table[sl, : len(counts), 2] = np.stack(counts, axis=1)
        if losses:
            loss[sl, : len(losses)] = np.stack(losses, axis=1)
            ranges[sl, : len(bounds)] = np.stack(bounds, axis=1)
    xyz = roots.view("<f4")[:, :3].astype("d")
    radii = 2 ** ((roots[:, 6] >> 24).astype("d") / 6 - 18)
    packed = table[:, :, 2]
    frontier = (packed >> 16).astype("i8")
    leaves = (packed & 65535).astype("i8")
    size = np.where(frontier > 0, frontier + np.cumsum(leaves, axis=1) - leaves, 0)
    order = disk_order(size, loss, xyz)
    lengths = size.ravel()[order]
    records = int(lengths.sum())
    if records + len(roots) >= 2**31:
        raise ValueError("Root and cut IDs exceed the 31-bit cut address space")
    table[:, :, 0].flat[order] = np.cumsum(lengths) - lengths
    output.mkdir()
    raw_path = output / "cuts.work"
    with raw_path.open("wb") as stream:
        stream.truncate(records * words * 4)
    cuts = (
        np.memmap(raw_path, "<u4", "r+", shape=(records, words))
        if records
        else np.empty((0, words), "<u4")
    )
    cursor = 0
    for group in partitions:
        write_cuts(group, nodes, table[cursor : cursor + len(group), :, 0], cuts)
        cursor += len(group)
    grid = write_grid(output, roots, table, loss, xyz, radii)
    ranges.tofile(output / "ranges.bin")
    payload = f"cuts{(words - 1) * 4}.bin"
    write_compact_points(output / payload, cuts)
    del cuts
    raw_path.unlink()
    entry = {
        "format": "sg-paged-3" if degree else "sg-paged-2",
        "sourceSha256": meta["sourceSha256"],
        "source": meta["sourcePoints"],
        "roots": len(roots),
        "height": height,
        "nodes": records,
        "grid": grid,
        "payload": payload,
        "residualRows": "ranges.bin",
        "residualStride": 6,
    }
    if degree:
        entry["shDegree"] = degree
    if local_to_fixed is not None:
        entry["localToFixed"] = local_to_fixed
    (output / "entry.json").write_text(json.dumps(entry), encoding="utf8")
