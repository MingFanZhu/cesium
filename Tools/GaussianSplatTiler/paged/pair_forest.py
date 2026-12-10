"""Build the temporary Morton-partitioned pair forest used by the paged asset packer."""

import hashlib
import json
import os
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from morton import morton_codes
from moments import areas, fit_pairs, image_loss, partners
from scipy.spatial.transform import Rotation

BLOCK = 16384
DEFAULT_ROOT_STOP = 96
LEAF = np.uint32(0xFFFFFFFF)
FIELDS = [
    "x",
    "y",
    "z",
    "nx",
    "ny",
    "nz",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2",
    "opacity",
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
]


def vertices(path):
    with path.open("rb") as stream:
        header = []
        while len(header) < 1024:
            line = stream.readline(2048).strip()
            if line == b"end_header":
                break
            if not line:
                raise ValueError("incomplete PLY header")
            header.append(line.decode("ascii"))
        else:
            raise ValueError("incomplete PLY header")
        if header[:2] != ["ply", "format binary_little_endian 1.0"]:
            raise ValueError("expected binary little-endian PLY")
        elements = [s for s in header if s.startswith("element ")]
        props = [s.removeprefix("property float ") for s in header if s.startswith("property ")]
        rest = {name for name in props if name.startswith("f_rest_")}
        sh_count = len(rest)
        if (
            len(elements) != 1
            or not elements[0].startswith("element vertex ")
            or len(set(props)) != len(props)
            or [name for name in props if name not in rest] != FIELDS
            or sh_count not in (0, 9, 24, 45)
            or rest != {f"f_rest_{i}" for i in range(sh_count)}
        ):
            raise ValueError("expected float32 vertices with a complete SH0–SH3 layout")
        n = int(elements[0].split()[-1])
        offset = stream.tell()
    if path.stat().st_size != offset + 4 * len(props) * n or n <= 0:
        raise ValueError("invalid vertex table length")
    raw = np.memmap(path, "<f4", "r", offset=offset, shape=(n, len(props)))
    columns = [props.index(name) for name in FIELDS]
    # PLY stores all coefficients for R, then G, then B.
    sh_columns = np.array([props.index(f"f_rest_{i}") for i in range(sh_count)], dtype=int)
    return raw, columns, sh_columns.reshape(3, -1).T


def encode_ext_rgb(rgb):
    """Vector form of SceneGIS's signed RGB shared exponent encoding."""
    if not np.isfinite(rgb).all():
        raise ValueError("SH RGB values must be finite")
    magnitude = np.abs(rgb)
    exponent = np.clip(np.ceil(np.log2(np.maximum(magnitude.max(axis=2), 2.0**-15))), -15, 16)
    step = np.exp2(exponent) / 255
    r, g, b = np.moveaxis(
        np.floor(np.clip(magnitude / step[:, :, None], 0, 255) + 0.5).astype("<u4"),
        -1, 0,
    )
    nr, ng, nb = np.moveaxis((rgb < 0).astype("<u4"), -1, 0)
    return r | (g << 8) | (b << 16) | (nr << 24) | (ng << 25) | (nb << 26) | ((exponent.astype(np.int32) + 15).astype("<u4") << 27)


def pack(x, scale, quat, alpha, color, error, radius, directional=None):
    records = np.zeros((len(x), 8), "<u4")
    records[:, :3] = x.astype("<f4").view("<u4")
    axis = np.argmax(np.abs(quat), axis=1)
    idx = np.arange(len(x))
    q = quat * np.where(quat[idx, axis] < 0, -1, 1)[:, None]
    bits = axis.astype("<u4") << 30
    for k in range(3):
        v = q[idx, k + (axis <= k).astype(int)]
        bits |= np.rint(np.clip(v * np.sqrt(2) * 0.5 + 0.5, 0, 1) * 1023).astype(
            "<u4"
        ) << (10 * k)
    records[:, 3] = bits
    half = records.view("<u2")
    half[:, 8:11] = np.log(np.maximum(scale, 1e-12)).astype("<f2").view("<u2")
    byte = records.view("u1")
    byte[:, 22] = np.rint(alpha * 255)
    byte[:, 23] = np.clip(
        np.rint((np.log2(np.maximum(error, 2**-32)) + 32) * 7.5), 1, 255
    )
    display_color = np.clip(color, 0, 1) ** (1 / 2.2)
    byte[:, 24:27] = np.rint(display_color * 255)
    encoded = np.maximum(0, np.ceil((np.log2(np.maximum(radius, 1e-16)) + 18) * 6))
    if np.max(encoded) > 255:
        raise ValueError("descendant bound exceeds format")
    byte[:, 27] = encoded
    records[:, 7] = LEAF
    if directional is not None:
        rgb = directional.copy()
        rgb[:, 0] += display_color - byte[:, 24:27] / 255
        return np.concatenate((records, encode_ext_rgb(rgb)), axis=1)
    return records


