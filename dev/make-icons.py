"""Draws the extension icon as PNGs (16, 32, 48, 128 px) with no dependencies.

Run from the project folder:  python3 dev/make-icons.py
The design is also in icons/icon.svg, which this script mirrors.
"""

import os
import struct
import zlib

# Shapes on a 128 x 128 canvas, drawn in order: (kind, colour, geometry).
BLUE = (26, 115, 232)
WHITE = (255, 255, 255)
GREEN = (30, 142, 62)
YELLOW = (249, 171, 0)
RED = (217, 48, 37)

SHAPES = [
    ('rrect', BLUE, (8, 8, 120, 120, 26)),                                  # tile
    ('poly', WHITE, [(38, 22), (90, 22), (90, 106), (64, 86), (38, 106)]),  # bookmark ribbon
    ('rrect', GREEN, (48, 36, 80, 46, 5)),                                  # three tab groups
    ('rrect', YELLOW, (48, 52, 80, 62, 5)),
    ('rrect', RED, (48, 68, 80, 78, 5)),
]


def in_rrect(x, y, g):
    x0, y0, x1, y1, r = g
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_poly(x, y, pts):
    inside = False
    j = len(pts) - 1
    for i, (xi, yi) in enumerate(pts):
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def render(size, samples=4):
    scale = 128 / size
    rows = []
    for py in range(size):
        row = bytearray([0])  # PNG filter type: none
        for px in range(size):
            r = g = b = a = 0.0
            for sy in range(samples):
                for sx in range(samples):
                    x = (px + (sx + 0.5) / samples) * scale
                    y = (py + (sy + 0.5) / samples) * scale
                    colour = None
                    for kind, c, geo in SHAPES:
                        hit = in_rrect(x, y, geo) if kind == 'rrect' else in_poly(x, y, geo)
                        if hit:
                            colour = c
                    if colour:
                        r += colour[0]
                        g += colour[1]
                        b += colour[2]
                        a += 1
            n = samples * samples
            if a:
                row += bytes((round(r / a), round(g / a), round(b / a), round(255 * a / n)))
            else:
                row += bytes(4)
        rows.append(bytes(row))
    return rows


def png(size, rows):
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    header = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b'')


if __name__ == '__main__':
    os.makedirs('icons', exist_ok=True)
    for size in (16, 32, 48, 128):
        with open(f'icons/icon-{size}.png', 'wb') as f:
            f.write(png(size, render(size)))
        print(f'icons/icon-{size}.png')
