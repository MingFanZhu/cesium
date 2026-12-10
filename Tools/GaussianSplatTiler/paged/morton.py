"""Morton keys for integer coordinates quantized to 21 bits per axis."""

import numpy as np


def _spread(axis):
    a = axis.astype(np.uint64, copy=False)
    for shift, mask in [
        (32, 0x1F00000000FFFF),
        (16, 0x1F0000FF0000FF),
        (8, 0x100F00F00F00F00F),
        (4, 0x10C30C30C30C30C3),
        (2, 0x1249249249249249),
    ]:
        a = (a | (a << shift)) & mask
    return a


def morton_codes(xyz):
    return _spread(xyz[:, 0]) | (_spread(xyz[:, 1]) << 1) | (_spread(xyz[:, 2]) << 2)