def block_job(args):
    path, temp, block, lo, hi, root_stop = args
    ids = np.load(temp / "order.npy", mmap_mode="r")[lo:hi]
    raw, columns, sh_columns = vertices(path)
    d = raw[np.ix_(ids, columns)].astype("d")
    x = d[:, :3]
    scale = np.exp(d[:, 10:13])
    rotation = Rotation.from_quat(d[:, [14, 15, 16, 13]])
    axes = rotation.as_matrix() * scale[:, None, :]
    cov = axes @ axes.transpose(0, 2, 1)
    a = 1 / (1 + np.exp(-np.clip(d[:, 9], -700, 700)))
    dc = 0.5 + 0.28209479177387814 * d[:, 6:9]
    clipped = np.clip(dc, 0, 1)
    c = clipped**2.2
    directional = None
    if sh_columns.size:
        coefficients = raw[ids[:, None, None], sh_columns].astype("d")
        directional = np.concatenate(((dc - clipped)[:, None, :], coefficients), axis=1)
    radius = 2 * scale.max(axis=1)
    records = [pack(x, scale, rotation.as_quat(), a, c, np.zeros(len(x)), radius, directional)]
    front = np.arange(len(x))
    total = len(x)
    left = [np.full(total, -1, np.int32)]
    right = [left[0]]
    while len(front) > root_stop:
        pairs, solo = partners(x, cov, c)
        i, j = pairs.T
        mean, fitted, alpha, color, *sh = fit_pairs(x, cov, a, c, i, j, directional)
        parent_directional = sh[0] if sh else None
        loss = image_loss(x, cov, c, a, i, j, mean, fitted, alpha, color) / np.maximum(
            areas(fitted).sum(axis=1), 1e-24
        )
        bound = np.maximum(
            radius[i] + np.linalg.norm(x[i] - mean, axis=1),
            radius[j] + np.linalg.norm(x[j] - mean, axis=1),
        )
        eig, basis = np.linalg.eigh(fitted)
        basis[:, :, 0] *= np.where(np.linalg.det(basis) < 0, -1, 1)[:, None]
        records.append(
            pack(
                mean,
                np.sqrt(np.maximum(eig, 1e-24)),
                Rotation.from_matrix(basis).as_quat(),
                alpha,
                color,
                loss,
                bound,
                parent_directional,
            )
        )
        left.append(front[i])
        right.append(front[j])
        front = np.r_[np.arange(total, total + len(i)), front[solo]]
        total += len(i)
        x, cov, a, c, radius = (
            np.concatenate([v, old[solo]])
            for v, old in zip(
                (mean, fitted, alpha, color, bound), (x, cov, a, c, radius)
            )
        )
        if directional is not None:
            directional = np.concatenate((parent_directional, directional[solo]))
    records = np.concatenate(records)
    left, right = np.concatenate(left), np.concatenate(right)
    roots = len(front)
    # Store children breadth-first. Every pair has an even detail index.
    order = np.empty(total, np.int32)
    order[:roots] = front
    start, end = 0, roots
    while start < end:
        parents = order[start:end]
        parents = parents[left[parents] >= 0]
        n = len(parents)
        records[parents, 7] = np.arange(end - roots, end - roots + 2 * n, 2)
        order[end : end + 2 * n : 2] = left[parents]
        order[end + 1 : end + 2 * n : 2] = right[parents]
        start, end = end, end + 2 * n
    assert end == total == 2 * len(d) - roots
    records[order].tofile(temp / f"{block}.bin")
    return roots, total


def build(path, output, workers, root_stop=DEFAULT_ROOT_STOP):
    if root_stop < 1:
        raise ValueError("root-stop must be positive")
    if output.exists():
        raise FileExistsError(output)
    started = time.monotonic()
    raw, columns, sh_columns = vertices(path)
    n = len(raw)
    degree = [0, 3, 8, 15].index(len(sh_columns))
    record_words = 8 + (len(sh_columns) + 1 if degree else 0)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".hall-build-") as td:
        temp = Path(td)
        low = np.array([raw[:, col].min() for col in columns[:3]])
        high = np.array([raw[:, col].max() for col in columns[:3]])
        step = np.maximum((high - low).astype("d"), 1e-12)
        keys = np.empty(n, np.uint64)
        for i in range(0, n, 262144):
            xyz = np.clip(
                (raw[i : i + 262144, columns[:3]] - low) / step * 2097151, 0, 2097151
            ).astype(np.uint32)
            keys[i : i + len(xyz)] = morton_codes(xyz)
        np.save(temp / "order.npy", np.argsort(keys, kind="stable").astype(np.uint32))
        del keys
        args = [
            (path, temp, i // BLOCK, i, min(n, i + BLOCK), root_stop)
            for i in range(0, n, BLOCK)
        ]
        stage = temp / "result"
        stage.mkdir()
        total_detail = total_roots = 0
        group_roots = []
        with (
            ProcessPoolExecutor(workers) as pool,
            (stage / "roots.bin").open("wb") as boot,
            (stage / "nodes.bin").open("wb") as details,
        ):
            for block, (roots, total) in enumerate(pool.map(block_job, args)):
                file = temp / f"{block}.bin"
                data = np.fromfile(file, "<u4").reshape(-1, record_words)
                internal = data[:, 7] != LEAF
                data[internal, 7] += total_detail
                data[:roots].tofile(boot)
                data[roots:].tofile(details)
                group_roots.append(roots)
                total_roots += roots
                total_detail += total - roots
                file.unlink()
                if block % 64 == 0:
                    print(
                        f"{block + 1}/{len(args)} partitions, {time.monotonic() - started:.1f} s",
                        flush=True,
                    )
        assert (
            total_roots + total_detail == 2 * n - total_roots and total_detail % 2 == 0
        )
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        manifest = {
            "format": "sg-pair-2",
            "sourceSha256": digest,
            "sourcePoints": n,
            "roots": total_roots,
            "groupRoots": group_roots,
            "groupSize": BLOCK,
            "detailNodes": total_detail,
            "recordBytes": record_words * 4,
            "elapsedSeconds": round(time.monotonic() - started, 2),
        }
        if degree:
            manifest["shDegree"] = degree
        (stage / "scene.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf8"
        )
        stage.rename(output)
        print(
            f"{output}: {n:,} source splats, {total_roots:,} roots in {manifest['elapsedSeconds']:.2f} s",
            flush=True,
        )
