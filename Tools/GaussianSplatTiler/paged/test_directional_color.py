import gzip
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from pair_forest import FIELDS, vertices
from slice import slice_ply


def write_sample(path, degree=3):
    count = (degree + 1) ** 2 - 1
    core = np.zeros((2, len(FIELDS)), "<f4")
    core[:, 0] = [-0.65, 0.65]
    core[:, 6:9] = (np.array([[-0.08, 0.70, 0.30], [0.27, 0.35, 0.65]]) - 0.5) / 0.28209479177387814
    core[:, 9] = [2.5, 1.5]
    core[:, 10:13] = np.log([[0.28], [0.36]])
    core[:, 13] = 1
    coeff = np.zeros((2, count, 3), "<f4")
    coeff[:, 0] = [[-0.7, -1.6, -0.4], [-1.4, -0.2, -0.7]]
    if degree >= 2:
        coeff[:, 7] = [[0.45, 0.5, 0.6], [0.05, -0.2, 0.4]]
    if degree >= 3:
        coeff[:, 8] = [[0.5, 0.6, 0.3], [0.5, 0.2, -0.6]]
    channels = coeff.transpose(0, 2, 1).reshape(2, -1)
    rest = [f"f_rest_{j}" for j in reversed(range(3 * count))]
    names = [*FIELDS[:9], *rest, *FIELDS[9:]]
    data = np.column_stack((core[:, :9], channels[:, ::-1], core[:, 9:]))
    write_ply(path, names, data)
    return core, coeff


def write_ply(path, names, data):
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {len(data)}"]
    header.extend(f"property float {name}" for name in names)
    with path.open("wb") as stream:
        stream.write(("\n".join(header) + "\nend_header\n").encode("ascii"))
        data.astype("<f4").tofile(stream)


def decode(words):
    rgb = np.stack([(words >> shift) & 255 for shift in (0, 8, 16)], axis=-1)
    signs = np.stack([1 - 2 * ((words >> shift) & 1).astype(int) for shift in (24, 25, 26)], axis=-1)
    step = np.exp2((words >> 27).astype(int) - 15) / 255
    return rgb * signs * step[..., None]


class DirectionalColorTest(unittest.TestCase):
    def test_named_channels_and_actual_weighted_root_and_complete_cut(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.ply"
            core, coeff = write_sample(source)
            product = root / "product"
            slice_ply(source, product, 1, root_stop=1)
            self.assertEqual({p.name for p in product.iterdir()}, {
                "entry.json", "addresses.bin", "blocks.bin", "ranges.bin", "cuts92.bin",
            })
            entry = json.loads((product / "entry.json").read_text())
            self.assertEqual((entry["format"], entry["shDegree"], entry["roots"]), ("sg-paged-3", 3, 1))
            block = gzip.decompress((product / "blocks.bin").read_bytes()[4:])
            header = np.frombuffer(block, "<u4", 4)
            self.assertEqual(tuple(header), (1, 0, 1, 2))
            self.assertEqual(len(block), 144)
            coded_root = np.frombuffer(block[-64:], "<u4")
            alpha = 1 / (1 + np.exp(-core[:, 9].astype("d")))
            areas = np.exp(2 * core[:, 10].astype("d"))
            weights = alpha * areas
            np.testing.assert_allclose(decode(coded_root[1:]), np.average(coeff, axis=0, weights=weights), atol=0.004)
            self.assertLess(decode(coded_root[:1])[0, 0], -0.02)

            cuts = np.fromfile(product / entry["payload"], "<u4").reshape(-1, 23)
            self.assertEqual(len(cuts), 2)
            order = np.argsort(cuts[:, 0].view("<f4"))
            np.testing.assert_allclose(decode(cuts[order, 8:]), coeff, atol=0.004)
            self.assertAlmostEqual(decode(cuts[order, 7])[0, 0], -0.08, places=3)

    def test_rejects_incomplete_duplicate_or_truncated_vertices(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "source.ply"
            for rest in ([f"f_rest_{i}" for i in range(8)],
                         ["f_rest_0"] * 9,
                         [f"f_rest_{i}" for i in range(1, 10)]):
                names = [*FIELDS, *rest]
                write_ply(source, names, np.zeros((1, len(names))))
                with self.assertRaisesRegex(ValueError, "complete SH0"):
                    vertices(source)
            write_sample(source, 1)
            source.write_bytes(source.read_bytes()[:-1])
            with self.assertRaisesRegex(ValueError, "vertex table length"):
                vertices(source)


if __name__ == "__main__":
    unittest.main()
